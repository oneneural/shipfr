import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	BundleCheck,
	BundleImportApplied,
	BundleImportCheck,
	BundleImportReport,
	ImportInvalidRecord,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { failed, machine, snapshot, success } from "./harness.ts";
import { sha } from "./restore-craft.ts";

// The documents of somebody else's bundle go where `doc create` makes one, and nowhere else: the dry run names every
// path no document can have, the import refuses the same, and nothing is written (ADR 0019).

type M = ReturnType<typeof machine>;

const document = (id: string, path?: string, more: object = {}): object => ({
	kind: "document",
	id,
	title: `Title ${id.replace(/[^a-z0-9]/gi, " ")}`,
	...(path === undefined ? {} : { path }),
	body: { format: "markdown", text: "Hello.\n" },
	...more,
});

/** A project keyed VBX with `mount` as its mount, and a bundle of `documents` beside it, ready for its dry run. */
async function given(
	documents: readonly object[],
	{ mount = "docs", settings = "" }: { mount?: string; settings?: string } = {},
) {
	const m = machine();
	const root = m.folder("vbx");
	if (mount !== ".") mkdirSync(join(root, mount));
	const ran = async (...args: string[]): Promise<void> => {
		const run = await m.run(args, root);
		expect(run.code, run.stdout + run.stderr).toBe(0);
	};
	await ran("project", "add", "--init", "--key", "VBX", "--name", "vbx");
	await ran("doc", "mount", mount);
	if (settings !== "") {
		const file = join(root, ".shipfr", "project.md");
		const text = readFileSync(file, "utf8");
		const edited = text.replace(/(\n {4}path: [^\n]*)/, `$1\n    ${settings}`);
		expect(edited).not.toBe(text);
		writeFileSync(file, edited);
	}
	const bundle = join(m.home, "wiki.jsonl");
	const records = [{ shipfr_import: 1, source: { name: "wiki" } }, ...documents];
	writeFileSync(bundle, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);
	await ran("import", "bundle", bundle, "--init");
	return { m, root, bundle };
}

/** The bundle's revision, as `import check` gives it for a valid bundle and a refused one. */
async function bundleRevision(m: M, bundle: string): Promise<string> {
	const run = await m.run(["import", "check", bundle, "--json"]);
	const check =
		run.code === 0
			? success<BundleCheck>(run).data
			: (failed(run).error.details as unknown as { report: BundleCheck }).report;
	return check.bundle.revision;
}

const dryRun = (m: M, root: string, bundle: string) =>
	m.run(["import", "bundle", bundle, "--dry-run", "--json"], root);
const apply = async (m: M, root: string, bundle: string) =>
	m.run(
		[
			"import",
			"bundle",
			bundle,
			"--apply",
			"--source-revision",
			await bundleRevision(m, bundle),
			"--config-revision",
			`sha256:${sha(readFileSync(join(root, ".shipfr", "imports", "wiki.md")))}`,
			"--json",
		],
		root,
	);

/** What the dry run and the import both refuse, by the document's ID; the project's files are as they were. */
async function refusals(m: M, root: string, bundle: string): Promise<Map<string, string>> {
	const before = snapshot(root);
	const errors: ReturnType<typeof failed>["error"][] = [];
	for (const run of [await dryRun(m, root, bundle), await apply(m, root, bundle)]) {
		expect(run.code, run.stdout).toBe(5);
		errors.push(failed(run).error);
	}
	expect(errors.map((error) => error.code)).toStrictEqual([
		"import.records_invalid",
		"import.records_invalid",
	]);
	expect(snapshot(root)).toStrictEqual(before);
	const [asked, imported] = errors.map(
		(error) => (error.details as { invalid: ImportInvalidRecord[] }).invalid,
	);
	expect(imported).toStrictEqual(asked);
	return new Map(
		(asked ?? []).map((record) => [
			String(record.record),
			record.diagnostics.map((diagnostic) => diagnostic.message).join("\n"),
		]),
	);
}

describe("a bundle's document paths", () => {
	it("are refused where `doc create` refuses them, every one at once, by the dry run and the import", async () => {
		const paths = [
			"root/.npmrc",
			"root/.mcp.json",
			"root/.github/workflows/ci.yml",
			"root/.claude/skills/x/SKILL.md",
			"root/.shipfr/issues/VBX-9-evil.md",
			"root/package.json",
			"root/../../out.md",
			"root/x\\y.md",
			"root/sub/",
			"root/What is it?.md",
			"root/aux/index.md",
			`root/${"n".repeat(300)}.md`,
		];
		const { m, root, bundle } = await given(
			[document("fine", "root/fine.md"), ...paths.map((path, i) => document(`d${i}`, path))],
			{ mount: "." },
		);
		const refused = await refusals(m, root, bundle);
		expect([...refused.keys()].sort()).toStrictEqual(paths.map((_, i) => `d${i}`).sort());
		for (const path of paths) {
			const made = await m.run(["doc", "create", path.slice("root/".length), "--title", "T"], root);
			expect(made.code, path).not.toBe(0);
		}
	});

	it("are refused in a folder the mount leaves out, or where a file stands in a folder's place", async () => {
		const { m, root, bundle } = await given(
			[document("kept-out", "docs/private/a.md"), document("in-file", "docs/file/b.md")],
			{ settings: 'exclude: ["private/**"]' },
		);
		writeFileSync(join(root, "docs", "file"), "not a folder\n");
		const refused = await refusals(m, root, bundle);
		expect([...refused.keys()].sort()).toStrictEqual(["in-file", "kept-out"]);
		expect(refused.get("in-file")).toContain("a file stands where one of its folders must be");
	});

	it("are refused in a read-only mount, with what the person can do", async () => {
		const { m, root, bundle } = await given([document("a", "docs/a.md")], {
			settings: "editable: false",
		});
		const said = (await refusals(m, root, bundle)).get("a");
		expect(said).toContain("remove `editable: false` from the mount in .shipfr/project.md");
		expect(said).toContain("give the document another mount in its `path`");
	});

	it("are refused twice at one place, each naming the other", async () => {
		const { m, root, bundle } = await given([
			document("one", "docs/a.md"),
			document("two", "docs/a.md"),
			document("file", "docs/b.md"),
			document("under", "docs/b.md/c.md"),
		]);
		const refused = await refusals(m, root, bundle);
		expect(refused.get("one")).toContain('"two"');
		expect(refused.get("two")).toContain('"one"');
		expect(refused.get("under")).toContain('"file"');
	});

	it("name a document over limits.document_bytes before the import", async () => {
		const { m, root, bundle } = await given([
			document("small", "docs/a.md"),
			document("large", "docs/b.md", {
				body: { format: "markdown", text: "x ".repeat(1_000_000) },
			}),
		]);
		const refused = await refusals(m, root, bundle);
		expect([...refused.keys()]).toStrictEqual(["large"]);
		expect(refused.get("large")).toContain("document_bytes");
	});

	it("are checked by `import check` without a project, as far as no project takes them", async () => {
		const { m, bundle } = await given([
			document("fine", "docs/a.md"),
			document("hidden", "docs/.github/ci.md"),
			document("windows", "docs/aux/index.md"),
		]);
		const run = await m.run(["import", "check", bundle]);
		expect(run.code, run.stdout).toBe(5);
		expect(run.stdout).toMatch(/line 3 +document +hidden +error/);
		expect(run.stdout).toMatch(/line 4 +document +windows +warning/);
		expect(run.stdout).not.toMatch(/line 2 /);
	});
});

describe("a secret in a bundle", () => {
	it("is named by the dry run as by the import, by file, kind and line, never by its value", async () => {
		const secret = `ghp_${"abcdefghijklmnopqrstuvwxyz0123456789"}`;
		const { m, root, bundle } = await given([
			document("a", "docs/a.md", { body: { format: "markdown", text: `Key:\n${secret}\n` } }),
		]);
		const before = snapshot(root);
		for (const run of [await dryRun(m, root, bundle), await apply(m, root, bundle)]) {
			expect(run.code, run.stdout).toBe(5);
			expect(failed(run).error).toMatchObject({
				code: "content.secret",
				message: expect.stringMatching(/docs\/a\.md \(github_token, line \d+\)/),
			});
			expect(run.stdout).not.toContain(secret);
		}
		expect(snapshot(root)).toStrictEqual(before);
	});
});

describe("a document without a path", () => {
	it("gets a plain name when its ID can't be one, says so, keeps its ID, and verifies", async () => {
		const ids = ["https://wiki.example/x?z=1", "a/../b", ".hidden", "wiki:Home", "con", "plain"];
		const { m, root, bundle } = await given(ids.map((id) => document(id)));
		const report = success<BundleImportReport>(await dryRun(m, root, bundle)).data;
		expect(report.lossy).toContainEqual(
			expect.objectContaining({
				item: "document_name",
				values: expect.arrayContaining([
					expect.stringMatching(/^wiki:Home as docs\/wiki-home-title-wiki-home\.md$/),
				]),
			}),
		);
		const applied = await apply(m, root, bundle);
		expect(applied.code, applied.stdout).toBe(0);
		expect(success<BundleImportApplied>(applied).data).toBeDefined();
		const files = Object.keys(snapshot(join(root, "docs"))).filter((path) => path.endsWith(".md"));
		expect(files).toHaveLength(ids.length);
		for (const file of files) expect(file).toMatch(/^(\.\/)?[a-z0-9-]+\.md$/);
		expect(readFileSync(join(root, "docs", "wiki-home-title-wiki-home.md"), "utf8")).toContain(
			"wiki:Home",
		);
		const verified = await m.run(["import", "bundle", bundle, "--verify", "--json"], root);
		expect(success<BundleImportCheck>(verified).data.equal).toBe(true);
	});

	const why = process.platform === "win32" ? "Windows holds no name with a colon" : undefined;
	it.skipIf(why !== undefined)(
		skipped("is found by --verify under the name an earlier version gave it", why),
		async () => {
			const { m, root, bundle } = await given([document("wiki:Home")]);
			const applied = await apply(m, root, bundle);
			expect(applied.code, applied.stdout).toBe(0);
			// As an earlier version left it: the ID in the file's name, and nowhere in the file.
			const now = join(root, "docs", "wiki-home-title-wiki-home.md");
			const text = readFileSync(now, "utf8");
			writeFileSync(
				join(root, "docs", "wiki:Home-title-wiki-home.md"),
				text.replace(/^.*wiki:Home.*\n/m, ""),
			);
			rmSync(now);
			const verified = await m.run(["import", "bundle", bundle, "--verify", "--json"], root);
			expect(verified.code, verified.stdout).toBe(0);
		},
	);

	it("goes to the file of a mount that is one file", async () => {
		const { m, root, bundle } = await given([document("readme", "readme/")]);
		writeFileSync(join(root, "README.md"), "# Here\n");
		expect((await m.run(["doc", "mount", "README.md"], root)).code).toBe(0);
		rmSync(join(root, "README.md"));
		const applied = await apply(m, root, bundle);
		expect(applied.code, applied.stdout).toBe(0);
		expect(readFileSync(join(root, "README.md"), "utf8")).toContain("Hello.");
	});
});

describe("names Windows keeps", () => {
	it("are no import's settings file: --init says to give --name", async () => {
		const { m, root } = await given([document("a", "docs/a.md")]);
		const bundle = join(m.home, "aux.jsonl");
		writeFileSync(bundle, `${JSON.stringify({ shipfr_import: 1, source: { name: "aux" } })}\n`);
		const before = snapshot(root);
		const refused = await m.run(["import", "bundle", bundle, "--init", "--json"], root);
		expect(refused.code, refused.stdout).toBe(2);
		expect(failed(refused).error.hint).toContain("--name");
		expect(snapshot(root)).toStrictEqual(before);
		const named = await m.run(["import", "bundle", bundle, "--init", "--name", "wiki2"], root);
		expect(named.code, named.stdout + named.stderr).toBe(0);
	});
});
