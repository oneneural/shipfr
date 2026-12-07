import { describe, expect, it } from "vitest";
import {
	type ExecutionWorkspace,
	runnerFromEnvironment,
	runnerText,
	workspaceText,
} from "../src/index.ts";

// ADR 0030: what runs an attempt and where it works, said the same way by every surface, and the runner a harness
// names in the environment.

const NONE: ExecutionWorkspace = {
	n: 1,
	at: null,
	repository: null,
	branch: null,
	head: null,
	base: null,
	worktree: null,
	isolation: null,
	source: null,
	paths: [],
	paths_truncated: 0,
};

describe("workspaceText", () => {
	it("says each part only when known, the isolation in brackets, or bare when alone", () => {
		expect(
			workspaceText({
				...NONE,
				branch: "atl-44",
				worktree: "wt17",
				repository: "atlas",
				isolation: "worktree",
			}),
		).toBe("on atl-44 in worktree wt17 of atlas (worktree)");
		expect(workspaceText({ ...NONE, branch: "atl-44" })).toBe("on atl-44");
		expect(workspaceText({ ...NONE, isolation: "container" })).toBe("container");
		expect(workspaceText(NONE)).toBe("-");
	});
});

describe("runnerText", () => {
	it("names the runner, its instance and the controls it acts on", () => {
		expect(runnerText({ name: "herdr", instance: "pane-3", controls: ["cancel", "retry"] })).toBe(
			"herdr pane-3, acts on cancel and retry",
		);
		expect(runnerText({ name: "ci", instance: null, controls: [] })).toBe("ci");
	});
});

describe("runnerFromEnvironment", () => {
	it("reads SHIPFR_RUNNER and its two companions, and nothing without it", () => {
		expect(
			runnerFromEnvironment({
				SHIPFR_RUNNER: " herdr ",
				SHIPFR_RUNNER_INSTANCE: "pane-3",
				SHIPFR_RUNNER_CONTROLS: "cancel, retry",
			}),
		).toStrictEqual({ name: "herdr", instance: "pane-3", controls: ["cancel", "retry"] });
		expect(
			runnerFromEnvironment({ SHIPFR_RUNNER: "ci", SHIPFR_RUNNER_CONTROLS: "none" }),
		).toStrictEqual({
			name: "ci",
			controls: [],
		});
		expect(runnerFromEnvironment({ SHIPFR_RUNNER_INSTANCE: "x" })).toBeNull();
	});
});
