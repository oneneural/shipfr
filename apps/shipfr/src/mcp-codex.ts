import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { readClientConfig, readProjectClientConfig, serversAt } from "@shipfr/store";
import { codexConfigPath, sameWindowsFolder } from "./mcp-entry.ts";

// The files Codex reads its MCP servers from in a folder, as Codex reads them (SHIP-702; tried with codex-cli 0.179.0,
// ADR 0015): merged key by key, a project's own only once the person trusts the project. They are only ever read here.

type Env = Readonly<Record<string, string | undefined>>;
type Fields = Readonly<Record<string, unknown>>;

/**
 * One of Codex's files. `managed` and `system` are the machine's, `own` the person's, and `project` one that came with
 * the project, which is a stranger's text.
 */
export interface CodexFile {
	readonly kind: "managed" | "project" | "own" | "system";
	readonly path: string;
	/** For a project's file, what the person said of the project: null when they haven't yet, and Codex asks. */
	readonly trust: "trusted" | "untrusted" | null;
	/** Its `mcp_servers`; null when it has none or isn't read. */
	readonly servers: Fields | null;
	/** Why ShipFR couldn't read it, as words to follow its path; null when it did. */
	readonly unread: string | null;
}

export interface CodexFiles {
	/** The files that are there, strongest first; the person's own always, there or not. */
	readonly files: readonly CodexFile[];
	/** The project's root as Codex takes it: the folder it asks the person to trust. */
	readonly root: string;
}

/** An entry as Codex puts it together, and what each file that has a part of it holds, strongest first. */
export interface CodexEntry {
	readonly name: string;
	readonly value: unknown;
	readonly parts: readonly { readonly file: CodexFile; readonly raw: unknown }[];
}

export interface CodexDeps {
	readonly cwd: string;
	readonly home: string;
	readonly env: Env;
	readonly platform: NodeJS.Platform;
	/** The folder of the machine's own files; the system's when left out. */
	readonly codexSystem?: string;
}

const NAME = "config.toml";

const WHY = {
	link: "is a link, or in a folder that is one, which ShipFR doesn't follow in a project",
	not_regular: "isn't a regular file, so ShipFR doesn't read it",
	too_large: "is too large for ShipFR to read",
	unreadable: "can't be read",
} as const;

/** Codex's files for `cwd`: from there up to the project's root, then the person's own, between the machine's two. */
export async function readCodexFiles(deps: CodexDeps): Promise<CodexFiles> {
	const { cwd, env, home, platform } = deps;
	const ownPath = codexConfigPath(env, home);
	const machine = deps.codexSystem ?? systemFolder(env, platform);
	const [managed, own, system] = await Promise.all([
		machineFile("managed", join(machine, "managed_config.toml")),
		readClientConfig(ownPath, "toml"),
		machineFile("system", join(machine, NAME)),
	]);
	// A file of the person's own that is broken holds no entry, as ever; Codex tells them itself.
	const ownValue = own.ok ? own.value.value : null;
	const settings = [managed?.value ?? null, ownValue, system?.value ?? null];

	const from = resolve(cwd);
	const root = (await nearest(from, markers(settings))) ?? from;
	const git = await gitCheckout(from);
	const ownFolder = await real(dirname(ownPath));
	const projects = settings.map((value) => serversAt(value, ["projects"]));
	const project: CodexFile[] = [];
	for (let folder = from; ; folder = dirname(folder)) {
		if ((await real(join(folder, ".codex"))) !== ownFolder) {
			const read = await readProjectClientConfig(folder, ".codex", NAME);
			if (read.kind !== "none") {
				project.push({
					kind: "project",
					path: join(folder, ".codex", NAME),
					trust: await trustOf([folder, root, ...(git === null ? [] : [git])], projects, platform),
					servers: read.kind === "file" ? serversAt(read.value, ["mcp_servers"]) : null,
					unread:
						read.kind === "invalid"
							? `isn't valid TOML (line ${read.line}), and Codex doesn't start with it`
							: read.kind === "unread"
								? WHY[read.why]
								: null,
				});
			}
		}
		if (folder === root || dirname(folder) === folder) break;
	}
	return {
		root,
		files: [
			...(managed === null ? [] : [managed.file]),
			...project,
			{
				kind: "own",
				path: ownPath,
				trust: null,
				servers: serversAt(ownValue, ["mcp_servers"]),
				unread: null,
			},
			...(system === null ? [] : [system.file]),
		],
	};
}

/** The entries of these files, strongest first, put together as Codex does. */
export function codexEntries(files: readonly CodexFile[]): CodexEntry[] {
	const names = new Set(files.flatMap((file) => Object.keys(file.servers ?? {})));
	return [...names].map((name) => {
		const parts = files.flatMap((file) =>
			file.servers !== null && Object.hasOwn(file.servers, name)
				? [{ file, raw: file.servers[name] }]
				: [],
		);
		return { name, parts, value: parts.map(({ raw }) => raw).reduceRight(merged) };
	});
}

/** `over` on `under`: a table key by key, anything else, a list too, as a whole. */
function merged(under: unknown, over: unknown): unknown {
	if (!isTable(under) || !isTable(over)) return over;
	const out = new Map(Object.entries(under));
	for (const [key, value] of Object.entries(over)) {
		out.set(key, out.has(key) ? merged(out.get(key), value) : value);
	}
	// Own keys, whatever their name: a file can have a `__proto__`.
	return Object.fromEntries(out);
}

/** Where the machine's administrator puts Codex's files. */
function systemFolder(env: Env, platform: NodeJS.Platform): string {
	return platform === "win32"
		? join(env.ProgramData ?? "C:\\ProgramData", "OpenAI", "Codex")
		: "/etc/codex";
}

async function machineFile(
	kind: "managed" | "system",
	path: string,
): Promise<{ readonly file: CodexFile; readonly value: Fields | null } | null> {
	const read = await readClientConfig(path, "toml");
	if (read.ok && read.value.bytes === null) return null;
	const value = read.ok ? read.value.value : null;
	const unread = read.ok
		? null
		: read.error.code === "io.failure"
			? WHY.unreadable
			: "isn't valid TOML, and Codex doesn't start with it";
	const servers = serversAt(value, ["mcp_servers"]);
	return { file: { kind, path, trust: null, servers, unread }, value };
}

/** What marks a project's root: `project_root_markers` of the strongest file that sets it, else `.git`. */
function markers(settings: readonly (Fields | null)[]): readonly string[] {
	const set = settings.find((value) => value?.project_root_markers !== undefined);
	const names = set?.project_root_markers;
	return Array.isArray(names) ? names.filter((name) => typeof name === "string") : [".git"];
}

/** The nearest folder, from `from` up, that holds one of `names`. */
async function nearest(from: string, names: readonly string[]): Promise<string | null> {
	for (let folder = from; ; folder = dirname(folder)) {
		for (const name of names) if (await exists(join(folder, name))) return folder;
		if (dirname(folder) === folder) return null;
	}
}

/** The checkout whose trust a folder shares: its Git root, or for a linked worktree the main checkout. */
async function gitCheckout(from: string): Promise<string | null> {
	const root = await nearest(from, [".git"]);
	if (root === null) return null;
	const text = await readFile(join(root, ".git"), "utf8").catch(() => null);
	const named = /^gitdir: ([^\r\n]+)/.exec(text ?? "")?.[1];
	if (named === undefined) return root;
	const worktrees = dirname(resolve(root, named));
	return basename(worktrees) === "worktrees" ? dirname(dirname(worktrees)) : root;
}

/** What the person, or the machine, says of the first of these folders that anything is said of. */
async function trustOf(
	folders: readonly string[],
	projects: readonly (Fields | null)[],
	platform: NodeJS.Platform,
): Promise<CodexFile["trust"]> {
	for (const folder of folders) {
		// Codex compares the path as given and with its links followed.
		for (const path of new Set([folder, await real(folder)])) {
			for (const table of projects) {
				const key = Object.keys(table ?? {}).find((name) =>
					platform === "win32" ? sameWindowsFolder(name, path) : name === path,
				);
				const level = key === undefined ? null : serversAt(table, [key])?.trust_level;
				if (level === "trusted" || level === "untrusted") return level;
			}
		}
	}
	return null;
}

async function real(path: string): Promise<string> {
	return realpath(path).catch(() => resolve(path));
}

async function exists(path: string): Promise<boolean> {
	return stat(path).then(
		() => true,
		() => false,
	);
}

function isTable(value: unknown): value is Fields {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
