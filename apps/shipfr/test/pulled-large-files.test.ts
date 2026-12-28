import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine, NO_GIT_MAINTENANCE } from "./harness.ts";
import { alive, ranAs, serviceFiles, shipfr, startService } from "./service-harness.ts";

// SHIP-707: a file that arrives by `git pull` in one project never holds up another one, or the service. Each file
// here took the reads before it minutes, so a command got no answer in its 30 s and the harness ended it: no time is
// measured, every command only has to answer.

const lines = (count: number, line: (i: number) => string): string =>
	Array.from({ length: count }, (_, i) => line(i)).join("\n");

/** Two clones of Atlas, another project, and both of this machine's registered with a service running. */
async function pulledProject() {
	const m = machine();
	const git = (cwd: string, ...args: string[]): void => {
		const run = spawnSync(
			"git",
			["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...NO_GIT_MAINTENANCE, ...args],
			{
				cwd,
				encoding: "utf8",
				env: childEnv({
					PATH: process.env.PATH,
					HOME: m.home,
					GIT_CONFIG_NOSYSTEM: "1",
					GIT_CONFIG_GLOBAL: join(m.home, "no-gitconfig"),
				}),
			},
		);
		if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
	};
	const ran = (cwd: string, ...args: string[]): string => {
		const run = shipfr(args, cwd, m, { SHIPFR_ACTOR: "agent-1" });
		expect(run.code, ranAs(run)).toBe(0);
		return run.stdout;
	};
	const origin = m.folder("origin.git");
	const mine = m.folder("mine");
	const other = m.folder("other");
	git(origin, "init", "-q", "--bare", "-b", "main");
	git(mine, "init", "-q", "-b", "main");
	mkdirSync(join(mine, "docs"));
	writeFileSync(join(mine, "docs", "plan.md"), "# Plan\n");
	ran(mine, "project", "add", "--init", "--key", "ATL", "--name", "Atlas");
	ran(mine, "issue", "create", "--title", "One");
	ran(mine, "doc", "mount", "docs");
	ran(mine, "issue", "comment", "ATL-1", "Hello");
	ran(mine, "issue", "claim", "ATL-1", "--start");
	ran(other, "project", "add", "--init", "--key", "OTH", "--name", "Other");
	ran(other, "issue", "create", "--title", "Somewhere else");
	git(mine, "add", "-A");
	git(mine, "commit", "-qm", "start");
	git(mine, "remote", "add", "origin", origin);
	git(mine, "push", "-qu", "origin", "main");
	const theirs = join(m.home, "theirs");
	git(m.home, "clone", "-q", origin, theirs);
	const service = await startService(m);

	const theirFile = (path: string): string => readFileSync(join(theirs, path), "utf8");
	return {
		m,
		ran,
		mine,
		other,
		service,
		descriptor: theirFile(".shipfr/project.md"),
		theirFile,
		/** Their change to one file, committed, pushed and pulled here. */
		pull(path: string, text: string): void {
			mkdirSync(dirname(join(theirs, path)), { recursive: true });
			writeFileSync(join(theirs, path), text);
			git(theirs, "add", "-A");
			git(theirs, "commit", "-qm", `change ${path.slice(0, 40)}`);
			git(theirs, "push", "-q");
			git(mine, "pull", "-q");
		},
		only: (folder: string): string => {
			const [name] = readdirSync(join(theirs, folder)).filter((each) => each.endsWith(".md"));
			return `${folder}/${name}`;
		},
	};
}

type Pulled = Awaited<ReturnType<typeof pulledProject>>;

/**
 * The pulled project itself is read, and the other one answers through the service; then the service stops, that
 * project answers without it, and it starts.
 */
async function goesOn({ m, ran, mine, other, service }: Pulled): Promise<void> {
	expect(ran(mine, "issue", "list")).toContain("One");
	expect(ran(other, "issue", "list")).toContain("Somewhere else");
	const token = serviceFiles(m).read()?.token;
	ran(other, "service", "stop");
	expect(alive(service.pid)).toBe(false);
	expect(ran(other, "issue", "list")).toContain("Somewhere else");
	await startService(m);
	expect(serviceFiles(m).read()?.token).not.toBe(token);
	expect(ran(other, "issue", "list")).toContain("Somewhere else");
}

describe("another project and the service go on after a pull of", () => {
	it("a project file with very many keys", async () => {
		const p = await pulledProject();
		p.pull(
			".shipfr/project.md",
			p.descriptor.replace(/^---\n/, `---\n${lines(60_000, (i) => `x${i.toString(36)}:`)}\n`),
		);
		await goesOn(p);
	});

	it("a project file with very many mounts", async () => {
		const p = await pulledProject();
		const plain = p.descriptor.replace(/^documentation:.*\n(?: .*\n)*/m, "");
		const mounts = lines(28_000, (i) => `  - {key: m${i}, path: d${i}}`);
		p.pull(".shipfr/project.md", plain.replace(/^---\n/, `---\ndocumentation:\n${mounts}\n`));
		await goesOn(p);
	});

	it("an exclusion with many stars and a long file name", async () => {
		const p = await pulledProject();
		const excluded = p.descriptor.replace(
			/^( *)path: "?docs"?$/m,
			(line, space: string) => `${line}\n${space}exclude: ["${"*a".repeat(8)}*b"]`,
		);
		expect(excluded).not.toBe(p.descriptor);
		p.pull(`docs/${"a".repeat(200)}.md`, "# A\n");
		p.pull(".shipfr/project.md", excluded);
		p.ran(p.mine, "doc", "list");
		await goesOn(p);
	});

	it("a long document, a comment with very many empty lines, and an attempt with a very long line", async () => {
		const p = await pulledProject();
		p.pull("docs/notes.md", `# Notes\n\n${"- ".repeat(10_000)}x\n`);
		const comment = p.only(".shipfr/comments");
		p.pull(comment, p.theirFile(comment).replace("Hello", `Hello${"\n".repeat(130_000)}x`));
		const attempt = p.only(".shipfr/executions");
		p.pull(attempt, `${p.theirFile(attempt).trimEnd()}\n\n# a${" ".repeat(60_000)}b\n`);
		p.ran(p.mine, "issue", "show", "ATL-1");
		p.ran(p.mine, "issue", "comments", "ATL-1");
		await goesOn(p);
	});

	it("documents and an issue with very many brackets or deep lists, among links", async () => {
		const p = await pulledProject();
		const links = "[the plan](plan.md) and [[plan]]\n\n";
		p.pull("docs/brackets.md", `# Brackets\n\n${links}[a]: b\n\n${"[a][".repeat(200_000)}\n`);
		p.pull("docs/deep.md", `# Deep\n\n${links}${"- ".repeat(50_000)}x\n`);
		const issue = p.only(".shipfr/issues");
		p.pull(issue, `${p.theirFile(issue).trimEnd()}\n\n${links}${"[".repeat(500_000)}\n`);
		expect(p.ran(p.mine, "doc", "show", "docs/plan.md")).toContain("docs/brackets.md");
		p.ran(p.mine, "issue", "show", "ATL-1");
		p.ran(p.other, "search", "Somewhere", "--all");
		await goesOn(p);
	});
});

describe("search and the documents of a project go on after a pull of", () => {
	// SHIP-711, SHIP-639: found by the command that failed, in the project itself and over every project.
	it.each([
		["a document with a very deep quote", `# Odd\n\n${">".repeat(8000)} [plan](plan.md)\n`],
		["a document whose first heading is very long", `# ${"word ".repeat(94)}\n\nBelow.\n`],
		["one with that heading underlined", `${"word ".repeat(94)}\n===\n\nBelow.\n`],
	])("%s", async (_, text) => {
		const p = await pulledProject();
		p.pull("docs/odd.md", text);
		const answers = (): void => {
			for (const all of [[], ["--all"]]) {
				const cwd = all.length === 0 ? p.mine : p.other;
				expect(p.ran(cwd, "search", "Plan", ...all)).toContain("docs/plan.md");
				const listed = p.ran(cwd, "search", "--kind", "document", ...all);
				expect(listed).toContain("docs/plan.md");
				expect(listed).toContain("docs/odd.md");
			}
			expect(p.ran(p.mine, "search", "docs/odd.md")).toContain("docs/odd.md");
			expect(p.ran(p.mine, "doc", "show", "docs/plan.md")).toContain("Plan");
			p.ran(p.mine, "doc", "links");
			p.ran(p.mine, "issue", "show", "ATL-1");
		};
		answers();
		p.ran(p.mine, "service", "stop");
		answers();
		p.ran(p.mine, "index", "rebuild");
	});
});
