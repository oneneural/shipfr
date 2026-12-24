import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type BundleCheck, IMPORT_BUNDLE_SCHEMA } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { failed, machine, snapshot, success } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { documented } from "./tilde.ts";

// SHIP-293.2: `shipfr import schema` prints the import bundle's JSON Schema, and `shipfr import check <bundle>` checks a
// bundle against it line by line, writing nothing (ADR 0019).

type M = ReturnType<typeof machine>;

const GOOD = [
	'{"shipfr_import":1,"source":{"name":"tickets","title":"Ops tickets","converter":"tickets-csv 1"}}',
	'{"kind":"issue","id":"17","key":"OPS-17","title":"Rotate the keys","status":"open"}',
	'{"kind":"issue","id":"18","key":"OPS-18","title":"Renew the certificate","status":"closed","relations":[{"type":"depends","target":"17"}]}',
];
const BAD = [
	GOOD[0],
	'{"kind":"issue","id":"17","status":"open","owner_email":"a@example.com"}',
	'{"kind":"issue","id":"18","title":"Renew","status":"closed"',
	'{"kind":"issue","id":"17","title":"Again","status":"open"}',
];

/** A folder in the machine's home with `bundle.jsonl` holding `lines`. */
function bundle(m: M, name: string, lines: readonly (string | undefined)[]): string {
	const folder = join(m.home, name);
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, "bundle.jsonl"), `${lines.join("\n")}\n`);
	return folder;
}

describe("shipfr import schema", () => {
	it("prints the schema alone, so it can be saved to a file; --json wraps it (AC-1)", async () => {
		const m = machine();
		const text = await m.run(["import", "schema"]);
		expect(text.code).toBe(0);
		expect(text.stderr).toBe("");
		expect(JSON.parse(text.stdout)).toStrictEqual(IMPORT_BUNDLE_SCHEMA);

		const json = await m.run(["import", "schema", "--json"]);
		expect(json.code).toBe(0);
		const envelope = success<{ schema: unknown }>(json);
		expect(envelope.command).toBe("import.schema");
		expect(envelope.data.schema).toStrictEqual(IMPORT_BUNDLE_SCHEMA);
		// It needs no project and no data folder.
		expect(existsSync(m.data)).toBe(false);
	});
});

describe("shipfr import check", () => {
	it("checks a valid bundle from any folder, prints what it holds, and writes nothing (AC-1)", async () => {
		const m = machine();
		const folder = bundle(m, "export", GOOD);
		const before = snapshot(m.home);

		const text = await m.run(["import", "check", "export/bundle.jsonl"]);
		expect(text.code).toBe(0);
		expect(text.stdout).toContain(
			`Bundle   ${join("~", "export", "bundle.jsonl")}  3 lines  0 files in files/  sha256:`,
		);
		expect(text.stdout).toContain("Source   tickets  Ops tickets  converter tickets-csv 1");
		expect(text.stdout).toContain("Records  2 issues");
		expect(text.stdout).toContain(
			"The bundle matches the import bundle schema. Nothing was written.",
		);

		const json = await m.run(["import", "check", "export", "--json"]);
		expect(json.code).toBe(0);
		const check = success<BundleCheck>(json);
		expect(check.command).toBe("import.check");
		expect(check.data).toMatchObject({
			bundle: { path: join(folder, "bundle.jsonl"), lines: 3, files: 0 },
			source: { name: "tickets" },
			errors: 0,
			warnings: 0,
			valid: true,
		});
		expect(snapshot(m.home)).toStrictEqual(before);
	});

	it("lists each problem by line, exits 5, and writes nothing (AC-1, AC-6)", async () => {
		const m = machine();
		bundle(m, "export", BAD);
		const before = snapshot(m.home);

		const text = await m.run(["import", "check", "export"]);
		expect(text.code).toBe(5);
		const problems = text.stdout.split("\n").filter((line) => line.startsWith("line "));
		expect(problems).toStrictEqual([
			"line 2  issue  17  error    Missing required key `title`. (import.bundle_key_missing)",
			"line 2  issue  17  error    Unknown key `owner_email`; a field the schema doesn't name goes in `fields`. (import.bundle_key_unknown)",
			expect.stringMatching(
				/^line 3 {2}- {6}- {2}error {4}Line 3 is not JSON \(.+\); each line is one JSON object\. \(import\.bundle_json\)$/,
			),
			'line 4  issue  17  error    Another issue, on line 2, has the id "17"; an id is used once per kind. (import.duplicate_id)',
		]);
		expect(text.stdout).toContain("4 errors, 0 warnings. Nothing was written.");
		expect(text.stderr).toContain(
			"bundle.jsonl has 4 problems on 3 lines; it can't be imported until they are fixed. (import.bundle_invalid)",
		);

		const json = await m.run(["import", "check", "export", "--json"]);
		expect(json.code).toBe(5);
		const envelope = failed(json);
		expect(envelope.command).toBe("import.check");
		expect(envelope.error.code).toBe("import.bundle_invalid");
		expect(envelope.error.category).toBe("validation_failed");
		const report = envelope.error.details.report as BundleCheck;
		expect(report.problems.map((p) => [p.line, p.code, p.key ?? null])).toStrictEqual([
			[2, "import.bundle_key_missing", "title"],
			[2, "import.bundle_key_unknown", "owner_email"],
			[3, "import.bundle_json", null],
			[4, "import.duplicate_id", "id"],
		]);
		expect(snapshot(m.home)).toStrictEqual(before);
	});

	it("says why a bundle can't be read", async () => {
		const m = machine();
		mkdirSync(join(m.home, "empty"));
		const missing = await m.run(["import", "check", "nope.jsonl", "--json"]);
		expect(missing.code).toBe(5);
		expect(failed(missing).error).toMatchObject({
			code: "import.source_invalid",
			details: { reason: "missing" },
		});
		const empty = await m.run(["import", "check", "empty", "--json"]);
		expect(failed(empty).error).toMatchObject({
			code: "import.source_invalid",
			details: { reason: "no_bundle" },
		});
	});

	it("gives the same check through the service as in-process", async () => {
		const m = machine();
		bundle(m, "export", BAD);
		const inProcess = failed(await m.run(["import", "check", "export", "--json"]));
		await startService(m);
		const run = shipfr(["import", "check", "export", "--json"], m.home, m);
		expect(run.code).toBe(5);
		expect(failed({ ...run, code: run.code ?? -1 }).error).toStrictEqual(inProcess.error);
	});
});

describe("the converter author's guide (the site's Importing page)", () => {
	/** The fenced block whose info string is `<language> title="<name>"`. */
	const block = (doc: string, language: string, name: string): string => {
		const found = new RegExp(
			`\`\`\`${language} title="${name.replace(".", "\\.")}"\n([\\s\\S]*?)\n\`\`\`\n`,
		).exec(doc);
		if (found === null) throw new Error(`the Importing page has no ${name} block`);
		return `${found[1]}\n`;
	};

	it("converts its example export into a bundle that checks clean, as the guide shows (AC-8)", async () => {
		const m = machine();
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
		const folder = join(m.home, "ops");
		mkdirSync(folder);
		writeFileSync(join(folder, "export.csv"), block(doc, "csv", "export.csv"));
		writeFileSync(join(folder, "to-bundle.mjs"), block(doc, "js", "to-bundle.mjs"));
		const converted = spawnSync(process.execPath, ["to-bundle.mjs", "export.csv"], {
			cwd: folder,
			encoding: "utf8",
			env: childEnv({ PATH: process.env.PATH, HOME: m.home }),
		});
		expect(converted.stderr).toBe("");
		expect(converted.status).toBe(0);
		writeFileSync(join(folder, "bundle.jsonl"), converted.stdout);

		const json = await m.run(["import", "check", "bundle.jsonl", "--json"], folder);
		expect(json.code).toBe(0);
		const check = success<BundleCheck>(json).data;
		expect([check.errors, check.warnings, check.bundle.lines]).toStrictEqual([0, 0, 6]);
		expect(check.counts.filter((c) => c.records > 0)).toStrictEqual([
			{ kind: "issue", records: 3 },
			{ kind: "person", records: 2 },
		]);
		// The text the page prints is what the command prints.
		const text = await m.run(["import", "check", "bundle.jsonl"], folder);
		const shown =
			/```console\n\$ node to-bundle\.mjs export\.csv > bundle\.jsonl\n\$ shipfr import check bundle\.jsonl\n([\s\S]*?)```/.exec(
				doc,
			)?.[1];
		expect(text.stdout).toBe(documented(shown ?? "", m.home));
	});
});
