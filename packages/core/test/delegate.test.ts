import type { ClaimHolder, IssueContext, Outcome, ShipfrApi, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// ADR 0029, The agent delegate (call 7): an issue's `delegate` names the agent profile its work is handed to, beside
// the assignee who stays accountable. Set and cleared byte for byte, filtered in the list, in the context pack, and
// issue next from a session with a profile skips issues delegated to another (call 8).

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const decoder = new TextDecoder();
const SHIP_CL: ClaimHolder = {
	token: "a".repeat(43),
	actor: "dana",
	via: "mcp claude-code",
	agent: "ship-cl",
};

function atlas(files: Record<string, string> = {}) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	for (const [name, text] of Object.entries(files)) content.issue(ROOT, name, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api: ShipfrApi = createShipfr(ports);
	const text = (name: string): string => decoder.decode(content.issueBytes(ROOT, name));
	return { api, content, ports, text };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

const ONE = "ATL-1-i.md";

describe("the delegate key (ADR 0029)", () => {
	it("is set, cleared and set again byte for byte, beside the assignee", async () => {
		const original = issueText(1, { assignee: '"dana"' });
		const t = atlas({ [ONE]: original });
		const set = value(await t.api.editIssue({ scope, ref: "ATL-1", delegate: "codex" }));
		const delegated = original.replace(
			'assignee: "dana"\n',
			'assignee: "dana"\ndelegate: "codex"\n',
		);
		expect(t.text(ONE)).toBe(delegated);
		expect(set.issue).toMatchObject({ assignee: "dana", delegate: "codex" });
		expect(set.changes).toStrictEqual([{ field: "delegate", previous: null, value: "codex" }]);

		value(await t.api.editIssue({ scope, ref: "ATL-1", delegate: null }));
		expect(t.text(ONE)).toBe(delegated.replace('delegate: "codex"', "delegate: null"));
		value(await t.api.editIssue({ scope, ref: "ATL-1", delegate: "codex" }));
		expect(t.text(ONE)).toBe(delegated);

		const shown = value(await t.api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.issue).toMatchObject({ assignee: "dana", delegate: "codex", valid: true });
	});

	it("is written by issue create as edit writes it, and read back", async () => {
		const t = atlas();
		const created = value(
			await t.api.createIssue({
				scope,
				title: "Share a trip",
				assignee: "dana",
				delegate: "codex",
			}),
		);
		expect(created.issue).toMatchObject({ assignee: "dana", delegate: "codex" });
		const file = created.issue.file.slice(".shipfr/issues/".length);
		expect(t.text(file)).toContain('assignee: "dana"\ndelegate: "codex"\n---\n');
		const plain = value(await t.api.createIssue({ scope, title: "No delegate" }));
		expect(plain.issue.delegate).toBeNull();
		expect(t.text(plain.issue.file.slice(".shipfr/issues/".length))).not.toMatch(/^delegate:/m);
	});

	it("refuses a value that isn't an agent profile name, writing nothing", async () => {
		const original = issueText(1);
		const t = atlas({ [ONE]: original });
		for (const bad of ["Codex", "two words", "", "-x"]) {
			expect(
				error(await t.api.editIssue({ scope, ref: "ATL-1", delegate: bad })),
				bad,
			).toMatchObject({
				code: "invalid_input",
				message: expect.stringMatching(/, such as agent-1\.$/),
				details: { field: "delegate" },
			});
		}
		expect(t.text(ONE)).toBe(original);
		expect(
			error(await t.api.createIssue({ scope, title: "Share", delegate: "Codex" })),
		).toMatchObject({ code: "invalid_input", details: { field: "delegate" } });
	});

	it("reads a file whose delegate is not a profile name as invalid, naming the key", async () => {
		const t = atlas({ [ONE]: issueText(1, { delegate: '"Two Words"' }) });
		const listed = value(await t.api.listIssues({ scope }));
		expect(listed.issues[0]?.valid).toBe(false);
		expect(listed.issues[0]?.diagnostics.map((d) => [d.code, d.key])).toContainEqual([
			"validation.bad_value",
			"delegate",
		]);
		expect(listed.issues[0]?.diagnostics.find((d) => d.key === "delegate")?.message).toContain(
			"digits and hyphens (agent-1)",
		);
	});

	it("filters the list by delegate, any case, and names the filter", async () => {
		const t = atlas({
			[ONE]: issueText(1, { delegate: '"codex"' }),
			"ATL-2-i.md": issueText(2, { delegate: '"ship-cl"' }),
			"ATL-3-i.md": issueText(3),
		});
		const listed = value(await t.api.listIssues({ scope, delegate: ["CODEX"] }));
		expect(listed.issues.map((i) => [i.id, i.delegate])).toStrictEqual([["ATL-1", "codex"]]);
		expect(listed.delegate_filter).toStrictEqual(["CODEX"]);
		const all = value(await t.api.listIssues({ scope }));
		expect(all.issues.map((i) => i.delegate)).toStrictEqual(["codex", "ship-cl", null]);
		expect(all.delegate_filter).toBeUndefined();
	});
});

describe("issue next with an agent profile (ADR 0029, call 8)", () => {
	const queue = () =>
		atlas({
			[ONE]: issueText(1, { priority: "high", delegate: '"codex"' }),
			"ATL-2-i.md": issueText(2, { delegate: '"ship-cl"' }),
			"ATL-3-i.md": issueText(3),
		});

	it("skips issues delegated to another profile, and skips nothing without one", async () => {
		const t = queue();
		expect(value(await t.api.nextIssue({ scope })).issue?.id).toBe("ATL-1");
		expect(value(await t.api.nextIssue({ scope, agent: "codex" })).issue?.id).toBe("ATL-1");
		expect(value(await t.api.nextIssue({ scope, agent: "ship-cl" })).issue?.id).toBe("ATL-2");
		expect(value(await t.api.nextIssue({ scope, agent: "ship-cx" })).issue?.id).toBe("ATL-3");
		// The ready work itself is unchanged: issue ready lists every issue.
		const ready = value(await t.api.readyIssues({ scope }));
		expect(ready.issues.map((i) => i.id)).toStrictEqual(["ATL-1", "ATL-2", "ATL-3"]);
	});

	it("claims for the holder's profile, and says how many it skipped when nothing is left", async () => {
		const t = queue();
		const taken = value(await t.api.nextIssue({ scope, claim: true, holder: SHIP_CL }));
		expect(taken.issue?.id).toBe("ATL-2");
		value(await t.api.nextIssue({ scope, claim: true, holder: SHIP_CL }));
		const none = error(await t.api.nextIssue({ scope, claim: true, holder: SHIP_CL }));
		expect(none).toMatchObject({ code: "ready.none", details: { delegated: 1 } });
		expect(none.message).toContain("1 delegated to another agent profile");
	});

	it("refuses an agent that isn't a profile name", async () => {
		const t = queue();
		expect(error(await t.api.nextIssue({ scope, agent: "Not One" }))).toMatchObject({
			code: "invalid_input",
			details: { field: "agent" },
		});
	});
});

describe("the context pack (ADR 0029)", () => {
	it("names the delegate, and a claim by someone else as not the delegate's", async () => {
		const t = atlas({ [ONE]: issueText(1, { assignee: '"dana"', delegate: '"codex"' }) });
		value(await t.api.claimIssue({ scope, ref: "ATL-1", holder: SHIP_CL }));
		const pack: IssueContext = value(
			await t.api.issueContext({ scope, ref: "ATL-1", holder: SHIP_CL }),
		);
		expect(pack.markdown).toContain("- Assignee: dana\n- Delegate: codex\n");
		expect(pack.markdown).toMatch(
			/- Claim: yours, as .*, not the delegate \(codex\), generation 1/,
		);
		const json = value(
			await t.api.issueContext({ scope, ref: "ATL-1", holder: SHIP_CL, format: "json" }),
		);
		expect(json.sections?.issue?.delegate).toBe("codex");
	});

	it("leaves the line out with no delegate", async () => {
		const t = atlas({ [ONE]: issueText(1, { assignee: '"dana"' }) });
		const pack = value(await t.api.issueContext({ scope, ref: "ATL-1" }));
		expect(pack.markdown).toContain("- Assignee: dana\n");
		expect(pack.markdown).not.toContain("Delegate");
	});
});
