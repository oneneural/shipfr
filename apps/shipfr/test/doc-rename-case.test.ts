import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { DocLinks, DocList, DocRenameResult, IssueCreate } from "@shipfr/contracts";
import { type FileOps, nodeFileOps } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { removeFolder } from "../../../test/temp.ts";
import { failed, machine, type Run, snapshot, success } from "./harness.ts";

// A case-only rename (SHIP-364.13, ADR 0027): `doc rename docs/Guide.md docs/guide.md`. On a volume that finds a name
// under another case (Windows, macOS by default) the two paths are one file, so it is moved in place through a hidden
// name of its own, and a rename killed on the way is finished or dropped by the next write. On a volume that tells
// names apart it is an ordinary rename, and a different file at the new name is refused as any is. Which tests run is
// found by probing the file system the tests write in, not by the platform.

type M = ReturnType<typeof machine>;

const FROM = "docs/Guide.md";
const TO = "docs/guide.md";
const GUIDE = "# Guide\n\nBack to [the top](Guide.md#guide).\n";
const SETUP = "Read the [guide](Guide.md#start) and [[Guide]].\n";

/** Whether the file system under the temporary folder finds a file made under one case under another. */
async function caseInsensitive(): Promise<boolean> {
	const folder = mkdtempSync(join(tmpdir(), "shipfr-case-"));
	try {
		writeFileSync(join(folder, "Case-Probe.txt"), "");
		return existsSync(join(folder, "case-probe.txt"));
	} finally {
		await removeFolder(folder);
	}
}

const insensitive = await caseInsensitive();
const needsInsensitive = insensitive
	? undefined
	: "this file system tells names apart by case, so a case-only rename is an ordinary rename here";
const needsSensitive = insensitive
	? "this file system finds a name under another case, so docs/guide.md can't be another file beside docs/Guide.md"
	: undefined;

/** The data of a successful `--json` run, failing with its output otherwise. */
function data<T>(run: Run): T {
	expect(run.code, `${run.stdout}${run.stderr}`).toBe(0);
	return success<T>(run).data;
}

/** A project with `docs` mounted, docs/Guide.md linked from docs/setup.md and an issue, and that issue's file. */
async function atlas(m: M): Promise<{ root: string; issue: string }> {
	const root = m.project("atlas");
	expect((await m.run(["project", "add"], root)).code).toBe(0);
	m.folder("dev/atlas/docs");
	writeFileSync(join(root, "docs", "Guide.md"), GUIDE);
	writeFileSync(join(root, "docs", "setup.md"), SETUP);
	expect((await m.run(["doc", "mount", "docs"], root)).code).toBe(0);
	const created = data<IssueCreate>(
		await m.run(["issue", "create", "--title", "Read it", "--add-doc", FROM, "--json"], root),
	);
	return { root, issue: join(root, created.issue.file) };
}

const read = (root: string, path: string): string => readFileSync(join(root, path), "utf8");

/** Every link and name followed the rename to docs/guide.md; `other` when the next write made docs/other.md. */
async function followed(m: M, root: string, issue: string, other = false): Promise<void> {
	const more = other ? ["other.md"] : [];
	expect(readdirSync(join(root, "docs")).sort()).toStrictEqual(["guide.md", ...more, "setup.md"]);
	expect(read(root, TO)).toBe("# Guide\n\nBack to [the top](guide.md#guide).\n");
	// A wiki link by name matches in any case, so `[[Guide]]` still leads to it and is left as written.
	expect(read(root, "docs/setup.md")).toBe("Read the [guide](guide.md#start) and [[Guide]].\n");
	expect(readFileSync(issue, "utf8")).toContain(`documents:\n  - ${TO}\n`);
	const list = data<DocList>(await m.run(["doc", "list", "--json"], root));
	expect(list.documents.map((doc) => doc.path)).toStrictEqual([
		TO,
		...more.map((name) => `docs/${name}`),
		"docs/setup.md",
	]);
	const problems = data<DocLinks>(await m.run(["doc", "links", "--problems", "--json"], root));
	expect(problems.links).toStrictEqual([]);
}

/**
 * The store's file calls, with the first rename whose destination `matches` stopped `before` or `after` it runs, as a
 * process killed there leaves its files: what ran before is on disk, and nothing after it runs. The failure reaches
 * the rename's caller, which leaves the rename's journal entry open, as a kill does.
 */
function killed(matches: (to: string) => boolean, when: "before" | "after"): FileOps {
	let done = false;
	return {
		...nodeFileOps,
		rename: async (from, to) => {
			const now = !done && matches(to);
			if (now) done = true;
			if (now && when === "before") throw new Error("killed");
			await nodeFileOps.rename(from, to);
			if (now && when === "after") throw new Error("killed");
		},
	};
}

const isTemp = (to: string): boolean => basename(to).startsWith(".Guide.md.rename-");
const isTo = (to: string): boolean => basename(to) === "guide.md";

/** The project's docs folder: the hidden name a killed rename left, and the rest. */
function docsOf(root: string): { hidden: string[]; shown: string[] } {
	const names = readdirSync(join(root, "docs")).sort();
	return {
		hidden: names.filter((name) => name.startsWith(".")),
		shown: names.filter((name) => !name.startsWith(".")),
	};
}

describe("a case-only rename on a file system that finds a name under another case", () => {
	it.skipIf(needsInsensitive !== undefined)(
		skipped("plans it in a dry run, writing nothing, then renames it in place", needsInsensitive),
		async () => {
			const m = machine();
			const { root, issue } = await atlas(m);
			const before = snapshot(root);
			const planned = data<DocRenameResult>(
				await m.run(["doc", "rename", FROM, TO, "--dry-run", "--json"], root),
			);
			expect(planned.change).toBe("planned");
			expect(
				planned.plan.files.map(({ path, kind, action }) => [path, kind, action]),
			).toStrictEqual([
				[FROM, "document", "move"],
				[expect.stringMatching(/^\.shipfr\/issues\/ATL-\d+-read-it\.md$/), "issue", "edit"],
				["docs/setup.md", "document", "edit"],
			]);
			expect(snapshot(root)).toStrictEqual(before);

			const renamed = data<DocRenameResult>(
				await m.run(["doc", "rename", FROM, TO, "--plan", planned.plan.digest, "--json"], root),
			);
			expect(renamed).toMatchObject({ change: "renamed", document: { path: TO } });
			await followed(m, root, issue);
		},
	);

	it.skipIf(needsInsensitive !== undefined)(
		skipped(
			"killed before its first move: nothing moved, and the next write ends it",
			needsInsensitive,
		),
		async () => {
			const m = machine();
			const { root } = await atlas(m);
			const before = snapshot(root);
			const run = await m.run(["doc", "rename", FROM, TO], root, killed(isTemp, "before"));
			expect(run.code).not.toBe(0);
			expect(snapshot(root)).toStrictEqual(before);
			expect(data(await m.run(["doc", "create", "docs/other.md", "--json"], root))).toBeDefined();
			expect(readdirSync(join(root, "docs")).sort()).toStrictEqual([
				"Guide.md",
				"other.md",
				"setup.md",
			]);
			expect(read(root, FROM)).toBe(GUIDE);
			expect(read(root, "docs/setup.md")).toBe(SETUP);
			// Nothing is left open: the rename can be made again.
			data(await m.run(["doc", "rename", FROM, TO, "--json"], root));
		},
	);

	for (const [title, at] of [
		["killed after the move to its hidden name", () => killed(isTemp, "after")],
		["killed before the final move", () => killed(isTo, "before")],
	] as const) {
		it.skipIf(needsInsensitive !== undefined)(
			skipped(`${title}: the next write moves it on and rewrites the links`, needsInsensitive),
			async () => {
				const m = machine();
				const { root, issue } = await atlas(m);
				expect((await m.run(["doc", "rename", FROM, TO], root, at())).code).not.toBe(0);
				// The document waits under its hidden name, which no listing shows; nothing else was written.
				const { hidden, shown } = docsOf(root);
				expect(shown).toStrictEqual(["setup.md"]);
				expect(hidden).toHaveLength(1);
				expect(hidden[0]).toMatch(/^\.Guide\.md\.rename-[0-9a-f]{8}$/);
				expect(read(root, `docs/${hidden[0]}`)).toBe(GUIDE);
				expect(read(root, "docs/setup.md")).toBe(SETUP);

				data(await m.run(["doc", "create", "docs/other.md", "--json"], root));
				await followed(m, root, issue, true);
			},
		);
	}

	it.skipIf(needsInsensitive !== undefined)(
		skipped(
			"killed after the final move, before the links: the next write rewrites them",
			needsInsensitive,
		),
		async () => {
			const m = machine();
			const { root, issue } = await atlas(m);
			const run = await m.run(["doc", "rename", FROM, TO], root, killed(isTo, "after"));
			expect(run.code).not.toBe(0);
			expect(docsOf(root)).toStrictEqual({ hidden: [], shown: ["guide.md", "setup.md"] });
			expect(read(root, "docs/setup.md")).toBe(SETUP);

			data(await m.run(["doc", "create", "docs/other.md", "--json"], root));
			await followed(m, root, issue, true);
		},
	);

	it.skipIf(needsInsensitive !== undefined)(
		skipped(
			"leaves its hidden name where it is, blocked, when that file changed meanwhile",
			needsInsensitive,
		),
		async () => {
			const m = machine();
			const { root } = await atlas(m);
			expect(
				(await m.run(["doc", "rename", FROM, TO], root, killed(isTo, "before"))).code,
			).not.toBe(0);
			const [hidden] = docsOf(root).hidden;
			if (hidden === undefined) throw new Error("no hidden name left");
			const edited = `${GUIDE}Edited meanwhile.\n`;
			writeFileSync(join(root, "docs", hidden), edited);
			// The next write settles what it can: a file changed under the hidden name isn't the rename's to move.
			await m.run(["doc", "create", "docs/other.md", "--json"], root);
			expect(docsOf(root)).toStrictEqual({ hidden: [hidden], shown: ["other.md", "setup.md"] });
			expect(read(root, `docs/${hidden}`)).toBe(edited);
			expect(read(root, "docs/setup.md")).toBe(SETUP);
		},
	);
});

describe("a case-only rename on a file system that tells names apart by case", () => {
	it.skipIf(needsSensitive !== undefined)(
		skipped(
			"refuses it while another file is at docs/guide.md, writing nothing, and renames it once that file goes",
			needsSensitive,
		),
		async () => {
			const m = machine();
			const { root, issue } = await atlas(m);
			writeFileSync(join(root, "docs", "guide.md"), "# Another guide\n");
			const before = snapshot(root);
			for (const dry of [["--dry-run"], []]) {
				const refused = await m.run(["doc", "rename", FROM, TO, ...dry, "--json"], root);
				expect(refused.code, dry.join(" ")).toBe(4);
				expect(failed(refused).error).toMatchObject({
					code: "conflict.document_exists",
					details: { path: TO },
				});
			}
			expect(snapshot(root)).toStrictEqual(before);

			rmSync(join(root, "docs", "guide.md"));
			data(await m.run(["doc", "rename", FROM, TO, "--json"], root));
			await followed(m, root, issue);
		},
	);
});
