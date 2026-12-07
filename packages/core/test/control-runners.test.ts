import type { ClaimHolder, Outcome, ShipfrError } from "@shipfr/contracts";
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

// SHIP-335.5, ADR 0030: blocked controls and their reasons, a runner's check-in with its four groups, and the
// `execution.control_pending` warning an agent hears on its next call.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const A: ClaimHolder = { token: "a".repeat(43), actor: "dana", agent: "claude-1", via: "mcp" };
const B: ClaimHolder = { token: "b".repeat(43), actor: "dana", agent: "claude-2", via: "mcp" };
/** The same agent profile as A, in a new session after a reconnect. */
const A2: ClaimHolder = { token: "c".repeat(43), actor: "dana", agent: "claude-1", via: "mcp" };
const HERDR = { name: "herdr", controls: ["cancel", "retry"] } as const;
const ASKER = { actor: "lee", via: "web" };
const RUNNER = { actor: "claude-1", via: "mcp claude-code" };
const MINUTE = 60_000;

function atlas() {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.issue(ROOT, "ATL-42-login.md", issueText(42))
		.issue(ROOT, "ATL-43-other.md", issueText(43));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	ports.locks.queue = true;
	let now = Date.parse("2026-12-07T10:40:00.000Z");
	let next = 0x901;
	// A fresh API over the same files and runtime store: what a service restart leaves.
	const fresh = () =>
		createShipfr({
			...ports,
			clock: { now: () => new Date(now) },
			ids: { uuid: () => uid(next++) },
		});
	const t = {
		ports,
		content,
		api: fresh(),
		restart: () => {
			t.api = fresh();
		},
		tick: (ms: number) => {
			now += ms;
		},
		checkIn: async (instance?: string) =>
			value(
				await t.api.listControls({
					scope,
					runner: "herdr",
					...(instance === undefined ? {} : { instance }),
				}),
			).runner,
	};
	return t;
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected a failure, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

function codes<T>(outcome: Outcome<T>): string[] {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.warnings.map((one) => one.code);
}

describe("blocked controls (SHIP-335.5)", () => {
	it("shows a retry on an issue someone else claimed as claim_held, then live_attempt once they start", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		const retry = value(await t.api.retryExecution({ scope, ref: "ATL-42-e1", author: ASKER }));
		expect(retry.control).toMatchObject({ state: "pending", blocked_reason: null });
		value(await t.api.claimIssue({ scope, ref: "ATL-42", holder: B }));
		const held = value(await t.api.showControl({ scope, id: "ATL-42-e1-c1" })).control;
		expect(held).toMatchObject({ state: "blocked", blocked_reason: "claim_held" });
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: B }));
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: B }));
		const running = value(await t.api.showControl({ scope, id: "ATL-42-e1-c1" })).control;
		expect(running).toMatchObject({ state: "blocked", blocked_reason: "live_attempt" });
		// `--state blocked` finds it, and it still holds the attempt's one open control.
		const listed = value(await t.api.listControls({ scope, state: ["blocked"] }));
		expect(listed.controls.map((one) => one.id)).toStrictEqual(["ATL-42-e1-c1"]);
		expect(error(await t.api.retryExecution({ scope, ref: "ATL-42-e1", author: ASKER })).code).toBe(
			"conflict.control_pending",
		);
	});

	it("doesn't block a retry on the attempt's own claim: its runner ends it and starts the next", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		const retry = value(await t.api.retryExecution({ scope, ref: "ATL-42", author: ASKER }));
		expect(retry.control).toMatchObject({ state: "pending", blocked_reason: null });
	});

	it("shows a retry on a closed or blocked issue as blocked, closed first", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		value(await t.api.retryExecution({ scope, ref: "ATL-42-e1", author: ASKER }));
		t.content.issue(ROOT, "ATL-42-login.md", issueText(42, { blocked: "true" }));
		expect(value(await t.api.showControl({ scope, id: "ATL-42-e1-c1" })).control).toMatchObject({
			state: "blocked",
			blocked_reason: "issue_blocked",
		});
		t.content.issue(ROOT, "ATL-42-login.md", issueText(42, { blocked: "true", status: "done" }));
		expect(value(await t.api.showControl({ scope, id: "ATL-42-e1-c1" })).control).toMatchObject({
			state: "blocked",
			blocked_reason: "issue_closed",
		});
	});

	it("shows an accepted control past the lease as stalled", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		value(await t.api.retryExecution({ scope, ref: "ATL-42-e1", author: ASKER }));
		value(
			await t.api.ackControl({ scope, id: "ATL-42-e1-c1", outcome: "accepted", author: RUNNER }),
		);
		t.tick(59 * MINUTE);
		expect(value(await t.api.showControl({ scope, id: "ATL-42-e1-c1" })).control.state).toBe(
			"accepted",
		);
		t.tick(2 * MINUTE);
		expect(value(await t.api.showControl({ scope, id: "ATL-42-e1-c1" })).control).toMatchObject({
			state: "blocked",
			blocked_reason: "stalled",
		});
	});

	it("shows a pending control as runner_unseen past the lease, until its runner checks in", async () => {
		const t = atlas();
		value(
			await t.api.startExecution({
				scope,
				ref: "ATL-42",
				holder: A,
				runner: { ...HERDR, instance: "pane-2" },
			}),
		);
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		t.tick(MINUTE);
		value(await t.api.retryExecution({ scope, ref: "ATL-42-e1", author: ASKER }));
		t.tick(61 * MINUTE);
		expect(value(await t.api.showControl({ scope, id: "ATL-42-e1-c1" })).control).toMatchObject({
			state: "blocked",
			blocked_reason: "runner_unseen",
		});
		// Another instance of the runner doesn't count; this one does.
		await t.checkIn("pane-9");
		expect(value(await t.api.showControl({ scope, id: "ATL-42-e1-c1" })).control.state).toBe(
			"blocked",
		);
		const runner = await t.checkIn("pane-2");
		expect(runner?.to_answer.map((one) => one.id)).toStrictEqual(["ATL-42-e1-c1"]);
		expect(value(await t.api.showControl({ scope, id: "ATL-42-e1-c1" })).control).toMatchObject({
			state: "pending",
			blocked_reason: null,
		});
	});

	it("refuses an instance without a runner", async () => {
		const t = atlas();
		expect(error(await t.api.listControls({ scope, instance: "pane-2" }))).toMatchObject({
			code: "invalid_input",
		});
	});
});

describe("a runner's check-in (SHIP-335.5)", () => {
	it("gives each accepted retry in to_start once, across a restart, until a start takes its key", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await t.api.startExecution({ scope, ref: "ATL-43", holder: B, runner: HERDR }));
		value(await t.api.retryExecution({ scope, ref: "ATL-42-e1", author: ASKER }));
		value(await t.api.cancelExecution({ scope, ref: "ATL-43-e1", author: ASKER }));
		const first = await t.checkIn();
		expect(first).toMatchObject({
			name: "herdr",
			instance: null,
			checked_in_at: "2026-12-07T10:40:00.000Z",
			previous_check_in: null,
			to_start: [],
			to_stop: [],
			blocked: [],
		});
		expect(first?.to_answer.map((one) => one.id).sort()).toStrictEqual([
			"ATL-42-e1-c1",
			"ATL-43-e1-c1",
		]);
		value(
			await t.api.ackControl({ scope, id: "ATL-42-e1-c1", outcome: "accepted", author: RUNNER }),
		);
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A, control: "ATL-42-e1-c1" }));
		t.restart();
		t.tick(MINUTE);
		const second = await t.checkIn();
		expect(second?.previous_check_in).toBe("2026-12-07T10:40:00.000Z");
		expect(second?.to_answer.map((one) => one.id)).toStrictEqual(["ATL-43-e1-c1"]);
		expect(second?.to_start).toMatchObject([
			{ control: { id: "ATL-42-e1-c1", state: "accepted" }, dispatch_key: "ATL-42-e1-c1" },
		]);
		// A second look, after another restart, still gives it once: the list holds no state of its own.
		t.restart();
		expect((await t.checkIn())?.to_start.map((one) => one.dispatch_key)).toStrictEqual([
			"ATL-42-e1-c1",
		]);
		value(
			await t.api.startExecution({
				scope,
				ref: "ATL-42",
				holder: A,
				runner: HERDR,
				dispatch_key: "ATL-42-e1-c1",
				retry_of: "ATL-42-e1",
			}),
		);
		t.restart();
		expect((await t.checkIn())?.to_start).toStrictEqual([]);
	});

	it("lists an attempt revoked since its previous check-in in to_stop once, across a restart", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		expect((await t.checkIn())?.to_stop).toStrictEqual([]);
		t.tick(MINUTE);
		value(await t.api.revokeClaim({ scope, ref: "ATL-42", actor: "lee" }));
		t.restart();
		t.tick(MINUTE);
		expect((await t.checkIn())?.to_stop).toMatchObject([
			{
				issue: { id: "ATL-42" },
				execution: { id: "ATL-42-e1" },
				state: "revoked",
				reason: "revoked",
			},
		]);
		t.restart();
		t.tick(MINUTE);
		expect((await t.checkIn())?.to_stop).toStrictEqual([]);
		// A runner checking in for the first time hears of every such attempt; another runner's aren't its own.
		const other = value(await t.api.listControls({ scope, runner: "pilot" })).runner;
		expect(other?.to_stop).toStrictEqual([]);
		expect((await t.checkIn("pane-1"))?.to_stop.map((one) => one.execution.id)).toStrictEqual([
			"ATL-42-e1",
		]);
	});

	it("lists an attempt revoked in the same second as the previous check-in, not losing it to rounding", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		t.tick(500);
		await t.checkIn();
		t.tick(200);
		value(await t.api.revokeClaim({ scope, ref: "ATL-42", actor: "lee" }));
		t.tick(100);
		expect((await t.checkIn())?.to_stop.map((one) => one.execution.id)).toStrictEqual([
			"ATL-42-e1",
		]);
	});

	it("lists a live attempt on a closed issue in to_stop", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		await t.checkIn();
		t.content.issue(ROOT, "ATL-42-login.md", issueText(42, { status: "done" }));
		t.tick(MINUTE);
		expect((await t.checkIn())?.to_stop).toMatchObject([
			{ execution: { id: "ATL-42-e1" }, reason: "issue_closed", ended_at: null },
		]);
	});
});

describe("an agent hears a control on its next call (SHIP-335.5)", () => {
	it("warns on progress, renew, context and handoff until it is acknowledged, then a release makes it done", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		expect(
			codes(await t.api.postProgress({ scope, ref: "ATL-42", holder: A, summary: "Going." })),
		).not.toContain("execution.control_pending");
		value(
			await t.api.cancelExecution({
				scope,
				ref: "ATL-42",
				reason: "Wrong branch.\nStart again later.",
				author: ASKER,
			}),
		);
		const progress = await t.api.postProgress({ scope, ref: "ATL-42", holder: A, summary: "On." });
		if (!progress.ok) throw new Error("progress failed");
		const warning = progress.warnings.find((one) => one.code === "execution.control_pending");
		expect(warning).toMatchObject({
			severity: "warning",
			details: {
				id: "ATL-42-e1-c1",
				kind: "cancel",
				execution: "ATL-42-e1",
				reason: "Wrong branch.\nStart again later.",
				actor: "lee",
				via: "web",
			},
		});
		expect(warning?.message).toContain(
			"lee asked to cancel ATL-42-e1 (ATL-42-e1-c1): Wrong branch.",
		);
		expect(codes(await t.api.renewClaim({ scope, ref: "ATL-42", holder: A }))).toContain(
			"execution.control_pending",
		);
		expect(
			codes(await t.api.issueContext({ scope, ref: "ATL-42", holder: A, format: "json" })),
		).toContain("execution.control_pending");
		// Someone who doesn't hold the attempt isn't told.
		expect(codes(await t.api.issueContext({ scope, ref: "ATL-42", format: "json" }))).not.toContain(
			"execution.control_pending",
		);
		value(
			await t.api.ackControl({ scope, id: "ATL-42-e1-c1", outcome: "accepted", author: RUNNER }),
		);
		expect(
			codes(
				await t.api.postHandoff({
					scope,
					ref: "ATL-42",
					holder: A,
					done: "Stopped.",
					remaining: "All of it.",
					next_step: "Wait for a retry.",
				}),
			),
		).not.toContain("execution.control_pending");
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A, control: "ATL-42-e1-c1" }));
		expect(value(await t.api.showControl({ scope, id: "ATL-42-e1-c1" })).control.state).toBe(
			"done",
		);
	});

	it("loses nothing on a reconnect mid-cancel: the resumed session sees the control and answers it", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await t.api.cancelExecution({ scope, ref: "ATL-42", author: ASKER }));
		t.restart();
		t.tick(MINUTE);
		const resumed = await t.api.resumeExecution({ scope, ref: "ATL-42-e1", holder: A2 });
		expect(codes(resumed)).toContain("execution.control_pending");
		expect(value(resumed).controls).toMatchObject([{ id: "ATL-42-e1-c1", state: "pending" }]);
		const shown = value(await t.api.showExecution({ scope, ref: "ATL-42-e1" }));
		expect(shown.controls?.map((one) => one.id)).toStrictEqual(["ATL-42-e1-c1"]);
		value(
			await t.api.ackControl({ scope, id: "ATL-42-e1-c1", outcome: "accepted", author: RUNNER }),
		);
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A2, control: "ATL-42-e1-c1" }));
		expect(value(await t.api.showControl({ scope, id: "ATL-42-e1-c1" })).control.state).toBe(
			"done",
		);
		// An attempt with no controls shows none: the field is left out.
		value(await t.api.startExecution({ scope, ref: "ATL-43", holder: A }));
		expect(value(await t.api.showExecution({ scope, ref: "ATL-43-e1" }))).not.toHaveProperty(
			"controls",
		);
	});
});

describe("the PR 223 review (SHIP-335.5 r2)", () => {
	it("keeps an accepted retry in to_start past the lease, and in blocked as stalled", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await t.api.retryExecution({ scope, ref: "ATL-42-e1", author: ASKER }));
		value(
			await t.api.ackControl({ scope, id: "ATL-42-e1-c1", outcome: "accepted", author: RUNNER }),
		);
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		t.tick(61 * MINUTE);
		t.restart();
		const runner = await t.checkIn();
		expect(runner?.to_start).toMatchObject([
			{ control: { id: "ATL-42-e1-c1", state: "blocked" }, dispatch_key: "ATL-42-e1-c1" },
		]);
		expect(runner?.blocked).toMatchObject([{ id: "ATL-42-e1-c1", blocked_reason: "stalled" }]);
		// A pending one that is blocked is still to answer.
		const u = atlas();
		value(await u.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await u.api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		value(await u.api.claimIssue({ scope, ref: "ATL-42", holder: B }));
		value(await u.api.retryExecution({ scope, ref: "ATL-42-e1", author: ASKER }));
		const held = await u.checkIn();
		expect(held?.to_answer.map((one) => [one.id, one.blocked_reason])).toStrictEqual([
			["ATL-42-e1-c1", "claim_held"],
		]);
	});

	it("doesn't record a check-in kept to an issue or an attempt, or one that fails, so no stop is lost", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await t.api.startExecution({ scope, ref: "ATL-43", holder: B, runner: HERDR }));
		const first = await t.checkIn();
		t.tick(MINUTE);
		value(await t.api.revokeClaim({ scope, ref: "ATL-43", actor: "lee" }));
		t.tick(MINUTE);
		const narrow = value(await t.api.listControls({ scope, runner: "herdr", issue: "ATL-42" }));
		expect(narrow.runner).toMatchObject({ recorded: false, to_stop: [] });
		expect(
			error(await t.api.listControls({ scope, runner: "herdr", execution: "ATL-99-e1" })).code,
		).toBe("not_found.execution");
		t.tick(MINUTE);
		const whole = await t.checkIn();
		expect(whole).toMatchObject({
			recorded: true,
			previous_check_in: first?.checked_in_at,
			since: first?.checked_in_at,
		});
		expect(whole?.to_stop.map((one) => one.execution.id)).toStrictEqual(["ATL-43-e1"]);
	});

	it("gives a lost answer's stops again to a runner that passes since", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		const applied = await t.checkIn();
		t.tick(MINUTE);
		value(await t.api.revokeClaim({ scope, ref: "ATL-42", actor: "lee" }));
		t.tick(MINUTE);
		// This answer is lost on a reconnect: the runner never acts on it.
		expect((await t.checkIn())?.to_stop.map((one) => one.execution.id)).toStrictEqual([
			"ATL-42-e1",
		]);
		t.restart();
		t.tick(MINUTE);
		const again = value(
			await t.api.listControls({ scope, runner: "herdr", since: applied?.checked_in_at ?? "" }),
		).runner;
		expect(again?.since).toBe(applied?.checked_in_at);
		expect(again?.to_stop.map((one) => one.execution.id)).toStrictEqual(["ATL-42-e1"]);
		// Without it, the previous recorded check-in is used.
		expect((await t.checkIn())?.to_stop).toStrictEqual([]);
		expect(error(await t.api.listControls({ scope, since: "2026-12-07T10:40:00Z" })).code).toBe(
			"invalid_input",
		);
		expect(
			error(await t.api.listControls({ scope, runner: "herdr", since: "yesterday" })),
		).toMatchObject({ code: "invalid_input", details: { field: "since" } });
	});

	it("lists a stop stamped a few seconds before the previous check-in, committed after it", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		t.tick(10_000);
		await t.checkIn();
		// The revoke's time was taken before the check-in's, but it landed after the check-in read.
		t.tick(-3_000);
		value(await t.api.revokeClaim({ scope, ref: "ATL-42", actor: "lee" }));
		t.tick(10_000);
		expect((await t.checkIn())?.to_stop.map((one) => one.execution.id)).toStrictEqual([
			"ATL-42-e1",
		]);
	});

	it("counts a check-in as seen for every attempt it is shown, an instance or none on either side", async () => {
		// The attempt names no instance; the runner checks in as pane-2.
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		t.tick(MINUTE);
		value(await t.api.retryExecution({ scope, ref: "ATL-42-e1", author: ASKER }));
		t.tick(61 * MINUTE);
		expect(
			value(await t.api.showControl({ scope, id: "ATL-42-e1-c1" })).control.blocked_reason,
		).toBe("runner_unseen");
		const pane = await t.checkIn("pane-2");
		expect(pane?.to_answer).toMatchObject([{ id: "ATL-42-e1-c1", state: "pending" }]);
		expect(value(await t.api.showControl({ scope, id: "ATL-42-e1-c1" })).control.state).toBe(
			"pending",
		);
		// The attempt names pane-2; the runner checks in with no instance, and is shown it.
		const u = atlas();
		value(
			await u.api.startExecution({
				scope,
				ref: "ATL-42",
				holder: A,
				runner: { ...HERDR, instance: "pane-2" },
			}),
		);
		value(await u.api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		u.tick(MINUTE);
		value(await u.api.retryExecution({ scope, ref: "ATL-42-e1", author: ASKER }));
		u.tick(61 * MINUTE);
		const bare = await u.checkIn();
		expect(bare?.to_answer).toMatchObject([{ id: "ATL-42-e1-c1", state: "pending" }]);
		expect(value(await u.api.showControl({ scope, id: "ATL-42-e1-c1" })).control.state).toBe(
			"pending",
		);
	});

	it("returns blocked controls for pending (and accepted), as they are underneath", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		value(await t.api.claimIssue({ scope, ref: "ATL-42", holder: B }));
		value(await t.api.retryExecution({ scope, ref: "ATL-42-e1", author: ASKER }));
		const pending = value(await t.api.listControls({ scope, state: ["pending"] }));
		expect(pending.controls).toMatchObject([{ id: "ATL-42-e1-c1", state: "blocked" }]);
		expect(value(await t.api.listControls({ scope, state: ["accepted"] })).controls).toStrictEqual(
			[],
		);
		value(
			await t.api.ackControl({ scope, id: "ATL-42-e1-c1", outcome: "accepted", author: RUNNER }),
		);
		expect(
			value(await t.api.listControls({ scope, state: ["accepted"] })).controls.map((one) => one.id),
		).toStrictEqual(["ATL-42-e1-c1"]);
	});

	it("keeps warning while the only acknowledgement is one that doesn't count", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await t.api.cancelExecution({ scope, ref: "ATL-42", author: ASKER }));
		t.content.controlFile(
			ROOT,
			"ATL-42-e1-c1-ack.md",
			[
				"---",
				"schema_version: 1",
				`uid: "${uid(0x999)}"`,
				'id: "ATL-42-e1-c1-ack"',
				`project_uid: "${ATLAS_UID}"`,
				`issue_uid: "${uid(42)}"`,
				`control_uid: "${uid(0x998)}"`,
				"outcome: accepted",
				'actor: "someone"',
				'via: "cli"',
				'created_at: "2026-12-07T10:40:00Z"',
				"---",
				"",
			].join("\n"),
		);
		const shown = value(await t.api.showControl({ scope, id: "ATL-42-e1-c1" })).control;
		expect(shown).toMatchObject({ state: "pending", ack: { counts: false } });
		expect(
			codes(await t.api.postProgress({ scope, ref: "ATL-42", holder: A, summary: "On." })),
		).toContain("execution.control_pending");
	});

	it("gives a live attempt's own state in to_stop when its issue closed", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(
			await t.api.postProgress({
				scope,
				ref: "ATL-42",
				holder: A,
				summary: "Asked.",
				blocker: "Which port?",
			}),
		);
		t.content.issue(ROOT, "ATL-42-login.md", issueText(42, { status: "done" }));
		expect((await t.checkIn())?.to_stop).toMatchObject([
			{ execution: { id: "ATL-42-e1" }, state: "waiting", reason: "issue_closed" },
		]);
	});
});
