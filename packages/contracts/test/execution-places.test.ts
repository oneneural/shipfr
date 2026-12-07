import { describe, expect, it } from "vitest";
import {
	type ExecutionWorkspace,
	parseControls,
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
				SHIPFR_RUNNER_CONTROLS: "retry, cancel",
			}),
		).toStrictEqual({
			ok: true,
			runner: { name: "herdr", instance: "pane-3", controls: ["retry", "cancel"] },
		});
		for (const none of ["none", "", " , "]) {
			expect(
				runnerFromEnvironment({ SHIPFR_RUNNER: "ci", SHIPFR_RUNNER_CONTROLS: none }),
			).toStrictEqual({ ok: true, runner: { name: "ci", controls: [] } });
		}
		expect(runnerFromEnvironment({ SHIPFR_RUNNER_INSTANCE: "x" })).toStrictEqual({
			ok: true,
			runner: null,
		});
	});

	it("refuses what a start would, naming the variable", () => {
		const message = (env: Record<string, string>): string => {
			const read = runnerFromEnvironment(env);
			return read.ok ? "" : read.message;
		};
		expect(message({ SHIPFR_RUNNER: "Herdr" })).toMatch(/^SHIPFR_RUNNER is "Herdr"/);
		expect(message({ SHIPFR_RUNNER: `r${"x".repeat(64)}` })).toMatch(/^SHIPFR_RUNNER is/);
		expect(message({ SHIPFR_RUNNER: `r${"x".repeat(63)}` })).toBe("");
		expect(message({ SHIPFR_RUNNER: "herdr", SHIPFR_RUNNER_INSTANCE: "i".repeat(101) })).toMatch(
			/^SHIPFR_RUNNER_INSTANCE /,
		);
		// The same line breaks as core refuses, NEL and the Unicode separators too.
		for (const lineBreak of ["\n", "\r", "\u0085", "\u2028", "\u2029"]) {
			expect(message({ SHIPFR_RUNNER: "herdr", SHIPFR_RUNNER_INSTANCE: `a${lineBreak}b` })).toMatch(
				/^SHIPFR_RUNNER_INSTANCE /,
			);
		}
		expect(message({ SHIPFR_RUNNER: "herdr", SHIPFR_RUNNER_CONTROLS: "pause" })).toMatch(
			/^SHIPFR_RUNNER_CONTROLS is "pause"/,
		);
		expect(message({ SHIPFR_RUNNER: "herdr", SHIPFR_RUNNER_CONTROLS: "none,cancel" })).toMatch(
			/^SHIPFR_RUNNER_CONTROLS /,
		);
	});
});

describe("parseControls", () => {
	it("reads none or nothing as none, each known control once, and refuses the rest", () => {
		expect(parseControls("none")).toStrictEqual([]);
		expect(parseControls("")).toStrictEqual([]);
		expect(parseControls("cancel,retry,cancel")).toStrictEqual(["cancel", "retry"]);
		expect(parseControls("none,retry")).toBeNull();
		expect(parseControls("pause")).toBeNull();
	});
});
