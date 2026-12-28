import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { removeFolder } from "../../../test/temp.ts";
import { checkRepo, findLookups, tablesIn } from "../scripts/own-keys.ts";

// A plain-object table looked up by text a person or a file gives must check the key is its own: `constructor`,
// `toString` and `__proto__` are every object's. `pnpm lint` runs the script, so a new unguarded lookup fails it.

const script = fileURLToPath(new URL("../scripts/own-keys.ts", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));

const TABLE = "const UNITS: Readonly<Record<string, number>> = { kib: 1024, mib: 1048576 };\n";
const found = (text: string): string[] =>
	findLookups("x.ts", text).map((f) => `${f.line}:${f.column} ${f.rule} ${f.match}`);

describe("tablesIn", () => {
	it("finds string-keyed object literals, a type over several lines or with one-line object members too", () => {
		const text = [
			TABLE,
			"const KNOWN: Readonly<",
			"	Record<string, { slug: string; requires?: readonly string[] }>",
			"> = {",
			'	done: { slug: "done" },',
			"};",
			"	const counts: Record<string, number> = {};",
			"const BY_INDEX: { [name: string]: string } = {};",
			"const handlers: Record<string, () => void> = {};",
		].join("\n");
		expect(tablesIn(text)).toStrictEqual(["UNITS", "KNOWN", "counts", "BY_INDEX", "handlers"]);
	});

	it("leaves out a Map, a null-prototype object, a table keyed by a union and one built by a function", () => {
		const text = [
			'const UNITS = new Map<string, number>([["kib", 1024]]);',
			"const SAFE: Record<string, number> = Object.create(null);",
			'const LABEL: Readonly<Record<IssueState, string>> = { todo: "To do" };',
			"export const VALUES: Readonly<Record<string, readonly string[]>> = (() => {",
			"	return {};",
			"})();",
		].join("\n");
		expect(tablesIn(text)).toStrictEqual([]);
	});
});

describe("findLookups", () => {
	it("finds a computed read, an optional read, a counter and an in test", () => {
		const text = [
			TABLE,
			"const a = UNITS[unit.toLowerCase()];",
			"const b = UNITS?.[unit] ?? 1;",
			"UNITS[unit] += 1;",
			"if (unit in UNITS) b();",
		].join("\n");
		expect(found(text)).toStrictEqual([
			"3:11 table-read UNITS[unit.toLowerCase()]",
			"4:11 table-read UNITS?.[unit]",
			"5:1 table-read UNITS[unit]",
			"6:10 table-in in UNITS",
		]);
	});

	it("finds a key cast to keyof typeof, whatever the table", () => {
		expect(found("const to = letter[key as keyof typeof letter];\n")).toStrictEqual([
			"1:23 keyof-cast as keyof typeof",
		]);
	});

	it("passes a read guarded by Object.hasOwn on its line or just before, a literal key, a write and a for-in", () => {
		const text = [
			TABLE,
			"const a = Object.hasOwn(UNITS, unit) ? UNITS[unit] : undefined;",
			"const b = Object.hasOwn(UNITS, unit)",
			"	? UNITS[unit]",
			"	: undefined;",
			'const c = UNITS["kib"] + UNITS[0];',
			"UNITS[unit] = 1;",
			"delete UNITS[unit];",
			"for (const key in UNITS) use(key);",
			"// UNITS[unit] in a comment",
			" * UNITS[unit] in a doc comment",
			"const d = OTHER[unit] + MY_UNITS[unit] + x.UNITS[unit];",
		].join("\n");
		expect(found(text)).toStrictEqual([]);
	});

	it("names a guard for another table no guard", () => {
		const text = [TABLE, "const a = Object.hasOwn(OTHER, unit) ? UNITS[unit] : undefined;"].join(
			"\n",
		);
		expect(found(text)).toStrictEqual(["3:40 table-read UNITS[unit]"]);
	});
});

describe("the own-keys script", () => {
	let folder: string | undefined;
	afterEach(async () => {
		if (folder) await removeFolder(folder);
		folder = undefined;
	});

	/** A new Git repository holding these files, some only in the working tree. */
	function gitRepo(files: Record<string, string>, staged: readonly string[] = []): string {
		folder = mkdtempSync(join(tmpdir(), "shipfr-own-keys-"));
		const env = { PATH: process.env.PATH, HOME: folder, GIT_CONFIG_NOSYSTEM: "1" };
		const git = (...args: string[]) => {
			const run = spawnSync("git", args, { cwd: folder, env, encoding: "utf8" });
			if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
		};
		git("init", "-q");
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(dirname(join(folder, path)), { recursive: true });
			writeFileSync(join(folder, path), text);
		}
		if (staged.length > 0) git("add", ...staged);
		return folder;
	}

	const run = (root: string) =>
		spawnSync(process.execPath, [script, root], {
			encoding: "utf8",
			env: childEnv({ PATH: process.env.PATH }),
		});

	const clean = {
		"packages/core/src/limits.ts": `${TABLE}export const f = (u: string) => (Object.hasOwn(UNITS, u) ? UNITS[u] : 0);\n`,
		"packages/core/test/limits.test.ts": `${TABLE}UNITS[u];\n`,
		"apps/shipfr/scripts/x.ts": `${TABLE}UNITS[u];\n`,
	};

	it("passes source with every lookup guarded, and reads no tests or scripts", () => {
		const result = run(gitRepo(clean, ["packages/core/src/limits.ts"]));
		expect(result.stderr).toBe("");
		expect(result.status).toBe(0);
		expect(result.stdout).toBe("own-keys: 1 source file, no unguarded table lookups\n");
	});

	it("fails on an unguarded lookup in a tracked or a new file, naming the file, line and rule", () => {
		const root = gitRepo(
			{
				...clean,
				"apps/web/src/new/keys.tsx": `${TABLE}export const k = (u: string) => UNITS[u];\n`,
			},
			["packages/core/src/limits.ts"],
		);
		const result = run(root);
		expect(result.status).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("apps/web/src/new/keys.tsx:2:33  table-read  UNITS[u]");
		expect(result.stderr).toContain("own-keys: 1 unguarded lookup.");
	});

	it("finds no unguarded lookup in this repository", () => {
		expect(checkRepo(repo).findings).toEqual([]);
	});
});
