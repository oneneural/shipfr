import { type BigIntStats, constants, readFileSync } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type {
	McpConfigState,
	McpEntry,
	McpSetupWrite,
	Outcome,
	ShipfrError,
} from "@shipfr/contracts";
import { type LinkOut, linkOutReason } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { parse as parseToml, TomlError } from "smol-toml";
import { replaceFile } from "./atomic.ts";
import { nodeFileOps } from "./file-ops.ts";
import { errorCode } from "./io-failure.ts";
import { createProjectFiles } from "./project-files.ts";
import { linkOut } from "./project-links.ts";

// An MCP client's own configuration file (ADR 0015): Claude Code's `.mcp.json` (JSON) and Codex's `config.toml`
// (TOML 1.0). ShipFR reads it, and on `mcp setup --write` adds its one entry and keeps every other byte. The file holds
// other servers' settings, keys included, so nothing here answers its text: what a write did is told from ShipFR's own
// entry (`entryLines`), and an entry that was there through `shownEntry` (SHIP-499).

export type ClientConfigFormat = "json" | "toml";

/** Where a format keeps its servers: `mcpServers` in `.mcp.json`, `mcp_servers` in `config.toml`. */
const SERVERS: Readonly<Record<ClientConfigFormat, string>> = {
	json: "mcpServers",
	toml: "mcp_servers",
};

/** A client's file as read: its bytes and parsed value, or none when it doesn't exist. */
export interface ClientConfigFile {
	/** The path as given. */
	readonly path: string;
	readonly format: ClientConfigFormat;
	readonly bytes: Uint8Array | null;
	/** The file's revision; null when there is no file. */
	readonly revision: string | null;
	/** The parsed document; null when there is no file. */
	readonly value: Readonly<Record<string, unknown>> | null;
}

/** What the file holds under one name: the state, and the entry's `command` and `args` when there is one. */
export interface ClientEntryState {
	readonly state: McpConfigState;
	readonly current: McpEntry | null;
}

/**
 * The checkout a client's file comes with, when it is a project's: its repository can put a link in the file's place,
 * so the file is neither read nor written through one that leads out of the checkout (SHIP-682). A file of the
 * person's own, such as Codex's, has none, and is followed wherever they link it.
 */
export interface ClientConfigCheckout {
	/** Its root, which holds the file. */
	readonly root: string;
	/** The person's own folders an absolute link may be spelled through (`LinkRules.places`). */
	readonly places?: readonly string[];
}

/** The first link on the way to a project's file that leads out of its checkout, by the links' own text; or null. */
function linkOutOf(path: string, checkout: ClientConfigCheckout | undefined): LinkOut | null {
	if (checkout === undefined) return null;
	return linkOut(checkout.root, path, { places: checkout.places ?? [] });
}

function linkedOut<T>(path: string, link: LinkOut): Outcome<T> {
	return fail({
		code: "io.failure",
		message: `${path} is neither read nor changed: ${linkOutReason(link)}.`,
		hint: `Put a file of its own in the link's place, or remove the link, then run the command again.`,
		details: { path, link: link.path },
	});
}

/**
 * Reads and parses a client's file. A missing file is no file; one that doesn't parse (JSON with a duplicate key,
 * TOML that isn't 1.0) is `setup.config_invalid` with the parser's line. A project's file that is a link out of its
 * `checkout` is `io.failure` with `details.link`: judged before the read, and again right after it.
 */
export async function readClientConfig(
	path: string,
	format: ClientConfigFormat,
	checkout?: ClientConfigCheckout,
): Promise<Outcome<ClientConfigFile>> {
	const before = linkOutOf(path, checkout);
	if (before !== null) return linkedOut(path, before);
	let bytes: Uint8Array;
	try {
		// A project's file in one go with the look at its link.
		bytes = new Uint8Array(checkout === undefined ? await readFile(path) : readFileSync(path));
		const after = linkOutOf(path, checkout);
		if (after !== null) return linkedOut(path, after);
	} catch (error) {
		if (errorCode(error) === "ENOENT") {
			return ok({ path, format, bytes: null, revision: null, value: null });
		}
		return fail({
			code: "io.failure",
			message: `Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`,
			details: { path },
		});
	}
	const parsed = parseConfig(decodeText(bytes), format);
	if (!parsed.ok) return invalid(path, parsed.line, parsed.message);
	return ok({ path, format, bytes, revision: revisionOf(bytes), value: parsed.value });
}

/** The most a project's own client file may hold: far above any real one, and nothing a doctor has to wait on. */
export const PROJECT_CONFIG_MAX_BYTES: number = 1024 * 1024;

/** A project's own client file: its parsed value, no such file, or why ShipFR doesn't read it, never quoting it. */
export type ProjectClientConfig =
	| { readonly kind: "none" }
	| { readonly kind: "file"; readonly value: Readonly<Record<string, unknown>> }
	| { readonly kind: "unread"; readonly why: "link" | "not_regular" | "too_large" | "unreadable" }
	| { readonly kind: "invalid"; readonly line: number };

const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * Reads `<folder>/<inside>/<name>`, a client's TOML file that came with a repository (SHIP-702). Git can bring a link
 * there, so neither the file nor the folder it is in may be one, and only a regular file of a bounded size is read:
 * never a device, a pipe or a file of the person's outside the project. Windows has no `O_NOFOLLOW`, so the path is
 * looked at first, and the file opened must be the one looked at.
 */
export async function readProjectClientConfig(
	folder: string,
	inside: string,
	name: string,
): Promise<ProjectClientConfig> {
	const path = join(folder, inside, name);
	try {
		const parent = await lstat(join(folder, inside));
		const seen: BigIntStats = await lstat(path, { bigint: true });
		if (parent.isSymbolicLink() || seen.isSymbolicLink()) return { kind: "unread", why: "link" };
		if (!seen.isFile()) return { kind: "unread", why: "not_regular" };
		const handle = await open(path, OPEN_FLAGS);
		try {
			const info = await handle.stat({ bigint: true });
			if (!info.isFile() || info.ino !== seen.ino || info.dev !== seen.dev) {
				return { kind: "unread", why: "not_regular" };
			}
			// One byte more than the limit, so a file that grew since is caught too.
			const buffer = Buffer.alloc(Math.min(Number(info.size), PROJECT_CONFIG_MAX_BYTES) + 1);
			let length = 0;
			for (;;) {
				const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
				length += bytesRead;
				if (bytesRead === 0 || length === buffer.length) break;
			}
			if (length === buffer.length) return { kind: "unread", why: "too_large" };
			const parsed = parseConfig(decodeText(buffer.subarray(0, length)), "toml");
			return parsed.ok
				? { kind: "file", value: parsed.value }
				: { kind: "invalid", line: parsed.line };
		} finally {
			await handle.close();
		}
	} catch (error) {
		const code = errorCode(error);
		if (code === "ENOENT" || code === "ENOTDIR") return { kind: "none" };
		if (code === "ELOOP" || code === "EMLINK") return { kind: "unread", why: "link" };
		return { kind: "unread", why: "unreadable" };
	}
}

/** The servers table of a parsed file, at `at` (`mcpServers`, `mcp_servers`, or a path into `~/.claude.json`). */
export function serversAt(
	value: Readonly<Record<string, unknown>> | null,
	at: readonly string[],
): Readonly<Record<string, unknown>> | null {
	let node: unknown = value;
	for (const key of at) {
		if (!isObject(node) || !Object.hasOwn(node, key)) return null;
		node = node[key];
	}
	return isObject(node) ? node : null;
}

/** Whether an entry is one an older ShipFR wrote, which a write renews without `replace`. */
export type IsOlder = (current: McpEntry) => boolean;

/**
 * Whether the file holds an entry of that name, and whether it is the wanted one: its `command` and `args`, and the
 * variables the wanted entry sets.
 */
export function entryState(
	file: ClientConfigFile,
	name: string,
	wanted: McpEntry,
	isOlder: IsOlder = () => false,
): ClientEntryState {
	if (file.value === null) return { state: "absent", current: null };
	const servers = serversAt(file.value, [SERVERS[file.format]]);
	if (servers === null || !Object.hasOwn(servers, name)) {
		return { state: "missing_entry", current: null };
	}
	const current = entryOf(servers[name]);
	if (current === null) return { state: "differs", current };
	if (sameEntry(current, wanted) && missingEnv(servers[name], wanted.env).length === 0) {
		return { state: "same", current };
	}
	return { state: isOlder(current) ? "outdated" : "differs", current };
}

/**
 * The variables of `wanted` that a file's entry doesn't set to anything, by name in any case, as Windows reads them.
 * An entry's own `env` can hold a secret, so nothing of it is answered.
 */
export function missingEnv(value: unknown, wanted: McpEntry["env"]): [string, string][] {
	const own = isObject(value) && isObject(value.env) ? Object.entries(value.env) : [];
	return Object.entries(wanted ?? {}).filter(
		([name]) => !own.some(([key, set]) => key.toLowerCase() === name.toLowerCase() && set !== ""),
	);
}

/** An entry's `command` and `args`, as far as it has them, never its `env`; null when it isn't a table or object. */
export function entryOf(value: unknown): McpEntry | null {
	if (!isObject(value)) return null;
	return {
		command: typeof value.command === "string" ? value.command : "",
		args: Array.isArray(value.args) ? value.args.map((arg) => String(arg)) : [],
	};
}

/** In place of a word of an entry that ShipFR doesn't show. */
const HIDDEN = "...";

/** The words of an entry that are ShipFR's own, and cmd's before them on Windows. */
const OWN_WORDS: ReadonlySet<string> = new Set([
	"mcp",
	"start",
	"--read-only",
	"--agent",
	"--actor",
	"/c",
	"/d",
	"/q",
	"/s",
]);

/**
 * An entry a file holds, as an answer may show it (SHIP-499): another tool's can carry a key in its `args`, or in a
 * whole command line put as its `command`. So `args` shows ShipFR's own words and the name after `--agent` or
 * `--actor`, `command` a single word or a path that ends as ShipFR's or cmd's, and `...` stands for anything else. It
 * is the file's text: a variable stays `${NAME}`, never its value (SHIP-681).
 */
export function shownEntry(entry: McpEntry): McpEntry {
	const ours = (word: string): boolean =>
		/^(?:(?:(?:[A-Za-z]:)?|\.{1,2})[\\/](?:[^=]*[\\/])?)?(?:shipfr(?:\.cmd)?|cmd(?:\.exe)?)$/i.test(
			word,
		);
	return {
		command: ours(entry.command) || /^[^\s=]*$/.test(entry.command) ? entry.command : HIDDEN,
		args: entry.args.map((arg, i) => {
			const named =
				/^--(?:agent|actor)$/.test(entry.args[i - 1] ?? "") && /^[\w.@-]{1,64}$/.test(arg);
			return named || ours(arg) || OWN_WORDS.has(arg.toLowerCase()) ? arg : HIDDEN;
		}),
	};
}

export function sameEntry(a: McpEntry, b: McpEntry): boolean {
	return (
		a.command === b.command &&
		a.args.length === b.args.length &&
		a.args.every((arg, i) => arg === b.args[i])
	);
}

/** The text `--write` adds for a new entry: a `[mcp_servers.<name>]` table, or the `.mcp.json` member. */
export function entrySnippet(format: ClientConfigFormat, name: string, entry: McpEntry): string {
	if (format === "toml") return tomlTable(name, entry, "\n");
	return `${JSON.stringify(name)}: ${JSON.stringify(entry, null, 2)}`;
}

/** The new text of a file with the entry added or replaced, and what an answer says of it. */
export interface EntryPlan {
	readonly change: "added" | "replaced" | "unchanged";
	readonly text: string | null;
	/** What ShipFR wrote, from its own entry (`entryLines`), never cut out of the file. */
	readonly lines: readonly string[];
	/** The names of what a replaced entry held besides, and keeps: `type`, `env.API_KEY`. Never a value. */
	readonly kept: readonly string[];
}

/** What a write put in the file, one line for each value of a replaced entry, or the whole entry when it was added. */
function entryLines(
	format: ClientConfigFormat,
	name: string,
	entry: McpEntry,
	missing: readonly [string, string][] | null,
): string[] {
	if (missing === null) return entrySnippet(format, name, entry).trimEnd().split("\n");
	if (format === "json") {
		return [`"command": ${JSON.stringify(entry.command)}`, `"args": ${compactJson(entry.args)}`];
	}
	const [, command = "", args = ""] = tomlTable(name, entry, "\n").split("\n");
	return [command, args, ...(missing.length === 0 ? [] : [`env = { ${tomlPairs(missing)} }`])];
}

/** The names of an entry's own keys and variables that ShipFR's `command`, `args` and `env` leave as they are. */
function keptNames(value: unknown): string[] {
	if (!isObject(value)) return [];
	return Object.keys(value).flatMap((key) => {
		if (key === "command" || key === "args") return [];
		const held = value[key];
		return key === "env" && isObject(held) ? Object.keys(held).map((name) => `env.${name}`) : [key];
	});
}

/**
 * Plans the edit of `file` (pure): adds the entry, or with `replace` (or for one `isOlder` knows) rewrites an existing
 * entry's `command` and `args` and adds the variables it lacks, leaving every other byte as it was. The new text must parse to the old value with only that change, or
 * the plan is `internal`.
 */
export function planEntry(
	file: ClientConfigFile,
	name: string,
	entry: McpEntry,
	replace: boolean,
	isOlder?: IsOlder,
): Outcome<EntryPlan> {
	const { state, current } = entryState(file, name, entry, isOlder);
	if (state === "same") return ok({ change: "unchanged", text: null, lines: [], kept: [] });
	if (state === "differs" && !replace) {
		return fail({
			code: "setup.entry_exists",
			message: `${file.path} already has an MCP server named ${name} that runs something else.`,
			hint: "Add --replace to give it ShipFR's command and args, or choose another --name.",
			details: {
				path: file.path,
				name,
				current: current === null ? null : shownEntry(current),
				wanted: entry,
			},
		});
	}
	const text = file.bytes === null ? null : decodeText(file.bytes);
	const change = state === "differs" || state === "outdated" ? "replaced" : "added";
	const before = serversAt(file.value, [SERVERS[file.format]])?.[name];
	const missing = change === "added" ? [] : missingEnv(before, entry.env);
	const edit =
		file.format === "json"
			? planJson(text, name, entry, change === "replaced", missing)
			: planToml(text, name, entry, change === "replaced", missing);
	if (!edit.ok) {
		return fail({
			...edit.error,
			details: { path: file.path, ...(edit.error.details ?? {}) },
		});
	}
	// The check: the new text parses, to the old value with only this entry added or its own values changed.
	const after = parseConfig(edit.value, file.format);
	const expected = expectedValue(file, name, entry);
	if (!after.ok || !deepEqual(after.value, expected)) {
		return fail({
			code: "internal",
			message: `ShipFR planned an edit of a ${file.format === "json" ? "JSON" : "TOML"} file of ${file.bytes?.length ?? 0} bytes that doesn't add only its entry, so nothing was written. This is a bug in ShipFR.`,
			hint: "Run `shipfr diagnostics` and include the file in a report, with the client and the file's size (not its content); nothing is sent.",
		});
	}
	return ok({
		change,
		text: edit.value,
		lines: entryLines(file.format, name, entry, change === "added" ? null : missing),
		kept: change === "added" ? [] : keptNames(before),
	});
}

/**
 * Adds ShipFR's entry to a client's file (`mcp setup --write`). A missing file is created (its folder with mode
 * 0700, the file 0600); a symbolic link's target is written, for a project's file only inside its `checkout`; the file
 * is re-read just before the rename, and if another program changed it meanwhile nothing is written
 * (`conflict.stale_revision`).
 */
export async function writeClientEntry(input: {
	readonly path: string;
	readonly format: ClientConfigFormat;
	readonly name: string;
	readonly entry: McpEntry;
	readonly replace: boolean;
	readonly isOlder?: IsOlder;
	/** For a project's file: the checkout it may not lead out of. */
	readonly checkout?: ClientConfigCheckout;
	/** Tests only: runs between reading the file and writing it, to change it meanwhile. */
	readonly beforeWrite?: () => Promise<void>;
}): Promise<Outcome<McpSetupWrite>> {
	const { checkout } = input;
	const read = await readClientConfig(input.path, input.format, checkout);
	if (!read.ok) return read;
	const file = read.value;
	const plan = planEntry(file, input.name, input.entry, input.replace, input.isOlder);
	if (!plan.ok) return plan;
	if (plan.value.text === null) {
		return ok({
			change: "unchanged",
			previous_revision: file.revision,
			revision: file.revision ?? "",
			lines: [],
			kept: [],
		});
	}
	const bytes = new TextEncoder().encode(plan.value.text);
	await input.beforeWrite?.();
	try {
		const link = linkOutOf(input.path, checkout);
		if (link !== null) return linkedOut(input.path, link);
		// In a checkout every call that changes a file looks at its folder's real path right before (SHIP-490).
		const root = checkout === undefined ? null : await realpath(checkout.root);
		const ops =
			root === null
				? nodeFileOps
				: createProjectFiles(root, nodeFileOps, { places: checkout?.places ?? [] });
		const given = root === null ? input.path : join(root, basename(input.path));
		const target = file.bytes === null ? given : await linkTarget(given);
		let mode = 0o600;
		if (file.bytes === null) {
			await mkdir(dirname(target), { recursive: true, mode: 0o700 });
		} else {
			mode = (await stat(target)).mode & 0o777;
		}
		const written = await replaceFile(target, bytes, {
			mode,
			ops,
			beforeRename: async () => sameBytes(await readOrNull(target), file.bytes),
		});
		if (!written) {
			return fail({
				code: "conflict.stale_revision",
				message: `${input.path} changed while ShipFR was adding its entry, so nothing was written.`,
				hint: "Run the same command again.",
				details: { path: input.path },
			});
		}
	} catch (error) {
		return fail({
			code: "io.failure",
			message: `Could not write ${input.path}: ${error instanceof Error ? error.message : String(error)}`,
			details: {
				path: input.path,
				...(errorCode(error) === undefined ? {} : { errno: errorCode(error) }),
			},
		});
	}
	return ok({
		change: plan.value.change,
		previous_revision: file.revision,
		revision: revisionOf(bytes),
		lines: plan.value.lines,
		kept: plan.value.kept,
	});
}

/** A symbolic link's target (followed to the end), or the path itself. */
async function linkTarget(path: string): Promise<string> {
	return (await lstat(path)).isSymbolicLink() ? realpath(path) : path;
}

async function readOrNull(path: string): Promise<Uint8Array | null> {
	try {
		return new Uint8Array(await readFile(path));
	} catch (error) {
		if (errorCode(error) === "ENOENT") return null;
		throw error;
	}
}

function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
	if (a === null || b === null) return a === b;
	return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/** The old value with the entry added, or with its `command` and `args` changed and the variables it lacks added. */
function expectedValue(
	file: ClientConfigFile,
	name: string,
	entry: McpEntry,
): Record<string, unknown> {
	const value = structuredClone((file.value ?? {}) as Record<string, unknown>);
	const key = SERVERS[file.format];
	const servers = (isObject(value[key]) ? value[key] : {}) as Record<string, unknown>;
	const existing = isObject(servers[name]) ? servers[name] : {};
	const missing = Object.fromEntries(missingEnv(existing, entry.env));
	servers[name] = {
		...existing,
		command: entry.command,
		args: [...entry.args],
		...(Object.keys(missing).length === 0
			? {}
			: { env: { ...(isObject(existing.env) ? existing.env : {}), ...missing } }),
	};
	value[key] = servers;
	return value;
}

// Parsing.

type Parsed =
	| { readonly ok: true; readonly value: Record<string, unknown> }
	| { readonly ok: false; readonly line: number; readonly message: string };

function parseConfig(text: string, format: ClientConfigFormat): Parsed {
	if (format === "toml") {
		try {
			return { ok: true, value: parseToml(text) as Record<string, unknown> };
		} catch (error) {
			const line = error instanceof TomlError ? error.line : 1;
			const message = error instanceof Error ? (error.message.split("\n")[0] ?? "") : "";
			const reason = message.replace(/^Invalid TOML document: /, "");
			// The parser's own reasons are plain words; one it passes on from elsewhere may quote the file.
			const plain = /^[a-z][a-z ,.:'-]*$/.test(reason);
			return { ok: false, line, message: plain ? reason : "not valid TOML 1.0" };
		}
	}
	const scanned = scanJson(text);
	if (!scanned.ok) return scanned;
	if (scanned.root.kind !== "object")
		return { ok: false, line: 1, message: "the file must hold one JSON object" };
	const value = JSON.parse(text) as Record<string, unknown>;
	if (Object.hasOwn(value, SERVERS.json) && !isObject(value[SERVERS.json])) {
		const member = scanned.root.members.find((m) => m.key === SERVERS.json);
		return {
			ok: false,
			line: lineOf(text, member?.start ?? 0),
			message: `${SERVERS.json} must be an object`,
		};
	}
	return { ok: true, value };
}

function decodeText(bytes: Uint8Array): string {
	return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function invalid(path: string, line: number, reason: string): Outcome<never> {
	return fail({
		code: "setup.config_invalid",
		message: `${path} can't be read as its client's configuration (line ${line}: ${reason}), so ShipFR leaves it as it is.`,
		hint: "Fix the file, or move it aside and run the command again.",
		details: { path, line, reason },
	});
}

// JSON (RFC 8259): a scanner that keeps where each value starts and ends, and refuses duplicate keys.

type JsonNode = JsonObject | JsonOther;

interface JsonObject {
	readonly kind: "object";
	readonly start: number;
	readonly end: number;
	readonly members: readonly JsonMember[];
}

interface JsonOther {
	readonly kind: "array" | "scalar";
	readonly start: number;
	readonly end: number;
}

interface JsonMember {
	readonly key: string;
	/** Where the member's key starts. */
	readonly start: number;
	readonly value: JsonNode;
}

class JsonSyntaxError extends Error {
	readonly at: number;
	constructor(message: string, at: number) {
		super(message);
		this.at = at;
	}
}

type Scanned =
	| { readonly ok: true; readonly root: JsonNode }
	| { readonly ok: false; readonly line: number; readonly message: string };

function scanJson(text: string): Scanned {
	let pos = 0;
	const fail = (message: string): never => {
		throw new JsonSyntaxError(message, pos);
	};
	const ws = (): void => {
		while (pos < text.length && " \t\n\r".includes(text.charAt(pos))) pos += 1;
	};
	const string = (): string => {
		const start = pos;
		pos += 1;
		while (pos < text.length) {
			const c = text.charCodeAt(pos);
			if (c === 0x22) {
				pos += 1;
				return JSON.parse(text.slice(start, pos)) as string;
			}
			if (c < 0x20) fail("a control character in a string");
			if (c === 0x5c) {
				const next = text.charAt(pos + 1);
				if (next === "u") {
					if (!/^[0-9a-fA-F]{4}$/.test(text.slice(pos + 2, pos + 6))) fail("a bad \\u escape");
					pos += 6;
					continue;
				}
				if (!'"\\/bfnrt'.includes(next) || next === "") fail("a bad escape");
				pos += 2;
				continue;
			}
			pos += 1;
		}
		return fail("a string that doesn't end");
	};
	const value = (): JsonNode => {
		ws();
		const start = pos;
		const c = text.charAt(pos);
		if (c === "{") {
			pos += 1;
			const members: JsonMember[] = [];
			const keys = new Set<string>();
			ws();
			if (text.charAt(pos) === "}") {
				pos += 1;
				return { kind: "object", start, end: pos, members };
			}
			for (;;) {
				ws();
				if (text.charAt(pos) !== '"') fail("expected a key in quotes");
				const keyStart = pos;
				const key = string();
				if (keys.has(key)) {
					pos = keyStart;
					fail(`the key ${JSON.stringify(key)} appears twice`);
				}
				keys.add(key);
				ws();
				if (text.charAt(pos) !== ":") fail("expected :");
				pos += 1;
				members.push({ key, start: keyStart, value: value() });
				ws();
				if (text.charAt(pos) === ",") {
					pos += 1;
					continue;
				}
				if (text.charAt(pos) === "}") {
					pos += 1;
					return { kind: "object", start, end: pos, members };
				}
				fail("expected , or }");
			}
		}
		if (c === "[") {
			pos += 1;
			ws();
			if (text.charAt(pos) === "]") {
				pos += 1;
				return { kind: "array", start, end: pos };
			}
			for (;;) {
				value();
				ws();
				if (text.charAt(pos) === ",") {
					pos += 1;
					continue;
				}
				if (text.charAt(pos) === "]") {
					pos += 1;
					return { kind: "array", start, end: pos };
				}
				fail("expected , or ]");
			}
		}
		if (c === '"') {
			string();
			return { kind: "scalar", start, end: pos };
		}
		const literal = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(
			text.slice(pos),
		);
		if (literal === null || literal[0] === "") return fail("expected a value");
		pos += literal[0].length;
		return { kind: "scalar", start, end: pos };
	};
	try {
		const root = value();
		ws();
		if (pos !== text.length) fail("text after the JSON value");
		return { ok: true, root };
	} catch (error) {
		if (!(error instanceof JsonSyntaxError)) throw error;
		return { ok: false, line: lineOf(text, error.at), message: error.message };
	}
}

// Splicing into `.mcp.json`.

/** The file's new text. */
type Edit = Outcome<string>;

function planJson(
	text: string | null,
	name: string,
	entry: McpEntry,
	replace: boolean,
	missing: readonly [string, string][],
): Edit {
	if (text === null) {
		const created = `${JSON.stringify({ [SERVERS.json]: { [name]: entry } }, null, 2)}\n`;
		return ok(created);
	}
	const scanned = scanJson(text);
	if (!scanned.ok || scanned.root.kind !== "object")
		return unsupported("The file isn't one JSON object.");
	const root = scanned.root;
	const newline = text.includes("\r\n") ? "\r\n" : "\n";
	const servers = root.members.find((member) => member.key === SERVERS.json);
	if (replace) {
		const existing =
			servers?.value.kind === "object"
				? servers.value.members.find((m) => m.key === name)
				: undefined;
		if (existing?.value.kind !== "object") {
			return unsupported(`The ${name} entry isn't a JSON object ShipFR can change in place.`);
		}
		// No entry of ShipFR's in a JSON file sets a variable: the shared `.mcp.json` is the same on every system.
		if (missing.length > 0) return unsupported(`The ${name} entry has no env ShipFR can change.`);
		return replaceJson(text, existing.value, entry, newline);
	}
	if (servers === undefined)
		return insertMember(text, root, SERVERS.json, { [name]: entry }, newline);
	if (servers.value.kind !== "object") return unsupported(`${SERVERS.json} isn't an object.`);
	return insertMember(text, servers.value, name, entry, newline);
}

/** Inserts `"key": value` as the object's last member, indented as its first member, or on one line. */
function insertMember(
	text: string,
	object: JsonObject,
	key: string,
	value: unknown,
	newline: string,
): Edit {
	const last = object.members.at(-1);
	const oneLine = !text.slice(object.start, object.end).includes("\n");
	let at: number;
	let inserted: string;
	if (last === undefined || oneLine) {
		const member = `${JSON.stringify(key)}: ${compactJson(value)}`;
		at = last === undefined ? object.start + 1 : last.value.end;
		inserted = last === undefined ? member : `, ${member}`;
	} else {
		const first = object.members[0] ?? last;
		const memberIndent = indentOf(text, first.start);
		const parentIndent = indentOf(text, object.start);
		const unit =
			memberIndent.startsWith(parentIndent) && memberIndent.length > parentIndent.length
				? memberIndent.slice(parentIndent.length)
				: "  ";
		const rendered = JSON.stringify(value, null, unit).replaceAll(
			"\n",
			`${newline}${memberIndent}`,
		);
		at = last.value.end;
		inserted = `,${newline}${memberIndent}${JSON.stringify(key)}: ${rendered}`;
	}
	return ok(text.slice(0, at) + inserted + text.slice(at));
}

/** Rewrites the entry's `command` and `args` values where they stand. */
function replaceJson(text: string, object: JsonObject, entry: McpEntry, newline: string): Edit {
	const command = object.members.find((m) => m.key === "command");
	const args = object.members.find((m) => m.key === "args");
	if (command === undefined || args === undefined) {
		return unsupported("The entry has no command or no args for ShipFR to change in place.");
	}
	const argsSpan = text.slice(args.value.start, args.value.end);
	let argsText = compactJson(entry.args);
	if (argsSpan.includes("\n")) {
		const indent = indentOf(text, args.start);
		const parent = indentOf(text, object.start);
		const unit =
			indent.startsWith(parent) && indent.length > parent.length
				? indent.slice(parent.length)
				: "  ";
		argsText = JSON.stringify(entry.args, null, unit).replaceAll("\n", `${newline}${indent}`);
	}
	const edits = [
		{ start: command.value.start, end: command.value.end, text: JSON.stringify(entry.command) },
		{ start: args.value.start, end: args.value.end, text: argsText },
	].sort((a, b) => b.start - a.start);
	let next = text;
	for (const edit of edits) next = next.slice(0, edit.start) + edit.text + next.slice(edit.end);
	return ok(next);
}

/** `{"command": "shipfr", "args": ["mcp", "start"]}`: JSON on one line, spaced as people write it. */
function compactJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(compactJson).join(", ")}]`;
	if (isObject(value)) {
		return `{${Object.entries(value)
			.map(([k, v]) => `${JSON.stringify(k)}: ${compactJson(v)}`)
			.join(", ")}}`;
	}
	return JSON.stringify(value);
}

// Splicing into `config.toml`.

function tomlTable(name: string, entry: McpEntry, newline: string): string {
	return [
		`[${SERVERS.toml}.${name}]`,
		`command = ${JSON.stringify(entry.command)}`,
		`args = [${entry.args.map((arg) => JSON.stringify(arg)).join(", ")}]`,
		...(entry.env === undefined ? [] : [`env = { ${tomlPairs(Object.entries(entry.env))} }`]),
		"",
	].join(newline);
}

/** Variables as TOML's `key = "value"` pairs; ShipFR's own names are bare keys. */
function tomlPairs(env: readonly (readonly [string, string])[]): string {
	return env.map(([name, value]) => `${name} = ${JSON.stringify(value)}`).join(", ");
}

function planToml(
	text: string | null,
	name: string,
	entry: McpEntry,
	replace: boolean,
	missing: readonly [string, string][],
): Edit {
	const newline = text?.includes("\r\n") === true ? "\r\n" : "\n";
	if (replace) return replaceToml(text ?? "", name, entry, missing);
	const table = tomlTable(name, entry, newline);
	let base = text ?? "";
	if (base !== "" && !base.endsWith("\n")) base += newline;
	if (base !== "" && !base.endsWith(`${newline}${newline}`) && base !== newline) base += newline;
	const next = base + table;
	// A table can't be added where `mcp_servers` is defined some other way (an inline table, say).
	if (!parseConfig(next, "toml").ok) {
		return unsupported(
			`${SERVERS.toml} is defined in a way ShipFR can't add a [${SERVERS.toml}.${name}] table to.`,
		);
	}
	return ok(next);
}

/** The header line of a table of the entry's: `[mcp_servers.<name>]`, or with `under` the table of that name in it. */
function tomlHeader(name: string, under = ""): RegExp {
	return new RegExp(
		`^\\s*\\[\\s*${SERVERS.toml}\\s*\\.\\s*(?:${name}|"${name}"|'${name}')\\s*${under === "" ? "" : `\\.\\s*${under}\\s*`}\\]\\s*(?:#.*)?\\r?$`,
	);
}

/**
 * Rewrites `command` and `args` in the entry's own `[mcp_servers.<name>]` table, each on its own line, and adds the
 * variables it lacks.
 */
function replaceToml(
	text: string,
	name: string,
	entry: McpEntry,
	missing: readonly [string, string][],
): Edit {
	const lines = text.split("\n");
	const header = tomlHeader(name);
	const start = lines.findIndex((line) => header.test(line));
	if (start === -1) {
		return unsupported(
			`The ${name} entry isn't a [${SERVERS.toml}.${name}] table ShipFR can change in place.`,
		);
	}
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i += 1) {
		if (/^\s*\[/.test(lines[i] ?? "")) {
			end = i;
			break;
		}
	}
	const wanted = new Map([
		["command", JSON.stringify(entry.command)],
		["args", `[${entry.args.map((arg) => JSON.stringify(arg)).join(", ")}]`],
	]);
	const changed: number[] = [];
	for (const [key, text] of wanted) {
		const at = lines
			.slice(start + 1, end)
			.findIndex((line) => new RegExp(`^\\s*(?:${key}|"${key}")\\s*=`).test(line));
		if (at === -1) return unsupported(`The ${name} entry has no ${key} line for ShipFR to change.`);
		const index = start + 1 + at;
		const line = lines[index] ?? "";
		const value = singleLineValue(line);
		if (value === null) {
			return unsupported(
				`The ${name} entry's ${key} isn't on one line, so ShipFR can't change it in place.`,
			);
		}
		lines[index] = line.slice(0, value.start) + text + line.slice(value.end);
		changed.push(index);
	}
	if (missing.length > 0) {
		const added = addTomlEnv(lines, name, { start, end, after: Math.max(...changed) }, missing);
		if (!added.ok) return added;
	}
	return ok(lines.join("\n"));
}

/**
 * Adds variables to the entry's `env` where it stands (`env = { … }` on one line, or its own table), or a line for it
 * after `after`, changing `lines`.
 */
function addTomlEnv(
	lines: string[],
	name: string,
	table: { readonly start: number; readonly end: number; readonly after: number },
	missing: readonly [string, string][],
): Outcome<null> {
	const pairs = tomlPairs(missing);
	const at = lines.findIndex(
		(line, i) => i > table.start && i < table.end && /^\s*(?:env|"env")\s*[=.]/.test(line),
	);
	if (at !== -1) {
		const line = lines[at] ?? "";
		const value = /^\s*(?:env|"env")\s*=/.test(line) ? singleLineValue(line) : null;
		if (value === null || !line.slice(value.start, value.end).endsWith("}")) {
			return unsupported(`The ${name} entry's env isn't on one line, so ShipFR can't add to it.`);
		}
		const held = line.slice(value.start, value.end - 1).trimEnd();
		const empty = held === "{";
		lines[at] =
			`${line.slice(0, value.start)}${held}${empty ? " " : ", "}${pairs} }${line.slice(value.end)}`;
		return ok(null);
	}
	const own = lines.findIndex((line) => tomlHeader(name, `(?:env|"env"|'env')`).test(line));
	const added = own === -1 ? `env = { ${pairs} }` : pairs;
	const before = own === -1 ? table.after : own;
	const indent = /^[ \t]*/.exec(lines[before] ?? "")?.[0] ?? "";
	// The line ending of the file: a last line without one gets it, and the new last line has none.
	const crlf = lines.some((line) => line.endsWith("\r"));
	const last = before === lines.length - 1;
	if (crlf && last) lines[before] = `${lines[before] ?? ""}\r`;
	lines.splice(before + 1, 0, `${indent}${added}${crlf && !last ? "\r" : ""}`);
	return ok(null);
}

/** Where the value of a `key = value  # comment` line starts and ends, when the value is whole on that line. */
function singleLineValue(line: string): { start: number; end: number } | null {
	const eq = line.indexOf("=");
	const body = line.slice(eq + 1).replace(/\r$/, "");
	const lead = body.length - body.trimStart().length;
	const start = eq + 1 + lead;
	const rest = body.trimStart();
	// The value ends before a comment: the shortest text before a `#` that is a whole value, else the whole rest.
	const cuts: number[] = [];
	for (let i = rest.indexOf("#"); i !== -1; i = rest.indexOf("#", i + 1)) cuts.push(i);
	cuts.push(rest.length);
	for (const cut of cuts) {
		const candidate = rest.slice(0, cut).trimEnd();
		if (candidate === "") continue;
		try {
			parseToml(`x = ${candidate}\n`);
			return { start, end: start + candidate.length };
		} catch {
			// Not a whole value: try a shorter cut.
		}
	}
	return null;
}

// Helpers.

function unsupported(reason: string): Outcome<never> {
	return fail({
		code: "setup.config_unsupported",
		message: `${reason} ShipFR adds or changes only a whole entry, so it leaves the file as it is.`,
		hint: "Add the entry with the client's own command, shown by `shipfr mcp setup` without --write.",
	});
}

function lineOf(text: string, offset: number): number {
	let line = 1;
	for (let i = 0; i < offset && i < text.length; i += 1) if (text.charCodeAt(i) === 10) line += 1;
	return line;
}

/** The whitespace at the start of the line that holds `offset`. */
function indentOf(text: string, offset: number): string {
	const start = text.lastIndexOf("\n", offset - 1) + 1;
	return /^[ \t]*/.exec(text.slice(start))?.[0] ?? "";
}

function isObject(value: unknown): value is Record<string, unknown> {
	return (
		typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date)
	);
}

function deepEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (a instanceof Date || b instanceof Date) {
		return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
	}
	if (Array.isArray(a) || Array.isArray(b)) {
		return (
			Array.isArray(a) &&
			Array.isArray(b) &&
			a.length === b.length &&
			a.every((x, i) => deepEqual(x, b[i]))
		);
	}
	if (isObject(a) && isObject(b)) {
		const keys = Object.keys(a);
		return (
			keys.length === Object.keys(b).length &&
			keys.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]))
		);
	}
	return Number.isNaN(a) && Number.isNaN(b);
}

function ok<T>(value: T): Outcome<T> {
	return { ok: true, value, warnings: [] };
}

function fail(error: ShipfrError): Outcome<never> {
	return { ok: false, error };
}
