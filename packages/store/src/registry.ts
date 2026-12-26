import { readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import {
	ACTIVITY_KINDS,
	type ActivityKind,
	DEFAULT_LIMITS,
	DEFAULT_RETENTION,
	LIMIT_NAMES,
	LIMIT_SPECS,
	type LimitName,
	type Limits,
	RETENTION_SPECS,
	type Retention,
	type RetentionSet,
	type ServiceSetInput,
	type ServiceSettings,
	type TranscriptsSetting,
} from "@shipfr/contracts";
import {
	type LimitsSource,
	PortFailure,
	type Registry,
	type RegistryBinding,
	type RegistryCheckout,
	type RegistryDecision,
	type RegistryEntry,
	type RegistrySnapshot,
	type RetentionSource,
	type SettingsStore,
} from "@shipfr/core";
import { replaceFile } from "./atomic.ts";
import { type FileOps, nodeFileOps } from "./file-ops.ts";
import { errorCode, ioFailure } from "./io-failure.ts";
import { jsonFault } from "./json-fault.ts";
import { type LockOptions, withLock } from "./lock.ts";
import { makeDataFolder as makePrivateFolder } from "./windows-acl.ts";

/** The registry format version this ShipFR reads and writes. */
const REGISTRY_VERSION = 1;
const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The registry file as read: the entries, plus the parsed JSON so keys this version doesn't know survive a write. */
interface RegistryFile {
	readonly exists: boolean;
	/** The home `shipfr home set` recorded (ADR 0016). */
	readonly home?: string;
	/** The service's settings (ADR 0022), when `service` is there. */
	readonly service?: ServiceSettings;
	/** The limits `config.json` sets (ADR 0033); the others are at their defaults. */
	readonly limits: Partial<Limits>;
	/** The retention settings `config.json` sets (ADR 0033); the others are at their defaults. */
	readonly retention: RetentionSet;
	/** The file as read, less what `withoutMisread` leaves out: what a write starts from. */
	readonly raw: Readonly<Record<string, unknown>>;
	readonly rawProjects: readonly unknown[];
	/** How many projects' entries `withoutMisread` left something out of. */
	readonly dropped: number;
	readonly entries: readonly RegistryEntry[];
}

/**
 * The project registry, `config.json` in the data folder. Reads never create the folder or the file; the first
 * write does. An unreadable or newer registry is reported and never overwritten.
 */
export interface RegistryOptions {
	readonly lock?: LockOptions;
	/** The calls a registry write makes; tests pass failing ones. */
	readonly fileOps?: FileOps;
}

export function createFileRegistry(dataFolder: string, options: RegistryOptions = {}): Registry {
	const { registryPath, lockPath, load, makeDataFolder, write, lockOptions } = registryFile(
		dataFolder,
		options,
	);

	return {
		location: { dataFolder, registryPath },
		async read(): Promise<RegistrySnapshot> {
			const { exists, entries, home } = await load();
			return home === undefined ? { exists, entries } : { exists, entries, home };
		},
		async setHome(path) {
			await makeDataFolder();
			return withLock(
				lockPath,
				async () => {
					const current = await load();
					await write({ ...current.raw, schema_version: REGISTRY_VERSION, home: path });
					return { previous: current.home };
				},
				lockOptions,
			);
		},
		async update(decide): Promise<RegistryDecision> {
			await makeDataFolder();
			return withLock(
				lockPath,
				async () => {
					const current = await load();
					const decision = decide({ exists: current.exists, entries: current.entries });
					if (decision.kind === "keep" || decision.kind === "refuse") return decision;
					const projects =
						decision.kind === "add"
							? [...current.rawProjects, decision.entry]
							: decision.kind === "move"
								? moveEntry(current, decision.entry)
								: decision.kind === "bind"
									? bindEntry(current, decision.entry)
									: decision.kind === "archive"
										? archiveEntry(current, decision.entry)
										: decision.kind === "checkouts"
											? checkoutsEntry(current, decision.entry, decision.move === true)
											: unregisterEntry(current, decision.entry);
					await write({ ...current.raw, schema_version: REGISTRY_VERSION, projects });
					return decision;
				},
				lockOptions,
			);
		},
	};
}

/** Reading and writing `config.json`, shared by the registry and the service's settings. */
function registryFile(dataFolder: string, { lock = {}, fileOps = nodeFileOps }: RegistryOptions) {
	const registryPath = join(dataFolder, "config.json");
	const lockPath = join(dataFolder, "config.lock");

	async function load(): Promise<RegistryFile> {
		let text: string;
		try {
			text = await readFile(registryPath, "utf8");
		} catch (error) {
			if (errorCode(error) === "ENOENT")
				return {
					exists: false,
					limits: {},
					retention: {},
					raw: {},
					rawProjects: [],
					dropped: 0,
					entries: [],
				};
			throw ioFailure("read the registry", registryPath, error);
		}
		return parseRegistry(registryPath, text);
	}

	async function makeDataFolder(): Promise<void> {
		try {
			await makePrivateFolder(dataFolder);
		} catch (error) {
			throw ioFailure("create the data folder", dataFolder, error);
		}
	}

	async function write(next: Readonly<Record<string, unknown>>): Promise<void> {
		const text = `${JSON.stringify(next, null, 2)}\n`;
		checkReadable(registryPath, text);
		try {
			await replaceFile(registryPath, new TextEncoder().encode(text), { ops: fileOps });
		} catch (error) {
			throw ioFailure("write the registry", registryPath, error);
		}
	}

	return { registryPath, lockPath, load, makeDataFolder, write, lockOptions: lock };
}

/** The settings when `config.json` has no `service`: a port the OS picks, 127.0.0.1 only. */
const DEFAULT_SERVICE: ServiceSettings = { port: null, network: false };

/** The service's settings in `config.json` (ADR 0022). */
export interface ServiceSettingsFile {
	/** The settings now; the defaults when there is no file or no `service`. Never creates anything. */
	read(): Promise<ServiceSettings>;
	/**
	 * Changes the settings `change` names, under the registry lock, keeping every other key (in `service` too). A
	 * setting back at its default is removed, so `service` goes away once both are.
	 */
	set(
		change: ServiceSetInput,
	): Promise<{ readonly previous: ServiceSettings; readonly settings: ServiceSettings }>;
}

export function createServiceSettings(
	dataFolder: string,
	options: RegistryOptions = {},
): ServiceSettingsFile {
	const { lockPath, load, makeDataFolder, write, lockOptions } = registryFile(dataFolder, options);
	return {
		async read() {
			return (await load()).service ?? DEFAULT_SERVICE;
		},
		async set(change) {
			await makeDataFolder();
			return withLock(
				lockPath,
				async () => {
					const current = await load();
					const previous = current.service ?? DEFAULT_SERVICE;
					const settings: ServiceSettings = {
						port: change.port === undefined ? previous.port : change.port,
						network: change.network ?? previous.network,
					};
					const { service: rawService, ...rest } = current.raw;
					const {
						port: _port,
						network: _network,
						...kept
					} = (rawService ?? {}) as Record<string, unknown>;
					const service = {
						...kept,
						...(settings.port === null ? {} : { port: settings.port }),
						...(settings.network ? { network: true } : {}),
					};
					await write({
						...rest,
						schema_version: REGISTRY_VERSION,
						...(Object.keys(service).length === 0 ? {} : { service }),
					});
					return { previous, settings };
				},
				lockOptions,
			);
		},
	};
}

/**
 * The settings in `config.json` (ADR 0033): `limits` and `retention`. Reads never create anything; a write takes the
 * registry lock and keeps every other key, those inside `limits` and `retention` this version doesn't know included.
 */
export function createSettingsFile(
	dataFolder: string,
	options: RegistryOptions = {},
): SettingsStore {
	const { registryPath, lockPath, load, makeDataFolder, write, lockOptions } = registryFile(
		dataFolder,
		options,
	);
	/**
	 * One key of the object `group` set or removed under the lock: removed when `value` is null or the default, and the
	 * object with it once empty, so a default registry is as before.
	 */
	const setIn = async <K extends "limits" | "retention">(
		group: K,
		name: string,
		value: unknown,
		isDefault: boolean,
		/** What goes in the file from the value written there now; the value itself when not given. */
		inFile: (old: unknown) => unknown = () => value,
	): Promise<{ readonly previous: RegistryFile[K]; readonly next: RegistryFile[K] }> => {
		await makeDataFolder();
		return withLock(
			lockPath,
			async () => {
				const current = await load();
				const { [group]: rawGroup, ...rest } = current.raw;
				const { [name]: old, ...kept } = (rawGroup ?? {}) as Record<string, unknown>;
				const removing = value === null || isDefault;
				const written = removing ? kept : { ...kept, [name]: inFile(old) };
				const { [name]: _previous, ...others } = current[group] as Record<string, unknown>;
				const next = (removing ? others : { ...others, [name]: value }) as RegistryFile[K];
				await write({
					...rest,
					schema_version: REGISTRY_VERSION,
					...(Object.keys(written).length === 0 ? {} : { [group]: written }),
				});
				return { previous: current[group], next };
			},
			lockOptions,
		);
	};
	return {
		path: registryPath,
		async read() {
			const { limits, retention } = await load();
			return { limits, retention };
		},
		setLimit(name, value) {
			return setIn("limits", name, value, value === LIMIT_SPECS[name].default);
		},
		setRetention(name, value) {
			const fallback = DEFAULT_RETENTION[name];
			// Every kind listed, in any order, is the default: every kind recorded.
			const isDefault =
				value === fallback ||
				(name === "activity_kinds" &&
					Array.isArray(value) &&
					ACTIVITY_KINDS.every((kind) => value.includes(kind)));
			// Kinds a newer ShipFR wrote, which this one doesn't know, stay in the file with the ones chosen here.
			const later = (old: unknown): unknown =>
				Array.isArray(value) && Array.isArray(old)
					? [
							...value,
							...old.filter(
								(kind) =>
									typeof kind === "string" &&
									!(ACTIVITY_KINDS as readonly string[]).includes(kind) &&
									!value.includes(kind),
							),
						]
					: value;
			return setIn("retention", name, value, isDefault, later);
		},
	};
}

/**
 * `config.json`'s settings, read synchronously and parsed again only when the file changed (inode, size, time). One
 * reader per data folder, shared by `createFileLimits` and `createFileRetention`, so a change is parsed once.
 */
const settingsCaches = new Map<
	string,
	() => { readonly limits: Limits; readonly retention: Retention }
>();

function sharedSettings(dataFolder: string): () => {
	readonly limits: Limits;
	readonly retention: Retention;
} {
	const key = resolve(dataFolder);
	let read = settingsCaches.get(key);
	if (read === undefined) {
		read = createSettingsCache(key);
		settingsCaches.set(key, read);
	}
	return read;
}

function createSettingsCache(dataFolder: string): () => {
	readonly limits: Limits;
	readonly retention: Retention;
} {
	const path = join(dataFolder, "config.json");
	const defaults = { limits: DEFAULT_LIMITS, retention: DEFAULT_RETENTION };
	let cached: {
		readonly stamp: string;
		readonly settings: { readonly limits: Limits; readonly retention: Retention };
	} | null = null;
	return () => {
		let stamp: string;
		try {
			const info = statSync(path);
			stamp = `${info.ino}:${info.size}:${info.mtimeMs}`;
		} catch (error) {
			if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return defaults;
			throw ioFailure("read the registry", path, error);
		}
		if (cached?.stamp === stamp) return cached.settings;
		let text: string;
		try {
			text = readFileSync(path, "utf8");
		} catch (error) {
			if (errorCode(error) === "ENOENT") return defaults;
			throw ioFailure("read the registry", path, error);
		}
		const file = parseRegistry(path, text);
		const settings = {
			limits: { ...DEFAULT_LIMITS, ...file.limits },
			retention: { ...DEFAULT_RETENTION, ...file.retention },
		};
		cached = { stamp, settings };
		return settings;
	};
}

/**
 * The limits in effect, read from `config.json` for each rule that needs one, synchronously, as the content store's
 * reads are. The file is parsed again only when it changed (another inode, size or time), so a setting written by
 * another process applies to the next call. A missing file is the defaults; a bad one is `store.registry_invalid`.
 */
export function createFileLimits(dataFolder: string): LimitsSource {
	const read = sharedSettings(dataFolder);
	return { current: () => read().limits };
}

/**
 * The retention settings in effect (ADR 0033), read as `createFileLimits` reads the limits: what activity records and
 * keeps, prune's default ages and whether a transcript reference may be written.
 */
export function createFileRetention(dataFolder: string): RetentionSource {
	const read = sharedSettings(dataFolder);
	return { current: () => read().retention };
}

/**
 * The raw entries with the one whose UID is `entry.uid` pointed at `entry.path`. Everything else in that entry, its
 * position and the other entries stay exactly as read, so keys this version doesn't know survive.
 */
function moveEntry(current: RegistryFile, entry: RegistryEntry): unknown[] {
	const index = current.entries.findIndex((e) => e.uid === entry.uid);
	if (index === -1) throw new Error(`no registry entry for uid ${entry.uid} to move`);
	return current.rawProjects.map((raw, i) => {
		if (i !== index) return raw;
		// The Git record follows the entry: set, or removed when the checkout is no longer in a repository (ADR 0008).
		const { git: _git, ...rest } = raw as Record<string, unknown>;
		return entry.git === undefined
			? { ...rest, path: entry.path }
			: {
					...rest,
					path: entry.path,
					git: { common_dir: entry.git.common_dir, branch: entry.git.branch },
				};
	});
}

/**
 * The raw entries with the bindings of the one whose UID is `entry.uid` set to `entry.bindings` (removed when there
 * are none). A binding that is unchanged keeps its raw object, so keys this version doesn't know survive; everything
 * else in the entry and the other entries stay exactly as read (ADR 0016).
 */
function bindEntry(current: RegistryFile, entry: RegistryEntry): unknown[] {
	const index = current.entries.findIndex((e) => e.uid === entry.uid);
	if (index === -1) throw new Error(`no registry entry for uid ${entry.uid} to bind`);
	return current.rawProjects.map((raw, i) => {
		if (i !== index) return raw;
		const { bindings: old, ...rest } = raw as Record<string, unknown>;
		const before = Array.isArray(old) ? (old as Record<string, unknown>[]) : [];
		const bindings = (entry.bindings ?? []).map(
			(binding) =>
				before.find(
					(kept) =>
						kept.key === binding.key &&
						kept.common_dir === binding.common_dir &&
						kept.path === binding.path,
				) ?? { key: binding.key, common_dir: binding.common_dir, path: binding.path },
		);
		return bindings.length === 0 ? rest : { ...rest, bindings };
	});
}

/**
 * The raw entries with `archived_at` of the one whose UID is `entry.uid` set to `entry.archived_at`, or removed when
 * that is absent (ADR 0013). Everything else in that entry, its position and the other entries stay exactly as read.
 */
function archiveEntry(current: RegistryFile, entry: RegistryEntry): unknown[] {
	const index = indexOf(current, entry, "archive");
	return current.rawProjects.map((raw, i) => {
		if (i !== index) return raw;
		const { archived_at: _old, ...rest } = raw as Record<string, unknown>;
		return entry.archived_at === undefined ? rest : { ...rest, archived_at: entry.archived_at };
	});
}

/**
 * The raw entries with `checkouts` of the one whose UID is `entry.uid` set to `entry.checkouts`, sorted by path
 * (removed when there are none), and with `move` its path and Git record as `moveEntry` sets them (ADR 0034). A checkout
 * that is unchanged keeps its raw object, so keys this version doesn't know survive; everything else stays as read.
 */
function checkoutsEntry(current: RegistryFile, entry: RegistryEntry, move: boolean): unknown[] {
	const index = indexOf(current, entry, "change the checkouts of");
	const base = move ? moveEntry(current, entry) : [...current.rawProjects];
	return base.map((raw, i) => {
		if (i !== index) return raw;
		const { checkouts: old, ...rest } = raw as Record<string, unknown>;
		const before = Array.isArray(old) ? (old as Record<string, unknown>[]) : [];
		const checkouts = [...(entry.checkouts ?? [])]
			.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
			.map(
				(checkout) =>
					before.find(
						(kept) => kept.path === checkout.path && kept.added_at === checkout.added_at,
					) ?? { path: checkout.path, added_at: checkout.added_at },
			);
		return checkouts.length === 0 ? rest : { ...rest, checkouts };
	});
}

/** The raw entries without the one whose UID is `entry.uid` (ADR 0013); the others stay exactly as read. */
function unregisterEntry(current: RegistryFile, entry: RegistryEntry): unknown[] {
	const index = indexOf(current, entry, "unregister");
	return current.rawProjects.filter((_raw, i) => i !== index);
}

function indexOf(current: RegistryFile, entry: RegistryEntry, what: string): number {
	const index = current.entries.findIndex((e) => e.uid === entry.uid);
	if (index === -1) throw new Error(`no registry entry for uid ${entry.uid} to ${what}`);
	return index;
}

/**
 * Refuses to write a registry ShipFR couldn't read back, or would read with a value left out: one such file stops every
 * command of every project (SHIP-492).
 */
function checkReadable(path: string, text: string): void {
	let why: string | null = null;
	try {
		if (parseRegistry(path, text).dropped > 0) why = "a Git folder or branch in it isn't one";
	} catch (error) {
		if (!(error instanceof PortFailure)) throw error;
		why = error.error.message;
	}
	if (why === null) return;
	throw new PortFailure({
		code: "internal",
		message: `ShipFR was about to write a registry it can't read back, so nothing was written: ${why}`,
		details: { path },
	});
}

/** True for a Git record as `project add` writes it that names no folder or no ref: a Git answer misread (SHIP-492). */
function isMisread(git: unknown): boolean {
	if (typeof git !== "object" || git === null) return false;
	const { common_dir: folder, branch } = git as Record<string, unknown>;
	return (
		typeof folder === "string" &&
		typeof branch === "string" &&
		!(isAbsolute(folder) && branch.startsWith("refs/"))
	);
}

/** True for a binding, right in all else, whose Git folder is no absolute path: a Git answer misread (SHIP-492). */
function isMisreadBinding(value: unknown): boolean {
	if (typeof value !== "object" || value === null) return false;
	const { key, common_dir: folder, path } = value as Record<string, unknown>;
	return (
		typeof key === "string" &&
		typeof path === "string" &&
		isAbsolute(path) &&
		typeof folder === "string" &&
		!isAbsolute(folder)
	);
}

/**
 * A project's raw entry without what an earlier ShipFR misread from Git: such a Git record or binding is no choice of
 * the person's, so it reads as none and the next write leaves it out. The project's next write records Git again.
 */
function withoutMisread(raw: unknown): unknown {
	if (typeof raw !== "object" || raw === null) return raw;
	let entry = raw as Record<string, unknown>;
	if (isMisread(entry.git)) {
		const { git: _git, ...rest } = entry;
		entry = rest;
	}
	if (Array.isArray(entry.bindings) && entry.bindings.some(isMisreadBinding)) {
		const { bindings, ...rest } = entry;
		const kept = (bindings as unknown[]).filter((binding) => !isMisreadBinding(binding));
		entry = kept.length === 0 ? rest : { ...entry, bindings: kept };
	}
	return entry;
}

function parseRegistry(path: string, text: string): RegistryFile {
	const invalid = (why: string, cause?: unknown): PortFailure =>
		new PortFailure(
			{
				code: "store.registry_invalid",
				message: `The registry ${path} ${why}. ShipFR never overwrites it.`,
				hint: "Fix the file by hand or move it aside; moving it aside unregisters every project.",
				details: { path },
			},
			// The parser's error, so a log line names it by class and never quotes it (ADR 0033).
			cause === undefined ? undefined : { cause },
		);

	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		// The position only: the parser's message quotes the text around it (ADR 0033).
		throw invalid(`is not valid JSON${jsonFault(text, error)}`, error);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw invalid("is not a JSON object");
	}
	const raw = parsed as Record<string, unknown>;
	const version = raw.schema_version;
	if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
		throw invalid("has no valid schema_version");
	}
	if (version > REGISTRY_VERSION) {
		throw invalid(
			`uses schema_version ${version}, newer than this ShipFR supports (${REGISTRY_VERSION})`,
		);
	}
	const home = raw.home;
	if (home !== undefined && (typeof home !== "string" || !isAbsolute(home))) {
		throw invalid("has a `home` value that is not an absolute path");
	}
	const service = parseService(raw.service);
	if (service === null) {
		throw invalid(
			"has a `service` value that is not an object with an optional `port` (a whole number from 1 to 65535) and an optional `network` (true or false)",
		);
	}
	const limits = parseLimits(raw.limits);
	if (typeof limits === "string") throw invalid(limits);
	const retention = parseRetention(raw.retention);
	if (typeof retention === "string") throw invalid(retention);
	const listed = raw.projects ?? [];
	if (!Array.isArray(listed)) throw invalid("has a `projects` value that is not a list");
	const projects: unknown[] = listed.map(withoutMisread);
	const dropped = projects.filter((project, index) => project !== listed[index]).length;
	const entries = projects.map((project: unknown, index): RegistryEntry => {
		const entry = project as Record<string, unknown> | null;
		const ok =
			typeof entry === "object" &&
			entry !== null &&
			typeof entry.uid === "string" &&
			UID.test(entry.uid) &&
			typeof entry.path === "string" &&
			isAbsolute(entry.path) &&
			typeof entry.added_at === "string";
		if (!ok)
			throw invalid(
				`has an invalid project entry at index ${index} (it needs uid, an absolute path and added_at)`,
			);
		const bindings = parseBindings(entry.bindings);
		if (bindings === null) {
			throw invalid(
				`has an invalid bindings value in the project entry at index ${index} (it needs a list of objects with key, an absolute common_dir and an absolute path)`,
			);
		}
		const archived = entry.archived_at;
		if (archived !== undefined && typeof archived !== "string") {
			throw invalid(
				`has an invalid archived_at value in the project entry at index ${index} (it needs a timestamp)`,
			);
		}
		const checkouts = parseCheckouts(entry.checkouts);
		if (checkouts === null) {
			throw invalid(
				`has an invalid checkouts value in the project entry at index ${index} (it needs a list of objects with an absolute path and added_at)`,
			);
		}
		const base = {
			uid: entry.uid as string,
			path: entry.path as string,
			added_at: entry.added_at as string,
			...(bindings.length === 0 ? {} : { bindings }),
			...(archived === undefined ? {} : { archived_at: archived }),
			...(checkouts.length === 0 ? {} : { checkouts }),
		};
		if (entry.git === undefined) return base;
		const git = entry.git as Record<string, unknown> | null;
		const gitOk =
			typeof git === "object" &&
			git !== null &&
			typeof git.common_dir === "string" &&
			isAbsolute(git.common_dir) &&
			typeof git.branch === "string" &&
			git.branch.startsWith("refs/");
		if (!gitOk)
			throw invalid(
				`has an invalid git value in the project entry at index ${index} (it needs an absolute common_dir and a full branch ref)`,
			);
		return {
			...base,
			git: { common_dir: git.common_dir as string, branch: git.branch as string },
		};
	});
	return {
		exists: true,
		limits,
		retention,
		raw: dropped === 0 ? raw : { ...raw, projects },
		rawProjects: projects,
		dropped,
		entries,
		...(home === undefined ? {} : { home }),
		...(service === undefined ? {} : { service }),
	};
}

/**
 * `limits` (ADR 0033): each key this version knows, a whole number within its bounds; keys it doesn't know are kept
 * and not read. Answers why when the value is bad.
 */
function parseLimits(value: unknown): Partial<Limits> | string {
	if (value === undefined) return {};
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return "has a `limits` value that is not an object";
	}
	const raw = value as Record<string, unknown>;
	const limits: Partial<Record<LimitName, number>> = {};
	for (const name of LIMIT_NAMES) {
		const given = raw[name];
		if (given === undefined) continue;
		const { min, max } = LIMIT_SPECS[name];
		if (typeof given !== "number" || !Number.isInteger(given) || given < min || given > max) {
			return `has a \`limits.${name}\` value that is not a whole number from ${min} to ${max}`;
		}
		limits[name] = given;
	}
	return limits;
}

/** A kind's form, `issue.created`: a later ShipFR's kind is kept in the file and not recorded here. */
const KIND_NAME = /^[a-z_]+\.[a-z_]+$/;

/**
 * `retention` (ADR 0033): each key this version knows, within its values; keys it doesn't know are kept and not read.
 * `activity_kinds` is a list of kinds' names: a name of this version's form it doesn't know (a later version's kind) is
 * kept in the file and left out here. Answers why when a value is bad.
 */
function parseRetention(value: unknown): RetentionSet | string {
	if (value === undefined) return {};
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return "has a `retention` value that is not an object";
	}
	const raw = value as Record<string, unknown>;
	const retention: {
		-readonly [K in keyof Retention]?: Retention[K];
	} = {};
	for (const name of [
		"activity_days",
		"activity_entries",
		"evidence_days",
		"executions_days",
	] as const) {
		const given = raw[name];
		if (given === undefined) continue;
		const spec = RETENTION_SPECS[name];
		if (
			typeof given !== "number" ||
			!Number.isInteger(given) ||
			given < spec.min ||
			given > spec.max
		) {
			return `has a \`retention.${name}\` value that is not a whole number from ${spec.min} to ${spec.max}`;
		}
		retention[name] = given;
	}
	const kinds = raw.activity_kinds;
	if (kinds !== undefined) {
		if (
			!Array.isArray(kinds) ||
			kinds.length === 0 ||
			!kinds.every((kind) => typeof kind === "string" && KIND_NAME.test(kind))
		) {
			return "has a `retention.activity_kinds` value that is not a list of activity kinds";
		}
		const known = ACTIVITY_KINDS.filter((kind) => kinds.includes(kind)) as ActivityKind[];
		// Only kinds a newer ShipFR knows: this one records every kind rather than none.
		if (known.length > 0) retention.activity_kinds = known;
	}
	const transcripts = raw.transcripts;
	if (transcripts !== undefined) {
		if (transcripts !== "keep" && transcripts !== "refuse") {
			return 'has a `retention.transcripts` value that is not "keep" or "refuse"';
		}
		retention.transcripts = transcripts as TranscriptsSetting;
	}
	return retention;
}

/** `service` (ADR 0022): undefined when absent; null when it isn't an object with a valid `port` and `network`. */
function parseService(value: unknown): ServiceSettings | undefined | null {
	if (value === undefined) return undefined;
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	const { port, network } = value as Record<string, unknown>;
	if (
		port !== undefined &&
		(typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535)
	) {
		return null;
	}
	if (network !== undefined && typeof network !== "boolean") return null;
	return { port: port ?? null, network: network ?? false };
}

/** An entry's `bindings` (ADR 0016): none when absent; null when it is not a list of valid bindings. */
function parseBindings(value: unknown): RegistryBinding[] | null {
	if (value === undefined) return [];
	if (!Array.isArray(value)) return null;
	const bindings: RegistryBinding[] = [];
	for (const item of value) {
		const binding = item as Record<string, unknown> | null;
		if (
			typeof binding !== "object" ||
			binding === null ||
			Array.isArray(binding) ||
			typeof binding.key !== "string" ||
			typeof binding.common_dir !== "string" ||
			!isAbsolute(binding.common_dir) ||
			typeof binding.path !== "string" ||
			!isAbsolute(binding.path)
		) {
			return null;
		}
		bindings.push({ key: binding.key, common_dir: binding.common_dir, path: binding.path });
	}
	return bindings;
}

/** An entry's `checkouts` (ADR 0034): none when absent; null when it is not a list of valid checkouts. */
function parseCheckouts(value: unknown): RegistryCheckout[] | null {
	if (value === undefined) return [];
	if (!Array.isArray(value)) return null;
	const checkouts: RegistryCheckout[] = [];
	for (const item of value) {
		const checkout = item as Record<string, unknown> | null;
		if (
			typeof checkout !== "object" ||
			checkout === null ||
			Array.isArray(checkout) ||
			typeof checkout.path !== "string" ||
			!isAbsolute(checkout.path) ||
			typeof checkout.added_at !== "string"
		) {
			return null;
		}
		checkouts.push({ path: checkout.path, added_at: checkout.added_at });
	}
	return checkouts.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
