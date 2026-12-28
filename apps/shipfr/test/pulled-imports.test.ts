import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import type { BacklogImportReport } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, NO_GIT_MAINTENANCE, snapshot, success } from "./harness.ts";

// SHIP-511: a cloned repository's Backlog.md folder can hold a symbolic link in place of a folder of records. Real
// clones in a temporary HOME: the import brings in nothing from outside, writes nothing, and names the link.

const MARK = "PRIVATE-WORDS";

type M = ReturnType<typeof machine>;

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

function put(path: string, text: string): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}

const CONFIG =
	'project_name: "Shop"\ntask_prefix: "task"\nstatuses: ["To Do", "In Progress", "Done"]\n';
const record = (id: string, title: string): string =>
	`---\nid: ${id}\ntitle: ${title}\nstatus: To Do\ncreated_date: '2026-09-20 12:00'\n---\n\n${title}\n`;

/** A Backlog.md folder with a task, a document and an archived task, each titled `title`. */
function backlogAt(folder: string, title: string): void {
	put(join(folder, "tasks", "task-1 - One.md"), record("TASK-1", title));
	put(join(folder, "docs", "doc-9 - Plan.md"), record("doc-9", title));
	put(join(folder, "archive", "tasks", "task-7 - Old.md"), record("TASK-7", title));
}

/**
 * A project SHOP with a `docs` mount, `private/backlog` with words of its own, and `clone`: commits what `change` makes
 * of a teammate's repository (`backlog/` with its `config.yml`) and clones it to `repo`.
 */
async function setUp() {
	const m = machine();
	expect((await m.run(["project", "create", "SHOP", "--name", "Shop"])).code).toBe(0);
	const shop = join(m.home, "ShipFR", "shop");
	mkdirSync(join(shop, "docs"), { recursive: true });
	const mounted = await m.run(["doc", "mount", "docs", "--project", "SHOP", "--json"]);
	if (mounted.code !== 0) expect(mounted.stdout).toContain("already");
	const outside = join(m.home, "private", "backlog");
	backlogAt(outside, MARK);
	put(join(m.home, "private", "backlog.config.yml"), CONFIG);
	const clone = (change: (upstream: string) => void): void => {
		const upstream = join(m.home, "upstream");
		backlogAt(join(upstream, "backlog"), "Ours");
		put(join(upstream, "backlog", "config.yml"), CONFIG);
		change(upstream);
		git(m, upstream, "init", "-q", "-b", "main");
		git(m, upstream, "add", "-A");
		git(m, upstream, "commit", "-qm", "start");
		git(m, m.home, "clone", "-q", upstream, join(m.home, "repo"));
	};
	const run = (folder: string, ...flags: string[]) =>
		m.run(["import", "backlog-md", folder, "--project", "SHOP", ...flags]);
	return { m, shop, outside, clone, run };
}

/** Puts a link at `at` to `to`, as a relative one, moving what is there out of the repository. */
function link(at: string, to: string): string {
	const text = relative(dirname(at), to);
	renameSync(at, join(dirname(dirname(at)), "..", `${Date.now()}-was`));
	symlinkSync(text, at, "dir");
	return text;
}

describe("an import from a cloned repository's Backlog.md folder", () => {
	it.each([
		{ linked: "docs", path: "docs" },
		{ linked: "tasks", path: "tasks" },
		{ linked: "archive", path: "archive/tasks" },
	])(
		"refuses a linked $linked by name, in the dry run and the import",
		async ({ linked, path }) => {
			const { m, shop, outside, clone, run } = await setUp();
			let text = "";
			clone((upstream) => {
				text = link(join(upstream, "backlog", linked), join(outside, linked));
			});
			const before = snapshot(shop);
			const dry = failed(await run("repo/backlog", "--dry-run", "--json"));
			expect(dry.error.code).toBe("import.records_invalid");
			const report = dry.error.details?.report as BacklogImportReport;
			const said = `${path} was not read: ${linked} is a symbolic link that leads out of the Backlog.md folder, to "${text}", so the import reads nothing through it. Put the folder itself in the link's place, then import again.`;
			expect(report.invalid).toMatchObject([
				{ diagnostics: [{ code: "import.source_invalid", message: said }] },
			]);
			const revision = report.source.revision;
			const runs = [
				await run("repo/backlog", "--dry-run"),
				await run("repo/backlog", "--apply", "--source-revision", revision),
			];
			for (const { code, stdout, stderr } of runs) {
				expect(code).toBe(5);
				expect((stdout + stderr).split(said)).toHaveLength(2);
				expect(stdout + stderr).not.toContain(MARK);
			}
			const checked = await run("repo/backlog", "--verify");
			expect(checked.code).toBe(5);
			expect(checked.stdout).toContain(path);
			expect(checked.stdout + checked.stderr).not.toContain(MARK);
			expect(snapshot(shop)).toStrictEqual(before);
			expect(existsSync(join(m.home, "private"))).toBe(true);
		},
	);

	it("reads no backlog folder outside the project's root it was given, linked or named", async () => {
		const { shop, outside, clone, run } = await setUp();
		clone((upstream) => {
			renameSync(join(upstream, "backlog", "config.yml"), join(upstream, "backlog.config.yml"));
			link(join(upstream, "backlog"), outside);
		});
		const before = snapshot(shop);
		const linked = await run("repo", "--dry-run", "--json");
		expect(failed(linked).error).toMatchObject({
			code: "import.source_invalid",
			message: `repo can't be imported: its backlog folder can't be read: backlog is a symbolic link that leads out of the project, to "${join("..", "private", "backlog")}", so ShipFR reads nothing through it.`,
			hint: expect.stringContaining("in the link's place"),
		});
		put(
			join(shop, "..", "..", "repo", "backlog.config.yml"),
			`${CONFIG}backlog_directory: "../private/backlog"\n`,
		);
		const named = await run("repo", "--dry-run", "--json");
		expect(failed(named).error.message).toContain(
			"names the backlog folder ../private/backlog, which is not a folder beside it",
		);
		expect(linked.stdout + named.stdout).not.toContain(MARK);
		expect(snapshot(shop)).toStrictEqual(before);
	});

	it("imports through a link that stays inside the folder, as before", async () => {
		const { shop, clone, run } = await setUp();
		clone((upstream) => {
			renameSync(join(upstream, "backlog", "docs"), join(upstream, "backlog", "handbook"));
			symlinkSync("handbook", join(upstream, "backlog", "docs"), "dir");
		});
		const { data } = success<BacklogImportReport>(await run("repo/backlog", "--dry-run", "--json"));
		const applied = await run("repo/backlog", "--apply", "--source-revision", data.source.revision);
		expect(applied.code).toBe(0);
		const docs = readdirSync(join(shop, "docs"), { recursive: true }).map(String);
		const plan = docs.find((name) => /plan|ours/i.test(name)) ?? "";
		expect(readFileSync(join(shop, "docs", plan), "utf8")).toContain("Ours");
	});
});
