import { createHash } from "node:crypto";
import {
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
	BundleImportApplied,
	BundleImportCheck,
	BundleImportInit,
	BundleImportReport,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { diedAt } from "./crash-point.ts";
import { failed, machine, success } from "./harness.ts";
import { endOf, ranAs, shipfr, startService } from "./service-harness.ts";

// ADR 0034, SHIP-357.7: `shipfr import markdown` imports a folder of Markdown files (an issue per file), one file split
// by heading, and a TODO split by task item, with the bundle readers' modes: --init, the dry run, --apply and
// --verify. The source is never written: it is hashed around every step. A second run is refused; a killed apply
// resumes.

type M = ReturnType<typeof machine>;

const entry = fileURLToPath(new URL("./crash-entry.ts", import.meta.url));

/** A folder of notes: frontmatter keys, a heading as title, a link to another note by its relative path. */
const NOTES: Record<string, string> = {
	"auth/rotate-keys.md": [
		"---",
		"status: Open",
		"priority: high",
		"tags: [auth, ops]",
		"parent: ../harden.md",
		"---",
		"",
		"# Rotate the keys",
		"",
		"Rotate every key, then check.",
		"",
	].join("\n"),
	"harden.md": "---\nstatus: Doing\n---\n# Harden ops\n\nThe epic.\n",
	".drafts/not-this.md": "# Skipped: under a dot folder\n",
};

/** One plan split by `##`, the first section opening with key lines, the second with none; the intro is the preamble. */
const PLAN = [
	"# Q1 plan",
	"",
	"What we ship this quarter.",
	"",
	"## Ship the importer",
	"Status: doing",
	"Labels: import, cli",
	"",
	"Build it on the pipeline.",
	"",
	"## Write the docs",
	"",
	"The reader and the recipes.",
	"",
].join("\n");

const TODO = [
	"# TODO",
	"",
	"- [ ] Rotate the keys",
	"  Every key, then check.",
	"- [x] Renew the cert",
	"- [ ] Move backups",
	"",
].join("\n");

async function setUp(): Promise<{ m: M; work: string; imports: string }> {
	const m = machine();
	const work = join(m.home, "work");
	for (const [path, text] of Object.entries(NOTES)) {
		mkdirSync(join(work, "notes", path, ".."), { recursive: true });
		writeFileSync(join(work, "notes", path), text);
	}
	writeFileSync(join(work, "plan.md"), PLAN);
	// Symbolic links in the notes, to a file and to a folder: never followed, and named in every mode.
	symlinkSync(join(work, "plan.md"), join(work, "notes", "link.md"));
	mkdirSync(join(work, "team-notes"));
	writeFileSync(join(work, "team-notes", "shared.md"), "---\nstatus: Open\n---\n# Not imported\n");
	symlinkSync(join(work, "team-notes"), join(work, "notes", "shared"));
	writeFileSync(join(work, "TODO.md"), TODO);
	expect((await m.run(["project", "create", "OPS", "--name", "Ops"])).code).toBe(0);
	return { m, work, imports: join(m.home, "ShipFR", "ops", ".shipfr", "imports") };
}

/** Every byte of the source folder, as one hash: the import must never change it. */
function sourceHash(work: string): string {
	const hash = createHash("sha256");
	const walk = (folder: string, prefix: string): void => {
		for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) =>
			a.name < b.name ? -1 : 1,
		)) {
			const path = join(folder, entry.name);
			if (entry.isSymbolicLink()) hash.update(`${prefix}${entry.name} -> ${readlinkSync(path)}\n`);
			else if (entry.isDirectory()) walk(path, `${prefix}${entry.name}/`);
			else hash.update(`${prefix}${entry.name}\n`).update(readFileSync(path)).update("\n");
		}
	};
	walk(work, "");
	return hash.digest("hex");
}

function decide(path: string, pairs: Record<string, string>): void {
	let text = readFileSync(path, "utf8");
	for (const [key, target] of Object.entries(pairs)) {
		const before = `"${key}": "?"`;
		if (!text.includes(before)) throw new Error(`${path} has no ${before}`);
		text = text.replace(before, `"${key}": "${target}"`);
	}
	writeFileSync(path, text);
}

const applyArgs = (report: BundleImportReport, inUse: boolean): string[] => [
	"--apply",
	"--source-revision",
	report.source.revision,
	"--config-revision",
	report.config.revision,
	...(inUse ? ["--plan-revision", report.plan_revision] : []),
	"--json",
];

describe("shipfr import markdown", () => {
	it("imports the three fixtures, by file, heading and task: --init, dry run, apply, verify; the source never written (AC-1, AC-2)", async () => {
		const { m, work, imports } = await setUp();
		const source = sourceHash(work);
		const same = (): void => expect(sourceHash(work)).toBe(source);

		// A folder: an issue per file.
		const notes = ["import", "markdown", "notes", "--project", "OPS"];
		const init = await m.run([...notes, "--init"], work);
		expect(init.code).toBe(0);
		expect(init.stdout).toContain("Wrote .shipfr/imports/markdown.md for notes into OPS.");
		expect(init.stdout).toMatch(/Reader +markdown, through the config file's keys/);
		expect(init.stdout).toMatch(/KEY +MAPS TO +RECORDS +SAMPLES/);
		expect(init.stdout).toMatch(/parent +parent +1 +\.\.\/harden\.md/);
		expect(init.stdout).toMatch(
			/Not read +2 entries: link\.md \(it is a symbolic link, which the import doesn't follow\), shared \(it is a symbolic link, which the import doesn't follow\)/,
		);
		same();
		const config = join(imports, "markdown.md");
		expect(readFileSync(config, "utf8")).toContain("split: file #");
		decide(config, { Open: "todo", Doing: "in_progress" });
		const report = success<BundleImportReport>(
			await m.run([...notes, "--dry-run", "--json"], work),
		).data;
		expect(report.files.map((f) => [f.id, f.source])).toStrictEqual([
			["OPS-1", "auth/rotate-keys.md"],
			["OPS-2", "harden.md"],
		]);
		expect(report.source.skipped?.map((e) => e.path)).toStrictEqual(["link.md", "shared"]);
		expect(report.lossy.find((l) => l.item === "unread")?.values).toStrictEqual([
			"link.md (it is a symbolic link, which the import doesn't follow)",
			"shared (it is a symbolic link, which the import doesn't follow)",
		]);
		same();
		const applied = success<BundleImportApplied>(
			await m.run([...notes, ...applyArgs(report, false)], work),
		);
		expect(applied.command).toBe("import.markdown");
		expect(applied.data.written).toBe(2);
		same();
		const rotate = await m.run(["issue", "show", "OPS-1", "--project", "OPS"], work);
		expect(rotate.stdout).toContain("Rotate the keys");
		expect(rotate.stdout).toMatch(/Parent +OPS-2 +Harden ops/);
		const check = await m.run([...notes, "--verify"], work);
		expect(check.code).toBe(0);
		expect(check.stdout).toContain("Not compared (2 entries)");
		expect(check.stdout).toContain(
			"shared (it is a symbolic link, which the import doesn't follow)",
		);
		expect(check.stdout).toContain(
			"No differences: every issue and milestone is what the import makes of the Markdown source.",
		);
		same();
		const rerun = failed(await m.run([...notes, "--dry-run", "--json"], work));
		expect(rerun.error.code).toBe("conflict.already_imported");
		same();

		// One file by heading, into the project now in use.
		const plan = ["import", "markdown", "plan.md", "--project", "OPS", "--name", "plan"];
		expect((await m.run([...plan, "--init"], work)).code).toBe(0);
		const planConfig = readFileSync(join(imports, "plan.md"), "utf8");
		expect(planConfig).toContain("split: heading #");
		expect(planConfig).toContain('  "Status": "status" # 1 record, by name\n');
		// Write the docs has no Status line: the word open, the workflow's first state (ADR 0034, as built).
		expect(planConfig).toContain('  "open": "todo" # 1 record, the first state\n');
		decide(join(imports, "plan.md"), { doing: "in_progress" });
		const planReport = success<BundleImportReport>(
			await m.run([...plan, "--dry-run", "--json"], work),
		).data;
		expect(planReport.files.map((f) => [f.id, f.source, f.status])).toStrictEqual([
			["OPS-3", "plan.md#1", "in_progress"],
			["OPS-4", "plan.md#2", "todo"],
		]);
		expect(planReport.lossy.find((l) => l.item === "preamble")?.values).toStrictEqual([
			"plan.md (2 lines)",
		]);
		success(await m.run([...plan, ...applyArgs(planReport, true)], work));
		expect(
			success<BundleImportCheck>(await m.run([...plan, "--verify", "--json"], work)).data.equal,
		).toBe(true);
		same();

		// A TODO by task: --init sees task items and no headings to split at.
		const todo = ["import", "markdown", "TODO.md", "--project", "OPS", "--name", "todo"];
		const todoInit = success<BundleImportInit>(await m.run([...todo, "--init", "--json"], work));
		expect(todoInit.data.undecided).toStrictEqual([]);
		const todoConfig = readFileSync(join(imports, "todo.md"), "utf8");
		expect(todoConfig).toContain("split: task #");
		expect(todoConfig).toContain('  "unchecked": "todo" # 2 records, the first state\n');
		expect(todoConfig).toContain('  "checked": "done" # 1 record, the first done state\n');
		const todoReport = success<BundleImportReport>(
			await m.run([...todo, "--dry-run", "--json"], work),
		).data;
		expect(todoReport.files.map((f) => [f.id, f.status])).toStrictEqual([
			["OPS-5", "todo"],
			["OPS-6", "done"],
			["OPS-7", "todo"],
		]);
		success(await m.run([...todo, ...applyArgs(todoReport, true)], work));
		const rotateTask = await m.run(["issue", "show", "OPS-5", "--project", "OPS"], work);
		expect(rotateTask.stdout).toContain("  Every key, then check.");
		expect(
			success<BundleImportCheck>(await m.run([...todo, "--verify", "--json"], work)).data.equal,
		).toBe(true);
		same();
	});

	it("resumes an apply killed mid-way, and refuses a second run (AC-2)", async () => {
		const { m, work, imports } = await setUp();
		const source = sourceHash(work);
		// The real binary, as a person runs it after a kill (crash.test.ts does the same).
		const run = (args: readonly string[]) => {
			const ran = shipfr(args, work, m);
			return { ...ran, code: ran.code ?? -1 };
		};
		const todo = ["import", "markdown", "TODO.md", "--project", "OPS"];
		expect(run([...todo, "--init"]).code).toBe(0);
		const first = success<BundleImportReport>(run([...todo, "--dry-run", "--json"])).data;
		// Killed as its first file lands: the origin is recorded, the issues are not all written.
		const apply = [...todo, ...applyArgs(first, false)];
		const killed = shipfr(apply, work, m, { SHIPFR_TEST_CRASH: "renamed" }, entry);
		expect(diedAt(endOf(killed), "renamed", process.platform), ranAs(killed)).toBe(true);
		expect(readFileSync(join(imports, "markdown.md"), "utf8")).toContain("started_at");
		const again = success<BundleImportReport>(run([...todo, "--dry-run", "--json"])).data;
		expect(again.resumes).toBe(true);
		expect(again.files.map((f) => f.id)).toStrictEqual(first.files.map((f) => f.id));
		const resumed = success<BundleImportApplied>(run([...todo, ...applyArgs(again, false)]));
		expect(resumed.data.resumed).toBe(true);
		expect(success<BundleImportCheck>(run([...todo, "--verify", "--json"])).data.equal).toBe(true);
		expect(failed(run([...todo, "--dry-run", "--json"])).error.code).toBe(
			"conflict.already_imported",
		);
		expect(sourceHash(work)).toBe(source);
	});

	it("imports through the service over POST /v1/importFile, and refuses what isn't Markdown, writing nothing", async () => {
		const { m, work } = await setUp();
		writeFileSync(join(work, "notes.txt"), "not Markdown\n");
		const refused = failed(
			await m.run(
				["import", "markdown", "notes.txt", "--project", "OPS", "--init", "--json"],
				work,
			),
		);
		expect(refused.error.code).toBe("import.source_invalid");
		expect(refused.error.message).toContain(
			"it is not a Markdown file (.md or .markdown) or a folder",
		);
		await startService(m);
		const via = (args: readonly string[]) => {
			const run = shipfr(args, work, m);
			return { ...run, code: run.code ?? -1 };
		};
		const todo = ["import", "markdown", "TODO.md", "--project", "OPS"];
		expect(via([...todo, "--init"]).code).toBe(0);
		const report = success<BundleImportReport>(via([...todo, "--dry-run", "--json"])).data;
		success(via([...todo, ...applyArgs(report, false)]));
		expect(success<BundleImportCheck>(via([...todo, "--verify", "--json"])).data.equal).toBe(true);
	});
});
