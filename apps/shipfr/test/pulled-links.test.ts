import { spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import process from "node:process";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { IssueCreate, IssueList, SearchResult, SiteExport } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { testPorts } from "../../../test/ports.ts";
import { skipped } from "../../../test/skips.ts";
import { failed, machine, NO_GIT_MAINTENANCE, type Run, success } from "./harness.ts";
import { bin } from "./service-harness.ts";

// SHIP-709, SHIP-712: a teammate's commit can put a symbolic link in place of a project's folder, and `git pull` checks
// it out as one. Real pulls between two clones, in a temporary HOME: what lies outside the project isn't read, listed,
// searched, exported or watched, the link is named with what to do, and set-ups that use links on purpose work on.

type M = ReturnType<typeof machine>;

const MARK = "PRIVATE-WORDS";
const NAME = "private-name";
/** Root reads every folder, whatever its mode, and Windows has no mode. */
const NO_MODES =
	process.platform === "win32" || process.getuid?.() === 0
		? "needs a folder's mode to keep its owner out"
		: undefined;

const RECORDS = [
	"issues",
	"comments",
	"reviews",
	"executions",
	"evidence",
	"git-links",
	"requests",
	"controls",
	"milestones",
	"epics",
	"cycles",
	"releases",
	"views",
	"workflows",
	"imports",
];

function git(m: M, cwd: string, ...args: string[]): void {
	const settings = ["user.name=t", "user.email=t@example.invalid", "core.symlinks=true"];
	const run = spawnSync(
		"git",
		[...settings.flatMap((setting) => ["-c", setting]), ...NO_GIT_MAINTENANCE, ...args],
		{
			cwd,
			env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
}

async function ok(m: M, args: string[], cwd: string): Promise<Run> {
	const run = await m.run(args, cwd);
	if (run.code !== 0) throw new Error(`${args.join(" ")}: ${run.stdout}${run.stderr}`);
	return run;
}

/** Every file below `folder`, by its path from there. */
function filesIn(folder: string): string[] {
	return readdirSync(folder, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => join(entry.parentPath, entry.name));
}

/**
 * dana's clone of a teammate's repository, a ShipFR project with a record of each kind and documents, registered and
 * searched; what the teammate's link leads to, `home/outside`, which holds a file of each kind with words of its own;
 * and `pull`, which commits a link in place of a folder and pulls it.
 */
async function cloned() {
	const m = machine();
	const upstream = m.project("atlas");
	await ok(m, ["project", "add"], upstream);
	mkdirSync(join(upstream, "docs", "deep"), { recursive: true });
	writeFileSync(join(upstream, "docs", "guide.md"), "# Guide\n\nSee ATL-42.\n");
	writeFileSync(join(upstream, "docs", "deep", "more.md"), "# More\n");
	for (const args of [
		["doc", "mount", "docs"],
		["issue", "comment", "ATL-42", "Tried a lighthouse", "--actor", "dana"],
		["issue", "ask", "ATL-42", "Which port?", "--actor", "agent"],
		["milestone", "create", "--title", "Trips"],
		["epic", "create", "--title", "Sign-in"],
		["cycle", "create", "--starts", "2026-12-01", "--ends", "2026-12-14"],
		["release", "create", "1.0.0"],
		["view", "save", "--name", "Open", "--status", "todo"],
	]) {
		await ok(m, args, upstream);
	}
	await ok(m, ["project", "unregister", "ATL"], upstream);
	git(m, upstream, "init", "-q", "-b", "main");
	git(m, upstream, "add", "-A");
	git(m, upstream, "commit", "-qm", "start");

	const outside = join(m.home, "outside");
	cpSync(join(upstream, ".shipfr"), join(outside, ".shipfr"), { recursive: true });
	cpSync(join(upstream, "docs"), join(outside, "docs"), { recursive: true });
	for (const file of filesIn(outside)) {
		const text = readFileSync(file, "utf8");
		writeFileSync(file, `${text.replace(/^(title|name): .*$/m, `$1: "${MARK}"`)}\n${MARK}\n`);
	}
	for (const folder of [...RECORDS.map((each) => join(".shipfr", each)), "docs"]) {
		mkdirSync(join(outside, folder), { recursive: true });
		writeFileSync(join(outside, folder, `${NAME}.md`), `---\ntitle: "${MARK}"\n---\n${MARK}\n`);
	}

	const clone = join(m.folder("work"), "atlas");
	git(m, m.home, "clone", "-q", upstream, clone);
	await ok(m, ["project", "add"], clone);
	await ok(m, ["search", "lighthouse"], clone);
	const pull = (linked: string, absolute = false): string => {
		const target = join(outside, linked);
		const text = absolute ? target : relative(dirname(join(clone, linked)), target);
		rmSync(join(upstream, linked), { recursive: true, force: true });
		symlinkSync(text, join(upstream, linked), "dir");
		git(m, upstream, "add", "-A");
		git(m, upstream, "commit", "-qm", "tools");
		git(m, clone, "pull", "-q");
		return text;
	};
	return { m, upstream, clone, outside, pull };
}

/** Every command that reads a project. */
const READS: readonly (readonly string[])[] = [
	["issue", "list"],
	["issue", "show", "ATL-42"],
	["issue", "context", "ATL-42"],
	["issue", "ready"],
	["search", "ATL-42"],
	["doc", "list"],
	["doc", "show", "docs/guide.md"],
	["milestone", "list"],
	["epic", "list"],
	["cycle", "list"],
	["release", "list"],
	["view", "list"],
	["request", "list"],
	["execution", "list"],
	["workflow", "show"],
	["project", "list"],
	["project", "show"],
	["project", "check"],
	["index", "status"],
	["doctor"],
	["prune", "--dry-run"],
];

describe("a pulled link out of the project", () => {
	it.each(
		[".shipfr", ...RECORDS.map((folder) => `.shipfr/${folder}`)].flatMap((linked) => [
			{ linked, absolute: false },
			...(linked === ".shipfr" || linked === ".shipfr/issues" ? [{ linked, absolute: true }] : []),
		]),
	)(
		"in place of $linked (absolute: $absolute): nothing behind it is told, and it is named",
		async ({ linked, absolute }) => {
			const { m, clone, pull } = await cloned();
			const text = pull(linked, absolute);
			const said: string[] = [];
			for (const args of READS) {
				for (const json of [[], ["--json"]]) {
					const run = await m.run([...args, ...json], clone);
					const out = run.stdout + run.stderr;
					expect(out, `${args.join(" ")} ${json}`).not.toContain(MARK);
					expect(out, `${args.join(" ")} ${json}`).not.toContain(NAME);
					said.push(out);
				}
			}
			const found = await m.run(["search", MARK, "--json"], clone);
			if (found.code === 0) expect(success<SearchResult>(found).data.total).toBe(0);
			const exports = m.folder("exports");
			await m.run(["export", "bundle", "--output", join(exports, "bundle")], clone);
			await m.run(["export", "archive", "--output", join(exports, "atlas.zip")], clone);
			await m.run(["export", "site", "--output", join(exports, "site")], clone);
			for (const file of filesIn(exports)) {
				expect(readFileSync(file).includes(MARK), file).toBe(false);
				expect(file).not.toContain(NAME);
			}
			const doctor = await m.run(["doctor", "--json"], clone);
			const told = [...said, doctor.stdout].join("\n");
			expect(told).toContain(`${linked} is a symbolic link that leads out of the project, to `);
			expect(told).toContain(JSON.stringify(text).slice(1, -1));
			expect(told).toContain("Put the folder or file itself in the link's place");
		},
	);

	it("says it in one step, and works again once the folder is back", async () => {
		const { m, upstream, clone, pull } = await cloned();
		const text = pull(".shipfr/issues");
		const { error } = failed(await m.run(["issue", "list", "--json"], clone));
		expect(error).toMatchObject({
			code: "io.failure",
			message: `.shipfr/issues at ${clone} can't be read: .shipfr/issues is a symbolic link that leads out of the project, to "${text}", so ShipFR reads nothing through it. Put the folder or file itself in the link's place, or work in the folder the link leads to.`,
		});
		git(m, upstream, "revert", "--no-edit", "HEAD");
		git(m, clone, "pull", "-q");
		const listed = success<IssueList>(await m.run(["issue", "list", "--json"], clone));
		expect(listed.data.issues.length).toBeGreaterThan(1);
	});

	it("leaves out a documents folder inside a mount, and an image, and names the document's link", async () => {
		const { m, clone, pull } = await cloned();
		pull("docs/deep");
		const listed = await ok(m, ["doc", "list", "--json"], clone);
		expect(listed.stdout).toContain("docs/guide.md");
		expect(listed.stdout).not.toContain("docs/deep");
		const shown = await m.run(["doc", "show", "docs/deep/more.md", "--json"], clone);
		expect(shown.code).not.toBe(0);
		expect(shown.stdout).not.toContain(MARK);
	});

	it.each(["epics", "cycles", "releases"])(
		"in place of %s is named by export site, whose pages then lack what an issue is in",
		async (folder) => {
			const { m, clone, pull } = await cloned();
			const ids = { epics: "epic-1", cycles: "cycle-1", releases: "1.0.0" };
			const flag = { epics: "--epic", cycles: "--cycle", releases: "--release" };
			const key = folder as keyof typeof ids;
			await ok(m, ["issue", "edit", "ATL-42", flag[key], ids[key]], clone);
			const text = pull(`.shipfr/${folder}`);
			const out = join(m.folder("exports"), "site");
			const run = await ok(m, ["export", "site", "--all-issues", "--output", out, "--json"], clone);
			const said = `.shipfr/${folder} is a symbolic link that leads out of the project, to "${text}"`;
			const { warnings } = success<SiteExport>(run).meta;
			expect(warnings.filter(({ message }) => message.includes(said))).toHaveLength(1);
			for (const file of filesIn(out)) expect(readFileSync(file).includes(MARK), file).toBe(false);
		},
	);

	it("takes a linked folder's rows out of the index", async () => {
		const { m, clone, pull } = await cloned();
		const hits = async () =>
			success<SearchResult>(await m.run(["search", "lighthouse", "--json"], clone));
		expect((await hits()).data.total).toBe(1);
		pull(".shipfr/comments");
		const after = await hits();
		expect(after.data.total).toBe(0);
		expect(after.meta.warnings).toEqual([
			expect.objectContaining({
				code: "file.unreadable",
				message: expect.stringContaining(".shipfr/comments is a symbolic link"),
			}),
		]);
		const status = await ok(m, ["index", "status", "--json"], clone);
		expect(JSON.parse(status.stdout)).toMatchObject({ data: { projects: [{ state: "fresh" }] } });
	});

	it.skipIf(NO_MODES !== undefined)(
		skipped("keeps the rows of a folder that can't be listed for a moment", NO_MODES),
		async () => {
			const { m, clone } = await cloned();
			for (const [folder, query] of [
				["comments", "lighthouse"],
				["issues", "ATL-42"],
			] as const) {
				const path = join(clone, ".shipfr", folder);
				const hits = async () =>
					success<SearchResult>(await m.run(["search", query, "--json"], clone)).data.total;
				const before = await hits();
				expect(before).toBeGreaterThan(0);
				chmodSync(path, 0o000);
				try {
					expect(await hits(), folder).toBe(before);
				} finally {
					chmodSync(path, 0o755);
				}
				expect(await hits(), folder).toBe(before);
			}
		},
	);

	it("is refused by project add in a folder whose .shipfr is one, naming it", async () => {
		const { m, clone, pull } = await cloned();
		await ok(m, ["project", "unregister", "ATL"], clone);
		pull(".shipfr");
		for (const args of [
			["project", "add"],
			["project", "add", "--init", "--key", "NEW"],
			["issue", "list"],
			["project", "check"],
		]) {
			const { error } = failed(await m.run([...args, "--json"], clone));
			expect(`${error.message} ${error.hint}`, args.join(" ")).toContain(
				".shipfr is a symbolic link that leads out of the project",
			);
			expect(`${error.message} ${error.hint}`, args.join(" ")).toContain("work in the folder");
		}
	});
});

const clients: Client[] = [];
afterEach(async () => {
	for (const client of clients.splice(0)) await client.close().catch(() => undefined);
});

describe("a pull under an agent's MCP server", () => {
	it.each([".shipfr", ".shipfr/issues", ".shipfr/milestones", ".shipfr/comments"])(
		"tells the agent nothing from behind a linked %s",
		async (linked) => {
			const { m, clone, pull } = await cloned();
			const client = new Client({ name: "shipfr-test", version: "0" });
			await client.connect(
				new StdioClientTransport({
					command: process.execPath,
					args: [bin, "mcp", "start"],
					cwd: clone,
					env: childEnv({
						PATH: process.env.PATH ?? "",
						HOME: m.home,
						SHIPFR_HOME: m.data,
						SHIPFR_SERVICE_PORT: String(testPorts()[0]),
					}),
					stderr: "ignore",
				}),
			);
			clients.push(client);
			const said = async (): Promise<string> => {
				const calls: readonly (readonly [string, Record<string, unknown>])[] = [
					["issue_list", {}],
					["issue_show", { issue: "ATL-42" }],
					["issue_context", { issue: "ATL-42" }],
					["issue_comments", { issue: "ATL-42" }],
					["milestone_list", {}],
					["search", { query: "lighthouse" }],
					["search", { query: "ATL-42" }],
					["doc_show", { document: "docs/guide.md" }],
					["project_show", {}],
				];
				const texts: string[] = [];
				for (const [name, args] of calls) {
					texts.push(JSON.stringify(await client.callTool({ name, arguments: args })));
				}
				return texts.join("\n");
			};
			expect(await said()).toContain("lighthouse");
			pull(linked);
			const told = await said();
			expect(told).not.toContain(MARK);
			expect(told).not.toContain(NAME);
			expect(told).toContain(`${linked} is a symbolic link that leads out of the project`);
			expect(told).toContain("work in the folder the link leads to");
		},
	);
});

describe("links a person sets up on purpose", () => {
	/** Lists, shows, creates, claims and searches in `cwd`; returns the new issue's ID. */
	async function works(m: M, cwd: string, title: string): Promise<string> {
		expect(
			success<IssueList>(await m.run(["issue", "list", "--json"], cwd)).data.issues.length,
		).toBeGreaterThan(0);
		const made = await m.run(["issue", "create", "--title", title, "--json"], cwd);
		const id = success<IssueCreate>(made).data.issue.id ?? "";
		await ok(m, ["issue", "claim", id, "--actor", "agent"], cwd);
		await ok(m, ["issue", "comment", id, "Went on", "--actor", "agent"], cwd);
		await ok(m, ["issue", "release", id, "--actor", "agent"], cwd);
		const found = success<SearchResult>(await m.run(["search", title, "--json"], cwd));
		expect(found.data.hits.map((hit) => JSON.stringify(hit)).join()).toContain(id);
		expect(found.meta.warnings).toEqual([]);
		return id;
	}

	it("works in a home that is a link into a repository, with a second repository bound to a project", async () => {
		const m = machine();
		const tracker = m.folder("code/tracker");
		git(m, tracker, "init", "-q", "-b", "main");
		symlinkSync(tracker, join(m.home, "ShipFR"), "dir");
		await ok(m, ["project", "create", "APP", "--name", "App"], m.home);
		const spelled = join(
			m.home,
			"ShipFR",
			readdirSync(tracker).filter((n) => !n.startsWith("."))[0] ?? "",
		);
		const real = realpathSync.native(spelled);
		await ok(m, ["issue", "create", "--title", "First"], real);
		// Documents reached by an absolute link, spelled through the home and by its real path.
		mkdirSync(join(real, "kept", "guide"), { recursive: true });
		mkdirSync(join(real, "notes"));
		writeFileSync(join(real, "kept", "guide", "one.md"), "# One\n");
		symlinkSync(join(spelled, "kept", "guide"), join(real, "notes", "spelled"), "dir");
		await ok(m, ["doc", "mount", "kept"], real);
		// The repository that holds the project's records, and one bound to it.
		const code = m.folder("code/app");
		git(m, code, "init", "-q", "-b", "main");
		await ok(m, ["project", "bind", "--project", "APP", "--no-remote"], code);

		await works(m, real, "From the folder");
		await works(m, spelled, "Through the home");
		await works(m, code, "From the bound one");
		const doctor = await m.run(["doctor", "--json"], real);
		expect(doctor.stdout).not.toContain("symbolic link");
		expect((await ok(m, ["doc", "list", "--json"], spelled)).stdout).toContain("kept/guide/one.md");
	});

	it("follows an absolute link spelled through a home that is a link, for documents and records", async () => {
		const m = machine();
		const tracker = m.folder("code/tracker");
		symlinkSync(tracker, join(m.home, "ShipFR"), "dir");
		await ok(m, ["project", "create", "APP", "--name", "App"], m.home);
		const name = readdirSync(tracker).filter((n) => !n.startsWith("."))[0] ?? "";
		const spelled = join(m.home, "ShipFR", name);
		const real = join(tracker, name);
		await ok(m, ["issue", "create", "--title", "First"], real);
		const kept = join(real, "kept");
		mkdirSync(kept);
		for (const folder of [".shipfr/issues", "docs"]) {
			mkdirSync(join(real, folder), { recursive: true });
			cpSync(join(real, folder), join(kept, folder), { recursive: true });
			rmSync(join(real, folder), { recursive: true });
			symlinkSync(join(spelled, "kept", folder), join(real, folder), "dir");
		}
		writeFileSync(join(kept, "docs", "one.md"), "# One\n");
		await works(m, real, "Kept inside");
		const listed = await ok(m, ["doc", "list", "--json"], real);
		expect(listed.stdout).not.toContain("outside_root");
	});

	it("goes on in a worktree whose .shipfr links to the main checkout's: reads, writes and claims", async () => {
		const m = machine();
		const main = m.project("atlas");
		git(m, main, "init", "-q", "-b", "main");
		git(m, main, "add", "-A");
		git(m, main, "commit", "-qm", "start");
		await ok(m, ["project", "add"], main);
		const worktree = join(m.home, "dev", "atlas-side");
		git(m, main, "worktree", "add", "-q", worktree, "-b", "side");
		await works(m, worktree, "With its own");
		rmSync(join(worktree, ".shipfr"), { recursive: true });
		symlinkSync(join(main, ".shipfr"), join(worktree, ".shipfr"), "dir");
		const id = await works(m, worktree, "With a link");
		expect(readdirSync(join(main, ".shipfr", "issues")).join()).toContain(id);
		expect(existsSync(join(worktree, ".shipfr", "issues", "nothing"))).toBe(false);
	});
});
