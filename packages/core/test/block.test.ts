import type {
	ClaimHolder,
	EditIssueInput,
	IssueEdit,
	Outcome,
	ShipfrError,
} from "@shipfr/contracts";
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

// SHIP-83, ADR 0012 (Blocked): an issue is blocked with a type, a note, an owner and a next action, and keeps its state.

const ROOT = "/dev/atlas";
const FILE = "ATL-1-one.md";
const decoder = new TextDecoder();
const A: ClaimHolder = { token: "a".repeat(43), actor: "agent-a", via: "mcp claude-code" };
const B: ClaimHolder = { token: "b".repeat(43), actor: "agent-b", via: "cli" };
const BLOCK = {
	blocked: true,
	blocked_type: "decision",
	blocked_reason: "Which email provider sends the reminders?",
	blocked_owner: "dana",
	blocked_next_action: "Dana picks a provider; the agent then resumes.",
} as const;

function atlas(text = issueText(1, { status: "in_progress" })) {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.issue(ROOT, FILE, text)
		.issue(ROOT, "ATL-2-two.md", issueText(2));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api = createShipfr(ports);
	const scope = { cwd: ROOT };
	return {
		ports,
		api,
		text: (name = FILE): string => decoder.decode(content.issueBytes(ROOT, name)),
		edit: (
			input: Omit<EditIssueInput, "scope" | "ref"> & { ref?: string },
		): Promise<Outcome<IssueEdit>> => api.editIssue({ scope, ref: "ATL-1", ...input }),
		show: async () => value(await api.showIssue({ scope, ref: "ATL-1" })).issue,
		list: async (blocked?: boolean) =>
			value(await api.listIssues({ scope, ...(blocked === undefined ? {} : { blocked }) })),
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

describe("blocking an issue", () => {
	it("inserts the missing keys before the closing --- in the ADR's order, keeping the status", async () => {
		const t = atlas();
		const before = t.text();
		const edited = value(await t.edit(BLOCK));
		expect(edited.changes.map((change) => change.field)).toStrictEqual([
			"blocked",
			"blocked_type",
			"blocked_reason",
			"blocked_owner",
			"blocked_next_action",
		]);
		expect(edited.changes[0]).toStrictEqual({ field: "blocked", previous: false, value: true });
		expect(edited.previous_status).toBe("in_progress");
		expect(t.text()).toBe(
			before.replace(
				"\n---\n\nBody",
				[
					"",
					"blocked: true",
					"blocked_type: decision",
					'blocked_reason: "Which email provider sends the reminders?"',
					'blocked_owner: "dana"',
					'blocked_next_action: "Dana picks a provider; the agent then resumes."',
					"---\n\nBody",
				].join("\n"),
			),
		);
		const shown = await t.show();
		expect(shown).toMatchObject({ ...BLOCK, status: "in_progress", diagnostics: [] });
		expect(edited.issue).toMatchObject({ ...BLOCK, status: "in_progress" });
	});

	it("replaces values in place, keeping each one's style, and writes nothing when they are the same", async () => {
		const t = atlas(
			issueText(1, {
				status: "review",
				blocked: "false # set by hand",
				blocked_reason: "'old note'",
			}),
		);
		value(await t.edit({ ...BLOCK, blocked_type: "Decision" }));
		expect(t.text()).toContain(
			[
				"status: review",
				'created_at: "2026-11-29T10:00:00Z"',
				"blocked: true # set by hand",
				"blocked_reason: 'Which email provider sends the reminders?'",
				"blocked_type: decision",
				'blocked_owner: "dana"',
			].join("\n"),
		);
		const again = value(await t.edit(BLOCK));
		expect(again.change).toBe("unchanged");
	});

	it("keeps an owner it wasn't given, and clears one given as null", async () => {
		const t = atlas();
		value(await t.edit(BLOCK));
		const { blocked_owner: _owner, ...noOwner } = BLOCK;
		value(await t.edit({ ...noOwner, blocked_reason: "Still waiting" }));
		expect(await t.show()).toMatchObject({
			blocked_owner: "dana",
			blocked_reason: "Still waiting",
		});
		value(await t.edit({ blocked: true, blocked_owner: null }));
		expect(t.text()).toContain("blocked_owner: null\n");
	});

	it("refuses a type outside the five with invalid_input listing them; nothing is written", async () => {
		const t = atlas();
		const before = t.text();
		const refused = error(await t.edit({ ...BLOCK, blocked_type: "waiting" }));
		expect(refused.code).toBe("invalid_input");
		expect(refused.message).toContain("prerequisite, decision, environment, external, conflict");
		expect(refused.details).toMatchObject({
			field: "blocked_type",
			allowed: ["prerequisite", "decision", "environment", "external", "conflict"],
		});
		expect(t.text()).toBe(before);
	});

	it("refuses text over several lines, and details without blocked: true", async () => {
		const t = atlas();
		const multi = error(await t.edit({ ...BLOCK, blocked_next_action: "one\ntwo" }));
		expect(multi).toMatchObject({
			code: "invalid_input",
			details: { field: "blocked_next_action" },
		});
		expect(multi.message).toContain("next action");
		const alone = error(await t.edit({ blocked_reason: "why" }));
		expect(alone).toMatchObject({ code: "invalid_input", details: { field: "blocked_reason" } });
		const withFalse = error(await t.edit({ blocked: false, blocked_type: "decision" }));
		expect(withFalse).toMatchObject({ code: "invalid_input", details: { field: "blocked_type" } });
	});

	it("checks the revision and is idempotent like any edit", async () => {
		const t = atlas();
		const stale = error(await t.edit({ ...BLOCK, expected_revision: `sha256:${"0".repeat(64)}` }));
		expect(stale.code).toBe("conflict.stale_revision");
		const key = "block-1";
		const first = value(await t.edit({ ...BLOCK, idempotency_key: key }));
		const text = t.text();
		const again = await t.edit({ ...BLOCK, idempotency_key: key });
		expect(again.ok && again.value).toStrictEqual(first);
		expect(again.ok && again.warnings.map((w) => w.code)).toContain("idempotency.replayed");
		expect(t.text()).toBe(text);
		expect(error(await t.edit({ blocked: false, idempotency_key: key })).code).toBe(
			"conflict.idempotency_reused",
		);
	});

	it("is journaled: the entry is recorded under the lock and ends with the write", async () => {
		const t = atlas();
		value(await t.edit(BLOCK));
		expect(t.ports.runtime.calls).toStrictEqual([
			`interrupted ${ATLAS_UID}`,
			`fence ${uid(1)} locked`,
			"begin issue.edit ATL-1-one.md",
			"end 1",
		]);
		expect([...t.ports.runtime.writes.values()]).toStrictEqual([]);
	});
});

describe("unblocking an issue", () => {
	it("writes false and null in place, never deleting a line, and keeps the status", async () => {
		const t = atlas();
		value(await t.edit(BLOCK));
		const blocked = t.text();
		const edited = value(await t.edit({ blocked: false }));
		expect(edited.changes.map((change) => [change.field, change.value])).toStrictEqual([
			["blocked", false],
			["blocked_type", null],
			["blocked_reason", null],
			["blocked_owner", null],
			["blocked_next_action", null],
		]);
		const text = t.text();
		expect(text.split("\n")).toHaveLength(blocked.split("\n").length);
		expect(text).toContain(
			'status: in_progress\ncreated_at: "2026-11-29T10:00:00Z"\nblocked: false\nblocked_type: null\nblocked_reason: null\nblocked_owner: null\nblocked_next_action: null\n---\n',
		);
		expect(await t.show()).toMatchObject({
			status: "in_progress",
			blocked: false,
			blocked_type: null,
			blocked_reason: null,
		});
	});

	it("adds no line for a key the file lacks, and changes nothing on an issue that isn't blocked", async () => {
		const t = atlas(issueText(1, { blocked: "true", blocked_reason: '"Waiting"' }));
		value(await t.edit({ blocked: false }));
		expect(t.text()).toContain("blocked: false\nblocked_reason: null\n---\n");
		expect(t.text()).not.toContain("blocked_type");
		const plain = atlas();
		const before = plain.text();
		expect(value(await plain.edit({ blocked: false })).change).toBe("unchanged");
		expect(plain.text()).toBe(before);
	});
});

describe("blocked keys in files", () => {
	it("reads a v1 blocked issue without a type as type unspecified, with no unknown-key notes", async () => {
		const t = atlas(issueText(1, { blocked: "true", blocked_reason: '"Waiting"' }));
		expect(await t.show()).toMatchObject({
			blocked: true,
			blocked_type: null,
			blocked_reason: "Waiting",
			diagnostics: [],
		});
		const full = atlas(
			issueText(1, {
				blocked: "true",
				blocked_type: "external",
				blocked_owner: "ops",
				blocked_next_action: "ping",
			}),
		);
		expect((await full.show()).diagnostics).toStrictEqual([]);
	});

	it("reports a type outside the five as validation.bad_value, and an owner over lines as invalid", async () => {
		const bad = atlas(issueText(1, { blocked: "true", blocked_type: "waiting" }));
		const shown = await bad.show();
		expect(shown.state).toBe("invalid");
		expect(shown.blocked_type).toBeNull();
		expect(shown.diagnostics).toMatchObject([
			{ code: "validation.bad_value", key: "blocked_type", severity: "error" },
		]);
		const owner = atlas(issueText(1, { blocked_owner: "[a, b]" }));
		expect((await owner.show()).diagnostics).toMatchObject([
			{ code: "validation.wrong_type", key: "blocked_owner" },
		]);
	});
});

describe("the fence covers all five blocked keys", () => {
	it("lets only the live holder block or unblock a claimed issue", async () => {
		const t = atlas();
		value(await t.api.claimIssue({ scope: { cwd: ROOT }, ref: "ATL-1", holder: A }));
		const before = t.text();
		for (const input of [
			BLOCK,
			{ blocked: false },
			{ blocked: true, blocked_owner: "someone" },
			{ blocked: true, blocked_next_action: "x" },
			{ blocked: true, blocked_type: "external" },
		] as const) {
			for (const holder of [B, null]) {
				const held = error(await t.edit({ ...input, ...(holder === null ? {} : { holder }) }));
				expect(held.code).toBe("conflict.claim_held");
				expect(held.details?.fields).toStrictEqual(Object.keys(input).filter((k) => k !== "ref"));
			}
		}
		expect(t.text()).toBe(before);
		value(await t.edit({ ...BLOCK, holder: A }));
		value(await t.edit({ blocked: false, holder: A }));
		// The rest stays open to anyone under revision checks (decision-28).
		value(await t.edit({ title: "Renamed", holder: B }));
	});
});

describe("issue list --blocked", () => {
	it("keeps only blocked issues, or only the others, and says which filter it used", async () => {
		const t = atlas();
		value(await t.edit(BLOCK));
		const blocked = await t.list(true);
		expect(blocked.blocked_filter).toBe(true);
		expect(blocked.issues.map((issue) => issue.id)).toStrictEqual(["ATL-1"]);
		expect(blocked.issues[0]).toMatchObject(BLOCK);
		expect(blocked.total).toBe(2);
		expect((await t.list(false)).issues.map((issue) => issue.id)).toStrictEqual(["ATL-2"]);
		expect((await t.list()).blocked_filter).toBeNull();
	});
});
