import { createHash } from "node:crypto";
import { type BigIntStats, constants, type Dirent } from "node:fs";
import { lstat, open, readdir, realpath, stat } from "node:fs/promises";
import { platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { type BacklogSkippedEntry, DEFAULT_LIMITS } from "@shipfr/contracts";
import {
	type BacklogFile,
	type BacklogFolderRead,
	type BacklogReader,
	type LimitsSource,
	type LinkOut,
	linkOutReason,
	overLimitReason,
	sourceLinkReason,
} from "@shipfr/core";
import { errorCode } from "./io-failure.ts";
import { createMachinePaths } from "./machine-paths.ts";
import { type LinkRules, linkOut } from "./project-links.ts";

const NOT_THERE = new Set(["ENOENT", "ENOTDIR"]);
const CONFIG = "config.yml";
/** Backlog.md 1.57's config, beside the backlog folder; it wins over `config.yml` inside (SHIP-290). */
const ROOT_CONFIG = "backlog.config.yml";
/** Where Backlog.md moves a finished task (SHIP-582). */
const COMPLETED = "completed";
/** The folders the import reads (ADR 0017); only `docs/` is read with its subfolders. */
const FOLDERS: readonly { readonly path: string; readonly deep: boolean }[] = [
	{ path: "tasks", deep: false },
	{ path: COMPLETED, deep: false },
	{ path: "archive/tasks", deep: false },
	{ path: "drafts", deep: false },
	{ path: "archive/drafts", deep: false },
	{ path: "milestones", deep: false },
	{ path: "archive/milestones", deep: false },
	{ path: "docs", deep: true },
	{ path: "decisions", deep: false },
];
/** The folders that hold only folders of records: what else is in them is named (`survey`). */
const PARENTS: readonly string[] = ["", "archive"];
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * Reads Backlog.md folders for the import (ADR 0017): the config (`backlog.config.yml` beside the folder, or
 * `config.yml` inside) and the `.md` files of the folders the import maps, every file opened read-only without
 * following a symbolic link. A folder of records that is itself a link is read only while it stays in the Backlog.md
 * folder: a repository can bring one that leads anywhere (SHIP-511). Whatever else the folder holds is named in `unread`, so nothing is left out in silence
 * (SHIP-582). Nothing is created, changed or locked, so a dry run leaves the source byte for byte as it was.
 */
export function createBacklogReader(
	options: {
		/** `limits.document_bytes` (ADR 0033), what each file is read up to; none: its default. */
		readonly limits?: LimitsSource;
		/** The person's own folders an absolute link may be spelled through (`LinkRules.places`); none by default. */
		readonly places?: readonly string[];
	} = {},
): BacklogReader {
	const rules: LinkRules = { places: options.places ?? [] };
	const max = (): number => (options.limits?.current() ?? DEFAULT_LIMITS).document_bytes;
	return {
		async readBacklogFolder(base, path, { within = false } = {}): Promise<BacklogFolderRead> {
			const absolute = resolve(base, path);
			const outside = (at: string): boolean =>
				within && !createMachinePaths(platform()).inside(base, at);
			if (outside(absolute)) return { kind: "missing" };
			const link = within ? linkOut(base, absolute, rules) : null;
			if (link !== null) return { kind: "unreadable", message: linkOutReason(link) };
			let folder: string;
			try {
				folder = await realpath(absolute);
				// A link put there since: only the real path is read from here on.
				if (outside(folder)) return { kind: "missing" };
				if (!(await stat(folder)).isDirectory()) return { kind: "missing" };
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
				return { kind: "unreadable", message: reasonOf(error) };
			}
			const files: BacklogFile[] = [];
			const skipped: { path: string; reason: string }[] = [];
			// Backlog.md's own order: backlog.config.yml at the project's root when present, else config.yml inside.
			let name = `../${ROOT_CONFIG}`;
			let config = await readFile(dirname(folder), ROOT_CONFIG, max());
			if (config.kind === "missing") {
				name = CONFIG;
				config = await readFile(folder, CONFIG, max());
			}
			if (config.kind === "missing") {
				const root = await readFile(folder, ROOT_CONFIG, max());
				if (root.kind === "read") return { kind: "root", folder, config: root.file };
				return { kind: "not_backlog" };
			}
			if (config.kind === "skipped") skipped.push({ path: name, reason: config.reason });
			else files.push({ ...config.file, path: name });
			const unread: BacklogSkippedEntry[] = [];
			const known = new Set<string>();
			const source: Source = { root: folder, rules, max, known, links: new Set() };
			for (const { path: inside, deep } of FOLDERS) {
				const found = await walk(source, inside, deep);
				files.push(...found.files);
				skipped.push(...found.skipped);
				unread.push(...found.unread);
			}
			for (const parent of PARENTS) unread.push(...(await survey(source, parent, name)));
			for (const list of [files, skipped, unread]) list.sort((a, b) => compare(a.path, b.path));
			const before = files.filter((file) => !file.path.startsWith(`${COMPLETED}/`));
			return {
				kind: "read",
				folder,
				config: name,
				files,
				skipped,
				unread,
				revision: revisionOf(files),
				revisionWithoutCompleted: before.length === files.length ? null : revisionOf(before),
			};
		},
	};
}

/**
 * The source's revision (ADR 0017, Repeat rules): SHA-256 over, for each file sorted by path, its path, a line feed,
 * the hexadecimal SHA-256 of its bytes and a line feed.
 */
function revisionOf(files: readonly BacklogFile[]): string {
	const hash = createHash("sha256");
	for (const file of files) {
		hash.update(`${file.path}\n${createHash("sha256").update(file.bytes).digest("hex")}\n`);
	}
	return `sha256:${hash.digest("hex")}`;
}

/** The Backlog.md folder being read. */
interface Source {
	/** Its real path. */
	readonly root: string;
	readonly rules: LinkRules;
	/** The most bytes of a file, now. */
	readonly max: () => number;
	/** The folders read, by device and inode: on a disk that ignores case, `Completed/` is the `completed/` read. */
	readonly known: Set<string>;
	/** The links out of it named so far, each once, however many folders it stands above. */
	readonly links: Set<string>;
}

/** The first link on the way to `path` in the source that leads out of it, or null. */
function linkOutOf({ root, rules }: Source, path: string): LinkOut | null {
	return linkOut(root, join(root, path), rules);
}

/** What reading a folder of records collects. */
interface Collected {
	readonly files: BacklogFile[];
	readonly skipped: { path: string; reason: string }[];
	readonly unread: BacklogSkippedEntry[];
}

/**
 * What one folder of records holds. A link that leads out of the source is judged by its text before the folder is
 * looked at, and again once it is read, so nothing read through one put there meanwhile is used (SHIP-511).
 */
async function walk(source: Source, inside: string, deep: boolean): Promise<Collected> {
	const refused = (link: LinkOut): Collected => {
		// Once for the folders below one link; a folder that is a link of its own is always named.
		const told = source.links.has(link.path) && inside.startsWith(`${link.path}/`);
		source.links.add(link.path);
		const skipped = told ? [] : [{ path: inside, reason: sourceLinkReason(link) }];
		return { files: [], skipped, unread: [] };
	};
	const before = linkOutOf(source, inside);
	if (before !== null) return refused(before);
	const found = await collect(source, inside, deep);
	const after = linkOutOf(source, inside);
	return after === null ? found : refused(after);
}

/** The `.md` files of one folder of the source (and, `deep`, of its subfolders); a missing folder holds none. */
async function collect(source: Source, inside: string, deep: boolean): Promise<Collected> {
	const { root, max, known } = source;
	const files: BacklogFile[] = [];
	const skipped: { path: string; reason: string }[] = [];
	const unread: BacklogSkippedEntry[] = [];
	const found: Collected = { files, skipped, unread };
	let entries: Dirent[];
	try {
		entries = await readdir(join(root, inside), { withFileTypes: true });
		known.add(identityOf(await stat(join(root, inside), { bigint: true })));
	} catch (error) {
		if (!NOT_THERE.has(errorCode(error) ?? "")) {
			skipped.push({ path: inside, reason: reasonOf(error) });
		} else if (!FOLDERS.some(({ path }) => path === inside)) {
			skipped.push({ path: inside, reason: LOST });
		}
		return found;
	}
	for (const entry of entries) {
		const path = `${inside}/${entry.name}`;
		if (entry.name.startsWith(".")) {
			await leave(source, path, entry, HIDDEN, unread);
		} else if (entry.isSymbolicLink()) {
			skipped.push({ path, reason: LINK });
		} else if (entry.isDirectory()) {
			if (deep) {
				const below = await walk(source, path, deep);
				files.push(...below.files);
				skipped.push(...below.skipped);
				unread.push(...below.unread);
			} else {
				await leave(source, path, entry, `only the files directly in ${inside}/ are read`, unread);
			}
		} else if (entry.name.toLowerCase().endsWith(".md")) {
			const read = await readFile(root, path, max());
			if (read.kind === "read") files.push(read.file);
			else skipped.push({ path, reason: read.kind === "skipped" ? read.reason : LOST });
		} else {
			await leave(source, path, entry, "it is not a .md file", unread);
		}
	}
	return found;
}

const HIDDEN = "its name starts with a dot";
const LINK = "it is a symbolic link, which the import doesn't follow";
/** An entry its folder lists that no longer opens: Node gives a name that isn't UTF-8 as another one. */
const LOST =
	"its folder lists it, but it can't be found by that name: the name may not be valid UTF-8, or it was just removed";

/** Names what a folder that holds folders of records (`PARENTS`) holds besides them and the config read. */
async function survey(
	source: Source,
	parent: string,
	config: string,
): Promise<BacklogSkippedEntry[]> {
	const { root } = source;
	const unread: BacklogSkippedEntry[] = [];
	// A link out is named by the folder of records below it (`walk`), here and after the listing.
	if (linkOutOf(source, parent) !== null) return [];
	let entries: Dirent[];
	try {
		entries = await readdir(join(root, parent), { withFileTypes: true });
	} catch (error) {
		if (NOT_THERE.has(errorCode(error) ?? "")) return [];
		return [{ path: `${parent}/`, reason: reasonOf(error), files: null, markdown: null }];
	}
	const kept = new Set([...PARENTS, ...FOLDERS.map((folder) => folder.path), config]);
	for (const entry of entries) {
		const path = parent === "" ? entry.name : `${parent}/${entry.name}`;
		if (kept.has(path)) continue;
		// Another case of a name the import reads, on a disk that ignores case, is what was read already.
		if (kept.has(path.toLowerCase()) && (await sameEntry(source, path))) continue;
		const reason = entry.name.startsWith(".")
			? HIDDEN
			: path === CONFIG
				? `${ROOT_CONFIG} beside the folder is read instead`
				: entry.isDirectory()
					? "it is not a folder the import reads"
					: "it is in no folder of records";
		await leave(source, path, entry, reason, unread);
	}
	return linkOutOf(source, parent) === null ? unread : [];
}

/** Whether `path` is the entry its lower-case name opens, or a folder read already. */
async function sameEntry(source: Source, path: string): Promise<boolean> {
	const { root, known } = source;
	// Neither name is looked at through a link that leads out.
	if ([path, path.toLowerCase()].some((each) => linkOutOf(source, each) !== null)) return false;
	try {
		const own = identityOf(await stat(join(root, path), { bigint: true }));
		if (known.has(own)) return true;
		return own === identityOf(await stat(join(root, path.toLowerCase()), { bigint: true }));
	} catch {
		return false;
	}
}

function identityOf(info: BigIntStats): string {
	return `${info.dev}:${info.ino}`;
}

/** Adds an entry the import doesn't read, unless it holds nothing: an empty folder, or an empty hidden file. */
async function leave(
	source: Source,
	path: string,
	entry: Dirent,
	reason: string,
	unread: BacklogSkippedEntry[],
): Promise<void> {
	const { root } = source;
	if (entry.isDirectory()) {
		// Git's own data, never records, and large: named, not counted.
		if (entry.name === ".git") {
			unread.push({ path: `${path}/`, reason: "it is Git's own folder", files: null, markdown: 0 });
			return;
		}
		const held = await tally(source, path);
		if (held.files !== 0) unread.push({ path: `${path}/`, reason, ...held });
		return;
	}
	if (entry.isSymbolicLink()) {
		unread.push({ path, reason: LINK, ...(await linked(source, path)) });
		return;
	}
	if (entry.name.startsWith(".") && (await isEmpty(join(root, path)))) return;
	unread.push({ path, reason, files: 1, markdown: isMarkdown(entry.name) ? 1 : 0 });
}

interface Held {
	readonly files: number | null;
	readonly markdown: number | null;
}

/** How many files a folder holds at any depth, and how many are Markdown; null when part of it can't be told. */
async function tally(source: Source, folder: string): Promise<Held> {
	let files: number | null = 0;
	let markdown: number | null = 0;
	const pending = [folder];
	for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
		let entries: Dirent[];
		try {
			entries = await readdir(join(source.root, at), { withFileTypes: true });
		} catch {
			return { files: null, markdown: null };
		}
		for (const entry of entries) {
			const path = `${at}/${entry.name}`;
			if (entry.isDirectory()) {
				if (entry.name !== ".git") pending.push(path);
				continue;
			}
			const held: Held = entry.isSymbolicLink()
				? await linked(source, path)
				: { files: 1, markdown: isMarkdown(entry.name) ? 1 : 0 };
			files = files === null || held.files === null ? null : files + held.files;
			markdown = markdown === null || held.markdown === null ? null : markdown + held.markdown;
		}
	}
	return { files, markdown };
}

/**
 * What a symbolic link stands for, judged by its name and its target's kind, never by reading it. Where one leads out
 * of the source isn't looked at, so only a Markdown name tells what it is.
 */
async function linked(source: Source, path: string): Promise<Held> {
	if (linkOutOf(source, path) !== null) {
		return isMarkdown(path) ? { files: 1, markdown: 1 } : { files: null, markdown: null };
	}
	try {
		if ((await stat(join(source.root, path))).isDirectory()) return { files: null, markdown: null };
	} catch {
		// A link to nothing: its name is all there is.
	}
	return { files: 1, markdown: isMarkdown(path) ? 1 : 0 };
}

async function isEmpty(path: string): Promise<boolean> {
	try {
		const info = await lstat(path);
		return info.isFile() && info.size === 0;
	} catch {
		return false;
	}
}

function isMarkdown(name: string): boolean {
	return /\.(?:md|markdown)$/i.test(name);
}

type FileRead =
	| { readonly kind: "read"; readonly file: BacklogFile }
	| { readonly kind: "missing" }
	| { readonly kind: "skipped"; readonly reason: string };

/** One regular file, read-only, never through a symbolic link, at most `max` bytes. */
async function readFile(root: string, path: string, max: number): Promise<FileRead> {
	const absolute = join(root, path);
	try {
		const info = await lstat(absolute);
		if (info.isSymbolicLink()) {
			return { kind: "skipped", reason: LINK };
		}
	} catch (error) {
		if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
		return { kind: "skipped", reason: reasonOf(error) };
	}
	let handle: Awaited<ReturnType<typeof open>>;
	try {
		handle = await open(absolute, READ_FLAGS);
	} catch (error) {
		if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
		return { kind: "skipped", reason: reasonOf(error) };
	}
	try {
		const info = await handle.stat();
		if (!info.isFile()) return { kind: "skipped", reason: "it is not a regular file" };
		if (info.size > max) return { kind: "skipped", reason: overLimitReason("document_bytes", max) };
		const bytes = new Uint8Array(await handle.readFile());
		return { kind: "read", file: { path, bytes, modifiedAt: info.mtime.toISOString() } };
	} catch (error) {
		return { kind: "skipped", reason: reasonOf(error) };
	} finally {
		await handle.close();
	}
}

function reasonOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function compare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}
