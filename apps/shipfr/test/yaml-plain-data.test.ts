import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HealthReport, ProjectList } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { failed, machine, NO_GIT_MAINTENANCE, type Run, snapshot, success } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { tilded } from "./tilde.ts";
import { mcpCall } from "./web-harness.ts";

// SHIP-619: a file whose YAML value contains itself is named as malformed.yaml with its line, and every other file and
// project works as before. The file comes with a real `git pull`, and each entry point is tried: a command, the
// service and MCP.

type M = ReturnType<typeof machine>;

const LOOP = "ref: &x [*x]";
const MESSAGE = "A value contains itself";

/** The file with the line first in its frontmatter: line 2 of the file. */
function withLoop(path: string): void {
	writeFileSync(path, readFileSync(path, "utf8").replace("---\n", `---\n${LOOP}\n`));
}

function git(cwd: string, ...args: string[]): void {
	const who = ["-c", "user.name=a", "-c", "user.email=a@example.com"];
	execFileSync("git", [...NO_GIT_MAINTENANCE, ...who, ...args], {
		cwd,
		stdio: "ignore",
		windowsHide: true,
		env: childEnv({ PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" }),
	});
}

/** ATL, a clone of `upstream`, and WEB, both registered, each with an issue; and `pull`, which brings the loop in `file`. */
async function twoProjects(): Promise<{
	m: M;
	atl: string;
	web: string;
	upstream: string;
	pull(file: string): void;
}> {
	const m = machine();
	const upstream = m.project("atlas", "upstream");
	git(upstream, "init", "-q", "-b", "main");
	git(upstream, "add", "-A");
	git(upstream, "commit", "-qm", "one");
	const atl = join(m.home, "dev", "atl");
	git(m.home, "clone", "-q", upstream, atl);
	const web = m.folder("dev/web");
	expect((await m.run(["project", "add"], atl)).code).toBe(0);
	const init = ["project", "add", "--init", "--key", "WEB", "--name", "Web"];
	expect((await m.run(init, web)).code).toBe(0);
	expect((await m.run(["issue", "create", "--title", "Fix the header"], web)).code).toBe(0);
	return {
		m,
		atl,
		web,
		upstream,
		pull(file) {
			withLoop(join(upstream, file));
			git(upstream, "commit", "-qam", "two");
			git(atl, "pull", "-q");
			expect(readFileSync(join(atl, file), "utf8")).toContain(LOOP);
		},
	};
}

const worked = (run: Run, args: readonly string[]): void =>
	expect(run.code, `${args.join(" ")}\n${run.stdout}${run.stderr}`).toBe(0);

describe("a pulled project.md with a value that contains itself", () => {
	it("leaves every command working in the other project", async () => {
		const { m, web, pull } = await twoProjects();
		pull(".shipfr/project.md");
		for (const args of [
			["issue", "list"],
			["issue", "show", "WEB-1"],
			["issue", "ready"],
			["issue", "create", "--title", "Second"],
			["issue", "claim", "WEB-1", "--actor", "agent-1"],
			["search", "header"],
			["context", "WEB-1"],
			["project", "show"],
			["project", "check"],
			["diagnostics", "--output", join(m.home, "diagnostics.json")],
		]) {
			worked(await m.run(args, web), args);
		}
	});

	it("is named, with its line, by the first command a person runs", async () => {
		const { m, atl, web, pull } = await twoProjects();
		pull(".shipfr/project.md");

		// Anywhere: the project list, with the file as its heading.
		for (const cwd of [web, atl, m.home]) {
			const list = await m.run(["project", "list"], cwd);
			expect(list.code).toBe(0);
			expect(list.stdout).toContain(
				`\n${tilded("dev", "atl", ".shipfr", "project.md")}\n  error   line 2   Frontmatter YAML: ${MESSAGE}`,
			);
			expect(list.stdout).toContain("WEB  Web");
		}
		// In the project itself: any command's first line, and the check it names.
		for (const args of [
			["issue", "list"],
			["issue", "ready"],
		]) {
			const run = await m.run(args, atl);
			worked(run, args);
			expect(run.stdout.split("\n")[0]).toContain(
				"invalid: fix .shipfr/project.md (`shipfr project check` says where)",
			);
		}
		const check = await m.run(["project", "check"], atl);
		expect(check.code).toBe(5);
		expect(check.stdout).toMatch(
			/invalid {2}\.shipfr\/project\.md .*\n {2}error {3}line 2 {3}Frontmatter YAML: A value contains itself.*\(malformed\.yaml\)/,
		);
	});

	it("is a warning of the doctor in the other project, and its own project's failure", async () => {
		const { m, atl, web, pull } = await twoProjects();
		pull(".shipfr/project.md");
		const registry = (report: HealthReport) => report.checks.filter((c) => c.name === "registry");

		// The test machine has no shipfr on PATH, which is a failure of its own: the report is in the error's details.
		const report = async (cwd: string): Promise<HealthReport> => {
			const { details } = failed(await m.run(["doctor", "--json"], cwd)).error;
			return (details as { readonly report: HealthReport }).report;
		};
		const other = await report(web);
		expect(other.checks.filter((c) => c.status === "fail").map((c) => c.name)).not.toContain(
			"state",
		);
		expect(registry(other)).toMatchObject([
			{
				status: "warn",
				code: "malformed.yaml",
				message: expect.stringContaining(MESSAGE),
				fix: expect.stringContaining(`${join(atl, ".shipfr", "project.md")} line 2`),
				details: { project: { path: atl }, state: "invalid" },
			},
		]);

		const own = await report(atl);
		expect(own.checks.find((c) => c.name === "state")).toMatchObject({
			status: "fail",
			code: "malformed.yaml",
			fix: expect.stringContaining(`${join(atl, ".shipfr", "project.md")} line 2`),
		});
		expect(own.checks.find((c) => c.name === "registry")).toMatchObject({ status: "ok" });
	});

	it("works again once the line is gone, and the project can be unregistered before that", async () => {
		const { m, atl, web, pull } = await twoProjects();
		pull(".shipfr/project.md");
		const path = join(atl, ".shipfr", "project.md");
		const broken = readFileSync(path, "utf8");
		writeFileSync(path, broken.replace(`${LOOP}\n`, ""));
		expect((await m.run(["issue", "list"], atl)).stdout).toMatch(/^ATL {2}Atlas {2}\S+\n/);

		writeFileSync(path, broken);
		const args = ["project", "unregister", atl];
		worked(await m.run(args, web), args);
		const { projects } = success<ProjectList>(await m.run(["project", "list", "--json"], web)).data;
		expect(projects.map((p) => p.key)).toStrictEqual(["WEB"]);
	});

	it("is refused in a fresh clone, which registers nothing and changes nothing", async () => {
		const { m, web, upstream, pull } = await twoProjects();
		pull(".shipfr/project.md");
		expect((await m.run(["project", "unregister", "dev/atl"])).code).toBe(0);
		const fresh = join(m.home, "dev", "fresh");
		git(m.home, "clone", "-q", upstream, fresh);
		const before = snapshot(fresh);
		const registry = m.registry();

		const add = failed(await m.run(["project", "add", "--json"], fresh));
		expect(add.error).toMatchObject({
			code: "validation.failed",
			details: { diagnostics: [{ code: "malformed.yaml", line: 2 }] },
		});
		expect(m.registry()).toStrictEqual(registry);
		expect(snapshot(fresh)).toStrictEqual(before);
		worked(await m.run(["issue", "list"], web), ["issue", "list"]);
	});

	it("stops neither the service nor MCP", async () => {
		const { m, atl, web, pull } = await twoProjects();
		await startService(m);
		pull(".shipfr/project.md");

		const list = shipfr(["project", "list"], web, m);
		expect(list.code, list.stderr).toBe(0);
		expect(list.stdout).toContain(tilded("dev", "atl", ".shipfr", "project.md"));
		expect(shipfr(["issue", "list"], web, m)).toMatchObject({ code: 0, stderr: "" });
		expect(shipfr(["issue", "list"], atl, m)).toMatchObject({ code: 0, stderr: "" });

		expect(await mcpCall(m, web, "issue_list", {})).not.toHaveProperty("isError", true);
		const projects = JSON.stringify(await mcpCall(m, web, "project_list", {}));
		expect(projects).toContain("malformed.yaml");
		expect(projects).toContain(MESSAGE);
	});
});

describe("another file with a value that contains itself", () => {
	it("is named in its project, whose other files and commands work", async () => {
		const { m, atl, web, pull } = await twoProjects();
		const issue = ".shipfr/issues/ATL-9-write-the-readme.md";
		pull(issue);

		const list = await m.run(["issue", "list"], atl);
		worked(list, ["issue", "list"]);
		expect(list.stdout).toContain(`${issue}\n  error   line 2   Frontmatter YAML: ${MESSAGE}`);
		expect(list.stdout).toMatch(/^ATL-42 /m);
		for (const args of [
			["issue", "ready"],
			["issue", "show", "ATL-42"],
			["search", "trip"],
			["issue", "create", "--title", "Next"],
		]) {
			worked(await m.run(args, atl), args);
		}
		worked(await m.run(["issue", "list"], web), ["issue", "list"]);
	});

	it.each([
		"issues/ATL-90-x.md",
		"comments/019b3fa1-2ce8-7000-8000-0000000000c1.md",
		"milestones/m-1-x.md",
		"epics/epic-1-x.md",
		"cycles/cycle-1-x.md",
		"releases/release-1-x.md",
		"views/x.md",
		"workflows/x.md",
		"executions/019b3fa1-2ce8-7000-8000-0000000000c2.md",
		"reviews/019b3fa1-2ce8-7000-8000-0000000000c3.md",
		"evidence/019b3fa1-2ce8-7000-8000-0000000000c4.md",
		"requests/019b3fa1-2ce8-7000-8000-0000000000c5.md",
		"controls/019b3fa1-2ce8-7000-8000-0000000000c6.md",
		"git-links/019b3fa1-2ce8-7000-8000-0000000000c7.md",
	])("project check names .shipfr/%s and its line", async (name) => {
		const m = machine();
		const atlas = m.project("atlas");
		const path = join(atlas, ".shipfr", name);
		mkdirSync(join(path, ".."), { recursive: true });
		writeFileSync(path, `---\n${LOOP}\n---\n`);

		const check = await m.run(["project", "check"], atlas);
		expect(check.code).toBe(5);
		expect(check.stdout).toMatch(
			new RegExp(`invalid {2}\\.shipfr/${name} .*\\n {2}error {3}line 2 .*\\(malformed\\.yaml\\)`),
		);
	});

	it("a Backlog.md config.yml and task are named, and nothing is imported", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		await m.run(["project", "add"], atlas);
		const before = snapshot(atlas);
		const task = "tasks/atl-1 - Sign-in-by-email.md";
		for (const file of ["config.yml", task]) {
			const backlog = m.project("backlog-project", `backlog-${file.length}`);
			const path = join(backlog, file);
			if (file === task) withLoop(path);
			else writeFileSync(path, `${LOOP}\n${readFileSync(path, "utf8")}`);
			const flags = [["--dry-run"], ["--apply", "--source-revision", `sha256:${"0".repeat(64)}`]];
			// A task with problems is in the dry run's report; a config.yml with them refuses the import too.
			for (const flag of file === task ? flags.slice(0, 1) : flags) {
				const run = await m.run(["import", "backlog-md", backlog, ...flag], atlas);
				expect(run.stdout + run.stderr).toContain(MESSAGE);
				expect(run.stdout + run.stderr).not.toContain("(internal)");
				expect(snapshot(atlas)).toStrictEqual(before);
			}
		}
	});
});
