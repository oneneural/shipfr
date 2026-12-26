import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { watchMountOf } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { createFileContentStore } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// SHIP-491: nothing a mount's exclusions leave out is listed or found, whichever link leads to it, and the walk
// (`listMount`: doc list, search, exports, backups) agrees with finding one path (`locateDocument`: doc show).

/** Every project's files, below `docs`; a name holding `secret` is one the case leaves out. */
const FILES = [
	"open.md",
	"private/open.md",
	"private/deep/open.md",
	"private/secret/secret.md",
	"private/secret/deep/secret.md",
	"private/secret-draft.md",
	"public/open.md",
	".hidden/secret.md",
	"tools/node_modules/secret.md",
	"tools/open.md",
];
const EXCLUDE = ["private/secret/**", "private/secret-*.md"];

interface Case {
	readonly name: string;
	/** Each link, below `docs`, and its target as `ln -s` takes it. */
	readonly links: Readonly<Record<string, string>>;
	readonly exclude?: readonly string[];
	/** Paths, below `docs`, that must be refused as excluded. */
	readonly excluded: readonly string[];
	/** Paths, below `docs`, that must be listed and found. */
	readonly listed?: readonly string[];
}

const CASES: readonly Case[] = [
	{
		name: "no link",
		links: {},
		excluded: [],
		listed: ["open.md", "private/open.md", "private/deep/open.md", "public/open.md"],
	},
	{
		name: "a link to the folder above an excluded one",
		links: { "a-link": "private" },
		excluded: ["a-link/secret/secret.md", "a-link/secret/deep/secret.md", "a-link/secret-draft.md"],
		listed: ["a-link/open.md", "a-link/deep/open.md"],
	},
	{
		name: "a link to the mount itself",
		links: { "a-link": "." },
		excluded: ["a-link/private/secret/secret.md", "a-link/.hidden/secret.md"],
		listed: ["open.md", "private/open.md"],
	},
	{
		name: "a link to the excluded folder",
		links: { "a-link": "private/secret" },
		excluded: ["a-link/secret.md", "a-link/deep/secret.md"],
	},
	{
		name: "a link to a folder inside the excluded one",
		links: { "a-link": "private/secret/deep" },
		excluded: ["a-link/secret.md"],
	},
	{
		name: "a link to an excluded file",
		links: { "a-link.md": "private/secret/secret.md" },
		excluded: ["a-link.md"],
	},
	{
		name: "a link to a link to the folder above",
		links: { "a-link": "b-link", "b-link": "private" },
		excluded: ["a-link/secret/secret.md", "b-link/secret/secret.md", "b-link/secret-draft.md"],
		listed: ["a-link/open.md"],
	},
	{
		name: "a link below a link",
		links: { "a-link": "public", "public/b-link": "../private" },
		excluded: ["a-link/b-link/secret/secret.md", "a-link/b-link/secret-draft.md"],
		listed: ["a-link/open.md", "a-link/b-link/open.md"],
	},
	{
		name: "a link in the excluded folder to an open file",
		links: { "a-link": "private", "private/secret/out.md": "../../open.md" },
		excluded: ["a-link/secret/out.md"],
		listed: ["a-link/open.md"],
	},
	{
		name: "a link an exclusion names, reached by another link",
		links: { "a-link": "private", "private/secret-link.md": "../open.md" },
		excluded: ["a-link/secret-link.md"],
		listed: ["a-link/open.md"],
	},
	{
		name: "a link to a folder above one the defaults leave out",
		links: { "a-link": "tools" },
		excluded: ["a-link/node_modules/secret.md"],
		listed: ["a-link/open.md"],
	},
	{
		name: "a link an exclusion names, to an open folder",
		links: { "a-link": "public" },
		exclude: [...EXCLUDE, "a-link"],
		excluded: [],
		listed: ["public/open.md"],
	},
];

function layout(links: Case["links"], docs: string): void {
	for (const path of FILES) {
		mkdirSync(dirname(join(docs, path)), { recursive: true });
		writeFileSync(join(docs, path), `# ${path}\n`);
	}
	for (const [path, target] of Object.entries(links)) symlinkSync(target, join(docs, path));
}

describe.each([
	["a mounted folder", "docs", false],
	["the project root", ".", false],
	["a mount that is a link", "docs", true],
] as const)("exclusions through links, in %s", (_name, mount, linked) => {
	it.each(CASES)("$name", async ({ links, exclude = EXCLUDE, excluded, listed = [] }) => {
		const root = tempFolder();
		mkdirSync(join(root, ".shipfr"));
		const docs = mount === "." ? root : join(root, linked ? "real" : "docs");
		layout(links, docs);
		if (linked) symlinkSync("real", join(root, "docs"));
		const at = (path: string): string => (mount === "." ? path : `docs/${path}`);
		// The filter core walks with: the defaults and the mount's patterns.
		const { filter } = watchMountOf({ key: "docs", path: mount, exclude, landing: null });
		const store = createFileContentStore();
		const locate = (path: string) =>
			store.locateDocument(root, mount, path, (rel) => filter.excluded(rel));

		const listing = await store.listMount(root, mount, filter);
		if (listing.kind !== "listed") throw new Error(listing.kind);
		const paths = listing.entries.map((e) => (e.kind === "file" ? e.file.path : e.path));
		expect(paths.filter((path) => path.includes("secret"))).toStrictEqual([]);
		for (const path of listed) expect(paths).toContain(at(path));
		// What the walk lists is found by its path, and what is refused as excluded is not listed.
		for (const path of paths) expect(await locate(path), path).toMatchObject({ kind: "found" });
		for (const path of excluded) {
			expect(paths).not.toContain(at(path));
			expect(await locate(at(path)), path).toStrictEqual({ kind: "refused", reason: "excluded" });
		}
	});
});
