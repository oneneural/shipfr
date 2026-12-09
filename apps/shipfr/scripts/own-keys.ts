// Fails when source code looks up a plain-object table by a computed key without checking the key is the table's own:
// `node apps/shipfr/scripts/own-keys.ts [root]`. `pnpm lint` runs it, so `pnpm check` does.
// A plain object inherits `constructor`, `toString`, `__proto__` and the rest of `Object.prototype`, so text a person
// types must never be looked up in one unguarded: `UNIT_WORDS["constructor"]` is a function, not undefined.
// It reads every `.ts` and `.tsx` file under `packages/*/src` and `apps/*/src` that Git tracks or would add, and finds
// each name declared with a `Record<string, …>` or `{ [key: string]: … }` type and an object literal (`= {`). A read of
// one by a computed key (`TABLE[key]`, `TABLE?.[key]`, `TABLE[key] += 1`) or an `in` test (`key in TABLE`) is a finding
// unless `Object.hasOwn(TABLE, ` is on its line or the three before it. So is any `[key as keyof typeof table]`.
// A write alone (`TABLE[key] = value`, `delete TABLE[key]`) is not. Use `Object.hasOwn`, a `Map`, or
// `Object.create(null)`. It imports only `node:*`.
// It reads text, not types, so it can't see: a table built by a function, parsed YAML or JSON, or a parameter; a table
// imported from another file; one typed by a type alias or with `satisfies Record<…>`; a lookup whose key starts on the
// next line (`TABLE[` then the key); or a destructured read (`const { [key]: value } = TABLE`). Guard those by hand.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export interface Finding {
	readonly file: string;
	readonly line: number;
	readonly column: number;
	readonly rule: "table-read" | "table-in" | "keyof-cast";
	readonly match: string;
}

const WHAT: ReadonlyMap<Finding["rule"], string> = new Map([
	["table-read", "a computed read of a string-keyed object table without Object.hasOwn"],
	["table-in", "an `in` test on a string-keyed object table, which inherited names pass"],
	["keyof-cast", "a computed key cast to `keyof typeof`, which inherited names pass"],
]);

/**
 * `const NAME: <type> = {`, the type over several lines too: no `=` in it but an arrow's, and no `;` that ends a line
 * (a statement's end; an object type's members on one line are separated by `; `).
 */
const DECLARATION =
	/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*:((?:[^=;]|=>|;(?![ \t]*\n))*?)=\s*\{/g;
const STRING_KEYED = /\bRecord<\s*string\s*,|\[\s*[A-Za-z_$][\w$]*\s*:\s*string\s*\]\s*:/;
const KEYOF_CAST = /\bas\s+keyof\s+typeof\b/g;
/** How many lines before a lookup its `Object.hasOwn` guard may start. */
const GUARD_LINES = 3;

const escaped = (name: string): string => name.replace(/\$/g, "\\$");

/** The string-keyed object tables a file declares, by name. */
export function tablesIn(text: string): readonly string[] {
	const names = new Set<string>();
	for (const match of text.matchAll(DECLARATION)) {
		if (STRING_KEYED.test(match[2] ?? "")) names.add(match[1] as string);
	}
	return [...names];
}

/** The text from an opening `[` to its matching `]`, or null when the line ends first. */
function bracketed(
	line: string,
	open: number,
): { readonly key: string; readonly end: number } | null {
	let depth = 0;
	for (let i = open; i < line.length; i++) {
		if (line[i] === "[") depth++;
		else if (line[i] === "]") {
			depth--;
			if (depth === 0) return { key: line.slice(open + 1, i), end: i };
		}
	}
	return null;
}

const LITERAL_KEY = /^\s*(?:"[^"]*"|'[^']*'|`[^`$]*`|\d+)\s*$/;

/** Every unguarded lookup in one file's source. */
export function findLookups(file: string, text: string): Finding[] {
	const findings: Finding[] = [];
	const lines = text.split("\n");
	const tables = tablesIn(text);
	const guarded = (name: string, at: number): boolean =>
		lines
			.slice(Math.max(0, at - GUARD_LINES), at + 1)
			.some((line) => line.includes(`Object.hasOwn(${name},`));
	lines.forEach((line, index) => {
		const trimmed = line.trimStart();
		if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return;
		const add = (rule: Finding["rule"], column: number, match: string): void => {
			findings.push({ file, line: index + 1, column: column + 1, rule, match });
		};
		for (const name of tables) {
			const read = new RegExp(`(?<![\\w$.])${escaped(name)}\\s*(?:\\?\\.)?\\[`, "g");
			for (const found of line.matchAll(read)) {
				const open = found.index + found[0].length - 1;
				const key = bracketed(line, open);
				if (key === null || LITERAL_KEY.test(key.key)) continue;
				const before = line.slice(0, found.index);
				const after = line.slice(key.end + 1);
				const write = /^\s*=(?!=)/.test(after) || /\bdelete\s+$/.test(before);
				if (write || guarded(name, index)) continue;
				add("table-read", found.index, line.slice(found.index, key.end + 1));
			}
			const test = new RegExp(`\\bin\\s+${escaped(name)}(?![\\w$])`, "g");
			for (const found of line.matchAll(test)) {
				if (/\bfor\s*\(\s*(?:const|let|var)\s+[\w$]+\s+$/.test(line.slice(0, found.index)))
					continue;
				if (guarded(name, index)) continue;
				add("table-in", found.index, found[0]);
			}
		}
		for (const found of line.matchAll(KEYOF_CAST)) add("keyof-cast", found.index, found[0]);
	});
	return findings;
}

function sourceFiles(root: string): string[] {
	const run = spawnSync(
		"git",
		[
			"ls-files",
			"-z",
			"--cached",
			"--others",
			"--exclude-standard",
			"--",
			"packages/*/src/*.ts",
			"packages/*/src/*.tsx",
			"apps/*/src/*.ts",
			"apps/*/src/*.tsx",
		],
		{ cwd: root, encoding: "utf8" },
	);
	if (run.status !== 0) {
		throw new Error(`git ls-files in ${root} failed: ${run.stderr || run.error?.message}`);
	}
	const files = run.stdout.split("\0").filter((file) => file !== "" && !file.endsWith(".d.ts"));
	// A tracked file deleted in the working tree is still listed.
	return [...new Set(files)].filter((file) => existsSync(join(root, file))).sort();
}

export interface RepoCheck {
	readonly files: number;
	readonly findings: readonly Finding[];
}

export function checkRepo(root: string): RepoCheck {
	const files = sourceFiles(root);
	const findings = files.flatMap((file) =>
		findLookups(file, readFileSync(join(root, file), "utf8")),
	);
	return { files: files.length, findings };
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

if (import.meta.main) {
	const root = process.argv[2] ?? fileURLToPath(new URL("../../..", import.meta.url));
	const { files, findings } = checkRepo(root);
	if (findings.length === 0) {
		process.stdout.write(`own-keys: ${plural(files, "source file")}, no unguarded table lookups\n`);
	} else {
		const lines = findings.map(
			(f) => `${f.file}:${f.line}:${f.column}  ${f.rule}  ${f.match}  (${WHAT.get(f.rule)})`,
		);
		process.stderr.write(
			`${lines.join("\n")}\n\nown-keys: ${plural(findings.length, "unguarded lookup")}. A plain object inherits constructor, toString and __proto__, so a key a person or a file gives can match one: check it with Object.hasOwn(table, key) on its line or the three before, or use a Map. The rules are in apps/shipfr/scripts/own-keys.ts.\n`,
		);
		process.exitCode = 1;
	}
}
