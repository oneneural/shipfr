import {
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { DocList, SearchResult } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";

// SHIP-491: a document the mount's exclusions leave out stays out of doc list, search, the exports and the backups
// when a link leads to a folder above it, as doc show refuses it; and out of an index that held it.

type M = ReturnType<typeof machine>;

const WORD = "zanzibar";
const LINKS: Readonly<Record<string, string>> = {
	"a-link": "private",
	"b-link": "a-link",
	"c-link": "private/secret",
	"d-link": ".",
	"e-link.md": "private/secret/keys.md",
};
const EXCLUDED = [
	"docs/private/secret/keys.md",
	"docs/a-link/secret/keys.md",
	"docs/b-link/secret/keys.md",
	"docs/c-link/keys.md",
	"docs/d-link/private/secret/keys.md",
	"docs/e-link.md",
];

async function ok(m: M, args: readonly string[], cwd: string): Promise<string> {
	const run = await m.run(args, cwd);
	expect(run.code, `${args.join(" ")}\n${run.stderr}`).toBe(0);
	return run.stdout;
}

async function atlas(m: M, exclude: readonly string[]): Promise<string> {
	const root = join(m.root, "atlas");
	const docs = join(root, "docs");
	mkdirSync(join(docs, "private", "secret"), { recursive: true });
	writeFileSync(join(docs, "private", "secret", "keys.md"), `# Keys\n\n${WORD} token\n`);
	writeFileSync(join(docs, "private", "open.md"), "# Open\n\npelican\n");
	for (const [name, target] of Object.entries(LINKS)) symlinkSync(target, join(docs, name));
	await ok(m, ["project", "add", "--init", "--key", "ATL"], root);
	await ok(m, ["issue", "create", "--title", "One"], root);
	await ok(m, ["doc", "mount", "docs", ...exclude.flatMap((each) => ["--exclude", each])], root);
	return root;
}

const listed = async (m: M, root: string): Promise<string[]> =>
	success<DocList>(await m.run(["doc", "list", "--json"], root)).data.documents.map(
		(document) => document.path,
	);
const found = async (m: M, root: string, word: string): Promise<number> =>
	success<SearchResult>(await m.run(["search", word, "--json"], root)).data.total;

/** A file's text, or every file's under a folder, joined: what it carries. */
function textOf(path: string): string {
	if (statSync(path).isFile()) return readFileSync(path, "utf8");
	return readdirSync(path, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))
		.join("\n");
}

describe("a document the exclusions leave out, behind links", () => {
	it("is in no list, search, export or backup, as doc show refuses it", async () => {
		const m = machine();
		const root = await atlas(m, ["private/secret/**"]);

		for (const path of EXCLUDED) {
			const refusal = failed(await m.run(["doc", "show", path, "--json"], root));
			expect(refusal, path).toMatchObject({
				error: { code: "not_found.document", details: { reason: "excluded" } },
			});
		}
		const paths = await listed(m, root);
		expect(paths).toStrictEqual(["docs/a-link/open.md"]);
		for (const path of paths) await ok(m, ["doc", "show", path], root);
		expect(await found(m, root, WORD)).toBe(0);
		expect(await found(m, root, "pelican")).toBe(1);

		for (const args of [
			["backup", "create"],
			["export", "archive"],
		]) {
			const zip = join(m.root, `${args[0]}.zip`);
			await ok(m, [...args, "--output", zip], root);
			// A zip holds its entries' names as they are.
			const bytes = readFileSync(zip);
			expect(bytes.includes("docs/a-link/open.md"), args.join(" ")).toBe(true);
			expect(bytes.includes("keys.md"), args.join(" ")).toBe(false);
		}
		for (const args of [
			["export", "bundle"],
			["export", "site", "--all-issues", "--docs", "docs"],
		]) {
			const output = join(m.root, `${args[1]}`);
			await ok(m, [...args, "--output", output], root);
			expect(textOf(output), args.join(" ")).toContain("pelican");
			expect(textOf(output), args.join(" ")).not.toContain(WORD);
		}
	});

	it("goes from an index that holds it at the next search", async () => {
		const m = machine();
		const root = await atlas(m, ["elsewhere"]);
		expect(await found(m, root, WORD)).toBeGreaterThan(0);
		const descriptor = join(root, ".shipfr", "project.md");
		const text = readFileSync(descriptor, "utf8");
		expect(text).toContain("elsewhere");
		writeFileSync(descriptor, text.replace("elsewhere", "private/secret/**"));
		expect(await found(m, root, WORD)).toBe(0);
		expect(await found(m, root, "pelican")).toBe(1);
	});
});
