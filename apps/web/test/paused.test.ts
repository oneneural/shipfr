import type { Diagnostic } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { pauseOf, resumeCommand, shellWord, shortBranch } from "../src/paused.ts";

const switched: Diagnostic = {
	code: "project.branch_switched",
	severity: "warning",
	message:
		"/work/atlas is on feature, not its home branch main: these are that branch's files, and ShipFR's writes and claims are paused until it switches back.",
};

describe("a paused project (SHIP-289.8)", () => {
	it("is paused when a read warns that its checkout switched branch or Git can't tell", () => {
		expect(pauseOf([])).toBeNull();
		expect(
			pauseOf([{ code: "project.binding_stale", severity: "warning", message: "stale" }]),
		).toBeNull();
		expect(pauseOf([switched])).toStrictEqual({
			code: "project.branch_switched",
			message: switched.message,
		});
		expect(
			pauseOf([
				{ code: "metadata.unknown_key", severity: "note", message: "x" },
				{ code: "project.git_unavailable", severity: "warning", message: "Git can't be run" },
			]),
		).toStrictEqual({ code: "project.git_unavailable", message: "Git can't be run" });
	});

	it("resumes by switching the registered checkout back to its home branch", () => {
		const git = { common_dir: "/work/atlas/.git", home_branch: "refs/heads/main" };
		expect(resumeCommand({ path: "/work/atlas", git })).toBe("git -C /work/atlas switch main");
		expect(
			resumeCommand({ path: "/work/my atlas", git: { ...git, home_branch: "refs/heads/trunk" } }),
		).toBe("git -C '/work/my atlas' switch trunk");
		expect(resumeCommand({ path: "/work/atlas", git: null })).toBeNull();
		// A page off loopback isn't told the folder (ADR 0034): the command names its placeholder.
		expect(resumeCommand({ path: "", git })).toBe("git -C <folder> switch main");
	});

	it("names branches as people say them and quotes words a shell would split", () => {
		expect(shortBranch("refs/heads/feature/x")).toBe("feature/x");
		expect(shortBranch("refs/tags/v1")).toBe("refs/tags/v1");
		expect(shellWord("/Users/dana/dev/atlas-2.0")).toBe("/Users/dana/dev/atlas-2.0");
		expect(shellWord("/tmp/it's here")).toBe(`'/tmp/it'\\''s here'`);
		expect(shellWord("")).toBe("''");
	});
});
