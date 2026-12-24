import { spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Envelope, ProjectCheck } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { caseNames, differences, expectedOf, projectFolder } from "../../../test/conformance.ts";
import { failed, machine, type Run, snapshot, success } from "./harness.ts";
import { tilded } from "./tilde.ts";

// SHIP-365.3, ADR 0037 (call 3): `shipfr project check [<folder>]` judges every file of a folder against the file
// format, registered or not, and writes nothing. Its `--json` answer is what the conformance corpus compares, so a
// tool's author can diff ShipFR's answer with their own reader's.

/** The check a `--json` run gives: `data` with no error, `error.details` (exit 5, validation.failed) with any. */
function checkOf(run: Run): ProjectCheck {
	const envelope = JSON.parse(run.stdout) as Envelope<ProjectCheck>;
	if (envelope.ok) return envelope.data;
	if (envelope.error.code !== "validation.failed") throw new Error(run.stdout);
	return envelope.error.details as unknown as ProjectCheck;
}

/** Every path under `root` and its permission bits, so a test sees a mode change as well as a byte's. */
function modes(root: string): Record<string, number> {
	const found: Record<string, number> = { ".": lstatSync(root).mode & 0o7777 };
	for (const path of readdirSync(root, { recursive: true }) as string[]) {
		found[path] = lstatSync(join(root, path)).mode & 0o7777;
	}
	return found;
}

/** Git in the machine's temporary HOME, with no system configuration. */
function git(home: string, cwd: string, ...args: string[]): void {
	const run = spawnSync(
		"git",
		[
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.invalid",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{
			cwd,
			env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
}

describe("shipfr project check", () => {
	it("AC-1: an unregistered copy of atlas has no error and exits 0", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const json = await m.run(["project", "check", "--json"], atlas);
		expect(json.code).toBe(0);
		const check = success<ProjectCheck>(json).data;
		expect(check.root).toBe(atlas);
		expect(check.counts.errors).toBe(0);
		expect(check.counts.invalid).toBe(0);
		expect(check.files.map((file) => [file.path, file.kind, file.state])).toStrictEqual([
			[".shipfr/issues/ATL-31-design-the-session-flow.md", "issue", "valid"],
			[".shipfr/issues/ATL-41-plan-the-trip-page.md", "issue", "valid"],
			[".shipfr/issues/ATL-42-add-email-sign-in.md", "issue", "valid"],
			[".shipfr/issues/ATL-43-show-trip-dates-in-the-header.md", "issue", "valid"],
			[".shipfr/issues/ATL-9-write-the-readme.md", "issue", "valid"],
			[".shipfr/project.md", "project", "valid"],
		]);
		const text = await m.run(["project", "check"], atlas);
		expect(text.code).toBe(0);
		expect(text.stdout).toContain(
			`Checked ${tilded("dev", "atlas")}: 6 files (6 valid); 0 errors, 0 warnings`,
		);
		expect(text.stdout).toMatch(/No errors; nothing was changed\.\n$/);
		expect(text.stderr).toBe("");
	});

	it("AC-1: a copy of messy lists every broken file, errors first, and exits 5", async () => {
		const m = machine();
		const messy = m.project("messy");
		const json = await m.run(["project", "check", "--json"], messy);
		expect(json.code).toBe(5);
		const error = failed(json).error;
		expect(error.code).toBe("validation.failed");
		const check = checkOf(json);
		const broken = check.files.filter((file) => file.state === "invalid").map((file) => file.path);
		expect(broken.length).toBe(check.counts.invalid);
		expect(broken).toStrictEqual([
			".shipfr/issues/MSY-10-binary.md",
			".shipfr/issues/MSY-11-newer.md",
			".shipfr/issues/MSY-12-self.md",
			".shipfr/issues/MSY-15-no-frontmatter.md",
			".shipfr/issues/MSY-2-bad-values.md",
			".shipfr/issues/MSY-3-missing-keys.md",
			".shipfr/issues/MSY-5-original.md",
			".shipfr/issues/MSY-6-copy.md",
			".shipfr/issues/MSY-7-from-another-project.md",
			".shipfr/issues/MSY-9-broken-yaml.md",
		]);
		expect(error.message).toBe("10 files are invalid; nothing was changed.");
		expect(error.hint).toBe(
			"Each file and its diagnostics are in error.details.files: fix each error, then run `shipfr project check` again.",
		);
		// Each file's diagnostics come errors first.
		for (const file of check.files) {
			const ranks = file.diagnostics.map((d) => ["error", "warning", "note"].indexOf(d.severity));
			expect(ranks).toStrictEqual([...ranks].sort((a, b) => a - b));
		}

		const text = await m.run(["project", "check"], messy);
		expect(text.code).toBe(5);
		// Every broken file is named, all of them before any valid file with a warning.
		const named = text.stdout
			.split("\n")
			.filter((line) => /^(invalid|newer|valid) /.test(line))
			.map((line) => line.split(/\s+/));
		expect(named.filter(([state]) => state === "invalid").map(([, path]) => path)).toStrictEqual(
			broken,
		);
		expect(named.findIndex(([state]) => state !== "invalid")).toBe(broken.length);
		expect(text.stdout).toContain("  error   line 6   `title` must be a string; found 2026.");
		expect(text.stderr).toContain("error: 10 files are invalid; nothing was changed.");
		expect(text.stderr).toContain(
			"hint: Fix each error listed above, then run `shipfr project check` again.",
		);
	});

	it("AC-2: keeps every file's bytes, mode and time, and registers, indexes and starts nothing", async () => {
		const m = machine();
		const messy = m.project("messy");
		const atlas = m.project("atlas");
		const before = [snapshot(m.home), modes(m.home)];
		for (const [args, cwd] of [
			[["project", "check"], messy],
			[["project", "check", "--json"], messy],
			[["project", "check", "../atlas"], messy],
			[["project", "check", "--json"], join(atlas, ".shipfr", "issues")],
		] as const) {
			await m.run(args, cwd);
		}
		// The data folder isn't even made: no registry, index, runtime store, lock, log or service record.
		expect(existsSync(m.data)).toBe(false);
		expect(m.registry()).toBeNull();
		expect([snapshot(m.home), modes(m.home)]).toStrictEqual(before);
	});

	it("AC-2: a registered project is checked the same way, and its data folder is left as it was", async () => {
		const m = machine();
		const messy = m.project("messy");
		const unregistered = checkOf(await m.run(["project", "check", "--json"], messy));
		expect((await m.run(["project", "add"], messy)).code).toBe(0);
		expect((await m.run(["search", "sign-in"], messy)).code).toBe(0);
		const before = [snapshot(m.home), modes(m.home)];
		const registered = checkOf(await m.run(["project", "check", "--json"], messy));
		expect(registered).toStrictEqual(unregistered);
		expect([snapshot(m.home), modes(m.home)]).toStrictEqual(before);
	});

	it("AC-3: its --json gives every corpus case's expected.json", async () => {
		const m = machine();
		const names = caseNames();
		expect(names.length).toBeGreaterThan(40);
		const found: string[] = [];
		for (const name of names) {
			// A copy, so the case's own files are never in reach; checked by its path, as a tool's author would.
			const at = m.folder(join("cases", name));
			cpSync(fileURLToPath(projectFolder(name)), join(at, "project"), { recursive: true });
			const before = snapshot(at);
			const run = await m.run(["project", "check", "project", "--json"], at);
			const check = checkOf(run);
			const errors = check.counts.errors;
			if (run.code !== (errors === 0 ? 0 : 5)) found.push(`${name}: exit ${run.code}`);
			found.push(...differences(name, expectedOf(name), check));
			if (JSON.stringify(snapshot(at)) !== JSON.stringify(before)) found.push(`${name}: changed`);
			rmSync(at, { recursive: true });
		}
		expect(found).toStrictEqual([]);
		expect(existsSync(m.data)).toBe(false);
	});

	it("finds the project as every command does: from a bound repository and its worktree, writing nothing", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		const code = m.folder("dev/code/apps/web");
		writeFileSync(join(code, "app.ts"), "export {};\n");
		const repo = join(m.home, "dev", "code");
		git(m.home, repo, "init", "-q", "-b", "main");
		git(m.home, repo, "add", "-A");
		git(m.home, repo, "commit", "-q", "-m", "code");
		const wt = join(m.home, "dev", "code-wt");
		git(m.home, repo, "worktree", "add", "-q", wt, "-b", "feat-x");
		expect((await m.run(["project", "bind", "--project", "ATL"], repo)).code).toBe(0);
		const before = [snapshot(m.home), modes(m.home)];
		const direct = checkOf(await m.run(["project", "check", "--json"], atlas));
		for (const cwd of [repo, code, join(wt, "apps", "web")]) {
			const run = await m.run(["project", "check", "--json"], cwd);
			expect([cwd, run.code]).toStrictEqual([cwd, 0]);
			expect(checkOf(run)).toStrictEqual(direct);
		}
		expect(direct.root).toBe(atlas);
		expect([snapshot(m.home), modes(m.home)]).toStrictEqual(before);
		// A folder's own descriptor still decides, registered or not, even in the bound repository.
		cpSync(join(atlas, ".shipfr"), join(code, ".shipfr"), { recursive: true });
		expect(checkOf(await m.run(["project", "check", "--json"], code)).root).toBe(code);
	});

	it("is not_found.project (exit 3) with no descriptor, and a usage error with --project", async () => {
		const m = machine();
		const empty = m.folder("empty");
		const here = await m.run(["project", "check", "--json"], empty);
		expect(here.code).toBe(3);
		expect(failed(here).error.code).toBe("not_found.project");
		// A folder given is checked itself: its parent project isn't looked for.
		const atlas = m.project("atlas");
		const inside = await m.run(["project", "check", "src", "--json"], atlas);
		expect([inside.code, failed(inside).error.code]).toStrictEqual([3, "not_found.project"]);
		const none = await m.run(["project", "check", "missing", "--json"], atlas);
		expect([none.code, failed(none).error.code]).toStrictEqual([2, "invalid_input"]);
		const flag = await m.run(["project", "check", "--project", "ATL"], atlas);
		expect(flag.code).toBe(2);
		expect(flag.stderr).toContain("project check takes a folder, not --project.");
	});
});
