import { cpSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	BacklogImportApplied,
	BacklogImportCheck,
	BacklogImportReport,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { readOnlyFolder } from "../../../test/read-only-folder.ts";
import { failed, machine, snapshot, success } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { pasted } from "./tilde.ts";

// SHIP-282.10: `shipfr import backlog <folder> --apply` writes what the dry run reported into an empty project, all
// or nothing and once; `--verify` maps every imported record back to Backlog.md form and compares it with the source.

type M = ReturnType<typeof machine>;

/** A project made with `project create` in the machine's home, and a copy of the Backlog.md fixture beside it. */
async function setUp(): Promise<{ m: M; source: string; atlas: string }> {
	const m = machine();
	expect((await m.run(["project", "create", "ATL", "--name", "Atlas"])).code).toBe(0);
	const source = join(m.home, "backlog");
	cpSync(join(import.meta.dirname, "fixtures", "backlog-project"), source, { recursive: true });
	return { m, source, atlas: join(m.home, "ShipFR", "atlas") };
}

const IMPORT = ["import", "backlog", "backlog", "--project", "ATL"];

async function revision(m: M): Promise<string> {
	return success<BacklogImportReport>(await m.run([...IMPORT, "--dry-run", "--json"])).data.source
		.revision;
}

/**
 * A folder's files and folders as `snapshot` gives them, without folders' modification times, nor the descriptor's:
 * an undone import writes the descriptor's own bytes back, at the time it undoes.
 */
function contents(root: string): Record<string, string> {
	return Object.fromEntries(
		Object.entries(snapshot(root)).map(([path, line]) => {
			const [mode, size, mtime, hash] = line.split(" ");
			if (hash === "") return [path, `${mode}`];
			return [
				path,
				path.endsWith("/.shipfr/project.md")
					? `${mode} ${size} ${hash}`
					: `${mode} ${size} ${mtime} ${hash}`,
			];
		}),
	);
}

describe("shipfr import backlog --apply and --verify", () => {
	it("imports what the dry run reported, never writes the source, and the check finds no difference (AC1, AC3, AC4)", async () => {
		const { m, source, atlas } = await setUp();
		const before = snapshot(source);
		const dry = await m.run([...IMPORT, "--dry-run"]);
		const report = success<BacklogImportReport>(
			await m.run([...IMPORT, "--dry-run", "--json"]),
		).data;
		expect(dry.stdout).toContain(
			`Import it: shipfr import backlog-md ${pasted(m.home, "backlog")} --project ATL --apply --source-revision ${report.source.revision}`,
		);

		const run = await m.run([
			...IMPORT,
			"--apply",
			"--source-revision",
			report.source.revision,
			"--json",
		]);
		expect(run.code).toBe(0);
		const applied = success<BacklogImportApplied>(run).data;
		expect(applied.resumed).toBe(false);
		expect(applied.written).toBe(report.files.length);
		expect(applied.files).toStrictEqual(report.files);
		expect(applied.origin.source_revision).toBe(report.source.revision);
		expect(applied.origin.completed_at).not.toBeNull();

		// Every file the dry run planned, and the modification times it reported.
		for (const file of report.files) {
			const info = statSync(join(atlas, file.path));
			if (file.modified_at !== null) {
				expect(info.mtime.toISOString()).toBe(new Date(file.modified_at).toISOString());
			}
		}
		const descriptor = readFileSync(join(atlas, ".shipfr", "project.md"), "utf8");
		expect(descriptor).toContain("workflow: atl.md\n");
		expect(descriptor).toContain(
			`    import:\n      source_revision: "${report.source.revision}"\n`,
		);
		expect(descriptor).toMatch(/ {6}completed_at: "[^"]+"\n {6}tasks: 6\n/);
		expect(snapshot(source)).toStrictEqual(before);

		// The project reads as a whole: its issues, milestones and documents.
		const list = await m.run(["issue", "list", "--project", "ATL", "--json"]);
		expect(list.code).toBe(0);
		expect(success<{ total: number }>(list).data.total).toBe(8);

		const verify = await m.run([...IMPORT, "--verify", "--json"]);
		expect(verify.code).toBe(0);
		const check = success<BacklogImportCheck>(verify).data;
		expect(check.equal).toBe(true);
		expect(check.differences).toStrictEqual([]);
		expect(check.counts.map((c) => [c.kind, c.compared, c.differing])).toStrictEqual([
			["task", 6, 0],
			["archived_task", 1, 0],
			["draft", 1, 0],
			["milestone", 2, 0],
			["archived_milestone", 0, 0],
			["document", 2, 0],
			["decision", 4, 0],
		]);
		const text = await m.run([...IMPORT, "--verify"]);
		expect(text.code).toBe(0);
		expect(text.stdout).toContain(
			"No differences: every task, milestone, document and decision maps back to its source.",
		);
		expect(snapshot(source)).toStrictEqual(before);
	});

	it("prints what it wrote and how to check it", async () => {
		const { m } = await setUp();
		const run = await m.run([...IMPORT, "--apply", "--source-revision", await revision(m)]);
		expect(run.code).toBe(0);
		expect(run.stderr).toBe("");
		expect(run.stdout).toContain(
			"Imported from Backlog.md into ATL: 8 issues, 2 milestones, 2 documents, 4 decisions.",
		);
		expect(run.stdout).toContain(
			"Workflow  wrote .shipfr/workflows/atl.md and set it as the project's workflow",
		);
		expect(run.stdout).toContain(
			`Check that nothing was lost: shipfr import backlog-md ${pasted(m.home, "backlog")} --project ATL --verify`,
		);
	});

	it("lists each difference an edit since makes, and exits 5", async () => {
		const { m, atlas } = await setUp();
		expect((await m.run([...IMPORT, "--apply", "--source-revision", await revision(m)])).code).toBe(
			0,
		);
		const file = join(atlas, ".shipfr", "issues", "ATL-2-pick-an-email-provider.md");
		writeFileSync(
			file,
			readFileSync(file, "utf8").replace("title: ", "title: Edited ").concat("More.\n"),
		);
		const verify = await m.run([...IMPORT, "--verify", "--json"]);
		expect(verify.code).toBe(5);
		const error = failed(verify).error;
		expect(error.code).toBe("import.differences");
		const check = error.details.report as BacklogImportCheck;
		expect(check.differences.map((d) => [d.record, d.field])).toStrictEqual([
			["ATL-2", "title"],
			["ATL-2", "body"],
		]);
		const text = await m.run([...IMPORT, "--verify"]);
		expect(text.code).toBe(5);
		expect(text.stdout).toContain("Differences (2)");
		expect(text.stderr).toContain("(import.differences)");
	});

	it("runs once, and refuses a source changed since the dry run, and a status a project in use has no state for (AC2)", async () => {
		const { m, source, atlas } = await setUp();
		const first = await revision(m);

		// A source changed since the dry run.
		const two = readFileSync(join(source, "tasks", "atl-2 - Pick-an-email-provider.md"), "utf8");
		writeFileSync(join(source, "tasks", "atl-7 - Later.md"), two.replace("id: ATL-2", "id: ATL-7"));
		const project = contents(atlas);
		const changed = await m.run([...IMPORT, "--apply", "--source-revision", first, "--json"]);
		expect(changed.code).toBe(4);
		expect(failed(changed).error).toMatchObject({
			code: "conflict.source_changed",
			details: { expected_revision: first },
		});
		expect(contents(atlas)).toStrictEqual(project);

		// Imported once; the second run is refused.
		const now = await revision(m);
		expect((await m.run([...IMPORT, "--apply", "--source-revision", now])).code).toBe(0);
		const imported = contents(atlas);
		const again = await m.run([...IMPORT, "--apply", "--source-revision", now, "--json"]);
		expect(again.code).toBe(4);
		expect(failed(again).error.code).toBe("conflict.already_imported");
		// The dry run answers the same, with when it finished, and prints no import (SHIP-317).
		const DRY = ["import", "backlog-md", "backlog", "--project", "ATL", "--dry-run"];
		const dry = await m.run([...DRY, "--json"]);
		expect(dry.code).toBe(4);
		expect(failed(dry).error).toStrictEqual(failed(again).error);
		const finished = (failed(again).error.details.origin as { completed_at: string }).completed_at;
		const text = await m.run(DRY);
		expect(text.code).toBe(4);
		expect(text.stdout).not.toContain("Import it:");
		expect(text.stderr).toContain(
			`ATL already holds an import from Backlog.md, finished at ${finished}; nothing was written.`,
		);
		expect(text.stderr).toContain("(conflict.already_imported)");
		expect(contents(atlas)).toStrictEqual(imported);

		// A project that already holds an issue.
		expect((await m.run(["project", "create", "BTA", "--name", "Beta"])).code).toBe(0);
		expect((await m.run(["issue", "create", "--title", "Existing", "--project", "BTA"])).code).toBe(
			0,
		);
		const beta = join(m.home, "ShipFR", "beta");
		const held = contents(beta);
		const busy = await m.run([
			"import",
			"backlog",
			"backlog",
			"--project",
			"BTA",
			"--apply",
			"--source-revision",
			now,
			"--json",
		]);
		// A project in use keeps its workflow (ADR 0019 section 8): the source's Backlog status has no state in it.
		expect(busy.code).toBe(5);
		expect(failed(busy).error.code).toBe("import.unmapped_status");
		expect(contents(beta)).toStrictEqual(held);

		// The flags: one mode, and --source-revision with --apply only.
		for (const args of [
			[...IMPORT, "--json"],
			[...IMPORT, "--apply", "--json"],
			[...IMPORT, "--dry-run", "--verify", "--json"],
			[...IMPORT, "--verify", "--source-revision", now, "--json"],
		]) {
			const run = await m.run(args);
			expect(run.code).toBe(2);
			expect(failed(run).error.code).toBe("invalid_input");
		}
	});

	it("undoes a run that fails half-way, leaving the project as it was (AC1)", async () => {
		const { m, atlas } = await setUp();
		const given = await revision(m);
		// The decisions folder can't take files: the workflow, milestones and documents are written before the first
		// decision fails.
		const decisions = join(atlas, "decisions");
		mkdirSync(decisions, { recursive: true });
		const writable = readOnlyFolder(decisions);
		try {
			const before = contents(atlas);
			const run = await m.run([...IMPORT, "--apply", "--source-revision", given, "--json"]);
			expect(run.code).not.toBe(0);
			const error = failed(run).error;
			expect(error.message).toContain("The import was undone: the project is as it was.");
			expect(error.details).toMatchObject({ undone: true, left: [] });
			expect(contents(atlas)).toStrictEqual(before);
		} finally {
			writable();
		}
		// Nothing of it is left: the import runs as if for the first time.
		const run = await m.run([...IMPORT, "--apply", "--source-revision", given, "--json"]);
		expect(success<BacklogImportApplied>(run).data.resumed).toBe(false);
	});

	it("imports through the service as in-process", async () => {
		const { m } = await setUp();
		const given = await revision(m);
		await startService(m);
		const run = shipfr([...IMPORT, "--apply", "--source-revision", given, "--json"], m.home, m);
		expect(run.code).toBe(0);
		const verify = shipfr([...IMPORT, "--verify", "--json"], m.home, m);
		expect(verify.code).toBe(0);
		expect(success<BacklogImportCheck>({ ...verify, code: verify.code ?? -1 }).data.equal).toBe(
			true,
		);
	});
});
