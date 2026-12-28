import type { ClaimHolder, Outcome, ShipfrApi, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// ADR 0014's amendment, SHIP-713: who runs a live attempt is this computer's record, its row and its claim in the
// runtime store. The attempt's file, which a `git pull` may have changed, decides nothing; one that says otherwise is
// told in a warning.

const ROOT = "/dev/atlas";
const NAME = "ATL-42-e1.md";
const START = Date.parse("2026-12-28T10:00:00.000Z");
const MINUTE = 60_000;

const token = (letter: string): string => letter.repeat(43);
/** Dana at the CLI, without an agent profile. */
const DANA: ClaimHolder = { token: token("a"), actor: "dana", via: "cli" };
/** An agent under the profile ship-cl. */
const AGENT: ClaimHolder = { token: token("b"), actor: "claude-1", via: "mcp", agent: "ship-cl" };
/** Another agent here, under a profile a pulled file may name. */
const NINE: ClaimHolder = { token: token("c"), actor: "nine", via: "mcp", agent: "agent-9" };
/** Another person's name, that a pulled file may give. */
const MALLORY: ClaimHolder = { token: token("d"), actor: "mallory", via: "cli" };

function atlas() {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.issue(ROOT, "ATL-42-login.md", issueText(42));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	let now = START;
	let next = 0x501;
	const api: ShipfrApi = createShipfr({
		...ports,
		clock: { now: () => new Date(now) },
		ids: { uuid: () => uid(next++) },
	});
	const scope = { cwd: ROOT };
	return {
		ports,
		api,
		tick: (ms: number) => {
			now += ms;
		},
		start: (holder: ClaimHolder) => api.startExecution({ scope, ref: "ATL-42", holder }),
		resume: (holder: ClaimHolder) => api.resumeExecution({ scope, ref: "ATL-42-e1", holder }),
		report: (holder: ClaimHolder) =>
			api.postProgress({ scope, ref: "ATL-42", holder, summary: "On." }),
		file: () => content.executionText(ROOT, NAME),
		/** What a pull does: the attempt's file has other bytes, and nothing else changed. */
		pull: (change: (text: string) => string) => {
			const before = content.executionText(ROOT, NAME);
			const after = change(before);
			expect(after).not.toBe(before);
			content.execution(ROOT, NAME, after);
		},
		/** The attempts `execution list --live` gives a profile. */
		listed: async (agent?: string) =>
			value(
				await api.listExecutions({ scope, live: true, ...(agent === undefined ? {} : { agent }) }),
			).executions,
		show: () => api.showExecution({ scope, ref: "ATL-42" }),
		issue: () => api.showIssue({ scope, ref: "ATL-42" }),
		context: () => api.issueContext({ scope, ref: "ATL-42", format: "json" }),
		handoff: (holder: ClaimHolder) =>
			api.postHandoff({
				scope,
				ref: "ATL-42",
				holder,
				done: "Half.",
				remaining: "Half.",
				next_step: "Go on.",
			}),
	};
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

const warningsOf = <T>(outcome: Outcome<T>) => (outcome.ok ? outcome.warnings : []);
const isMismatch = (one: { readonly code: string }) => one.code === "execution.holder_mismatch";

/** A frontmatter line set, added before `via`, or (null) taken out. */
const line =
	(key: "agent" | "actor", to: string | null) =>
	(text: string): string => {
		const found = new RegExp(`^${key}: .*\\n`, "m");
		const put = to === null ? "" : `${key}: ${to}\n`;
		return found.test(text) ? text.replace(found, put) : text.replace(/^via: /m, `${put}via: `);
	};

const again = (holder: ClaimHolder): ClaimHolder => ({ ...holder, token: token("z") });

describe("who runs a live attempt after a pull changed its file", () => {
	for (const [what, owner, other, change, from] of [
		["adds an agent", DANA, NINE, line("agent", "agent-9"), { agent: "agent-9", actor: "dana" }],
		[
			"changes the actor",
			DANA,
			MALLORY,
			line("actor", "mallory"),
			{ agent: null, actor: "mallory" },
		],
		[
			"changes the agent",
			AGENT,
			NINE,
			line("agent", "agent-9"),
			{ agent: "agent-9", actor: "claude-1" },
		],
		// Without a profile in the file, the actor it names would be next.
		[
			"removes the agent",
			AGENT,
			{ ...MALLORY, actor: "claude-1" },
			line("agent", null),
			{ agent: null, actor: "claude-1" },
		],
		[
			"changes the actor of an agent's",
			AGENT,
			MALLORY,
			line("actor", "mallory"),
			{ agent: "ship-cl", actor: "mallory" },
		],
	] as const) {
		it(`is who it was when the pull ${what}`, async () => {
			const t = atlas();
			value(await t.start(owner));
			value(await t.handoff(owner));
			t.pull(change);

			// Nobody else is shown it as its own.
			const mine = { agent: owner.agent ?? null, actor: owner.actor };
			expect(await t.listed()).toMatchObject([{ id: "ATL-42-e1", ...mine }]);
			if (other.agent !== undefined) expect(await t.listed(other.agent)).toStrictEqual([]);
			if (owner.agent !== undefined) expect(await t.listed(owner.agent)).toHaveLength(1);
			expect(value(await t.show()).execution).toMatchObject(mine);
			expect(value(await t.issue()).execution).toMatchObject(mine);
			expect(value(await t.context()).sections?.handoff).toMatchObject(mine);

			// Nobody else takes it, and its holder goes on.
			const refused = error(await t.resume(other));
			expect(refused.code).toBe("execution.wrong_agent");
			expect(refused.details).toStrictEqual(mine);
			expect(value(await t.issue()).claim).toMatchObject({ ...mine, generation: 1 });
			value(await t.report(owner));
			const resumed = value(await t.resume(again(owner)));
			expect(resumed.change).toBe("resumed");
			expect(resumed.claim).toMatchObject({ ...mine, generation: 2 });
			expect(resumed.execution).toMatchObject(mine);
			value(await t.report(again(owner)));
		});

		it(`says so when the pull ${what}, with the file's words only in the details`, async () => {
			const t = atlas();
			value(await t.start(owner));
			t.pull(change);
			const mine = { agent: owner.agent ?? null, actor: owner.actor };
			const warning = {
				code: "execution.holder_mismatch",
				severity: "warning",
				details: {
					execution: "ATL-42-e1",
					file: `.shipfr/executions/${NAME}`,
					...mine,
					from_file: from,
				},
			};
			const [row] = await t.listed();
			expect(row?.diagnostics).toMatchObject([warning]);
			expect(row?.diagnostics[0]?.message).not.toMatch(/mallory|agent-9/);
			expect(value(await t.show()).execution.diagnostics).toMatchObject([warning]);
			expect(warningsOf(await t.issue()).filter(isMismatch)).toMatchObject([warning]);
		});
	}

	it("keeps the claim with its actor when the pull removes the actor, though the file can't be written", async () => {
		const t = atlas();
		value(await t.start(DANA));
		t.pull(line("actor", null));
		expect(value(await t.issue()).execution).toMatchObject({ agent: null, actor: "dana" });
		expect(warningsOf(await t.issue()).filter(isMismatch)).toHaveLength(1);
		expect(error(await t.resume(MALLORY)).code).toBe("execution.wrong_agent");
		expect(error(await t.resume(NINE)).details).toStrictEqual({ agent: null, actor: "dana" });
		// The format's rule: ShipFR writes to no invalid file, whoever asks.
		const refused = error(await t.report(DANA));
		expect(refused.code).toBe("validation.failed");
		expect(refused.message).toContain("`actor` is required");
		expect(refused.hint).toContain('Put the line `actor: "dana"` back');
		expect(error(await t.resume(again(DANA))).hint).toBe(refused.hint);
		expect(value(await t.issue()).claim).toMatchObject({ actor: "dana", generation: 2 });
		t.pull(line("actor", '"dana"'));
		value(await t.report(again(DANA)));
	});
});

describe("an attempt whose file agrees with the record", () => {
	it("is not warned about", async () => {
		for (const holder of [DANA, AGENT]) {
			const t = atlas();
			value(await t.start(holder));
			expect((await t.listed())[0]?.diagnostics).toStrictEqual([]);
			expect(warningsOf(await t.issue()).filter(isMismatch)).toStrictEqual([]);
			t.tick(MINUTE);
			value(await t.resume(again(holder)));
			expect((await t.listed())[0]?.diagnostics).toStrictEqual([]);
		}
	});

	it("is not warned about after a session with a profile resumed it, or one with another actor", async () => {
		const t = atlas();
		value(await t.start(DANA));
		t.tick(MINUTE);
		value(await t.resume({ ...NINE, actor: "dana" }));
		// The file names who started it, the record who runs it now.
		expect(await t.listed("agent-9")).toMatchObject([
			{ agent: "agent-9", actor: "dana", diagnostics: [] },
		]);
		t.tick(MINUTE);
		value(await t.resume({ ...NINE, token: token("e") }));
		expect(await t.listed()).toMatchObject([{ agent: "agent-9", actor: "nine", diagnostics: [] }]);
		expect(warningsOf(await t.issue()).filter(isMismatch)).toStrictEqual([]);
		// An agent the file names is still held against the record.
		t.pull(line("agent", "ship-cl"));
		expect((await t.listed())[0]?.diagnostics).toMatchObject([
			{ code: "execution.holder_mismatch" },
		]);
	});
});

describe("an attempt this computer doesn't run", () => {
	it("is orphaned with what its file says, without a warning, and isn't resumed", async () => {
		const t = atlas();
		value(await t.start(DANA));
		t.ports.runtime.executions.clear();
		t.pull(line("agent", "agent-9"));
		expect(await t.listed()).toStrictEqual([]);
		expect(value(await t.show()).execution).toMatchObject({
			state: "orphaned",
			agent: "agent-9",
			actor: "dana",
			diagnostics: [],
		});
		for (const holder of [again(DANA), NINE]) {
			expect(error(await t.resume(holder)).details).toMatchObject({ reason: "orphaned" });
		}
	});

	it("is refused as ended once its lease is over, whatever its file says", async () => {
		const t = atlas();
		value(await t.start(DANA));
		t.tick(61 * MINUTE);
		t.pull(line("agent", "agent-9"));
		expect(value(await t.show()).execution).toMatchObject({
			state: "expired",
			agent: null,
			diagnostics: [],
		});
		expect(error(await t.resume(NINE)).code).toBe("execution.ended");
		expect(error(await t.resume(again(DANA))).code).toBe("execution.ended");
	});

	it("is refused as reset after a restore or a reset moved the claims on", async () => {
		const t = atlas();
		value(await t.start(DANA));
		value(await t.api.resetClaims({ scope: { cwd: ROOT }, actor: "dana" }));
		t.pull(line("agent", "agent-9"));
		expect(await t.listed()).toStrictEqual([]);
		for (const holder of [again(DANA), NINE]) {
			expect(error(await t.resume(holder)).details).toMatchObject({ outcome: "reset" });
		}
	});
});
