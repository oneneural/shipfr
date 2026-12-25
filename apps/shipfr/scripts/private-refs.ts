// Fails when a file in the repo holds a private reference: `node apps/shipfr/scripts/private-refs.ts [root]`.
// `pnpm lint` runs it, so `pnpm check` does. It reads every Markdown file, the site's MDX pages too, that Git tracks or
// would add (an untracked file counts, an ignored one doesn't), except test fixtures, and prints each finding as
// `file:line:column  rule  match`. The files under `packages/*/src` and `apps/*/src` are checked too, for agent names
// only: a message or a comment there is copied, but its comments cite the tracker on purpose.
// The rules are shapes, so this public file names nothing private itself. It imports only `node:*`.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export interface Finding {
	readonly file: string;
	readonly line: number;
	readonly column: number;
	readonly rule: string;
	readonly match: string;
}

interface Rule {
	readonly id: string;
	readonly what: string;
	/** Global, so every match on a line is found. */
	readonly pattern: RegExp;
	/** Allowed in the ADRs, whose README explains the tracker IDs and roles they cite as history. */
	readonly allowedInAdrs?: boolean;
	/** Checked in source files as well as Markdown. */
	readonly inSource?: boolean;
	readonly allowed?: (match: RegExpExecArray, adr: boolean) => boolean;
}

/**
 * Agent names the ADRs' examples keep: those examples are pinned byte for byte to the markdown package's test
 * fixtures, which still use them. Remove them here when the tests are cleaned.
 */
const PINNED_ADR_AGENTS = new Set(["ship-cl", "ship-cl5", "ship-cx", "ship-cord-4"]);

/** The documented example user of the docs' JSON and paths. */
const EXAMPLE_USERS = new Set(["dana"]);

/** Addresses the repo publishes on purpose: the Code of Conduct and security contacts, and the public remote's user. */
const PUBLIC_ADDRESSES = new Set([
	"shipfr@oneneural.ai",
	"security@oneneural.ai",
	"git@github.com",
]);
const EXAMPLE_DOMAIN = /(?:^|\.)(?:example\.(?:com|org|net)|example|test|invalid|localhost)$/i;

/** Record and milestone IDs the docs use as product examples (`--milestone m-1`, `doc show decision-1`). */
const PRODUCT_EXAMPLES = new Set([
	"m-1",
	"m-2",
	"m-3",
	"decision-1",
	"decision-2",
	"decision-3",
	"decision-42",
	"doc-1",
]);

const RULES: readonly Rule[] = [
	{
		id: "agent-name",
		what: "an agent's name from the maintainers' own runs (a word, then -cl, -cx, -rv or -cord and a number); use agent-1 or claude-1",
		pattern: /(?<![\w-])[a-z][a-z0-9]*-(?:cl|cx|rv|cord)(?:-?\d+)?(?![\w-])/g,
		inSource: true,
		allowed: (match, adr) => adr && PINNED_ADR_AGENTS.has(match[0]),
	},
	{
		id: "home-path",
		what: "someone's home folder; use /Users/dana, the docs' example user, or ~",
		pattern: /(?<![\w.-])(?:\/Users\/|\/home\/|\b[A-Za-z]:\\Users\\)([\w.-]+)/g,
		allowed: (match) => EXAMPLE_USERS.has(match[1] ?? ""),
	},
	{
		id: "private-folder",
		what: "a path into a maintainer's own folders; use a neutral one such as ~/dev",
		pattern: /(?:~|\$HOME|\$\{HOME\})\/Projects(?![\w-])|(?<![\w-])scratchpad\//g,
	},
	{
		id: "org-repo",
		what: "a repository of the organisation other than the public one",
		pattern: /(?<![\w-])oneneural\/(?!shipfr(?:\.git)?(?![\w.-]))[\w.-]+/gi,
	},
	{
		id: "email",
		what: "an email address; use one at example.com",
		pattern: /[\w.%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g,
		allowed: (match) => PUBLIC_ADDRESSES.has(match[0]) || EXAMPLE_DOMAIN.test(match[1] ?? ""),
	},
	{
		id: "tracker-id",
		what: "an ID in the maintainers' tracker, which readers can't open; say what it decided, or link an ADR",
		pattern: /(?<![\w-])(?:SHIP-\d+(?:\.\d+)*|(?:[Dd]ecision|[Dd]oc|m)-\d+)(?!\w)/g,
		allowedInAdrs: true,
		allowed: (match) => PRODUCT_EXAMPLES.has(match[0]),
	},
	{
		id: "role-word",
		what: "a role in the maintainers' own process; say the maintainers, or name what happens",
		pattern: /\b(?:[Ff]ounders?|[Cc]oordinators?|[Ee]xecutors?)\b/g,
		allowedInAdrs: true,
	},
];

const WHAT = new Map(RULES.map((rule) => [rule.id, rule.what]));

const MARKDOWN = ["*.md", "*.mdx", "*.markdown"];
const SOURCE = ["packages/*/src/*", "apps/*/src/*"];
const isMarkdown = (file: string): boolean => /\.(?:mdx?|markdown)$/.test(file);

/** The private references in one file, by its path from the repo root with `/` between folders. */
export function findPrivateRefs(file: string, text: string): Finding[] {
	const adr = file.startsWith("docs/adr/");
	const rules = isMarkdown(file) ? RULES : RULES.filter((rule) => rule.inSource);
	const findings: Finding[] = [];
	const lines = text.split(/\r?\n/);
	for (const [index, line] of lines.entries()) {
		for (const rule of rules) {
			if (adr && rule.allowedInAdrs) continue;
			for (const match of line.matchAll(rule.pattern)) {
				if (rule.allowed?.(match, adr)) continue;
				findings.push({
					file,
					line: index + 1,
					column: match.index + 1,
					rule: rule.id,
					match: match[0],
				});
			}
		}
	}
	return findings.sort((a, b) => a.line - b.line || a.column - b.column);
}

/** The repo's Markdown and MDX files that Git tracks or would add, without test fixtures, from the repo root. */
export function markdownFiles(root: string): string[] {
	return gitFiles(root, MARKDOWN);
}

function gitFiles(root: string, patterns: readonly string[]): string[] {
	const run = spawnSync(
		"git",
		["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...patterns],
		{ cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
	);
	if (run.status !== 0) {
		throw new Error(`git ls-files in ${root} failed: ${run.stderr || run.error?.message}`);
	}
	const files = run.stdout
		.split("\0")
		.filter((file) => file !== "" && !/(?:^|\/)test\/fixtures\//.test(file));
	// A tracked file deleted in the working tree is still listed.
	return [...new Set(files)].filter((file) => existsSync(join(root, file))).sort();
}

export interface RepoCheck {
	readonly files: number;
	readonly findings: readonly Finding[];
}

export function checkRepo(root: string): RepoCheck {
	const files = gitFiles(root, [...MARKDOWN, ...SOURCE]);
	const findings = files.flatMap((file) =>
		findPrivateRefs(file, readFileSync(join(root, file), "utf8")),
	);
	return { files: files.length, findings };
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

if (import.meta.main) {
	const root = process.argv[2] ?? fileURLToPath(new URL("../../..", import.meta.url));
	const { files, findings } = checkRepo(root);
	if (findings.length === 0) {
		process.stdout.write(`private-refs: ${plural(files, "file")}, no private references\n`);
	} else {
		const named = new Set(findings.map((finding) => finding.file)).size;
		const lines = findings.map(
			(f) => `${f.file}:${f.line}:${f.column}  ${f.rule}  ${f.match}  (${WHAT.get(f.rule)})`,
		);
		process.stderr.write(
			`${lines.join("\n")}\n\nprivate-refs: ${plural(findings.length, "private reference")} in ${plural(named, "file")}. The repo is public: name no maintainer's agents, people, folders, addresses or tracker IDs. The rules and the allowed product examples are in apps/shipfr/scripts/private-refs.ts.\n`,
		);
		process.exitCode = 1;
	}
}
