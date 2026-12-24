import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	BundleImportApplied,
	BundleImportCheck,
	BundleImportInit,
	BundleImportReport,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { failed, machine, snapshot, success } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { documented } from "./tilde.ts";

// SHIP-293.5: `shipfr import bundle` imports a converter's bundle into an empty project through
// `.shipfr/imports/<name>.md`: --init writes it pre-filled, the dry run refuses while a value is undecided, --apply
// writes what the dry run reported, --verify finds nothing lost (ADR 0019).

type M = ReturnType<typeof machine>;

// The walkthrough is the site's Importing page (shipfr.dev/docs/importing/).
const DOC = readFileSync(
	join(import.meta.dirname, "..", "..", "site", "src", "content", "docs", "docs", "importing.mdx"),
	"utf8",
);

/** The fenced block whose info string is `<language> title="<name>"`. */
function block(language: string, name: string): string {
	const found = new RegExp(
		`\`\`\`${language} title="${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\n([\\s\\S]*?)\n\`\`\`\n`,
	).exec(DOC);
	if (found === null) throw new Error(`the Importing page has no ${name} block`);
	return `${found[1]}\n`;
}

/** The guide's example converted: `~/ops` holding export.csv, to-bundle.mjs and the bundle it writes. */
function converted(m: M): string {
	const folder = join(m.home, "ops");
	mkdirSync(folder);
	writeFileSync(join(folder, "export.csv"), block("csv", "export.csv"));
	writeFileSync(join(folder, "to-bundle.mjs"), block("js", "to-bundle.mjs"));
	const run = spawnSync(process.execPath, ["to-bundle.mjs", "export.csv"], {
		cwd: folder,
		encoding: "utf8",
		env: childEnv({ PATH: process.env.PATH, HOME: m.home }),
	});
	expect(run.stderr).toBe("");
	writeFileSync(join(folder, "bundle.jsonl"), run.stdout);
	return folder;
}

const TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;

/** The output a console block shows, as a pattern: `...` stands for any lines, and a time for any time. */
function shown(expected: string): RegExp {
	const line = (text: string): string =>
		text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(TIME, TIME.source);
	const pattern = expected
		.split("\n")
		.map((text) => (text === "..." ? "(?:.*\\n)*?" : `${line(text)}\\n`))
		.join("");
	return new RegExp(`^${pattern}$`);
}

/** Splits a shell line the guide shows into words: none of them is quoted. */
function words(line: string, home: string): string[] {
	return line
		.split(" ")
		.slice(2)
		.map((word) => (word.startsWith("~/") ? join(home, word.slice(2)) : word));
}

describe("the converter author's walkthrough (the site's Importing page)", () => {
	it("goes from the CSV export through the script to an imported project, every output as the guide shows it (AC-4)", async () => {
		const m = machine();
		const folder = converted(m);
		const config = join(m.home, "ShipFR", "ops", ".shipfr", "imports", "ops-sheet.md");
		const section = DOC.slice(DOC.indexOf("## Import a bundle"), DOC.indexOf("### Comments"));
		const blocks = [
			...section.matchAll(
				/```(sh|console|diff title="ops-sheet\.md"|markdown title="[^"]+")\n([\s\S]*?)```\n/g,
			),
		];
		expect(blocks.map((b) => b[1])).toStrictEqual([
			"sh",
			"console",
			'markdown title=".shipfr/imports/ops-sheet.md"',
			"console",
			'diff title="ops-sheet.md"',
			"console",
			"console",
		]);
		let commands = 0;
		for (const [, kind, text = ""] of blocks) {
			if (kind?.startsWith("markdown")) {
				// What --init wrote, byte for byte.
				expect(readFileSync(config, "utf8")).toBe(text);
				continue;
			}
			if (kind?.startsWith("diff")) {
				// The guide's edit, made as it shows it.
				const removed = text.split("\n").filter((l) => l.startsWith("-"));
				const added = text.split("\n").filter((l) => l.startsWith("+"));
				let edited = readFileSync(config, "utf8");
				removed.forEach((line, i) => {
					expect(edited).toContain(`${line.slice(1)}\n`);
					edited = edited.replace(`${line.slice(1)}\n`, `${added[i]?.slice(1)}\n`);
				});
				writeFileSync(config, edited);
				continue;
			}
			// Each `$ shipfr ...` line, run from ~/ops, then the output up to the next one. An `sh` block's lines are
			// commands whose output the page doesn't show.
			const session =
				kind === "sh"
					? text
							.split("\n")
							.filter((line) => line !== "")
							.map((line) => `$ ${line}\n`)
							.join("")
					: text;
			const parts = session.split(/^(\$ .*)\n/m).slice(1);
			for (let i = 0; i < parts.length; i += 2) {
				const command = parts[i] ?? "";
				const output = parts[i + 1] ?? "";
				const run = await m.run(words(command, m.home), folder);
				commands++;
				if (output === "") {
					expect(run.code, command).toBe(0);
					continue;
				}
				expect(`${run.stdout}${run.stderr}`, command).toMatch(
					shown(documented(output.replace(/\n$/, ""), m.home)),
				);
			}
		}
		expect(commands).toBe(6);
		// The imported issue carries the mapped values, and the source's own in the extension.
		const issue = readFileSync(
			join(
				m.home,
				"ShipFR",
				"ops",
				".shipfr",
				"issues",
				"OPS-3-move-backups-to-the-new-bucket-then-delete-the-old.md",
			),
			"utf8",
		);
		expect(issue).toContain("status: in_progress\n");
		expect(issue).toContain("priority: medium\n");
		expect(issue).toContain('assignee: "asha"\n');
		expect(issue).toMatch(/blocked_by:\n {2}- "[0-9a-f-]{36}"\n/);
		expect(issue).toContain(
			'extensions:\n  opssheet:\n    key: "OPS-3"\n    status: "waiting"\n    priority: "P2"\n',
		);
		expect(issue).toContain("---\nWaiting on storage quota.\n");
	});
});

/** The guide's bundle, converted, and the empty project OPS. */
async function setUp(): Promise<{ m: M; folder: string; config: string }> {
	const m = machine();
	const folder = converted(m);
	expect((await m.run(["project", "create", "OPS", "--name", "Ops"])).code).toBe(0);
	return { m, folder, config: join(m.home, "ShipFR", "ops", ".shipfr", "imports", "ops-sheet.md") };
}

const IMPORT = ["import", "bundle", "bundle.jsonl", "--project", "OPS"];

/** The projects and the bundle's folder: a write command takes the lock, so the data folder's times move. */
function written(m: M): Record<string, string> {
	const under = (folder: string) =>
		Object.entries(snapshot(join(m.home, folder))).map(([path, line]) => [
			`${folder}/${path}`,
			line,
		]);
	return Object.fromEntries([...under("ShipFR"), ...under("ops")]);
}

describe("shipfr import bundle", () => {
	it("--init writes the file once and answers what the bundle holds that it doesn't place, as JSON (AC-2)", async () => {
		const { m, folder, config } = await setUp();
		const made = success<BundleImportInit>(await m.run([...IMPORT, "--init", "--json"], folder));
		expect(made.command).toBe("import.bundle");
		expect(made.data).toMatchObject({
			mode: "init",
			created: true,
			config: { path: ".shipfr/imports/ops-sheet.md" },
			undecided: [
				{ key: "priorities", value: "P1", records: 2 },
				{ key: "priorities", value: "P2", records: 1 },
			],
		});
		writeFileSync(
			config,
			readFileSync(config, "utf8").replace('"waiting": "in_progress"', '"parked": "todo"'),
		);
		const before = written(m);
		const again = success<BundleImportInit>(await m.run([...IMPORT, "--init", "--json"], folder));
		expect(again.data).toMatchObject({
			created: false,
			unmapped: [{ key: "statuses", value: "waiting", records: 1 }],
			stale: [{ key: "statuses", value: "parked", records: 0 }],
		});
		expect(written(m)).toStrictEqual(before);

		// The dry run refuses while a value is "?" or a status is placed nowhere, with both in its details.
		const refused = await m.run([...IMPORT, "--dry-run", "--json"], folder);
		expect(refused.code).toBe(5);
		expect(failed(refused).error).toMatchObject({
			code: "import.config_incomplete",
			category: "validation_failed",
			details: {
				undecided: [{ value: "P1" }, { value: "P2" }],
				unmapped: [{ key: "statuses", value: "waiting" }],
			},
		});
		expect(written(m)).toStrictEqual(before);
	});

	it("refuses a bundle import check refuses, in every mode, as import check does, writing nothing", async () => {
		const { m, folder } = await setUp();
		writeFileSync(
			join(folder, "bad.jsonl"),
			`${[
				'{"shipfr_import":1,"source":{"name":"ops-sheet"}}',
				'{"kind":"issue","id":"t-1","title":"Sign in","status":"open","criteria":[{"text":"Works"}]}',
			].join("\n")}\n`,
		);
		const before = written(m);
		const bad = ["import", "bundle", "bad.jsonl", "--project", "OPS"];
		const revisions = [
			"--source-revision",
			`sha256:${"0".repeat(64)}`,
			"--config-revision",
			`sha256:${"0".repeat(64)}`,
		];
		for (const mode of [["--init"], ["--dry-run"], ["--apply", ...revisions], ["--verify"]]) {
			const text = await m.run([...bad, ...mode], folder);
			expect(text.code, mode[0]).toBe(5);
			expect(text.stdout, mode[0]).toContain(
				"line 2  issue  t-1  error    Missing required key `criteria[0].checked`. (import.bundle_key_missing)",
			);
			expect(text.stderr, mode[0]).toContain("(import.bundle_invalid)");
			expect(text.stderr, mode[0]).not.toContain("TypeError");
			const json = failed(await m.run([...bad, ...mode, "--json"], folder));
			expect(json.command).toBe("import.bundle");
			expect(json.error).toMatchObject({
				code: "import.bundle_invalid",
				category: "validation_failed",
			});
			expect(
				(json.error.details.report as { problems: { line: number; code: string }[] }).problems,
			).toMatchObject([{ line: 2, code: "import.bundle_key_missing" }]);
		}
		expect(written(m)).toStrictEqual(before);
	});

	it("asks for --init, refuses a wrong key by line, and needs both revisions to apply, writing nothing", async () => {
		const { m, folder, config } = await setUp();
		const missing = failed(await m.run([...IMPORT, "--dry-run", "--json"], folder));
		expect(missing.error).toMatchObject({ code: "import.config_missing", category: "not_found" });
		expect(missing.error.hint).toContain("--init");

		expect((await m.run([...IMPORT, "--init"], folder)).code).toBe(0);
		writeFileSync(config, readFileSync(config, "utf8").replace("ids: keep", "ids: sometimes"));
		const before = written(m);
		const invalid = failed(await m.run([...IMPORT, "--dry-run", "--json"], folder));
		expect(invalid.error.code).toBe("import.config_invalid");
		expect(invalid.error.details.diagnostics).toMatchObject([{ key: "ids", line: 12 }]);

		const usage = await m.run([...IMPORT, "--apply", "--source-revision", "sha256:0"], folder);
		expect(usage.code).toBe(2);
		expect(usage.stderr).toContain("--apply needs --source-revision and --config-revision");
		expect((await m.run([...IMPORT, "--init", "--dry-run"], folder)).code).toBe(2);
		expect(written(m)).toStrictEqual(before);
	});

	it("imports through the service as in-process, refuses a stale revision and a repeat, and verifies (AC-1, AC-3)", async () => {
		const { m, folder, config } = await setUp();
		expect((await m.run([...IMPORT, "--init"], folder)).code).toBe(0);
		writeFileSync(
			config,
			readFileSync(config, "utf8")
				.replace('"P1": "?"', '"P1": "high"')
				.replace('"P2": "?"', '"P2": "low"'),
		);
		await startService(m);
		const via = (args: readonly string[]) => {
			const run = shipfr(args, folder, m);
			return { ...run, code: run.code ?? -1 };
		};
		const report = success<BundleImportReport>(via([...IMPORT, "--dry-run", "--json"])).data;
		expect(report.valid).toBe(true);
		expect(report.files.map((f) => f.id)).toStrictEqual(["OPS-1", "OPS-2", "OPS-3"]);

		// A config file changed since the dry run is refused, and nothing is written.
		const original = readFileSync(config, "utf8");
		writeFileSync(config, `${original}A note.\n`);
		const before = written(m);
		const stale = failed(
			via([
				...IMPORT,
				"--apply",
				"--source-revision",
				report.source.revision,
				"--config-revision",
				report.config.revision,
				"--json",
			]),
		);
		expect(stale.error).toMatchObject({ code: "conflict.config_changed", category: "conflict" });
		expect(written(m)).toStrictEqual(before);
		writeFileSync(config, original);

		const applied = success<BundleImportApplied>(
			via([
				...IMPORT,
				"--apply",
				"--source-revision",
				report.source.revision,
				"--config-revision",
				report.config.revision,
				"--json",
			]),
		).data;
		expect(applied).toMatchObject({ mode: "apply", resumed: false, written: 3 });
		expect(applied.origin.completed_at).not.toBeNull();
		expect(readFileSync(config, "utf8")).toMatch(
			/\norigin:\n {2}source_revision: "sha256:[0-9a-f]{64}"\n/,
		);

		const repeat = failed(
			via([
				...IMPORT,
				"--apply",
				"--source-revision",
				report.source.revision,
				"--config-revision",
				applied.config.revision,
				"--json",
			]),
		);
		expect(repeat.error.code).toBe("conflict.already_imported");
		// The dry run answers the same, with when it finished, and prints no import (SHIP-317).
		const done = written(m);
		const dry = await m.run([...IMPORT, "--dry-run", "--json"], folder);
		expect(dry.code).toBe(4);
		expect(failed(dry).error).toStrictEqual(repeat.error);
		const text = await m.run([...IMPORT, "--dry-run"], folder);
		expect(text.code).toBe(4);
		expect(text.stdout).not.toContain("Import it:");
		expect(text.stderr).toContain(
			`OPS already holds an import from this bundle, finished at ${applied.origin.completed_at}; nothing was written.`,
		);
		expect(text.stderr).toContain("(conflict.already_imported)");
		expect(written(m)).toStrictEqual(done);

		const check = success<BundleImportCheck>(
			await m.run([...IMPORT, "--verify", "--json"], folder),
		);
		expect(check.data).toMatchObject({ equal: true, levels: ["bundle"] });
		const list = success<{ issues: { id: string; priority: string | null }[] }>(
			await m.run(["issue", "list", "--project", "OPS", "--json"], folder),
		);
		expect(list.data.issues.map((i) => [i.id, i.priority]).sort()).toStrictEqual([
			["OPS-1", "high"],
			["OPS-2", "high"],
			["OPS-3", "low"],
		]);
	});

	it("adds the bundle to a project in use, a taken key renumbered, with the plan revision the dry run prints (SHIP-293.3)", async () => {
		const { m, folder, config } = await setUp();
		const project = ["--project", "OPS"];
		expect((await m.run(["issue", "create", "--title", "Ours", ...project], folder)).code).toBe(0);
		expect((await m.run(["milestone", "create", "--title", "Ours", ...project], folder)).code).toBe(
			0,
		);
		expect(
			(
				await m.run(
					["issue", "comment", "OPS-1", "Ours too.", "--actor", "dana", ...project],
					folder,
				)
			).code,
		).toBe(0);
		const issues = join(m.home, "ShipFR", "ops", ".shipfr", "issues");
		const ours = readFileSync(join(issues, "OPS-1-ours.md"), "utf8");
		expect((await m.run([...IMPORT, "--init"], folder)).code).toBe(0);
		writeFileSync(
			config,
			readFileSync(config, "utf8")
				.replace('"P1": "?"', '"P1": "high"')
				.replace('"P2": "?"', '"P2": "low"'),
		);
		const dry = await m.run([...IMPORT, "--dry-run"], folder);
		expect(dry.code).toBe(0);
		expect(dry.stdout).toContain(
			"in use: 1 issue, 1 milestone, 0 documents, 1 comment (the import adds records only)",
		);
		expect(dry.stdout).toMatch(/\n {2}issue +OPS-1 +OPS-1 +OPS-4 \(renumbered\)\n/);
		expect(dry.stdout).toMatch(/\n {2}issue +OPS-2 +OPS-2 +OPS-2\n/);
		// The printed import, as a shell line `words` reads (`$ shipfr ...`).
		const line = (dry.stdout.split("\n").find((l) => l.startsWith("Import it: ")) ?? "").replace(
			"Import it: ",
			"$ ",
		);
		expect(line).toMatch(/ --plan-revision sha256:[0-9a-f]{64}$/);

		// Without the plan revision the import is refused, and nothing is written.
		const before = written(m);
		const bare = await m.run(words(line.replace(/ --plan-revision \S+$/, ""), m.home), folder);
		expect(bare.code).toBe(4);
		expect(bare.stderr).toContain("(conflict.project_not_empty)");
		expect(written(m)).toStrictEqual(before);

		const applied = await m.run(words(line, m.home), folder);
		expect(applied.code).toBe(0);
		expect(applied.stdout).toContain("3 issues, 0 milestones, 0 documents, 0 comments");
		expect(readFileSync(join(issues, "OPS-1-ours.md"), "utf8")).toBe(ours);
		const verify = await m.run([...IMPORT, "--verify"], folder);
		expect(verify.code).toBe(0);
		expect(verify.stdout).toMatch(/ {2}issue +3 +0\n/);
		const list = success<{ issues: { id: string; title: string }[] }>(
			await m.run(["issue", "list", ...project, "--json"], folder),
		);
		expect(list.data.issues.map((i) => i.id).sort()).toStrictEqual([
			"OPS-1",
			"OPS-2",
			"OPS-3",
			"OPS-4",
		]);
	});

	it("brings a comment and its reply along as comment files, shown by issue show and compared by verify (SHIP-293.6)", async () => {
		const { m, folder, config } = await setUp();
		const bundle = join(folder, "bundle.jsonl");
		writeFileSync(
			bundle,
			`${readFileSync(bundle, "utf8")}${[
				'{"kind":"comment","id":"c-2","issue":"OPS-1","author":"ben","created_at":"2026-11-03T09:00:00+01:00","parent":"c-1","body":{"format":"markdown","text":"Unblocked: the key came."}}',
				'{"kind":"comment","id":"c-1","issue":"OPS-1","author":"asha","created_at":"2026-11-02T10:00:00Z","body":{"format":"markdown","text":"Blocked on the mail provider."}}',
			].join("\n")}\n`,
		);
		expect((await m.run([...IMPORT, "--init"], folder)).code).toBe(0);
		expect(readFileSync(config, "utf8")).toContain(
			"comments: write # 2 comments: write (as comment files on their issues) or skip\n",
		);
		writeFileSync(
			config,
			readFileSync(config, "utf8")
				.replace('"P1": "?"', '"P1": "high"')
				.replace('"P2": "?"', '"P2": "low"'),
		);
		const before = written(m);
		const dry = await m.run([...IMPORT, "--dry-run"], folder);
		expect(dry.code).toBe(0);
		expect(dry.stdout).toContain("\n  comment  2\n");
		expect(dry.stdout).toMatch(/\n {2}\.shipfr\/comments\/OPS-1-c1\.md +[0-9a-f-]{36} +- +-\n/);
		expect(dry.stdout).toMatch(/\n {2}\.shipfr\/comments\/OPS-1-c2\.md +[0-9a-f-]{36} +- +-\n/);
		expect(dry.stdout).toMatch(/\n {2}comment +parent +reply_to +1 +changed\n/);
		expect(written(m)).toStrictEqual(before);
		const report = success<BundleImportReport>(
			await m.run([...IMPORT, "--dry-run", "--json"], folder),
		).data;
		const applied = success<BundleImportApplied>(
			await m.run(
				[
					...IMPORT,
					"--apply",
					"--source-revision",
					report.source.revision,
					"--config-revision",
					report.config.revision,
					"--json",
				],
				folder,
			),
		).data;
		expect(applied.written).toBe(5);
		const comments = join(m.home, "ShipFR", "ops", ".shipfr", "comments");
		const reply = readFileSync(join(comments, "OPS-1-c2.md"), "utf8");
		expect(reply).toMatch(
			/^---\nschema_version: 1\nuid: "[0-9a-f-]{36}"\nid: "OPS-1-c2"\nproject_uid: "[0-9a-f-]{36}"\nissue_uid: "[0-9a-f-]{36}"\nactor: "ben"\nvia: "import bundle"\ncreated_at: "2026-11-03T08:00:00Z"\nreply_to: "[0-9a-f-]{36}"\nextensions:\n {2}import:\n {4}source: "ops-sheet"\n {4}id: "c-2"\n---\nUnblocked: the key came\.\n$/,
		);
		const shown = success<{
			comments: { latest: { id: string; actor: string; reply_to: string | null; body: string }[] };
		}>(await m.run(["issue", "show", "OPS-1", "--project", "OPS", "--json"], folder));
		expect(
			shown.data.comments.latest.map((c) => [c.id, c.actor, c.reply_to, c.body]),
		).toStrictEqual([
			["OPS-1-c1", "asha", null, "Blocked on the mail provider."],
			["OPS-1-c2", "ben", "OPS-1-c1", "Unblocked: the key came."],
		]);
		const verify = await m.run([...IMPORT, "--verify"], folder);
		expect(verify.code).toBe(0);
		expect(verify.stdout).toMatch(/ {2}comment +2 +0\n/);

		// A comment changed since is a difference, by record and field.
		writeFileSync(
			join(comments, "OPS-1-c1.md"),
			readFileSync(join(comments, "OPS-1-c1.md"), "utf8").replace("mail", "post"),
		);
		const changed = failed(await m.run([...IMPORT, "--verify", "--json"], folder));
		expect(changed.error.code).toBe("import.differences");
		expect((changed.error.details.report as BundleImportCheck).differences).toMatchObject([
			{ kind: "comment", record: "c-1", field: "body" },
		]);
	});
});
