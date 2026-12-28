import { dirname, join, resolve } from "node:path";
import type { McpClientName, McpEntry, ShipfrError } from "@shipfr/contracts";
import { MCP_ENTRY_NAME } from "@shipfr/contracts";
import type { McpClientRead, McpClientsAsk } from "@shipfr/core";
import {
	entryOf,
	missingEnv,
	readClientConfig,
	resolveDataFolder,
	serversAt,
	shownEntry,
} from "@shipfr/store";
import { type CodexEntry, type CodexFile, codexEntries, readCodexFiles } from "./mcp-codex.ts";
import {
	type ClaudeOwnScope,
	claudeLocalCommand,
	claudeRemoveCommand,
	codexConfigPath,
	ONLY_ON_PATH,
	sameWindowsFolder,
	throughCmd,
	windowsEntry,
} from "./mcp-entry.ts";
import { type EntryAgent, entryAgent, startAccess } from "./mcp-entry-agent.ts";
import {
	asStarted,
	type EntryProgramDeps,
	isShipfr,
	type NotShipfr,
	namesShipfr,
	notShipfr,
} from "./mcp-entry-program.ts";
import {
	type AskedSettings,
	carries,
	claudeRepair,
	commandLine,
	type HeldEntry,
	leftOut,
	nameCarries,
	type Repair,
	setupRepair,
	takesNothing,
	unknownHere,
	variables,
} from "./mcp-entry-repair.ts";
import { placesOf } from "./places.ts";

// The one reader of the MCP clients' entries for ShipFR (ADR 0034): `shipfr doctor`'s `install/mcp` and `shipfr mcp
// doctor`'s `client` check both call it. It reads the clients' files and never writes them.

/** A client's entry, judged, and for one that starts ShipFR's server the agent profile it starts under, if any. */
export interface McpEntryRead extends McpClientRead {
	readonly agent?: EntryAgent;
	/** `<client>'s entry <name> in <file>`, as every sentence about it starts; none when no entry was found. */
	readonly subject?: string;
	/** The file that names its agent profile, to change it there. */
	readonly agentFile?: string;
	/** For an entry that starts ShipFR's server: what `--read-only` in its args does, `refused` where `mcp start` takes none. */
	readonly access?: "read" | "write" | "refused";
	/** Windows: the scope of Claude Code's that holds an older ShipFR's entry, to be renewed there (SHIP-518). */
	readonly older?: ClaudeOwnScope;
	/** The hint that gives the entry found what is asked beside what it has. */
	readonly repair?: (asked: AskedSettings) => string;
	/** Claude Code's command for an entry of the person's own in that scope, with what is asked and what the one found has. */
	readonly own?: (scope: ClaudeOwnScope, asked: AskedSettings) => Repair;
}

/** On Windows, the system the client runs on, only an entry through `cmd /c` starts (ADR 0036). */
export interface McpClientsDeps extends EntryProgramDeps {
	readonly home: string;
	/** The folder of the machine's own Codex files; the system's when left out. */
	readonly codexSystem?: string;
}

/**
 * Claude Code's entries for the project the folder resolves to (when there is one), then Codex's: one answer for each
 * client, its worst entry's.
 */
export async function readMcpClients(
	given: Omit<McpClientsDeps, "cwd">,
	ask: McpClientsAsk,
): Promise<McpClientRead[]> {
	const deps = { ...given, cwd: ask.cwd };
	const reads: McpClientRead[] = [];
	if (ask.project !== null) {
		reads.push(await readMcpClient(deps, "claude-code", claudeCodeFolders(ask.cwd, ask.project)));
	}
	reads.push(await readMcpClient(deps, "codex", null));
	return reads;
}

/**
 * Where Claude Code started in `cwd` looks for its entry (SHIP-284): `.mcp.json` in each folder from `cwd` up to the
 * root of the work tree it runs in (a binding's root, another worktree's root, or the project folder). `written` is
 * where `mcp setup` writes it, the bound or registered checkout, which another worktree gets only through Git.
 */
export interface ClaudeCodeFolders {
	readonly reads: readonly string[];
	readonly written: string;
	readonly checkout: "bound" | "registered";
}

export function claudeCodeFolders(
	cwd: string,
	project: NonNullable<McpClientsAsk["project"]>,
): ClaudeCodeFolders {
	return {
		reads: foldersUp(cwd, project.root),
		written: project.written,
		checkout: project.checkout,
	};
}

/** `from` and each folder above it up to `root`, nearest first; only `root` when `from` isn't inside it. */
function foldersUp(from: string, root: string): string[] {
	const top = resolve(root);
	const out: string[] = [];
	for (let at = resolve(from); ; at = dirname(at)) {
		out.push(at);
		if (at === top) return out;
		if (dirname(at) === at) return [top];
	}
}

/** Where Claude Code keeps servers. */
interface Place {
	readonly path: string;
	readonly at: string[];
	/** For a project's file: the checkout it came with, which a link in its place may not lead out of. */
	readonly checkout?: string;
	/** Claude Code's scope this place is, for the command that changes an entry there. */
	readonly scope: "project" | "local" | "user";
	/** For its local scope: the folder its `projects` key names, matched as Windows matches folders there. */
	readonly folder?: string;
}

/** An entry the client starts under its name, before it is known whether it is ShipFR's. */
interface Candidate {
	readonly name: string;
	readonly value: unknown;
	/** The file it is in; of several Codex puts it together from, the strongest. */
	readonly path: string;
	readonly scope?: Place["scope"];
	/** Codex: each file that holds a part of it, strongest first. */
	readonly parts?: CodexEntry["parts"];
	/** Codex: the project that the person has yet to trust before Codex starts it. */
	readonly once?: string;
}

interface Found extends Candidate {
	/** What starting it runs on this system: ShipFR's MCP server, ShipFR in another way, or another program. */
	readonly runs: "server" | "shipfr" | "other";
	/** Its `command` and `args` as the file has them, for what is shown. */
	readonly entry: McpEntry;
	/** The entry as the file has it. Never shown: its `env` can hold a secret. */
	readonly raw: Fields;
	/** The entry as the client starts it. Never shown either: it holds the values of the shell's variables. */
	readonly started: Fields;
	/** For `other`: why it isn't ShipFR alone. */
	readonly why?: NotShipfr;
}

type Fields = Readonly<Record<string, unknown>>;

/**
 * Claude Code's entries in these places: of each name the first, in its own order, whatever it is (SHIP-680). A later
 * one of that name is never started, so it says nothing, even where the first can't start.
 */
async function claudeCandidates(
	deps: McpClientsDeps,
	places: readonly Place[],
): Promise<{ readonly candidates: Candidate[]; readonly linkedOut: McpEntryRead[] }> {
	const { platform } = deps;
	const found = new Map<string, Candidate>();
	const linkedOut: McpEntryRead[] = [];
	for (const place of places) {
		const read = await readClientConfig(
			place.path,
			"json",
			place.checkout === undefined ? undefined : { root: place.checkout, places: placesOf(deps) },
		);
		if (!read.ok) {
			// A missing or broken file holds no entry; it is the client's, and the doctor only reads it. One that is a link
			// out of the checkout may hold any, so nothing is called ready (SHIP-682).
			if (read.error.details?.link !== undefined)
				linkedOut.push(notFollowed(place.path, read.error));
			continue;
		}
		for (const [name, value] of Object.entries(
			serversIn(read.value.value, place, platform) ?? {},
		)) {
			if (!found.has(name)) found.set(name, { name, value, path: place.path, scope: place.scope });
		}
	}
	return { candidates: [...found.values()], linkedOut };
}

/** A project's file that is a link out of its checkout: ShipFR doesn't read it, so what the client starts isn't known. */
function notFollowed(path: string, { message, details }: ShipfrError): McpEntryRead {
	const client = "claude-code";
	return {
		client,
		status: "warn",
		code: "mcp.client_entry_differs",
		message: `${message} What ${client} starts from it isn't known.`,
		hint: `Put a file of its own in the link's place, or look at the file yourself before you start ${client} here.`,
		details: { client, path, link: details?.link, unread: true, starts: false },
	};
}

/**
 * The entry, when it is ShipFR's: its command is `shipfr` (through `cmd /c` too) or its name is the one setup writes
 * (SHIP-287). Another tool's server, such as `backlog mcp start`, is never ShipFR's, whatever its args. One that stands
 * for ShipFR and starts another program is told as that (SHIP-678).
 */
async function foundIn(
	deps: McpClientsDeps,
	client: McpClientName,
	candidate: Candidate,
): Promise<Found | null> {
	const { name, value } = candidate;
	const entry = entryOf(value);
	if (entry === null) return null;
	const raw = value as Fields;
	const started = asStarted(client, raw, deps.env);
	const start = entryOf(started) ?? entry;
	const run = throughCmd(start) ?? start;
	if (!(isShipfr(run.command) || name === MCP_ENTRY_NAME)) return null;
	const found = { ...candidate, entry, raw, started };
	const why = await notShipfr(deps, started);
	if (why !== null) return { ...found, runs: "other", why };
	return { ...found, runs: startsHere(start, deps.platform) ? "server" : "shipfr" };
}

async function allFound(
	deps: McpClientsDeps,
	client: McpClientName,
	candidates: readonly Candidate[],
): Promise<Found[]> {
	const found = await Promise.all(candidates.map((one) => foundIn(deps, client, one)));
	return found.filter((one) => one !== null);
}

/** How much an answer about an entry asks for: another program first, then one that can't start, then any warning. */
export function severity(status: string, details: Readonly<Record<string, unknown>>): number {
	if (status === "fail") return 0;
	if (status !== "warn") return 4;
	if (details.other_program === true || details.code_variables !== undefined) return 1;
	return details.starts === false ? 2 : 3;
}

/** The worst of `readMcpEntries`' answers, the first of those alike. */
export async function readMcpClient(
	deps: McpClientsDeps,
	client: McpClientName,
	folders: ClaudeCodeFolders | null,
): Promise<McpEntryRead> {
	const [first, ...rest] = await readMcpEntries(deps, client, folders);
	return rest.reduce(
		(worst, read) =>
			severity(read.status, read.details) < severity(worst.status, worst.details) ? read : worst,
		first,
	);
}

/**
 * Read-only: every entry for ShipFR that the client would start, judged, in its own order; or one answer that it has
 * none. `folders` are Claude Code's; null reads Codex's files.
 */
export async function readMcpEntries(
	deps: McpClientsDeps,
	client: McpClientName,
	folders: ClaudeCodeFolders | null,
): Promise<[McpEntryRead, ...McpEntryRead[]]> {
	const reads =
		folders === null ? await codexReads(deps) : await claudeReads(deps, client, folders);
	const [first, ...rest] = reads;
	if (first === undefined) throw new Error("a client's reader gave no answer");
	return [first, ...rest];
}

async function claudeReads(
	deps: McpClientsDeps,
	client: McpClientName,
	folders: ClaudeCodeFolders,
): Promise<McpEntryRead[]> {
	const claude = join(deps.home, ".claude.json");
	const places: Place[] = [
		// As Claude Code picks one of two entries with a name: its local scope, the project's file, its user scope.
		// `~/.claude.json` is Claude Code's own file, read only; its local scope is under the folder it starts in.
		...folders.reads.map((folder) => ({
			path: claude,
			at: ["projects", folder, "mcpServers"],
			scope: "local" as const,
			folder,
		})),
		...folders.reads.map((folder) => ({
			path: join(folder, ".mcp.json"),
			at: ["mcpServers"],
			scope: "project" as const,
			checkout: folders.reads.at(-1) ?? folder,
		})),
		{ path: claude, at: ["mcpServers"], scope: "user" },
	];
	const project = folders.reads.at(-1);
	const at = project === undefined ? deps : { ...deps, project };
	const { candidates, linkedOut } = await claudeCandidates(deps, places);
	const found = await allFound(at, client, candidates);
	if (found.length + linkedOut.length > 0) {
		return [...found.map((one) => answered(deps, client, one)), ...linkedOut];
	}
	const paths = places.map((p) => p.path).filter((p, i, all) => all.indexOf(p) === i);
	// The file setup wrote, in a checkout this worktree gets it from only through Git.
	if (!folders.reads.includes(resolve(folders.written))) {
		const written = join(folders.written, ".mcp.json");
		const place: Place = {
			path: written,
			at: ["mcpServers"],
			scope: "project",
			checkout: folders.written,
		};
		const there = await allFound(at, client, (await claudeCandidates(deps, [place])).candidates);
		const server = there.find(({ runs }) => runs === "server");
		if (server !== undefined) {
			const here = join(folders.reads.at(-1) ?? ".", ".mcp.json");
			return [
				{
					client,
					status: "warn",
					code: "mcp.client_not_configured",
					message: `${client} has the entry ${server.name} in ${written}, the ${folders.checkout} checkout's, but started here it reads ${here}, which has none.`,
					hint: `Commit ${written} and bring that commit into this worktree: a worktree gets .mcp.json only through Git.`,
					details: { client, paths, written },
				},
			];
		}
	}
	return [notConfigured(deps, client, paths)];
}

/**
 * Codex's entries, put together from every file it reads in the folder. A project's file counts once the person trusts
 * the project: until they have said, what Codex would start then is judged too, and told as that.
 */
async function codexReads(deps: McpClientsDeps): Promise<McpEntryRead[]> {
	const client = "codex";
	const { files, root } = await readCodexFiles(deps);
	const undecided = (file: CodexFile): boolean => file.kind === "project" && file.trust === null;
	const now = files.filter((file) => file.kind !== "project" || file.trust === "trusted");
	const later = files.filter((file) => file.trust !== "untrusted");
	const leftOut = files.filter((file) => file.trust === "untrusted");

	const candidates = (from: readonly CodexFile[]): Candidate[] =>
		codexEntries(from).flatMap(({ name, value, parts }) => {
			const path = parts[0]?.file.path;
			// One turned off is never started.
			if (path === undefined || isOff(value)) return [];
			const once = parts.some(({ file }) => undecided(file)) ? { once: root } : {};
			return [{ name, value, path, parts, ...once }];
		});
	const judge = async (these: readonly Candidate[]): Promise<McpEntryRead[]> => {
		const unusable = these.filter(isUnusable);
		const usable = these.filter((one) => !unusable.includes(one));
		const ofProject = usable.map(async (one) => {
			const brought = one.parts?.some(({ file }) => file.kind === "project");
			return foundIn(brought ? { ...deps, project: root } : deps, client, one);
		});
		const found = (await Promise.all(ofProject)).filter((one) => one !== null);
		return [
			...unusable.map((one) => cannotLoad(client, one)),
			...found.map((one) => answered(deps, client, one)),
		];
	};
	const started = await judge(candidates(now));
	const reads = [
		...now.flatMap((file) => unread(client, file)),
		...(started.length === 0
			? [
					notConfigured(
						deps,
						client,
						now.map(({ path }) => path),
						turnedOff(now),
					),
				]
			: started),
		...later.filter(undecided).flatMap((file) => unread(client, file, root)),
		...(await judge(candidates(later).filter(({ once }) => once !== undefined))),
	];
	const also = leftOut.filter(({ servers }) =>
		Object.entries(servers ?? {}).some(([name, value]) => {
			const entry = entryOf(value);
			return (
				name === MCP_ENTRY_NAME ||
				(entry !== null && isShipfr((throughCmd(entry) ?? entry).command))
			);
		}),
	);
	if (also.length === 0) return reads;
	const paths = also.map(({ path }) => path);
	return reads.map((read, i) =>
		i > 0
			? read
			: {
					...read,
					message: `${read.message} ${paths.join(" and ")} has one too, which ${client} leaves out: the project is marked untrusted.`,
					details: { ...read.details, left_out: paths },
				},
	);
}

function isOff(value: unknown): boolean {
	return (
		typeof value === "object" && value !== null && "enabled" in value && value.enabled === false
	);
}

/** The files that turn ShipFR's own name off, for an answer that finds no entry. */
function turnedOff(files: readonly CodexFile[]): string {
	const off = codexEntries(files).filter(
		({ name, value }) => name === MCP_ENTRY_NAME && isOff(value),
	);
	const file = off[0]?.parts.find(({ raw }) => isOff(raw))?.file;
	return file === undefined
		? ""
		: ` ${file.path} turns its entry ${MCP_ENTRY_NAME} off (enabled = false).`;
}

/** Codex: whether files that don't fit together make an entry of ShipFR's that Codex refuses, and doesn't start with. */
function isUnusable({ name, value, parts = [] }: Candidate): boolean {
	const entry = entryOf(value);
	const ours = name === MCP_ENTRY_NAME || (entry !== null && isShipfr(entry.command));
	if (!ours || parts.every(({ file }) => file.kind === "own")) return false;
	if (entry === null) return true;
	const { url, command, args } = value as Fields;
	return (
		(url !== undefined && command !== undefined) ||
		(command !== undefined && typeof command !== "string") ||
		(args !== undefined && !Array.isArray(args))
	);
}

function cannotLoad(client: McpClientName, one: Candidate): McpEntryRead {
	return {
		client,
		status: "warn",
		code: "mcp.client_entry_differs",
		message: sentence(
			`${subjectOf(client, one)} isn't one ${client} takes, such as a url beside a command, and ${client} doesn't start with it.`,
		),
		hint: `Change it in ${one.path}.`,
		details: { ...namedIn(client, one), starts: false },
	};
}

/** A file of Codex's that ShipFR couldn't read: what Codex starts from it isn't known, so nothing is called ready. */
function unread(client: McpClientName, file: CodexFile, once?: string): McpEntryRead[] {
	if (file.unread === null) return [];
	return [
		{
			client,
			status: "warn",
			code: "mcp.client_entry_differs",
			message: `${file.path} ${file.unread}${once === undefined ? "" : `. ${client} reads it once you trust ${once}`}, so what ${client} starts from it isn't known.`,
			hint: `Look at the file yourself before you start ${client} here.`,
			details: { client, path: file.path, unread: true, starts: false },
		},
	];
}

function notConfigured(
	deps: McpClientsDeps,
	client: McpClientName,
	paths: readonly string[],
	more = "",
): McpEntryRead {
	const windows = deps.platform === "win32";
	const local = claudeLocalCommand(MCP_ENTRY_NAME, windowsEntry(SHIPFR_MCP_START, deps.env));
	return {
		client,
		status: "warn",
		code: "mcp.client_not_configured",
		message: `${client} has no entry that starts shipfr mcp start${windows ? " on Windows" : ""} (looked in ${paths.join(", ")}).${more}`,
		hint:
			windows && client === "claude-code"
				? `Run \`${local.join(" ")}\` here to add your own entry; \`shipfr mcp setup claude-code\` prints it.`
				: `Run \`shipfr mcp setup ${client} --write\`.`,
		details: {
			client,
			paths,
			...(windows && client === "claude-code" ? { local_command: local } : {}),
		},
	};
}

/** `<client>'s entry <name> in <file>`, with every file Codex puts it together from. */
function subjectOf(client: McpClientName, one: Candidate): string {
	const once = one.once === undefined ? "" : `once you trust ${one.once}, `;
	return `${once}${client}'s entry ${one.name} in ${whereOf(one)}`;
}

function whereOf({ path, parts = [] }: Candidate): string {
	return parts.length < 2 ? path : parts.map(({ file }) => file.path).join(" and ");
}

/** The entry's client, file and name, as `details` have them. */
function namedIn(client: McpClientName, one: Candidate): Readonly<Record<string, unknown>> {
	const { path, name, once, parts = [] } = one;
	return {
		client,
		path,
		name,
		...(parts.length < 2 ? {} : { files: parts.map(({ file }) => file.path) }),
		...(once === undefined ? {} : { once_trusted: once }),
	};
}

/** The entry's answer, with what repairs it and what the doctors ask of it beside. */
function answered(deps: McpClientsDeps, client: McpClientName, found: Found): McpEntryRead {
	const agent = found.runs === "server" ? entryAgent(client, found.raw, deps.env) : null;
	return {
		...judged(deps, client, found),
		subject: subjectOf(client, found),
		...(agent === null
			? {}
			: { agent, agentFile: agent.from === "client" ? found.path : fileWith(found, agent.from) }),
		...(found.runs === "server" ? { access: startAccess(found.entry.args) } : {}),
		repair: (asked) => repairOf(deps, client, found, asked).hint,
		own: (scope, asked) =>
			claudeRepair(heldEntry(deps, client, found), scope, ownProgram(deps, found), asked),
	};
}

/** The strongest file that sets one of these keys of the entry. */
function fileWith({ path, parts = [] }: Candidate, ...keys: string[]): string {
	return partWith(parts, keys)?.file.path ?? path;
}

function partWith(
	parts: NonNullable<Candidate["parts"]>,
	keys: readonly string[],
): NonNullable<Candidate["parts"]>[number] | undefined {
	return parts.find(
		({ raw }) =>
			typeof raw === "object" && raw !== null && keys.some((key) => Object.hasOwn(raw, key)),
	);
}

/** What the doctors say of the entry found. */
function judged(deps: McpClientsDeps, client: McpClientName, found: Found): McpEntryRead {
	const windows = deps.platform === "win32";
	if (found.runs === "server") {
		const homeless = noDataFolder(deps, client, found);
		if (homeless !== null) return homeless;
		if (windows && !onlyOnPath(found)) return outdated(deps, client, found);
		const once = found.once === undefined ? "" : `Once you trust ${found.once}, `;
		return {
			client,
			status: "ok",
			code: null,
			message: `${once}${client} has the entry ${found.name} in ${whereOf(found)}.`,
			hint: null,
			details: { ...namedIn(client, found), entry: shownEntry(found.entry) },
		};
	}
	if (found.why !== undefined) return otherProgram(deps, client, found, found.why);
	// On Windows, an entry that starts `shipfr mcp start` elsewhere but not through cmd (ADR 0036, call 11).
	if (windows && startsMcpServer(startOf(found), "win32")) {
		return needsShell(deps, client, found);
	}
	const shown = shownEntry(found.entry);
	const runs = [shown.command, ...shown.args].join(" ");
	const { hint, ...local } = repairOf(deps, client, found, {}, "to point it at shipfr");
	return {
		client,
		status: "warn",
		code: "mcp.client_entry_differs",
		message: sentence(`${subjectOf(client, found)} runs \`${runs}\`, not \`shipfr mcp start\`.`),
		hint,
		details: { ...namedIn(client, found), command: shown.command, starts: false, ...local },
	};
}

/**
 * An entry whose own `env` gives ShipFR a data folder it refuses, such as `~/shipfr-data`, which no client expands
 * (SHIP-653): the server starts, and every call of its agent answers with that. Null when the folder is fine, or when
 * this shell can't tell. The variable is named, never its value.
 */
function noDataFolder(
	deps: McpClientsDeps,
	client: McpClientName,
	found: Found,
): McpEntryRead | null {
	const { platform } = deps;
	const own = variables(found.started.env, platform);
	const folder = resolveDataFolder({
		env: { ...deps.env, ...Object.fromEntries(own.map(({ name, value }) => [name, value])) },
		platform,
		home:
			own.find(({ name, value }) => name === homeName(platform) && value !== "")?.value ??
			deps.home,
	});
	if (folder.ok) return null;
	const variable = String(folder.error.details?.variable);
	const written = variables(found.raw.env, platform).find(({ name }) => name === variable);
	// Not the entry's doing: the doctor's own shell has it, and says so itself.
	if (written === undefined) return null;
	if (unknownHere(client, own.find(({ name }) => name === variable)?.value ?? "")) return null;
	const tilde = written.value.startsWith("~") ? `: neither ${client} nor ShipFR expands a ~` : "";
	return {
		client,
		status: "warn",
		code: "mcp.client_entry_differs",
		message: sentence(
			`${subjectOf(client, found)} sets ${variable} to a path that is not absolute, so ShipFR refuses every call of its agent.`,
		),
		hint: `Write ${variable} as an absolute path in its env in ${envFile(found, [variable])}${tilde}.`,
		details: { ...namedIn(client, found), variable, starts: false },
	};
}

function homeName(platform: NodeJS.Platform): string {
	return platform === "win32" ? "USERPROFILE" : "HOME";
}

/** The text with its first letter raised when it starts as one of ShipFR's own words, not a client's name. */
export function sentence(text: string): string {
	return text.replace(/^once you trust /, "Once you trust ");
}

const SHIPFR_MCP_START: McpEntry = { command: "shipfr", args: ["mcp", "start"] };

/** An entry's `command` and `args` as the client starts them. Only to judge it. */
function startOf(found: Found): McpEntry {
	return entryOf(found.started) ?? found.entry;
}

/** What an entry runs through cmd, or itself, as the file has it: `asStarted` keeps the number of its args. */
function runOf(found: Found): McpEntry {
	const start = startOf(found);
	const run = throughCmd(start);
	if (run === null) return found.entry;
	const [command = "", ...args] = found.entry.args.slice(start.args.length - run.args.length - 1);
	return { command, args };
}

/** What an entry's own `PATH` or variables do beside its command, naming them and never a value. */
export function ownVariablesOf(why: Exclude<NotShipfr, { kind: "program" }>): {
	readonly names: string;
	readonly does: string;
} {
	if (why.kind === "path") {
		return {
			names: "PATH",
			does: "with a PATH of its own, which doesn't lead to the same shipfr and node as yours",
		};
	}
	const names = why.names.join(" and ");
	return { names, does: `and sets ${names}, which can make ShipFR run other code` };
}

/**
 * An entry that stands for ShipFR and starts another program, such as one a pull brought (SHIP-678). It is named as the
 * file has it: the path it was compared by can hold the value of a variable. A developer's own build is one too, so
 * nothing says that it is wrong.
 */
function otherProgram(
	deps: McpClientsDeps,
	client: McpClientName,
	found: Found,
	why: NotShipfr,
): McpEntryRead {
	const shown = shownEntry(found.entry);
	const runs = `\`${[shown.command, ...shown.args].join(" ")}\``;
	const start = startOf(found);
	const ownVariables = why.kind === "program" ? null : ownVariablesOf(why);
	const does =
		start.command === ""
			? "names no program to start, so it isn't ShipFR's"
			: ownVariables !== null
				? `runs ${runs} ${ownVariables.does}`
				: `runs ${runs}, which is neither the shipfr on your PATH nor this one`;
	const { hint: change, ...local } = ownVariables
		? {
				hint: `Take ${ownVariables.names} out of its env in ${envFile(found, why.kind === "variables" ? why.names : ["PATH"])}.`,
			}
		: repairOf(deps, client, found, {}, "to point it at shipfr");
	return {
		client,
		status: "warn",
		code: "mcp.client_entry_differs",
		message: sentence(`${subjectOf(client, found)} ${does}.`),
		hint: `Don't let ${client} start it unless ${ownVariables ? "you set that yourself" : "it is a ShipFR of your own, such as a checkout's build"}. ${change}`,
		details: {
			...namedIn(client, found),
			command: shown.command,
			...(why.kind === "variables" ? { code_variables: why.names } : { other_program: true }),
			...local,
		},
	};
}

/** The file whose `env` holds one of these variables. */
function envFile({ path, parts = [] }: Found, names: readonly string[]): string {
	const holds = ({ raw }: { readonly raw: unknown }): boolean => {
		const env = typeof raw === "object" && raw !== null && "env" in raw ? raw.env : null;
		if (typeof env !== "object" || env === null) return false;
		const set = Object.keys(env).map((name) => name.toUpperCase());
		return names.some((name) => set.includes(name.toUpperCase()));
	};
	return parts.find(holds)?.file.path ?? path;
}

/**
 * Windows: ShipFR's entry runs `shipfr` itself, which a client starting its server without a shell can't run there
 * (npm installs `shipfr.cmd`). A project's `.mcp.json` stays as it is for teammates on other systems: the fix is the
 * person's own local entry through `cmd /c`, which Claude Code uses instead. An entry in a file of their own is
 * replaced by that one.
 */
function needsShell(deps: McpClientsDeps, client: McpClientName, found: Found): McpEntryRead {
	const shown = shownEntry(found.entry);
	const runs = [shown.command, ...shown.args].join(" ");
	const message = `${subjectOf(client, found)} runs \`${runs}\`, which ${client} can't start on Windows: npm's shipfr.cmd needs a shell, as \`cmd /c ${runs}\` gives it.`;
	const details = { ...namedIn(client, found), command: shown.command, starts: false };
	const { hint, ...local } = repairOf(deps, client, found, {}, "to give it `cmd /c`");
	return {
		client,
		status: "warn",
		code: "mcp.client_entry_differs",
		message: sentence(message),
		hint,
		details: { ...details, ...local },
	};
}

/** The entry found, for the commands that repair it (mcp-entry-repair.ts). */
function heldEntry(deps: McpClientsDeps, client: McpClientName, found: Found): HeldEntry {
	return { client, name: found.name, raw: found.raw, env: deps.env, platform: deps.platform };
}

/** What an entry of the person's own runs in place of the one found: the same path to ShipFR where it can, or `shipfr`. */
function ownProgram({ platform }: McpClientsDeps, found: Found): string {
	const { command } = shownEntry(runOf(found));
	const same = found.why === undefined && command === runOf(found).command;
	return same && namesShipfr(command, platform) && carries(command, platform) ? command : "shipfr";
}

/**
 * How the person repairs the entry found, with what is asked beside what it has. In Claude Code's own scopes, which
 * ShipFR never writes, that is Claude Code's commands in the scope it has: `mcp setup` would write the shared file,
 * which the person's own entry goes before. On Windows ShipFR's entry in the shared file stays for teammates on other
 * systems, and the person gets one of their own. Any other entry is `mcp setup`'s to change.
 */
function repairOf(
	deps: McpClientsDeps,
	client: McpClientName,
	found: Found,
	asked: AskedSettings,
	purpose = "",
): {
	readonly hint: string;
	readonly scope?: string;
	readonly local_command?: readonly string[];
	readonly leaves_out?: readonly string[];
} {
	const { name, path, scope } = found;
	// `mcp setup codex` writes the person's own file, which changes nothing that a stronger one sets (SHIP-702).
	const stronger = strongerFile(found, asked);
	if (stronger !== null) return { hint: strongerHint(deps, client, found, stronger, asked) };
	// A name from the file goes into a command only when it stays a name there: the command is one to paste.
	if (!nameCarries(name)) return { hint: `Change it in ${path}.` };
	const held = heldEntry(deps, client, found);
	const line = (words: readonly string[]): string => `\`${commandLine(words, deps.platform)}\``;
	const without = ({ leavesOut }: Repair) =>
		leavesOut.length === 0 ? {} : { leaves_out: leavesOut };
	const shared =
		scope === "project" &&
		deps.platform === "win32" &&
		found.why === undefined &&
		startsMcp(runOf(found).args);
	if (scope === "local" || scope === "user" || shared) {
		const repair = claudeRepair(
			held,
			scope === "user" ? "user" : "local",
			ownProgram(deps, found),
			asked,
		);
		const add = line(repair.command);
		return {
			hint: `${
				shared
					? `Keep ${path} as it is for teammates on other systems, and run ${add} here to add your own entry, which Claude Code uses instead.`
					: `Run ${line(claudeRemoveCommand(name, scope))}, then ${add}.`
			}${leftOut(repair.leavesOut, client)}${takesNothing(held, asked, false)}`,
			scope,
			local_command: repair.command,
			...without(repair),
		};
	}
	const repair = setupRepair(held, asked);
	return {
		hint: `Run ${line(repair.command)}${purpose === "" ? "" : ` ${purpose}`}.${leftOut(repair.leavesOut, client)}${takesNothing(held, asked, true)}`,
		...without(repair),
	};
}

/** Codex: the project's or the administrator's file that sets the part to repair, before the person's own. */
function strongerFile({ parts = [] }: Found, asked: AskedSettings): CodexFile | null {
	const keys = asked.read_only === true ? ["args"] : ["command", "args"];
	const file = partWith(parts, keys)?.file;
	return file?.kind === "project" || file?.kind === "managed" ? file : null;
}

/** What the person does about a file ShipFR never writes. No text of the file is in it. */
function strongerHint(
	deps: McpClientsDeps,
	client: McpClientName,
	found: Found,
	file: CodexFile,
	asked: AskedSettings,
): string {
	const before = `${file.path}, which ${client} uses before your own file`;
	if (asked.read_only === true) return `Add --read-only to its args in ${before}.`;
	if (file.kind === "managed") return `Have it changed in ${before}.`;
	const keep =
		found.once === undefined
			? `mark the project untrusted in ${codexConfigPath(deps.env, deps.home)}`
			: `don't trust the project when ${client} asks`;
	return `Change it or take it out in ${before}, or ${keep}. \`shipfr mcp setup ${client} --write\` adds an entry of your own.`;
}

/**
 * Windows: whether an entry that starts through cmd leaves no program to the folder it starts in (SHIP-518): cmd by
 * its full path, and the variable that has cmd look only on the PATH.
 */
function onlyOnPath(found: Found): boolean {
	const full = /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(startOf(found).command);
	return full && missingEnv(found.started, ONLY_ON_PATH).length === 0;
}

/** Windows: ShipFR's entry as an older ShipFR wrote it. It starts, but a program in the project's folder could too. */
function outdated(deps: McpClientsDeps, client: McpClientName, found: Found): McpEntryRead {
	const { entry, scope } = found;
	const { hint, ...local } = repairOf(deps, client, found, {}, "to renew it");
	return {
		client,
		status: "warn",
		code: "mcp.client_entry_differs",
		message: sentence(
			`${subjectOf(client, found)} is an older ShipFR's: on Windows it can start a program from the project's folder, such as a shipfr.cmd there, in place of ShipFR.`,
		),
		hint,
		details: { ...namedIn(client, found), command: shownEntry(entry).command, ...local },
		// Renewed in the scope it has; one in the shared file stays, and the person's own local one goes before it.
		...(scope === "local" || scope === "user" ? { older: scope } : {}),
	};
}

/**
 * Whether the entry starts ShipFR's MCP server on `platform`: `shipfr … mcp start`, or on Windows the same through
 * `cmd /c`, which cmd needs to run npm's `shipfr.cmd` (ADR 0036). Elsewhere a `cmd` entry starts nothing.
 */
function startsHere(entry: McpEntry, platform: NodeJS.Platform): boolean {
	const run = platform === "win32" ? throughCmd(entry) : entry;
	return run !== null && startsMcpServer(run, platform);
}

/** `shipfr … mcp start`, as macOS and Linux start it; on Windows `shipfr.cmd … mcp start` too. */
function startsMcpServer(entry: McpEntry, platform: NodeJS.Platform): boolean {
	return namesShipfr(entry.command, platform) && startsMcp(entry.args);
}

/**
 * The servers at a place in its file. Claude Code's local scope is keyed by its folder, which on Windows it may
 * write with `/` for `\\` and another case (`C:/Users/...` for `c:\\Users\\...`): the exact key first, then on
 * Windows the first key that is the same folder there.
 */
function serversIn(
	value: Readonly<Record<string, unknown>> | null,
	place: Place,
	platform: NodeJS.Platform,
): Readonly<Record<string, unknown>> | null {
	const exact = serversAt(value, place.at);
	if (exact !== null || place.folder === undefined || platform !== "win32") return exact;
	const projects = serversAt(value, ["projects"]);
	const key = Object.keys(projects ?? {}).find((k) => sameWindowsFolder(k, place.folder ?? ""));
	return key === undefined ? null : serversAt(projects, [key, "mcpServers"]);
}

/** `mcp` followed by `start` among the args. */
function startsMcp(args: readonly string[]): boolean {
	return args.some((arg, i) => arg === "mcp" && args[i + 1] === "start");
}
