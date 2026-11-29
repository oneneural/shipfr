import { mkdir, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
	PortFailure,
	type Registry,
	type RegistryDecision,
	type RegistryEntry,
	type RegistrySnapshot,
} from "@shipfr/core";
import { replaceFile } from "./atomic.ts";
import { errorCode, ioFailure } from "./io-failure.ts";
import { type LockOptions, withLock } from "./lock.ts";

/** The registry format version this ShipFR reads and writes. */
const REGISTRY_VERSION = 1;
const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The registry file as read: the entries, plus the parsed JSON so keys this version doesn't know survive a write. */
interface RegistryFile {
	readonly exists: boolean;
	readonly raw: Readonly<Record<string, unknown>>;
	readonly rawProjects: readonly unknown[];
	readonly entries: readonly RegistryEntry[];
}

/**
 * The project registry, `config.json` in the data folder. Reads never create the folder or the file; the first
 * write does. An unreadable or newer registry is reported and never overwritten.
 */
export function createFileRegistry(dataFolder: string, lockOptions: LockOptions = {}): Registry {
	const registryPath = join(dataFolder, "config.json");
	const lockPath = join(dataFolder, "config.lock");

	async function load(): Promise<RegistryFile> {
		let text: string;
		try {
			text = await readFile(registryPath, "utf8");
		} catch (error) {
			if (errorCode(error) === "ENOENT")
				return { exists: false, raw: {}, rawProjects: [], entries: [] };
			throw ioFailure("read the registry", registryPath, error);
		}
		return parseRegistry(registryPath, text);
	}

	return {
		location: { dataFolder, registryPath },
		async read(): Promise<RegistrySnapshot> {
			const { exists, entries } = await load();
			return { exists, entries };
		},
		async update(decide): Promise<RegistryDecision> {
			try {
				await mkdir(dataFolder, { recursive: true, mode: 0o700 });
			} catch (error) {
				throw ioFailure("create the data folder", dataFolder, error);
			}
			return withLock(
				lockPath,
				async () => {
					const current = await load();
					const decision = decide({ exists: current.exists, entries: current.entries });
					if (decision.kind !== "add") return decision;
					const next = {
						...current.raw,
						schema_version: REGISTRY_VERSION,
						projects: [...current.rawProjects, decision.entry],
					};
					try {
						await replaceFile(
							registryPath,
							new TextEncoder().encode(`${JSON.stringify(next, null, 2)}\n`),
						);
					} catch (error) {
						throw ioFailure("write the registry", registryPath, error);
					}
					return decision;
				},
				lockOptions,
			);
		},
	};
}

function parseRegistry(path: string, text: string): RegistryFile {
	const invalid = (why: string): PortFailure =>
		new PortFailure({
			code: "store.registry_invalid",
			message: `The registry ${path} ${why}. ShipFR never overwrites it.`,
			hint: "Fix the file by hand or move it aside; moving it aside unregisters every project.",
			details: { path },
		});

	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		throw invalid(`is not valid JSON (${error instanceof Error ? error.message : String(error)})`);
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
	const projects = raw.projects ?? [];
	if (!Array.isArray(projects)) throw invalid("has a `projects` value that is not a list");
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
		return {
			uid: entry.uid as string,
			path: entry.path as string,
			added_at: entry.added_at as string,
		};
	});
	return { exists: true, raw, rawProjects: projects, entries };
}
