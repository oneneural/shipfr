import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	BundleImportApplied,
	BundleImportCheck,
	BundleImportInit,
	BundleImportReport,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, snapshot, success } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { pasted } from "./tilde.ts";

// SHIP-293.4: `shipfr import csv` and `shipfr import json` import a spreadsheet or a JSON export through the config's
// columns or paths, with the bundle's modes: --init writes the config pre-filled, the dry run reports, --apply writes
// what it reported, --verify finds nothing lost. A row that can't become a record is refused by number.

type M = ReturnType<typeof machine>;

/** A spreadsheet saved as CSV: a byte order mark, CRLF, a quoted comma, a cell over two lines. */
const SHEET = [
	"﻿Ticket,Summary,Stage,Owner,Notes,Points,Customer",
	'OPS-1,"Rotate the keys, all of them",Open,Asha,"Rotate every key.',
	'Then check.",3,Acme',
	"OPS-2,Renew the cert,Closed,,,1,",
	"",
].join("\r\n");

/** An export holding its records under data.items, linking by key. */
const EXPORT = JSON.stringify({
	data: {
		items: [
			{ id: 501, key: "WEB-1", name: "Landing page", state: { name: "Open" }, tags: ["web"] },
			{
				id: 502,
				key: "WEB-2",
				name: "Pricing",
				state: { name: "Done" },
				tags: [],
				parentKey: "WEB-1",
			},
		],
	},
});

async function setUp(): Promise<{ m: M; folder: string; imports: string }> {
	const m = machine();
	const folder = join(m.home, "work");
	mkdirSync(folder);
	writeFileSync(join(folder, "tickets.csv"), SHEET);
	writeFileSync(join(folder, "export.json"), EXPORT);
	expect((await m.run(["project", "create", "OPS", "--name", "Ops"])).code).toBe(0);
	return { m, folder, imports: join(m.home, "ShipFR", "ops", ".shipfr", "imports") };
}

function written(m: M): Record<string, string> {
	return Object.fromEntries(
		["ShipFR", "work"].flatMap((folder) =>
			Object.entries(snapshot(join(m.home, folder))).map(([path, line]) => [
				`${folder}/${path}`,
				line,
			]),
		),
	);
}

const CSV = ["import", "csv", "tickets.csv", "--project", "OPS"];
const JSON_IMPORT = ["import", "json", "export.json", "--project", "OPS"];

function decide(path: string, pairs: Record<string, string>): void {
	let text = readFileSync(path, "utf8");
	for (const [key, target] of Object.entries(pairs)) {
		const before = `"${key}": "?"`;
		if (!text.includes(before)) throw new Error(`${path} has no ${before}`);
		text = text.replace(before, `"${key}": "${target}"`);
	}
	writeFileSync(path, text);
}

describe("shipfr import csv", () => {
	it("--init shows each column with samples, then dry run, apply and verify import the sheet (AC-1, AC-2)", async () => {
		const { m, folder, imports } = await setUp();
		const init = await m.run([...CSV, "--init"], folder);
		expect(init.code).toBe(0);
		expect(init.stdout).toContain("Wrote .shipfr/imports/csv.md for tickets.csv into OPS.");
		expect(init.stdout).toContain("Reader  csv, through the config file's columns");
		expect(init.stdout).toMatch(/COLUMN +MAPS TO +RECORDS +SAMPLES/);
		expect(init.stdout).toMatch(
			/Summary +title +2 +Rotate the keys, all of them \| Renew the cert/,
		);
		expect(init.stdout).toMatch(/Customer +\? +1 +Acme/);
		expect(init.stdout).toContain(
			`then run the dry run: shipfr import csv ${pasted(m.home, "work", "tickets.csv")} --project OPS --dry-run`,
		);
		const config = join(imports, "csv.md");
		expect(readFileSync(config, "utf8")).toContain(
			'columns:\n  "Ticket": "key" # 2 rows, by name\n',
		);

		// Undecided: refused, nothing written. Then --init again writes nothing.
		const before = written(m);
		const open = failed(await m.run([...CSV, "--dry-run", "--json"], folder));
		expect(open.command).toBe("import.csv");
		expect(open.error.code).toBe("import.config_incomplete");
		const again = success<BundleImportInit>(await m.run([...CSV, "--init", "--json"], folder));
		expect(again.data.created).toBe(false);
		expect(written(m)).toStrictEqual(before);

		decide(config, { Customer: "field", Open: "todo", Closed: "done" });
		const report = success<BundleImportReport>(
			await m.run([...CSV, "--dry-run", "--json"], folder),
		).data;
		expect(report.valid).toBe(true);
		expect(report.files.map((f) => f.id)).toStrictEqual(["OPS-1", "OPS-2"]);
		const text = await m.run([...CSV, "--dry-run"], folder);
		const apply = /^Import it: shipfr (.*)$/m.exec(text.stdout)?.[1];
		expect(apply).toContain(
			`import csv ${pasted(m.home, "work", "tickets.csv")} --project OPS --apply --source-revision sha256:`,
		);
		const applied = success<BundleImportApplied>(
			await m.run(
				[
					...CSV,
					"--apply",
					"--source-revision",
					report.source.revision,
					"--config-revision",
					report.config.revision,
					"--json",
				],
				folder,
			),
		);
		expect(applied.data.written).toBe(2);
		const issue = await m.run(["issue", "show", "OPS-1", "--project", "OPS"], folder);
		expect(issue.stdout).toContain("Rotate the keys, all of them");
		expect(issue.stdout).toContain("  Rotate every key.\n  Then check.");
		const check = await m.run([...CSV, "--verify"], folder);
		expect(check.code).toBe(0);
		expect(check.stdout).toContain(
			"No differences: every issue and milestone is what the import makes of the CSV file.",
		);
	});

	it("refuses a row that can't become a record by its number, in text and JSON, writing nothing (AC-3)", async () => {
		const { m, folder, imports } = await setUp();
		writeFileSync(join(folder, "tickets.csv"), `${SHEET}OPS-3,,Open,,,lots,\r\n`);
		expect((await m.run([...CSV, "--init"], folder)).code).toBe(0);
		decide(join(imports, "csv.md"), { Customer: "skip", Open: "todo", Closed: "done" });
		const before = written(m);
		const text = await m.run([...CSV, "--dry-run"], folder);
		expect(text.code).toBe(5);
		expect(text.stdout).toContain("OPS-3  issue  row 4");
		expect(text.stdout).toContain('Row 4, column "Points" (estimate): "lots" is not a number.');
		expect(text.stdout).toContain('Row 4 has no title: its cell in "Summary" is empty.');
		expect(text.stderr).toContain("(import.records_invalid)");
		const json = failed(await m.run([...CSV, "--dry-run", "--json"], folder));
		expect(json.error.code).toBe("import.records_invalid");
		const usage = await m.run([...CSV, "--apply", "--source-revision", "sha256:0"], folder);
		expect(usage.code).toBe(2);
		expect(usage.stderr).toContain("--apply needs --source-revision and --config-revision");
		expect((await m.run(["import", "csv", "tickets.csv", "--project", "OPS"], folder)).code).toBe(
			2,
		);
		expect(written(m)).toStrictEqual(before);
	});
});

describe("the docs' spreadsheet (the site's Importing page)", () => {
	it("--init prints the columns table the page shows for its export.csv", async () => {
		const doc = readFileSync(
			join(
				import.meta.dirname,
				"..",
				"..",
				"site",
				"src",
				"content",
				"docs",
				"docs",
				"importing.mdx",
			),
			"utf8",
		);
		const csv = /```csv title="export\.csv"\n([\s\S]*?)\n```\n/.exec(doc)?.[1];
		const shown =
			/```console\n\$ shipfr import csv export\.csv --project OPS --init\n[\s\S]*?\n(Columns\n[\s\S]*?)\n\.\.\.\n```/.exec(
				doc,
			)?.[1];
		if (csv === undefined || shown === undefined)
			throw new Error("the Importing page lost its example");
		const { m, folder } = await setUp();
		writeFileSync(join(folder, "export.csv"), `${csv}\n`);
		const run = await m.run(["import", "csv", "export.csv", "--project", "OPS", "--init"], folder);
		expect(run.code).toBe(0);
		expect(run.stdout).toContain(`\n${shown}\n`);
	});
});

describe("shipfr import json", () => {
	it("imports an export into a project in use through the service, links by key, and verifies (AC-2)", async () => {
		const { m, folder, imports } = await setUp();
		expect(
			(await m.run(["issue", "create", "--title", "Ours", "--project", "OPS"], folder)).code,
		).toBe(0);
		const made = success<BundleImportInit>(
			await m.run([...JSON_IMPORT, "--init", "--json"], folder),
		);
		expect(made.command).toBe("import.json");
		expect(made.data.columns?.map((c) => [c.name, c.target])).toStrictEqual([
			["id", "id"],
			["key", "key"],
			["name", "title"],
			["state.name", "status"],
			["tags", "labels"],
			["parentKey", "parent"],
		]);
		expect(readFileSync(join(imports, "json.md"), "utf8")).toContain('records: "data.items"');
		decide(join(imports, "json.md"), { Open: "todo" });

		await startService(m);
		const via = (args: readonly string[]) => {
			const run = shipfr(args, folder, m);
			return { ...run, code: run.code ?? -1 };
		};
		const report = success<BundleImportReport>(via([...JSON_IMPORT, "--dry-run", "--json"])).data;
		expect(report.files.map((f) => f.id)).toStrictEqual(["OPS-2", "OPS-3"]);
		expect(report.unresolved).toStrictEqual([]);
		success<BundleImportApplied>(
			via([
				...JSON_IMPORT,
				"--apply",
				"--source-revision",
				report.source.revision,
				"--config-revision",
				report.config.revision,
				"--plan-revision",
				report.plan_revision,
				"--json",
			]),
		);
		expect(via(["issue", "show", "OPS-3", "--project", "OPS"]).stdout).toMatch(
			/Parent +OPS-2 +Landing page/,
		);
		const check = success<BundleImportCheck>(via([...JSON_IMPORT, "--verify", "--json"])).data;
		expect(check.equal).toBe(true);
	});
});
