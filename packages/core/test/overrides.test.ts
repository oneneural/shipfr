import type {
	ClaimHolder,
	EditIssueInput,
	IssueShow,
	Outcome,
	ShipfrError,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import { overrideNeedsPerson } from "../src/override-review.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	NEW_UID,
	uid,
} from "./memory-ports.ts";
import { PLANTED } from "./secret-values.ts";

// SHIP-329.5, ADR 0026 (Overrides): an override of a refused move writes an `override` review with the move, in the
// same journaled write; both land or neither does.

const ROOT = "/dev/atlas";
const decoder = new TextDecoder();
const A: ClaimHolder = {
	token: "a".repeat(43),
	actor: "agent-a",
	via: "mcp claude-code",
	agent: "ship-cl",
	session: "019b3fa1-2ce8-7000-8000-0000000000ee",
};

const CRITERIA = [
	"## Acceptance criteria",
	"",
	"- [x] AC-1 Opens.",
	"- [ ] AC-2 Says when revoked.",
	"",
].join("\n");

function issue(n: number, status: string, body = `Body of ${n}.\n`): string {
	return issueText(n, { status }).replace(`\nBody of ${n}.\n`, `\n${body}`);
}

function atlas() {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", ["workflow: software"]),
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
		put: (name: string, text: string) => {
			content.issue(ROOT, name, text);
			return t;
		},
		text: (name: string): string => decoder.decode(content.issueBytes(ROOT, name)),
		reviews: (): string[] => [...(content.reviews.get(ROOT)?.keys() ?? [])].sort(),
		edit: (ref: string, input: Omit<EditIssueInput, "scope" | "ref">) =>
			api.editIssue({ scope, ref, ...input }),
		show: async (ref: string): Promise<IssueShow> => value(await api.showIssue({ scope, ref })),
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

const OVERRIDE = { reason: "Checked AC-2 by hand on staging." };

describe("an override's review (SHIP-329.5)", () => {
	it("checks the review file for a secret too: refused, nothing written; allow_secret writes both (ADR 0033)", async () => {
		const t = atlas().put("ATL-1-one.md", issue(1, "in_progress", CRITERIA));
		const before = t.text("ATL-1-one.md");
		const reason = `Checked with ${PLANTED.github_token} on staging.`;
		const refused = error(
			await t.edit("ATL-1", { status: "review", override: { reason }, actor: "dana" }),
		);
		expect(refused).toMatchObject({
			code: "content.secret",
			details: { path: ".shipfr/reviews/ATL-1-r1.md", field: "reason", pattern: "github_token" },
		});
		expect(JSON.stringify(refused)).not.toContain(PLANTED.github_token);
		expect(t.text("ATL-1-one.md")).toBe(before);
		expect(t.reviews()).toStrictEqual([]);

		const moved = await t.edit("ATL-1", {
			status: "review",
			override: { reason },
			actor: "dana",
			allow_secret: true,
		});
		expect(moved.ok && moved.warnings.map((each) => each.code)).toContain("content.secret_allowed");
		expect(t.reviews()).toStrictEqual(["ATL-1-r1.md"]);
		// Read back, the review warns of it where it is, never what it is.
		const listed = value(await t.api.listReviews({ scope: { cwd: ROOT }, ref: "ATL-1" }));
		const warnings = listed.reviews
			.flatMap((review) => review.diagnostics)
			.filter((each) => each.code === "content.secret_suspected");
		expect(warnings.map((each) => each.details)).toMatchObject([
			{ path: ".shipfr/reviews/ATL-1-r1.md", field: "reason", pattern: "github_token" },
		]);
		expect(JSON.stringify(warnings)).not.toContain(PLANTED.github_token);
	});

	it("writes an override review with the move: who, when, why, from and to, and what it skipped", async () => {
		const t = atlas().put("ATL-1-one.md", issue(1, "in_progress", CRITERIA));
		const moved = value(
			await t.edit("ATL-1", { status: "review", override: OVERRIDE, actor: "dana" }),
		);
		expect(moved.move?.override).toStrictEqual({
			reason: "Checked AC-2 by hand on staging.",
			actor: "dana",
			refused: [{ code: "acceptance_criteria", message: "AC-2 is not checked" }],
			review: "ATL-1-r1",
		});
		expect(t.text("ATL-1-one.md")).toContain("\nstatus: review\n");
		expect(t.reviews()).toStrictEqual(["ATL-1-r1.md"]);
		const text = t.content.reviewText(ROOT, "ATL-1-r1.md");
		expect(text).toBe(
			[
				"---",
				"schema_version: 1",
				`uid: "${NEW_UID}"`,
				'id: "ATL-1-r1"',
				`project_uid: "${ATLAS_UID}"`,
				`issue_uid: "${uid(1)}"`,
				"decision: override",
				"plan_revision: null",
				"move:",
				"  from: in_progress",
				"  to: review",
				"refused:",
				"  - code: acceptance_criteria",
				"    message: AC-2 is not checked",
				'reason: "Checked AC-2 by hand on staging."',
				'actor: "dana"',
				"via: cli",
				`created_at: "${text.match(/created_at: "(.+)"/)?.[1]}"`,
				`seal: "${text.match(/seal: "(.+)"/)?.[1]}"`,
				"---",
				"",
			].join("\n"),
		);
		expect(text).toMatch(/\nseal: "hmac-sha256:[0-9a-f]{64}"\n/);
		// One change: the move, carrying the override and its review with the review file's own revision.
		expect(t.ports.events.changes).toHaveLength(1);
		expect(t.ports.events.changes[0]).toMatchObject({
			kind: "issue.edited",
			fields: ["status"],
			actor: "dana",
			override: { reason: "Checked AC-2 by hand on staging.", review: "ATL-1-r1" },
			review: {
				uid: NEW_UID,
				id: "ATL-1-r1",
				file: ".shipfr/reviews/ATL-1-r1.md",
				decision: "override",
				revision: expect.stringMatching(/^sha256:/),
			},
		});
		// Shown on the issue, verified, with what it skipped.
		const shown = await t.show("ATL-1");
		expect(shown.reviews?.reviews).toMatchObject([
			{
				id: "ATL-1-r1",
				decision: "override",
				standing: "verified",
				move: { from: "in_progress", to: "review" },
				refused: [{ code: "acceptance_criteria", message: "AC-2 is not checked" }],
				reason: "Checked AC-2 by hand on staging.",
				actor: "dana",
				via: "cli",
			},
		]);
	});

	it("reads an override whose refused is an empty list as missing it: invalid, never counted", async () => {
		const t = atlas().put("ATL-1-one.md", issue(1, "in_progress", CRITERIA));
		value(await t.edit("ATL-1", { status: "review", override: OVERRIDE, actor: "dana" }));
		const written = t.content.reviewText(ROOT, "ATL-1-r1.md");
		const emptied = written.replace(
			"refused:\n  - code: acceptance_criteria\n    message: AC-2 is not checked\n",
			"refused: []\n",
		);
		expect(emptied).not.toBe(written);
		t.content.review(ROOT, "ATL-1-r1.md", emptied);
		const listed = value(await t.api.listReviews({ scope: { cwd: ROOT }, ref: "ATL-1" }));
		expect(listed.reviews.map((review) => [review.id, review.standing])).toStrictEqual([
			["ATL-1-r1", "invalid"],
		]);
		expect(listed.reviews[0]?.diagnostics).toMatchObject([
			{ code: "validation.missing_key", severity: "error", key: "refused" },
		]);
	});

	it("names the plan's revision, the claim holder's agent and session, and the terminal mark", async () => {
		const plan = "## Plan\n\n1. Send the code.\n";
		const t = atlas().put("ATL-1-one.md", issue(1, "in_progress", `${plan}\n${CRITERIA}`));
		value(await t.api.claimIssue({ scope: { cwd: ROOT }, ref: "ATL-1", holder: A }));
		const shownBefore = await t.show("ATL-1");
		value(
			await t.edit("ATL-1", {
				status: "review",
				override: { ...OVERRIDE, via: "terminal" },
				holder: A,
			}),
		);
		const text = t.content.reviewText(ROOT, "ATL-1-r1.md");
		expect(text).toContain(`\nplan_revision: "${shownBefore.issue.plan?.revision}"\n`);
		expect(text).toContain(
			'\nactor: "agent-a"\nagent: "ship-cl"\nvia: terminal\nsession: "019b3fa1-2ce8-7000-8000-0000000000ee"\n',
		);
	});

	it("writes no review for an override of a move the workflow allows: nothing was skipped", async () => {
		const t = atlas().put("ATL-1-one.md", issue(1, "triage"));
		const moved = value(
			await t.edit("ATL-1", { status: "ready", override: OVERRIDE, actor: "dana" }),
		);
		expect(moved.move?.override).toStrictEqual({
			reason: "Checked AC-2 by hand on staging.",
			actor: "dana",
			refused: [],
			review: null,
		});
		expect(t.reviews()).toStrictEqual([]);
		expect(t.ports.events.changes[0]).not.toHaveProperty("review");
	});

	it("numbers past every review the issue has, and again when the name is taken meanwhile", async () => {
		const t = atlas().put("ATL-1-one.md", issue(1, "in_progress", CRITERIA));
		t.content.review(ROOT, "ATL-1-r1.md", "not a review\n");
		let once = true;
		t.content.beforeIssueWrite = (root) => {
			if (!once) return;
			once = false;
			t.content.review(root, "ATL-1-r2.md", "written meanwhile\n");
		};
		const moved = value(
			await t.edit("ATL-1", { status: "review", override: OVERRIDE, actor: "dana" }),
		);
		expect(moved.move?.override?.review).toBe("ATL-1-r3");
		expect(t.reviews()).toStrictEqual(["ATL-1-r1.md", "ATL-1-r2.md", "ATL-1-r3.md"]);
		expect(t.content.reviewText(ROOT, "ATL-1-r2.md")).toBe("written meanwhile\n");
	});

	it("needs an actor or a holder to name, and an issue with a uid and an id; nothing is written", async () => {
		const t = atlas().put("ATL-1-one.md", issue(1, "in_progress", CRITERIA));
		const before = t.text("ATL-1-one.md");
		expect(
			error(await t.edit("ATL-1", { status: "review", override: OVERRIDE })).details,
		).toMatchObject({
			field: "actor",
		});
		expect(
			error(
				await t.edit("ATL-1", {
					status: "review",
					override: { ...OVERRIDE, via: "web" as never },
					actor: "dana",
				}),
			).details,
		).toMatchObject({ field: "override.via" });
		expect(t.text("ATL-1-one.md")).toBe(before);
		expect(t.reviews()).toStrictEqual([]);
	});

	it("answers a dry run with the review the write would name, and writes nothing", async () => {
		const t = atlas().put("ATL-1-one.md", issue(1, "in_progress", CRITERIA));
		const dry = value(
			await t.edit("ATL-1", { status: "review", override: OVERRIDE, actor: "dana", dry_run: true }),
		);
		expect(dry.move?.override?.review).toBe("ATL-1-r1");
		expect(t.reviews()).toStrictEqual([]);
		expect(t.text("ATL-1-one.md")).toContain("\nstatus: in_progress\n");
	});
});

describe("a missing plan approval needs a person (ADR 0026, call E)", () => {
	it("is a refusal that includes plan_approval; every other reason is overridden as before", () => {
		expect(overrideNeedsPerson([{ code: "transition" }, { code: "plan_approval" as never }])).toBe(
			true,
		);
		expect(
			overrideNeedsPerson([
				{ code: "transition" },
				{ code: "claim" },
				{ code: "prerequisites" },
				{ code: "acceptance_criteria" },
				{ code: "definition_of_done" },
			]),
		).toBe(false);
	});
});

describe("a killed override write leaves both or neither (SHIP-329.5)", () => {
	const killedAt = (t: ReturnType<typeof atlas>, where: "before the issue" | "after the issue") => {
		const stopped = new PortFailure({ code: "store.locked", message: "stopped here" });
		if (where === "before the issue") {
			// The review is in place and the process dies before the issue file is replaced.
			t.content.duringOverrideWrite = () => {
				t.ports.runtime.endFailure = stopped;
				throw stopped;
			};
		} else {
			// Both are written and the process dies before its journal entry ends.
			t.ports.runtime.endFailure = stopped;
		}
	};

	it("rolls back: the issue never moved, so the review ShipFR placed is taken back", async () => {
		const t = atlas()
			.put("ATL-1-one.md", issue(1, "in_progress", CRITERIA))
			.put("ATL-2-two.md", issue(2, "triage"));
		const before = t.text("ATL-1-one.md");
		killedAt(t, "before the issue");
		expect(
			(await t.edit("ATL-1", { status: "review", override: OVERRIDE, actor: "dana" })).ok,
		).toBe(false);
		expect(t.reviews()).toStrictEqual(["ATL-1-r1.md"]);
		t.ports.runtime.endFailure = undefined;
		t.content.duringOverrideWrite = undefined;
		// The next write to the project settles it.
		value(await t.edit("ATL-2", { title: "Another", actor: "dana" }));
		expect(t.text("ATL-1-one.md")).toBe(before);
		expect(t.reviews()).toStrictEqual([]);
		expect(t.content.undoneReviews).toMatchObject([{ file: "ATL-1-r1.md" }]);
		expect([...t.content.temps.keys()]).toStrictEqual([]);
		// The same override runs again and lands whole.
		value(await t.edit("ATL-1", { status: "review", override: OVERRIDE, actor: "dana" }));
		expect(t.reviews()).toStrictEqual(["ATL-1-r1.md"]);
		expect(t.text("ATL-1-one.md")).toContain("\nstatus: review\n");
	});

	it("rolls forward: the issue moved, so its review stays", async () => {
		const t = atlas()
			.put("ATL-1-one.md", issue(1, "in_progress", CRITERIA))
			.put("ATL-2-two.md", issue(2, "triage"));
		killedAt(t, "after the issue");
		expect(
			(await t.edit("ATL-1", { status: "review", override: OVERRIDE, actor: "dana" })).ok,
		).toBe(false);
		t.ports.runtime.endFailure = undefined;
		value(await t.edit("ATL-2", { title: "Another", actor: "dana" }));
		expect(t.text("ATL-1-one.md")).toContain("\nstatus: review\n");
		expect(t.reviews()).toStrictEqual(["ATL-1-r1.md"]);
		expect(t.content.undoneReviews).toStrictEqual([]);
		expect(t.content.settled).toContainEqual(
			expect.objectContaining({ file: "ATL-1-r1.md", direction: "forward" }),
		);
		const shown = await t.show("ATL-1");
		expect(shown.reviews?.reviews).toMatchObject([{ id: "ATL-1-r1", standing: "verified" }]);
	});

	it("leaves a review it can't prove is its own when the issue never moved", async () => {
		const t = atlas()
			.put("ATL-1-one.md", issue(1, "in_progress", CRITERIA))
			.put("ATL-2-two.md", issue(2, "triage"));
		killedAt(t, "before the issue");
		expect(
			(await t.edit("ATL-1", { status: "review", override: OVERRIDE, actor: "dana" })).ok,
		).toBe(false);
		t.ports.runtime.endFailure = undefined;
		t.content.duringOverrideWrite = undefined;
		// A person replaced the file meanwhile, and the temporary copy is gone: it isn't ShipFR's to remove.
		t.content.review(ROOT, "ATL-1-r1.md", "a person's file\n");
		value(await t.edit("ATL-2", { title: "Another", actor: "dana" }));
		expect(t.content.reviewText(ROOT, "ATL-1-r1.md")).toBe("a person's file\n");
	});
});
