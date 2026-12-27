import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	renameSync,
	symlinkSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import process from "node:process";
import type { IssueCreate, ViewSave } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, snapshot, success } from "./harness.ts";

// SHIP-490: Git checks a symbolic link out as one, so a cloned repository can carry `.shipfr` or a folder in it as a
// link to anywhere. Real clones, in a temporary HOME: no command changes anything outside the project.

type M = ReturnType<typeof machine>;

/** Git in the machine's temporary HOME, with no system configuration. */
function git(m: M, cwd: string, ...args: string[]): void {
	const settings = ["user.name=t", "user.email=t@example.invalid", "commit.gpgsign=false"];
	const run = spawnSync(
		"git",
		[...[...settings, "core.symlinks=true"].flatMap((setting) => ["-c", setting]), ...args],
		{
			cwd,
			env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
}

/**
 * A clone of the atlas project, with a saved view, whose `linked` folder is a link to `to` (relative to the link), and
 * the folder `outside` beside the clone that holds what the repository's own had: registered, as its user would.
 */
async function cloned(linked: string, to: string) {
	const m = machine();
	const source = m.project("atlas");
	expect((await m.run(["project", "add"], source)).code).toBe(0);
	const saved = await m.run(
		["view", "save", "--name", "Open", "--status", "todo", "--json"],
		source,
	);
	const view = success<ViewSave>(saved).data.view;
	expect((await m.run(["project", "unregister", "ATL"], source)).code).toBe(0);

	const upstream = m.folder("upstream/atlas");
	cpSync(source, upstream, { recursive: true });
	const held = join(m.home, "held");
	renameSync(join(upstream, linked), held);
	symlinkSync(to, join(upstream, linked), "dir");
	git(m, upstream, "init", "-q", "-b", "main");
	git(m, upstream, "add", "-A");
	git(m, upstream, "commit", "-q", "-m", "atlas");

	const clone = join(m.folder("clones"), "atlas");
	git(m, m.home, "clone", "-q", upstream, clone);
	expect(lstatSync(join(clone, linked)).isSymbolicLink()).toBe(true);
	const target = join(dirname(join(clone, linked)), to);
	mkdirSync(dirname(target), { recursive: true });
	renameSync(held, target);
	// With `.shipfr` itself the link there is no project to register, which its test looks at.
	if (linked !== ".shipfr") {
		const added = await m.run(["project", "add"], clone);
		expect(added.code, added.stderr).toBe(0);
	}
	return { m, clone, view: view.file ?? "", target };
}

describe("a cloned repository whose ShipFR folder is a link out of it (SHIP-490)", () => {
	it("refuses to create or change an issue through a linked issues folder, and names the folder", async () => {
		const { m, clone, target } = await cloned(".shipfr/issues", "../../outside/issues");
		const before = snapshot(m.folder("clones"));
		for (const args of [
			["issue", "create", "--title", "written where"],
			["issue", "edit", "ATL-42", "--title", "changed"],
		]) {
			const run = await m.run([...args, "--json"], clone);
			expect(run.code, `${args.join(" ")}: ${run.stdout}`).not.toBe(0);
			const { error } = failed(run);
			expect(error).toMatchObject({
				code: "io.failure",
				details: { path: clone, link: ".shipfr/issues" },
			});
			expect(error.message).toContain(
				".shipfr/issues is a symbolic link that leads out of the project",
			);
		}
		expect(snapshot(m.folder("clones"))).toStrictEqual(before);
		expect(existsSync(target)).toBe(true);
		// The project's other folders still work.
		const saved = await m.run(["view", "save", "--name", "Mine", "--status", "todo"], clone);
		expect(saved.code, saved.stderr).toBe(0);
	});

	it("refuses to remove a view through a linked views folder", async () => {
		const { m, clone, target } = await cloned(".shipfr/views", "../../outside/views");
		const before = snapshot(m.folder("clones"));
		const revision = `sha256:${"0".repeat(64)}`;
		const run = await m.run(
			["view", "remove", "view-1", "--expected-revision", revision, "--json"],
			clone,
		);
		expect(failed(run).error).toMatchObject({
			code: "io.failure",
			details: { path: clone, link: ".shipfr/views" },
		});
		expect(snapshot(m.folder("clones"))).toStrictEqual(before);
		expect(existsSync(target)).toBe(true);
		// What was refused isn't left as an interrupted write: the next one works.
		const made = await m.run(["issue", "create", "--title", "Works", "--json"], clone);
		expect(success<IssueCreate>(made).ok).toBe(true);
	});

	it("refuses every write when .shipfr itself is the link", async () => {
		const { m, clone } = await cloned(".shipfr", "../outside/shipfr");
		mkdirSync(join(clone, "notes"));
		const before = snapshot(m.folder("clones"));
		for (const args of [
			["project", "add"],
			["project", "add", "--init", "--key", "NEW"],
			["issue", "create", "--title", "written where"],
			["issue", "edit", "ATL-42", "--title", "changed"],
			["doc", "mount", "notes"],
		]) {
			const run = await m.run([...args, "--json"], clone);
			expect(run.code, `${args.join(" ")}: ${run.stdout}`).not.toBe(0);
			const { error } = failed(run);
			expect(error.details).toMatchObject({ path: clone, link: ".shipfr" });
			expect(error.message).toContain(".shipfr is a symbolic link that leads out of the project");
		}
		expect(snapshot(m.folder("clones"))).toStrictEqual(before);
	});

	it("still writes when the link stays inside the project, and in a project opened through a link", async () => {
		const { m, clone, target } = await cloned(".shipfr/issues", "../tracker/issues");
		expect(relative(clone, target)).toBe(join("tracker", "issues"));
		const through = join(m.home, "through");
		symlinkSync(clone, through, "dir");
		const made = await m.run(["issue", "create", "--title", "Kept", "--json"], through);
		const { issue } = success<IssueCreate>(made).data;
		const file = join(target, `${issue.id}-kept.md`);
		expect(readFileSync(file, "utf8")).toContain('title: "Kept"');
		const edited = await m.run(["issue", "edit", issue.id ?? "", "--title", "Kept so"], clone);
		expect(edited.code, edited.stderr).toBe(0);
		expect(readFileSync(file, "utf8")).toContain('title: "Kept so"');
	});
});
