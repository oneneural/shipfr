import type { ControlView, ExecutionShow, ExecutionSummary } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	attemptControls,
	controlAuthorText,
	controlStateText,
	isOpenControl,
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
	state: "pending",
	blocked_reason: null,
	runner: { name: "herdr", supports: true },
	retried_by: null,
	ack: null,
	valid: true,
	revision: "c1",
	diagnostics: [],
	...over,
});

const show = (
	over: Partial<ExecutionSummary> = {},
	controls?: readonly ControlView[],
): Pick<ExecutionShow, "execution" | "controls"> => ({
	execution: execution(over),
	...(controls === undefined ? {} : { controls }),
});

describe("a person's controls of an attempt from the web (ADR 0030)", () => {
	it("cancels a live attempt and retries any attempt whose runner takes it", () => {
		expect(attemptControls(show(), true)).toEqual({ cancel: { ok: true }, retry: { ok: true } });
		const ended = attemptControls(
			show({ state: "released", ended_at: "2026-12-07T11:00:00Z" }),
			true,
		);
		expect(ended.cancel).toMatchObject({ ok: false, cause: "ended" });
		expect(ended.retry).toEqual({ ok: true });
	});

	it("says a runner without retry can't retry, and an attempt without a runner can't be controlled", () => {
		const cancelOnly = attemptControls(
			show({ runner: { name: "herdr", instance: null, controls: ["cancel"] } }),
			true,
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
		);
		expect(none.cancel).toMatchObject({ ok: false, why: "Its runner, tmux, can't cancel." });
		const noRunner = attemptControls(show({ runner: null }), true);
		expect(noRunner.retry).toMatchObject({ ok: false, cause: "runner" });
		expect(noRunner.retry.ok ? "" : noRunner.retry.why).toContain("No runner started it");
	});

	it("asks nothing while a control of the kind is open, nor on a read-only page", () => {
		const open = attemptControls(show({}, [control({ state: "accepted" })]), true);
		expect(open.cancel).toMatchObject({ ok: false, cause: "open" });
		expect(open.cancel.ok ? "" : open.cancel.why).toBe(
			"It already has a cancel, ATL-44-e1-c1: acknowledged.",
		);
		expect(open.retry).toEqual({ ok: true });
		// A done or withdrawn one leaves room for the next.
		expect(attemptControls(show({}, [control({ state: "withdrawn" })]), true).cancel).toEqual({
			ok: true,
		});
		const readOnly = attemptControls(show(), false);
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
			revision: "a1",
			diagnostics: [],
		};
		expect(withdrawable(control({ state: "accepted", ack }))).toBe(false);
	});
});
