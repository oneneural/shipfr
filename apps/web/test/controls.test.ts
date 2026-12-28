import type { ControlView, ExecutionShow, ExecutionSummary } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	attemptControls,
	controlAuthorText,
	controlStateText,
	controlsWritable,
	type IssueGate,
	isOpenControl,
	nextControlChange,
	uncountedText,
	unverifiedText,
	withdrawable,
} from "../src/controls.ts";

const execution = (over: Partial<ExecutionSummary> = {}): ExecutionSummary => ({
	uid: "0b0c5d1e-0000-4000-8000-000000000001",
	id: "ATL-44-e1",
	file: ".shipfr/executions/ATL-44-e1.md",
	issue: { uid: "0b0c5d1e-0000-4000-8000-000000000044", id: "ATL-44" },
	agent: "claude",
	actor: "claude-1",
	via: "mcp",
	session: null,
	generation: 1,
	started_at: "2026-12-07T10:00:00Z",
	ended_at: null,
	state: "running",
	last_update: "2026-12-07T10:05:00Z",
	entries: 1,
	phase: null,
	latest: null,
	blocker: null,
	runner: { name: "herdr", instance: null, controls: ["cancel", "retry"] },
	workspace: null,
	dispatch_key: null,
	retry_of: null,
	worktree_path: null,
	overlaps: [],
	revision: "r1",
	diagnostics: [],
	...over,
});

const control = (over: Partial<ControlView> = {}): ControlView => ({
	id: "ATL-44-e1-c1",
	uid: "0b0c5d1e-0000-4000-8000-0000000000c1",
	file: ".shipfr/controls/ATL-44-e1-c1.md",
	issue: { uid: null, id: "ATL-44" },
	execution: { uid: null, id: "ATL-44-e1" },
	kind: "cancel",
	actor: "dana",
	agent: null,
	via: "web",
	session: null,
	created_at: "2026-12-07T10:06:00Z",
	reason: "",
	unverified: null,
	from_file: null,
	over: false,
	state: "pending",
	blocked_reason: null,
	runner: { name: "herdr", supports: true, here: true },
	retried_by: null,
	ack: null,
	valid: true,
	revision: "c1",
	diagnostics: [],
	...over,
});

/** An issue a retry can go ahead on: started, not blocked, held by the attempt's own claim (generation 1). */
const own = {
	actor: "claude-1",
	generation: 1,
	renewed_at: "2026-12-07T10:00:00Z",
	expires_at: "2026-12-07T10:30:00Z",
};
const free: IssueGate = { category: "started", blocked: false, claim: own };

const show = (
	over: Partial<ExecutionSummary> = {},
	controls?: readonly ControlView[],
): Pick<ExecutionShow, "execution" | "controls"> => ({
	execution: execution(over),
	...(controls === undefined ? {} : { controls }),
});

describe("a person's controls of an attempt from the web (ADR 0030)", () => {
	it("cancels a live attempt and retries any attempt whose runner takes it", () => {
		expect(attemptControls(show(), true, free)).toEqual({
			cancel: { ok: true },
			retry: { ok: true },
		});
		const ended = attemptControls(
			show({ state: "released", ended_at: "2026-12-07T11:00:00Z" }),
			true,
			free,
		);
		expect(ended.cancel).toMatchObject({ ok: false, cause: "ended" });
		expect(ended.retry).toEqual({ ok: true });
	});

	it("says a runner without retry can't retry, and an attempt without a runner can't be controlled", () => {
		const cancelOnly = attemptControls(
			show({ runner: { name: "herdr", instance: null, controls: ["cancel"] } }),
			true,
			free,
		);
		expect(cancelOnly.cancel).toEqual({ ok: true });
		expect(cancelOnly.retry).toEqual({
			ok: false,
			cause: "runner",
			why: "Its runner, herdr, can't retry: it acts on cancel only.",
		});
		const none = attemptControls(
			show({ runner: { name: "tmux", instance: null, controls: [] } }),
			true,
			free,
		);
		expect(none.cancel).toMatchObject({ ok: false, why: "Its runner, tmux, can't cancel." });
		const noRunner = attemptControls(show({ runner: null }), true, free);
		expect(noRunner.retry).toMatchObject({ ok: false, cause: "runner" });
		expect(noRunner.retry.ok ? "" : noRunner.retry.why).toContain("No runner started it");
	});

	it("asks nothing while a control of the kind is open, nor on a read-only page", () => {
		const open = attemptControls(show({}, [control({ state: "accepted" })]), true, free);
		expect(open.cancel).toMatchObject({ ok: false, cause: "open" });
		expect(open.cancel.ok ? "" : open.cancel.why).toBe(
			"It already has a cancel, ATL-44-e1-c1: acknowledged.",
		);
		expect(open.retry).toEqual({ ok: true });
		// A done or withdrawn one leaves room for the next.
		expect(attemptControls(show({}, [control({ state: "withdrawn" })]), true, free).cancel).toEqual(
			{
				ok: true,
			},
		);
		const readOnly = attemptControls(show(), false, free);
		expect(readOnly.cancel).toMatchObject({ ok: false, cause: "read_only" });
		expect(readOnly.retry).toMatchObject({ ok: false, cause: "read_only" });
	});

	it("reads a control's state, author and whether it can be withdrawn", () => {
		expect(controlStateText(control({ state: "accepted" }))).toBe("Acknowledged");
		expect(controlStateText(control({ state: "done" }))).toBe("Done");
		expect(controlStateText(control({ state: "blocked", blocked_reason: "issue_blocked" }))).toBe(
			"Blocked: the issue is marked blocked",
		);
		expect(controlAuthorText(control())).toBe("dana in the web");
		expect(controlAuthorText({ actor: "claude-1", agent: "claude", via: "mcp" })).toBe(
			"claude-1 · claude through MCP",
		);
		expect(isOpenControl("unsupported")).toBe(true);
		expect(isOpenControl("done")).toBe(false);
		expect(withdrawable(control())).toBe(true);
		expect(withdrawable(control({ state: "unsupported" }))).toBe(true);
		expect(withdrawable(control({ valid: false }))).toBe(false);
		expect(withdrawable(control({ state: "done" }))).toBe(false);
		const ack = {
			id: "ATL-44-e1-c1-ack",
			uid: null,
			file: ".shipfr/controls/ATL-44-e1-c1-ack.md",
			outcome: "accepted" as const,
			runner: "herdr",
			actor: "claude-1",
			agent: null,
			via: "mcp",
			session: null,
			created_at: "2026-12-07T10:07:00Z",
			body: "",
			counts: true,
			unverified: null,
			from_file: null,
			revision: "a1",
			diagnostics: [],
		};
		expect(withdrawable(control({ state: "accepted", ack }))).toBe(false);
	});

	it("offers no retry its issue would block at once: done or canceled, blocked, or held by another claim", () => {
		const retry = (gate: IssueGate | null, over: Partial<ExecutionSummary> = {}) =>
			attemptControls(show(over), true, gate).retry;
		expect(retry({ ...free, category: "done" })).toEqual({
			ok: false,
			cause: "issue",
			why: "The issue is done or canceled, so a retry would wait: reopen it first.",
		});
		expect(retry({ ...free, category: "canceled" })).toMatchObject({ ok: false, cause: "issue" });
		expect(retry({ ...free, blocked: true })).toMatchObject({
			ok: false,
			why: "The issue is marked blocked, so a retry would wait until it is unblocked.",
		});
		// Someone else's claim, at another generation, whether or not an attempt runs under it.
		expect(retry({ ...free, claim: { ...own, actor: "dana", generation: 2 } })).toMatchObject({
			ok: false,
			why: "dana holds the issue's claim, so a retry would wait until it ends.",
		});
		// The retried attempt's own claim doesn't stand in the way; nor does no claim, on an ended attempt.
		expect(retry(free)).toEqual({ ok: true });
		expect(
			retry({ ...free, claim: null }, { state: "released", ended_at: "2026-12-07T11:00:00Z" }),
		).toEqual({ ok: true });
		// Without the issue's read, no retry; a cancel doesn't wait on the issue.
		expect(retry(null)).toMatchObject({ ok: false, cause: "issue" });
		expect(attemptControls(show(), true, { ...free, category: "done" }).cancel).toEqual({
			ok: true,
		});
	});

	it("writes only in a project ShipFR writes, on an issue file that reads, the same for the panel and the palette", () => {
		const ok = { state: "ok" as const, archived_at: null };
		expect(controlsWritable(ok, true)).toBe(true);
		expect(controlsWritable(ok, false)).toBe(false);
		expect(controlsWritable({ ...ok, archived_at: "2026-12-01T00:00:00Z" }, true)).toBe(false);
		expect(controlsWritable({ ...ok, state: "read_only" as never }, true)).toBe(false);
		expect(controlsWritable(undefined, true)).toBe(false);
	});

	it("reads again when a pending control may turn blocked or an accepted one stalled, a lease on", () => {
		const made = Date.parse("2026-12-07T10:06:00Z");
		// The attempt's own claim: a 30-minute lease.
		expect(nextControlChange(show({}, [control()]), own, made)).toBe(made + 30 * 60_000 + 1_000);
		// Without it, an hour.
		expect(nextControlChange(show({}, [control()]), null, made)).toBe(made + 60 * 60_000 + 1_000);
		const ack = {
			id: "ATL-44-e1-c1-ack",
			uid: null,
			file: ".shipfr/controls/ATL-44-e1-c1-ack.md",
			outcome: "accepted" as const,
			runner: "herdr",
			actor: "claude-1",
			agent: null,
			via: "mcp",
			session: null,
			created_at: "2026-12-07T10:10:00Z",
			body: "",
			counts: true,
			unverified: null,
			from_file: null,
			revision: "a1",
			diagnostics: [],
		};
		const accepted = control({ state: "accepted", ack });
		expect(nextControlChange(show({}, [accepted]), own, made)).toBe(
			Date.parse("2026-12-07T10:10:00Z") + 30 * 60_000 + 1_000,
		);
		// Past, done, or with no runner to be unseen: nothing to wait for.
		expect(nextControlChange(show({}, [control()]), own, made + 31 * 60_000)).toBeNull();
		expect(nextControlChange(show({}, [control({ state: "done" })]), own, made)).toBeNull();
		expect(nextControlChange(show({}, [control({ runner: null })]), own, made)).toBeNull();
	});
});

describe("a control this machine can't verify", () => {
	const pulled = (over: Partial<ControlView> = {}) =>
		control({ state: "unverified", unverified: "no_seal", actor: null, via: null, ...over });

	it("stays on the panel until a person dismisses it, and leaves Cancel there to ask again", () => {
		expect(isOpenControl(pulled().state)).toBe(false);
		expect(withdrawable(pulled())).toBe(true);
		expect(withdrawable(pulled({ valid: false }))).toBe(false);
	});

	it("raises no alarm once it is over: no Dismiss, and nothing to do", () => {
		const over = pulled({ over: true });
		expect(withdrawable(over)).toBe(false);
		expect(controlStateText(over)).toBe("Over");
		expect(unverifiedText("no_seal", "cancel", true)).toBe(
			"From before ShipFR sealed these, or from another tool. It is over.",
		);
	});

	it("says it is a file's and what to do, in the words of its kind", () => {
		expect(unverifiedText("no_seal", "cancel", false)).toBe(
			"From a file in the project. ShipFR can't tell who asked: it was written by another tool or an older ShipFR. No agent acts on it. If you asked for it elsewhere or before an upgrade, ask again here with Cancel attempt.",
		);
		expect(unverifiedText("bad_seal", "retry", false)).toContain("ask again here with Retry.");
		expect(unverifiedText("copied", "cancel", false)).not.toContain("ask again");
	});
});

describe("an answer that doesn't count", () => {
	const note = (code: "control.ack_ignored" | "validation.missing_key", message: string) => ({
		diagnostics: [{ code, severity: "note" as const, message }],
	});

	it("says why in the service's words, and falls back to the format", () => {
		const why = "The withdrawal is neither the asker's nor a person's, so it doesn't count.";
		expect(uncountedText(note("control.ack_ignored", why))).toBe(why);
		expect(uncountedText(note("validation.missing_key", "outcome is missing"))).toBe(
			"It doesn't count: it doesn't follow the format.",
		);
	});
});
