import type {
	ClaimHolder,
	MoveReason,
	Outcome,
	ShipfrApi,
	ShipfrError,
	SubmitIssueInput,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";
import { PLANTED } from "./secret-values.ts";

// ADR 0014, SHIP-277.5: an agent submits an issue for review under its live claim. The issue moves to a review state
// by the workflow's rule; the summary and source revision go on the execution, which ends as submitted; the claim is
// released unless kept. A refusal lists every reason and writes nothing.

const ROOT = "/dev/atlas";
const START = Date.parse("2026-12-03T10:00:00.000Z");
const MINUTE = 60_000;
const SESSION = "019b3fa1-2ce8-7000-8000-000000000a01";
const decoder = new TextDecoder();

const A: ClaimHolder = {
	token: "a".repeat(43),
	actor: "dana",
	via: "mcp claude-code",
	agent: "ship-cl",
	session: SESSION,
};
const B: ClaimHolder = { token: "b".repeat(43), actor: "ship-cx", via: "cli" };

const CRITERIA = [
	"## Acceptance criteria",
	"",
	"- [x] AC-1 Opens.",
	"- [ ] AC-2 Says when revoked.",
	"",
	"## Definition of Done",
	"",
	"- [ ] DOD-1 Tests cover the change",
	"",
].join("\n");

function issue(n: number, status: string, body = `Body of ${n}.\n`): string {
	return issueText(n, { status }).replace(`\nBody of ${n}.\n`, `\n${body}`);
}

function atlas(workflow: "simple" | "software" = "simple", status = "todo", body?: string) {
	const content = new MemoryContent()
		.descriptor(
			ROOT,
			descriptorText(
				ATLAS_UID,
				"ATL",
				"Atlas",
				workflow === "simple" ? [] : [`workflow: ${workflow}`],
			),
		)
		.issue(ROOT, "ATL-42-login.md", issue(42, status, body))
		.issue(ROOT, "ATL-43-other.md", issueText(43));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	let now = START;
	let next = 0x501;
	const clock = { now: () => new Date(now) };
	const ids = { uuid: () => uid(next++) };
	const api: ShipfrApi = createShipfr({ ...ports, clock, ids });
	const scope = { cwd: ROOT };
	return {
		content,
		ports,
		api,
		scope,
		tick: (ms: number) => {
			now += ms;
		},
		start: (holder: ClaimHolder = A, ref = "ATL-42") => api.startExecution({ scope, ref, holder }),
		/** A submit by A with a summary and a revision; a key given as undefined is left out. */
		submit: (
			input: { readonly [K in keyof SubmitIssueInput]?: SubmitIssueInput[K] | undefined } = {},
		) => {
			const asked: Record<string, unknown> = {
				scope,
				ref: "ATL-42",
				holder: A,
				summary: "Shared trips open by link (AC-1, AC-2).",
				revision: "4f2a9c1",
				...input,
			};
			for (const key of Object.keys(asked)) if (asked[key] === undefined) delete asked[key];
			return api.submitIssue(asked as unknown as SubmitIssueInput);
		},
		show: async () => value(await api.showIssue({ scope, ref: "ATL-42" })),
		issueText: () => decoder.decode(content.issueBytes(ROOT, "ATL-42-login.md")),
		file: (name = "ATL-42-e1.md") => content.executionText(ROOT, name),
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

const at = (ms: number): string => `${new Date(START + ms).toISOString().slice(0, 19)}Z`;

describe("submitting for review", () => {
	it("moves the issue to review, records the summary and revision, ends the execution and releases the claim", async () => {
		const t = atlas();
		value(await t.start());
		t.tick(45 * MINUTE);
		const submitted = await t.submit({ branch: "feat/share-links" });
		expect(submitted.ok && submitted.warnings).toStrictEqual([]);
		const result = value(submitted);
		expect(result).toMatchObject({
			issue: { id: "ATL-42", status: "review" },
			move: { from: "todo", to: "review" },
			check: false,
			opened: false,
			claim: null,
			execution: { id: "ATL-42-e1", state: "submitted", ended_at: at(45 * MINUTE), entries: 1 },
			entry: {
				kind: "submitted",
				n: null,
				at: at(45 * MINUTE),
				facts: {
					At: at(45 * MINUTE),
					Branch: "feat/share-links",
					Revision: "4f2a9c1",
					To: "review",
				},
				text: "Shared trips open by link (AC-1, AC-2).",
			},
		});
		expect(result.revision).not.toBe(result.previous_revision);
		expect(t.issueText()).toContain("\nstatus: review\n");
		const file = t.file();
		expect(file).toContain(`ended_at: "${at(45 * MINUTE)}"\noutcome: submitted\n---\n`);
		expect(file.split("---\n").at(-1)).toBe(
			[
				"",
				"## Submitted",
				"",
				`- At: ${at(45 * MINUTE)}`,
				"- Branch: feat/share-links",
				"- Revision: 4f2a9c1",
				"- To: review",
				"",
				"Shared trips open by link (AC-1, AC-2).",
				"",
			].join("\n"),
		);
		const shown = await t.show();
		expect(shown.claim).toBeNull();
		expect(shown.execution).toBeNull();
		const kinds = t.ports.events.changes.map((change) => change.kind);
		expect(kinds.slice(-4)).toStrictEqual([
			"issue.edited",
			"issue.claim_renewed",
			"execution.ended",
			"issue.claim_released",
		]);
		expect(t.ports.events.changes.find((c) => c.kind === "issue.edited")).toMatchObject({
			fields: ["status"],
			actor: "dana",
			agent: "ship-cl",
			session: SESSION,
		});
		const after = value(await t.api.showExecution({ scope: t.scope, ref: "ATL-42-e1" }));
		expect(after.execution.state).toBe("submitted");
	});

	it("keeps the claim with keep_claim, and later work under it opens a new execution", async () => {
		const t = atlas();
		value(await t.start());
		const result = value(await t.submit({ keep_claim: true }));
		expect(result.claim).toMatchObject({ actor: "dana", agent: "ship-cl" });
		expect(result.execution?.state).toBe("submitted");
		const shown = await t.show();
		expect(shown.claim).toMatchObject({ actor: "dana" });
		expect(shown.execution).toBeNull();
		const posted = value(
			await t.api.postProgress({
				scope: t.scope,
				ref: "ATL-42",
				holder: A,
				summary: "Fixing review notes.",
			}),
		);
		expect(posted).toMatchObject({ opened: true, execution: { id: "ATL-42-e2" } });
	});

	it("opens an execution first when the claim has none live", async () => {
		const t = atlas();
		value(await t.api.claimIssue({ scope: t.scope, ref: "ATL-42", holder: A }));
		const result = value(await t.submit());
		expect(result).toMatchObject({
			opened: true,
			execution: { id: "ATL-42-e1", state: "submitted", entries: 1 },
			issue: { status: "review" },
		});
		expect(t.file()).toContain("## Submitted");
	});

	it("warns without a revision, and takes the summary as body", async () => {
		const t = atlas();
		value(await t.start());
		const submitted = await t.submit({
			summary: undefined,
			revision: undefined,
			body: "Done:\n\n- the route\n- the tests\n",
		});
		expect(submitted.ok && submitted.warnings.map((w) => w.code)).toStrictEqual([
			"execution.no_revision",
		]);
		expect(value(submitted).entry?.text).toBe("Done:\n\n- the route\n- the tests");
		expect(t.file()).not.toContain("- Revision:");
	});

	it("submits to a review state named with to, by label", async () => {
		const t = atlas("software", "in_progress", `Body.\n\n${CRITERIA.replaceAll("- [ ]", "- [x]")}`);
		value(await t.start());
		const notReview = error(await t.submit({ to: "done" }));
		expect(notReview).toMatchObject({
			code: "invalid_input",
			details: { field: "to", review: ["review", "validation"] },
		});
		const result = value(await t.submit({ to: "Review" }));
		expect(result.move).toStrictEqual({ from: "in_progress", to: "review" });
	});
});

describe("a submit the workflow refuses", () => {
	it("lists every unchecked criterion and Definition of Done item, and writes nothing", async () => {
		const t = atlas("software", "in_progress", `Body.\n\n${CRITERIA}`);
		value(await t.start());
		const before = t.issueText();
		const execution = t.file();
		const refused = error(await t.submit());
		expect(refused.code).toBe("workflow.transition_refused");
		expect(refused.message).toContain("ATL-42 can't be submitted from In Progress to Review");
		expect(refused.hint).toContain("submit again");
		const reasons = (refused.details as { reasons: MoveReason[] }).reasons;
		expect(reasons.map((r) => [r.code, "id" in r ? r.id : null])).toStrictEqual([
			["acceptance_criteria", "AC-2"],
			["definition_of_done", "DOD-1"],
		]);
		expect(t.issueText()).toBe(before);
		expect(t.file()).toBe(execution);
		expect((await t.show()).claim).toMatchObject({ actor: "dana" });
		const checked = error(await t.submit({ check: true }));
		expect(checked.details).toStrictEqual(refused.details);
	});

	it("is the reason review_state when no review state can be reached", async () => {
		const t = atlas("software", "ready");
		value(await t.start());
		const before = t.issueText();
		const refused = error(await t.submit());
		expect(refused.code).toBe("workflow.transition_refused");
		expect((refused.details as { reasons: MoveReason[] }).reasons).toStrictEqual([
			{
				code: "review_state",
				message:
					"Ready can't move to a review state (Review, Validation): from Ready an issue moves to In Progress, Specification, Canceled",
				review: ["review", "validation"],
				next: ["in_progress", "specification", "canceled"],
			},
		]);
		expect(t.issueText()).toBe(before);
		expect(t.file()).not.toContain("## Submitted");
	});

	it("needs the caller's live claim, in every workflow", async () => {
		const t = atlas();
		const none = error(await t.submit());
		expect(none).toMatchObject({ code: "conflict.claim_lost", details: { reason: "never" } });
		value(await t.start(B));
		const held = error(await t.submit());
		expect(held).toMatchObject({ code: "conflict.claim_held", details: { actor: "ship-cx" } });
		expect(t.issueText()).toContain("\nstatus: todo\n");
		expect(t.file()).not.toContain("## Submitted");
	});

	it("refuses a stale revision and bad text before writing", async () => {
		const t = atlas();
		value(await t.start());
		const stale = error(await t.submit({ expected_revision: `sha256:${"0".repeat(64)}` }));
		expect(stale.code).toBe("conflict.stale_revision");
		expect(error(await t.submit({ summary: "" }))).toMatchObject({
			code: "invalid_input",
			details: { field: "summary" },
		});
		expect(error(await t.submit({ summary: "Done.\n\n### Notes\n\nMore." }))).toMatchObject({
			code: "invalid_input",
			details: { field: "summary", line: 3 },
		});
		expect(error(await t.submit({ revision: "a\nb" }))).toMatchObject({
			code: "invalid_input",
			details: { field: "revision" },
		});
		expect(error(await t.submit({ check: true, idempotency_key: "k" }))).toMatchObject({
			code: "invalid_input",
			details: { field: "idempotency_key" },
		});
		expect(t.issueText()).toContain("\nstatus: todo\n");
	});
});

describe("a submit whose summary holds a secret (ADR 0033)", () => {
	it("is refused before the issue moves or anything is written; allow_secret submits it", async () => {
		const t = atlas();
		value(await t.start());
		const issueBefore = t.issueText();
		const executionBefore = t.file();
		const changes = t.ports.events.changes.length;
		const summary = `Deployed with ${PLANTED.github_token}.`;
		const refused = error(await t.submit({ summary }));
		expect(refused).toMatchObject({
			code: "content.secret",
			details: { field: "summary", pattern: "github_token" },
		});
		expect(refused.message).toContain("nothing was written");
		expect(JSON.stringify(refused)).not.toContain(PLANTED.github_token);
		expect(t.issueText()).toBe(issueBefore);
		expect(t.file()).toBe(executionBefore);
		expect(t.ports.events.changes).toHaveLength(changes);

		const submitted = await t.submit({ summary, allow_secret: true });
		expect(submitted.ok && submitted.warnings.map((each) => each.code)).toContain(
			"content.secret_allowed",
		);
		expect(t.issueText()).not.toBe(issueBefore);
	});

	it("names body when the summary came as body, and is listed as a reason by a check, which writes nothing", async () => {
		const t = atlas();
		value(await t.start());
		const issueBefore = t.issueText();
		const body = `Deployed with ${PLANTED.github_token}.`;
		expect(error(await t.submit({ summary: undefined, body }))).toMatchObject({
			code: "content.secret",
			message: expect.stringMatching(/^ATL-42's submit body would hold a secret/),
			details: { path: ".shipfr/executions/ATL-42-e1.md", field: "body", pattern: "github_token" },
		});
		const checked = error(await t.submit({ summary: body, check: true }));
		expect(checked.code).toBe("workflow.transition_refused");
		expect(checked.details?.reasons).toMatchObject([
			{ code: "secret", field: "summary", pattern: "github_token", line: 1 },
		]);
		expect(JSON.stringify(checked)).not.toContain(PLANTED.github_token);
		expect(t.issueText()).toBe(issueBefore);
	});

	it("lets a summary repeat a secret its execution file already holds: it is not new there", async () => {
		const t = atlas();
		value(await t.start());
		value(
			await t.api.postProgress({
				scope: t.scope,
				ref: "ATL-42",
				holder: A,
				summary: `Rotated ${PLANTED.github_token}.`,
				allow_secret: true,
			}),
		);
		const submitted = value(await t.submit({ summary: `Done; ${PLANTED.github_token} rotated.` }));
		expect(submitted.issue.status).toBe("review");
	});
});

describe("checking and sending again", () => {
	it("checks without writing", async () => {
		const t = atlas();
		value(await t.start());
		const before = t.issueText();
		const checked = value(await t.submit({ check: true }));
		expect(checked).toMatchObject({
			check: true,
			move: { from: "todo", to: "review" },
			issue: { status: "todo" },
			execution: null,
			entry: null,
			claim: { actor: "dana" },
		});
		expect(checked.revision).toBe(checked.previous_revision);
		expect(t.issueText()).toBe(before);
		expect(t.file()).not.toContain("## Submitted");
	});

	it("replays a keyed submit's answer", async () => {
		const t = atlas();
		value(await t.start());
		const first = value(await t.submit({ idempotency_key: "submit-1" }));
		const again = await t.submit({ idempotency_key: "submit-1" });
		expect(again.ok && again.warnings.map((w) => w.code)).toContain("idempotency.replayed");
		expect(value(again)).toStrictEqual(first);
		expect(t.file().match(/## Submitted/g)).toHaveLength(1);
	});

	it("finishes the rest when sent again after a crash that left the issue in review", async () => {
		const t = atlas();
		value(await t.start());
		const runtime = t.ports.runtime;
		const updateClaim = runtime.updateClaim.bind(runtime);
		let fail = true;
		// The process dies after the status is written, before the execution is touched.
		runtime.updateClaim = ((...args: Parameters<typeof updateClaim>) => {
			if (fail) {
				fail = false;
				return Promise.reject(new Error("killed"));
			}
			return updateClaim(...args);
		}) as typeof runtime.updateClaim;
		expect((await t.submit()).ok).toBe(false);
		expect(t.issueText()).toContain("\nstatus: review\n");
		expect(t.file()).not.toContain("## Submitted");

		const again = value(await t.submit());
		expect(again).toMatchObject({
			move: null,
			issue: { status: "review" },
			execution: { state: "submitted" },
			claim: null,
		});
		expect(t.file().match(/## Submitted/g)).toHaveLength(1);
	});

	it("doesn't append twice when the crash came after the entry was in place", async () => {
		const t = atlas();
		value(await t.start());
		const runtime = t.ports.runtime;
		const updateClaim = runtime.updateClaim.bind(runtime);
		let calls = 0;
		// The renewal goes through; the process dies before the runtime transaction that ends the execution.
		runtime.updateClaim = ((...args: Parameters<typeof updateClaim>) => {
			calls += 1;
			if (calls === 2) return Promise.reject(new Error("killed"));
			return updateClaim(...args);
		}) as typeof runtime.updateClaim;
		expect((await t.submit()).ok).toBe(false);
		expect(t.file().match(/## Submitted/g)).toHaveLength(1);
		expect((await t.show()).claim).toMatchObject({ actor: "dana" });

		const again = value(await t.submit({ summary: "Sent again." }));
		expect(again).toMatchObject({
			move: null,
			execution: { state: "submitted" },
			entry: { kind: "submitted", text: "Shared trips open by link (AC-1, AC-2)." },
			claim: null,
		});
		expect(t.file().match(/## Submitted/g)).toHaveLength(1);
		expect((await t.show()).claim).toBeNull();
	});

	it("settles a status write the process left open: the key is freed, and the claims from before end", async () => {
		const t = atlas();
		value(await t.start());
		const KEY = "submit-crash";
		// The status lands, and the process stops before its journal entry ends: nothing more reaches the store.
		const runtime = t.ports.runtime;
		const completeKey = runtime.completeKey.bind(runtime);
		const stoppedHere = new PortFailure({ code: "store.locked", message: "stopped here" });
		runtime.endFailure = stoppedHere;
		runtime.completeKey = () => Promise.reject(stoppedHere);
		expect((await t.submit({ idempotency_key: KEY })).ok).toBe(false);
		runtime.endFailure = undefined;
		runtime.completeKey = completeKey;
		expect([...t.ports.runtime.writes.values()]).toMatchObject([{ operation: "issue.submit" }]);
		expect(t.issueText()).toContain("\nstatus: review\n");

		// Recovery moves the claim epoch on (ADR 0009), so the resend needs a new claim; its key is free again.
		const reset = error(await t.submit({ idempotency_key: KEY }));
		expect(reset).toMatchObject({ code: "conflict.claim_lost", details: { reason: "reset" } });
		expect([...t.ports.runtime.writes.values()]).toStrictEqual([]);
		expect(t.content.settled).toMatchObject([{ file: "ATL-42-login.md", direction: "forward" }]);
		expect(t.ports.runtime.keys.get(KEY)).toBeUndefined();

		value(await t.start());
		const again = value(await t.submit({ idempotency_key: KEY }));
		expect(again).toMatchObject({
			move: null,
			opened: false,
			execution: { id: "ATL-42-e2", state: "submitted" },
		});
		expect(t.file()).toContain("- Reason: reset");
	});
});
