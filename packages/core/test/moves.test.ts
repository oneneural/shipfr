import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type {
	ClaimHolder,
	EditIssueInput,
	IssueEdit,
	MoveReason,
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
	readFor,
	uid,
} from "./memory-ports.ts";

// SHIP-82, SHIP-103, ADR 0012 (Moves and gates): one rule for every status change, every reason when refused.

const ROOT = "/dev/atlas";
const decoder = new TextDecoder();
const A: ClaimHolder = { token: "a".repeat(43), actor: "agent-a", via: "mcp claude-code" };
const B: ClaimHolder = { token: "b".repeat(43), actor: "agent-b", via: "cli" };
const fixtures = fileURLToPath(new URL("../../markdown/test/fixtures/", import.meta.url));
const ATL_44 = readFileSync(
	`${fixtures}format-v1-workflows/ATL-44-share-a-trip-by-link.md`,
	"utf8",
);
const DELIVERY = readFileSync(`${fixtures}format-v1-workflows/delivery.md`);

const CRITERIA = [
	"## Acceptance criteria",
	"",
	"- [x] AC-1 Opens.",
	"- [ ] AC-2 Says when revoked.",
	"- [ ] AC-3 ~~Expires.~~",
	"- [ ] Ask Dana",
	"",
	"## Definition of Done",
	"",
	"- [ ] DOD-1 Tests cover the change",
	"",
].join("\n");

/** An issue `n` in `status`, with `body` after the blank line and `extra` frontmatter lines. */
function issue(n: number, status: string, body = `Body of ${n}.\n`, extra: string[] = []): string {
	return issueText(n, { status }, extra).replace(`\nBody of ${n}.\n`, `\n${body}`);
}

function atlas(workflow: string | null = "software") {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", workflow === null ? [] : [`workflow: ${workflow}`]),
	);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api = createShipfr(ports);
	const scope = { cwd: ROOT };
	const t = {
		content,
		ports,
		api,
		put: (name: string, text: string | Uint8Array) => {
			content.issue(ROOT, name, text);
			return t;
		},
		text: (name: string): string => decoder.decode(content.issueBytes(ROOT, name)),
		// A whole body replaces only the text read (ADR 0035): the issue's revision as it is now, unless given.
		edit: async (ref: string, input: Omit<EditIssueInput, "scope" | "ref">) =>
			api.editIssue({ scope, ref, ...(await readFor(api, scope, ref, input)), ...input }),
		claim: (ref: string, holder: ClaimHolder) => api.claimIssue({ scope, ref, holder }),
	};
	return t;
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

const reasonsOf = (e: ShipfrError): MoveReason[] => e.details?.reasons as MoveReason[];

describe("the transition", () => {
	it("refuses a state that is not in the current one's next, naming where it may go, and writes nothing", async () => {
		const t = atlas().put("ATL-1-one.md", issue(1, "ready"));
		const before = t.text("ATL-1-one.md");
		const refused = error(await t.edit("ATL-1", { status: "review" }));
		expect(refused.code).toBe("workflow.transition_refused");
		expect(refused.message).toBe(
			"ATL-1 can't move from Ready to Review: Ready can't move to Review: from Ready an issue moves to In Progress, Specification or Canceled. Nothing was written.",
		);
		expect(refused.details).toMatchObject({
			issue: "ATL-1",
			file: ".shipfr/issues/ATL-1-one.md",
			from: "ready",
			to: "review",
			labels: { from: "Ready", to: "Review" },
		});
		expect(reasonsOf(refused)).toStrictEqual([
			{
				code: "transition",
				message:
					"Ready can't move to Review: from Ready an issue moves to In Progress, Specification or Canceled",
				next: ["in_progress", "specification", "canceled"],
			},
		]);
		expect(t.text("ATL-1-one.md")).toBe(before);
		expect(t.ports.events.changes).toStrictEqual([]);
	});

	it("allows a listed transition, writing only the status line, and reports the move", async () => {
		const t = atlas().put("ATL-1-one.md", issue(1, "triage"));
		const before = t.text("ATL-1-one.md");
		const moved = value(await t.edit("ATL-1", { status: "Specification" }));
		expect(moved.change).toBe("replaced");
		expect(moved.move).toStrictEqual({
			from: "triage",
			to: "specification",
			check: false,
			override: null,
		});
		expect(t.text("ATL-1-one.md")).toBe(
			before.replace("status: triage\n", "status: specification\n"),
		);
		expect(t.ports.events.changes.map((c) => [c.kind, c.fields])).toStrictEqual([
			["issue.edited", ["status"]],
		]);
		expect(t.ports.events.changes[0]).not.toHaveProperty("override");
	});

	it("treats a move to the current state as no move: nothing is checked or written", async () => {
		const t = atlas().put("ATL-1-one.md", issue(1, "review", CRITERIA));
		const same = value(await t.edit("ATL-1", { status: "Review" }));
		expect(same.change).toBe("unchanged");
		expect(same.move).toBeUndefined();
	});

	it("refuses every move out of a state whose next is empty", async () => {
		const t = atlas("stuck.md");
		t.content.workflow(
			ROOT,
			"stuck.md",
			[
				"---",
				"schema_version: 1",
				'name: "Stuck"',
				"states:",
				"  - slug: open",
				'    label: "Open"',
				"    category: unstarted",
				"    next: []",
				"  - slug: closed",
				'    label: "Closed"',
				"    category: done",
				"    next: any",
				"---",
				"",
			].join("\n"),
		);
		t.put("ATL-1-one.md", issue(1, "open"));
		const refused = error(await t.edit("ATL-1", { status: "closed" }));
		expect(reasonsOf(refused)).toStrictEqual([
			{ code: "transition", message: "An issue in Open can't move on", next: [] },
		]);
	});
});

describe("the gates", () => {
	it("gives every reason at once: the transition, the claim and each open prerequisite", async () => {
		const t = atlas()
			.put(
				"ATL-1-one.md",
				issue(1, "triage", "Body.\n", [
					`blocked_by: ["${uid(2)}", "${uid(3)}", "${uid(4)}", "${uid(9)}"]`,
				]),
			)
			.put("ATL-2-two.md", issue(2, "in_progress"))
			.put("ATL-3-three.md", issue(3, "done"))
			.put("ATL-4-four.md", issue(4, "canceled"));
		const refused = error(await t.edit("ATL-1", { status: "in_progress" }));
		expect(reasonsOf(refused)).toStrictEqual([
			{
				code: "transition",
				message:
					"Triage can't move to In Progress: from Triage an issue moves to Specification, Ready or Canceled",
				next: ["specification", "ready", "canceled"],
			},
			{ code: "claim", message: "Moving to In Progress needs your live claim" },
			{
				code: "prerequisites",
				message: "ATL-2 is In Progress",
				uid: uid(2),
				id: "ATL-2",
				status: "in_progress",
				category: "started",
			},
			{
				code: "prerequisites",
				message: `${uid(9)} names no issue, so it counts as open`,
				uid: uid(9),
				id: null,
				status: null,
				category: null,
			},
		]);
		expect(refused.hint).toContain("shipfr issue claim ATL-1");
	});

	it("passes the claim gate only with the caller's live claim, and the prerequisites once they are done", async () => {
		const t = atlas()
			.put("ATL-1-one.md", issue(1, "ready", "Body.\n", [`blocked_by: ["${uid(2)}"]`]))
			.put("ATL-2-two.md", issue(2, "validation"));
		value(await t.claim("ATL-1", A));
		const open = error(await t.edit("ATL-1", { status: "in_progress", holder: A }));
		expect(reasonsOf(open).map((r) => r.code)).toStrictEqual(["prerequisites"]);
		// Someone else's claim is the fence, before the rule.
		expect(error(await t.edit("ATL-1", { status: "in_progress", holder: B })).code).toBe(
			"conflict.claim_held",
		);
		value(await t.edit("ATL-2", { status: "done" }));
		const moved = value(await t.edit("ATL-1", { status: "in_progress", holder: A }));
		expect(moved.issue.status).toBe("in_progress");
	});

	it("refuses an unclaimed move into a claim-gated state, even with nobody holding it", async () => {
		const t = atlas().put("ATL-1-one.md", issue(1, "ready"));
		value(await t.claim("ATL-1", A));
		value(await t.api.releaseClaim({ scope: { cwd: ROOT }, ref: "ATL-1", holder: A }));
		const refused = error(await t.edit("ATL-1", { status: "in_progress", holder: A }));
		expect(reasonsOf(refused)).toStrictEqual([
			{ code: "claim", message: "Moving to In Progress needs your live claim" },
		]);
	});

	it("names each unchecked item of both lists, removed ones aside and ID-less ones by text", async () => {
		const t = atlas().put("ATL-1-one.md", issue(1, "in_progress", CRITERIA));
		value(await t.claim("ATL-1", A));
		const refused = error(await t.edit("ATL-1", { status: "review", holder: A }));
		expect(reasonsOf(refused)).toStrictEqual([
			{
				code: "acceptance_criteria",
				message: "AC-2 is not checked",
				id: "AC-2",
				text: "Says when revoked.",
			},
			{
				code: "acceptance_criteria",
				message: '"Ask Dana" is not checked',
				id: null,
				text: "Ask Dana",
			},
			{
				code: "definition_of_done",
				message: "DOD-1 is not checked",
				id: "DOD-1",
				text: "Tests cover the change",
			},
		]);
	});

	it("refuses ADR 0012's ATL-44 into Review with three reasons: AC-2, AC-4 and DOD-2", async () => {
		const t = atlas("delivery.md");
		t.content.workflow(ROOT, "delivery.md", DELIVERY);
		t.put("ATL-44-share-a-trip-by-link.md", ATL_44);
		const refused = error(await t.edit("ATL-44", { status: "review" }));
		expect(refused.message).toBe(
			"ATL-44 can't move from In Progress to Review: AC-2 is not checked; AC-4 is not checked; DOD-2 is not checked. Nothing was written.",
		);
		expect(reasonsOf(refused).map((r) => [r.code, "id" in r ? r.id : null])).toStrictEqual([
			["acceptance_criteria", "AC-2"],
			["acceptance_criteria", "AC-4"],
			["definition_of_done", "DOD-2"],
		]);
	});

	it("judges the gates on the issue as the write leaves it: checking the last item and moving in one edit passes", async () => {
		const t = atlas().put(
			"ATL-1-one.md",
			issue(1, "in_progress", "## Acceptance criteria\n\n- [ ] AC-1 One.\n"),
		);
		value(await t.claim("ATL-1", A));
		const moved = value(
			await t.edit("ATL-1", {
				status: "review",
				body: "## Acceptance criteria\n\n- [x] AC-1 One.\n",
				holder: A,
			}),
		);
		expect(moved.changes.map((c) => c.field)).toStrictEqual(["status", "body"]);
		// And unchecking while moving back in is refused.
		value(await t.edit("ATL-1", { status: "in_progress", holder: A }));
		const refused = error(
			await t.edit("ATL-1", {
				status: "review",
				body: "## Acceptance criteria\n\n- [ ] AC-1 One.\n",
				holder: A,
			}),
		);
		expect(reasonsOf(refused).map((r) => r.message)).toStrictEqual(["AC-1 is not checked"]);
	});

	it("enforces nothing in the simple preset, with or without the workflow key", async () => {
		for (const workflow of [null, "simple"]) {
			const t = atlas(workflow).put(
				"ATL-1-one.md",
				issue(1, "todo", CRITERIA, [`blocked_by: ["${uid(9)}"]`]),
			);
			for (const status of ["review", "done", "canceled", "in_progress", "todo"]) {
				const moved = value(await t.edit("ATL-1", { status }));
				expect(moved.issue.status).toBe(status);
			}
		}
	});
});

describe("check only", () => {
	it("returns the same refusal without writing, and an allowed move as ok with nothing written", async () => {
		const t = atlas().put("ATL-1-one.md", issue(1, "ready"));
		const before = t.text("ATL-1-one.md");
		const real = error(await t.edit("ATL-1", { status: "review" }));
		const checked = error(await t.edit("ATL-1", { status: "review", check: true }));
		expect(checked).toStrictEqual(real);

		const allowed = value(await t.edit("ATL-1", { status: "specification", check: true }));
		expect(allowed.change).toBe("unchanged");
		expect(allowed.changes).toStrictEqual([]);
		expect(allowed.move).toStrictEqual({
			from: "ready",
			to: "specification",
			check: true,
			override: null,
		});
		expect(allowed.revision).toBe(allowed.previous_revision);
		expect(allowed.issue.status).toBe("ready");
		expect(t.text("ATL-1-one.md")).toBe(before);
		expect(t.ports.events.changes).toStrictEqual([]);
		expect(t.ports.runtime.keys.size).toBe(0);
	});

	it("still runs the fence and the revision check", async () => {
		const t = atlas().put("ATL-1-one.md", issue(1, "ready"));
		value(await t.claim("ATL-1", A));
		expect(error(await t.edit("ATL-1", { status: "canceled", check: true, holder: B })).code).toBe(
			"conflict.claim_held",
		);
		expect(
			error(
				await t.edit("ATL-1", {
					status: "canceled",
					check: true,
					holder: A,
					expected_revision: `sha256:${"0".repeat(12)}`,
				}),
			).code,
		).toBe("conflict.stale_revision");
	});

	it("needs a status, and goes with neither a key nor an override", async () => {
		const t = atlas().put("ATL-1-one.md", issue(1, "ready"));
		for (const input of [
			{ check: true, title: "New" },
			{ check: true, status: "ready", idempotency_key: "k1" },
			{ check: true, status: "ready", override: { reason: "Because" } },
			{ override: { reason: "Because" }, title: "New" },
			{ override: { reason: " padded " }, status: "review" },
		] as const) {
			expect(error(await t.edit("ATL-1", input)).code, JSON.stringify(input)).toBe("invalid_input");
		}
	});
});

describe("a person's override", () => {
	it("skips the transition and the gates, and records the reason and actor in the result and the event", async () => {
		const t = atlas().put("ATL-1-one.md", issue(1, "triage", CRITERIA));
		const before = t.text("ATL-1-one.md");
		const moved = value(
			await t.edit("ATL-1", {
				status: "review",
				override: { reason: "Reviewed in the planning meeting" },
				actor: "dana",
			}),
		);
		expect(moved.move).toMatchObject({
			from: "triage",
			to: "review",
			check: false,
			override: { reason: "Reviewed in the planning meeting", actor: "dana", review: "ATL-1-r1" },
		});
		expect([...new Set(moved.move?.override?.refused.map((r) => r.code))]).toStrictEqual([
			"transition",
			"acceptance_criteria",
			"definition_of_done",
		]);
		expect(t.text("ATL-1-one.md")).toBe(before.replace("status: triage\n", "status: review\n"));
		expect(t.ports.events.changes).toHaveLength(1);
		expect(t.ports.events.changes[0]).toMatchObject({
			kind: "issue.edited",
			fields: ["status"],
			override: { reason: "Reviewed in the planning meeting", actor: "dana" },
		});
	});

	it("never skips the fence, the revision check or the file's validity", async () => {
		const t = atlas()
			.put("ATL-1-one.md", issue(1, "triage"))
			.put("ATL-2-two.md", issue(2, "triage", "Body.\n", ["priority: nope"]));
		const override = { reason: "Because" };
		value(await t.claim("ATL-1", A));
		expect(error(await t.edit("ATL-1", { status: "done", override, holder: B })).code).toBe(
			"conflict.claim_held",
		);
		expect(
			error(
				await t.edit("ATL-1", {
					status: "done",
					override,
					holder: A,
					expected_revision: `sha256:${"0".repeat(12)}`,
				}),
			).code,
		).toBe("conflict.stale_revision");
		expect(error(await t.edit("ATL-2", { status: "done", override })).code).toBe(
			"validation.failed",
		);
	});
});

describe("issue create into a gated state", () => {
	it("runs the state's gates on the new issue: no claim, unchecked items; nothing is written", async () => {
		const t = atlas();
		const refused = error(
			await t.api.createIssue({ scope: { cwd: ROOT }, title: "New", status: "in_progress" }),
		);
		expect(refused.code).toBe("workflow.transition_refused");
		expect(refused.details).toMatchObject({ from: null, to: "in_progress", issue: null });
		expect(reasonsOf(refused)).toStrictEqual([
			{ code: "claim", message: "A new issue has no claim, and In Progress needs one" },
		]);
		expect(refused.hint).toBe(
			"Create it in Triage (--status triage), then move it along the workflow.",
		);
		const review = error(
			await t.api.createIssue({
				scope: { cwd: ROOT },
				title: "New",
				status: "review",
				acceptance_criteria: ["One", "Two"],
			}),
		);
		expect(reasonsOf(review).map((r) => r.message)).toStrictEqual([
			"AC-1 is not checked",
			"AC-2 is not checked",
		]);
		expect([...(t.content.issues.get(ROOT)?.keys() ?? [])]).toStrictEqual([]);
		// A state without gates takes it, and so does Review with no items.
		value(await t.api.createIssue({ scope: { cwd: ROOT }, title: "Ready one", status: "ready" }));
		value(await t.api.createIssue({ scope: { cwd: ROOT }, title: "Done one", status: "review" }));
	});
});

describe("the same rule for issue edit's other values", () => {
	it("returns the move with the other fields' changes in one write", async () => {
		const t = atlas().put("ATL-1-one.md", issue(1, "triage"));
		const moved: IssueEdit = value(
			await t.edit("ATL-1", { status: "ready", title: "Renamed", priority: "high" }),
		);
		expect(moved.changes.map((c) => c.field)).toStrictEqual(["title", "status", "priority"]);
		expect(moved.move?.to).toBe("ready");
	});
});
