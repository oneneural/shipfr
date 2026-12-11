import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	BundleCheck,
	BundleExport,
	BundleImportCheck,
	BundleImportInit,
	BundleImportReport,
	IssueShow,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, snapshot, success } from "./harness.ts";

// SHIP-315.1: `shipfr export bundle` writes a project as an import bundle that `shipfr import check` accepts and an
// import into an empty project takes back with no differences; it writes nothing in the project, and the same project
// gives the same bytes.

type M = ReturnType<typeof machine>;

async function ok(m: M, args: readonly string[], cwd?: string): Promise<string> {
	const run = await m.run(args, cwd);
	expect(run.code, `${args.join(" ")}\n${run.stderr}`).toBe(0);
	return run.stdout;
}

/** ATL in the home, with a milestone, documents, issues using every field the CLI writes, and comments. */
async function atlas(m: M): Promise<string> {
	await ok(m, ["project", "create", "ATL", "--name", "Atlas"]);
	const root = join(m.home, "ShipFR", "atlas");
	writeFileSync(join(root, "docs", "guide.md"), "# Guide\n\nHow to sign in.\n");
	const p = ["--project", "ATL"];
	await ok(m, ["milestone", "create", ...p, "--title", "Email sign-in", "--due", "2026-12-20"]);
	await ok(m, ["doc", "create", "decisions", ...p, "--series", "decision", "--title", "Use links"]);
	await ok(m, [
		"issue",
		"create",
		...p,
		"--title",
		"Sign in with email",
		"--priority",
		"high",
		"--labels",
		"auth,ui",
		"--ac",
		"A link signs you in",
		"--ac",
		"An old link is refused",
	]);
	await ok(m, ["issue", "create", ...p, "--title", "Mail provider"]);
	await ok(m, [
		"issue",
		"edit",
		"ATL-1",
		...p,
		"--assignee",
		"dana",
		"--due",
		"2026-12-15",
		"--estimate",
		"3 points",
		"--milestone",
		"m-1",
		"--add-doc",
		"docs/guide.md",
		"--status",
		"in_progress",
	]);
	await ok(m, ["issue", "dep", "add", "ATL-1", "ATL-2", ...p]);
	await ok(m, ["issue", "ac", "check", "ATL-1", "AC-1", ...p]);
	await ok(m, [
		"issue",
		"block",
		"ATL-2",
		...p,
		"--type",
		"decision",
		"--reason",
		"Which provider?",
		"--next",
		"Dana picks one",
		"--owner",
		"dana",
	]);
	await ok(m, ["issue", "comment", "ATL-1", "Blocked on mail.", ...p, "--actor", "dana"]);
	return root;
}

describe("shipfr export bundle", () => {
	it("writes the bundle alone to stdout, the summary to stderr, and nothing in the project (AC-1, AC-3)", async () => {
		const m = machine();
		const root = await atlas(m);
		const before = snapshot(root);

		const run = await m.run(["export", "bundle", "--project", "ATL"]);
		expect(run.code).toBe(0);
		const lines = run.stdout.trimEnd().split("\n");
		expect(JSON.parse(lines[0] ?? "")).toMatchObject({
			shipfr_import: 1,
			source: { name: "atl", title: "Atlas", converter: "shipfr export" },
		});
		expect(lines.map((line) => JSON.parse(line).kind ?? "header")).toStrictEqual([
			"header",
			"person",
			"milestone",
			"document",
			"document",
			"issue",
			"issue",
			"comment",
		]);
		expect(run.stderr).toContain(
			"Exported ATL  Atlas to standard output: 2 issues, 1 milestone, 2 documents, 1 person, 1 comment.",
		);
		expect(run.stderr).toContain("Nothing in the project was written.");
		expect(snapshot(root)).toStrictEqual(before);

		// The same project, the same bytes.
		const again = await m.run(["export", "bundle", "--project", "ATL"]);
		expect(again.stdout).toBe(run.stdout);
	});

	it("writes a file with --output, reports it with --json, and import check accepts it (AC-1)", async () => {
		const m = machine();
		const root = await atlas(m);
		const before = snapshot(root);
		mkdirSync(join(m.home, "out"));

		const json = await m.run([
			"export",
			"bundle",
			"--project",
			"ATL",
			"--output",
			"out/b.jsonl",
			"--json",
		]);
		expect(json.code).toBe(0);
		const envelope = success<Omit<BundleExport, "bundle"> & { output: string }>(json);
		expect(envelope.command).toBe("export.bundle");
		const file = join(m.home, "out", "b.jsonl");
		expect(envelope.data.output).toBe(file);
		expect(envelope.data).not.toHaveProperty("bundle");
		expect(envelope.data.lines).toBe(8);
		expect(envelope.data.not_held.map((n) => n.item)).toEqual(
			expect.arrayContaining(["workflow", "uid", "fields", "project_settings"]),
		);
		expect(envelope.data.revision).toMatch(/^sha256:[0-9a-f]{64}$/);

		const text = await m.run(["export", "bundle", "--project", "ATL", "--output", "out/b.jsonl"]);
		expect(text.code).toBe(0);
		expect(text.stdout).toContain(
			`Exported ATL  Atlas to ${join("~", "out", "b.jsonl")}: 2 issues`,
		);
		expect(text.stdout).toContain("Not held in the bundle");
		// A command to paste: on Windows the whole path, which PowerShell takes as it is (SHIP-364.8).
		expect(text.stdout).toContain(
			`Check it: shipfr import check ${process.platform === "win32" ? file : join("~", "out", "b.jsonl")}`,
		);
		expect(snapshot(root)).toStrictEqual(before);

		const check = await m.run(["import", "check", "out/b.jsonl", "--json"]);
		expect(check.code).toBe(0);
		expect(success<BundleCheck>(check).data).toMatchObject({ errors: 0, valid: true });
	});

	it("refuses --json without --output, and a file it can't write", async () => {
		const m = machine();
		await atlas(m);
		const json = await m.run(["export", "bundle", "--project", "ATL", "--json"]);
		expect(json.code).toBe(2);
		expect(failed(json).error.code).toBe("invalid_input");

		const missing = await m.run([
			"export",
			"bundle",
			"--project",
			"ATL",
			"--output",
			"nope/b.jsonl",
			"--json",
		]);
		expect(missing.code).toBe(6);
		expect(failed(missing).error).toMatchObject({
			code: "io.failure",
			details: { path: "nope/b.jsonl" },
		});
	});
});

describe("the round trip", () => {
	it("imports the export into an empty project and --verify finds no difference (AC-2)", async () => {
		const m = machine();
		await atlas(m);
		mkdirSync(join(m.home, "out"));
		await ok(m, ["export", "bundle", "--project", "ATL", "--output", "out/bundle.jsonl"]);
		await ok(m, ["project", "create", "OPS", "--name", "Ops"]);
		const bundle = join(m.home, "out", "bundle.jsonl");
		const p = ["--project", "OPS"];

		const init = success<BundleImportInit>(
			await m.run(["import", "bundle", bundle, ...p, "--init", "--json"]),
		);
		expect(init.data.undecided).toStrictEqual([]);
		const report = success<BundleImportReport>(
			await m.run(["import", "bundle", bundle, ...p, "--dry-run", "--json"]),
		);
		expect(report.data.valid).toBe(true);
		await ok(m, [
			"import",
			"bundle",
			bundle,
			...p,
			"--apply",
			"--source-revision",
			report.data.source.revision,
			"--config-revision",
			report.data.config.revision,
		]);
		const verify = await m.run(["import", "bundle", bundle, ...p, "--verify", "--json"]);
		expect(verify.code).toBe(0);
		const check = success<BundleImportCheck>(verify);
		expect(check.data.differences).toStrictEqual([]);

		// What came back is the source's: title, status, body (criteria included), links.
		const source = success<IssueShow>(
			await m.run(["issue", "show", "ATL-1", "--project", "ATL", "--json"]),
		);
		const copy = success<IssueShow>(
			await m.run(["issue", "show", "OPS-1", "--project", "OPS", "--json"]),
		);
		expect(copy.data.issue.title).toBe(source.data.issue.title);
		expect(copy.data.issue.status).toBe(source.data.issue.status);
		expect(copy.data.issue.body).toBe(source.data.issue.body);
		expect(copy.data.issue.documents).toStrictEqual(source.data.issue.documents);
		expect(copy.data.issue.blocked_by).toHaveLength(1);
		const config = readFileSync(
			join(m.home, "ShipFR", "ops", ".shipfr", "imports", "atl.md"),
			"utf8",
		);
		expect(config).toContain("completed_at");
	});
});
