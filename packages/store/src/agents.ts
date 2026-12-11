import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentProfile } from "@shipfr/contracts";
import {
	AGENT_NAME,
	type AgentStore,
	type AgentsDecision,
	type AgentsSnapshot,
	PortFailure,
} from "@shipfr/core";
import { replaceFile } from "./atomic.ts";
import { type FileOps, nodeFileOps } from "./file-ops.ts";
import { errorCode, ioFailure } from "./io-failure.ts";
import { jsonFault } from "./json-fault.ts";
import { type LockOptions, withLock } from "./lock.ts";
import { makeDataFolder } from "./windows-acl.ts";

/** The `agents.json` format version this ShipFR reads and writes. */
const AGENTS_VERSION = 1;

export interface AgentsFileOptions {
	readonly lock?: LockOptions;
	/** The calls a write makes; tests pass failing ones. */
	readonly fileOps?: FileOps;
}

/** The file as read: the profiles, plus the parsed JSON so keys this version doesn't know survive a write. */
interface AgentsFile {
	readonly exists: boolean;
	readonly raw: Readonly<Record<string, unknown>>;
	readonly rawAgents: readonly unknown[];
	readonly agents: readonly AgentProfile[];
}

/**
 * The user's agent profiles, `agents.json` in the data folder (ADR 0014), written like the registry: its own lock
 * (`agents.lock`), a temporary file, fsync and rename. Reads never create the folder or the file. A file that isn't
 * valid JSON, is newer or holds a malformed profile is `store.agents_invalid` and is never overwritten.
 */
export function createFileAgents(
	dataFolder: string,
	{ lock: lockOptions = {}, fileOps = nodeFileOps }: AgentsFileOptions = {},
): AgentStore {
	const path = join(dataFolder, "agents.json");
	const lockPath = join(dataFolder, "agents.lock");

	async function load(): Promise<AgentsFile> {
		let text: string;
		try {
			text = await readFile(path, "utf8");
		} catch (error) {
			if (errorCode(error) === "ENOENT")
				return { exists: false, raw: {}, rawAgents: [], agents: [] };
			throw ioFailure("read the agent profiles", path, error);
		}
		return parseAgents(path, text);
	}

	return {
		path,
		async read(): Promise<AgentsSnapshot> {
			const { exists, agents } = await load();
			return { exists, agents };
		},
		async update(decide): Promise<AgentsDecision> {
			try {
				await makeDataFolder(dataFolder);
			} catch (error) {
				throw ioFailure("create the data folder", dataFolder, error);
			}
			return withLock(
				lockPath,
				async () => {
					const current = await load();
					const decision = decide({ exists: current.exists, agents: current.agents });
					if (decision.kind === "refuse") return decision;
					const agents =
						decision.kind === "add"
							? [...current.rawAgents, profileOf(decision.agent)]
							: current.rawAgents.filter((_, i) => current.agents[i]?.name !== decision.agent.name);
					const next = { ...current.raw, schema_version: AGENTS_VERSION, agents };
					try {
						await replaceFile(
							path,
							new TextEncoder().encode(`${JSON.stringify(next, null, 2)}\n`),
							{
								ops: fileOps,
							},
						);
					} catch (error) {
						throw ioFailure("write the agent profiles", path, error);
					}
					return decision;
				},
				lockOptions,
			);
		},
	};
}

/** A profile as the file holds it: the values given, without the nulls of the ones left out. */
function profileOf(agent: AgentProfile): Record<string, string> {
	return {
		name: agent.name,
		...(agent.client === null ? {} : { client: agent.client }),
		...(agent.notes === null ? {} : { notes: agent.notes }),
		added_at: agent.added_at,
	};
}

function parseAgents(path: string, text: string): AgentsFile {
	const invalid = (why: string, cause?: unknown): PortFailure =>
		new PortFailure(
			{
				code: "store.agents_invalid",
				message: `The agent profiles ${path} ${why}. ShipFR never overwrites it.`,
				hint: "Fix the file by hand or move it aside; moving it aside removes every profile.",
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
		throw invalid(`are not valid JSON${jsonFault(text, error)}`, error);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw invalid("are not a JSON object");
	}
	const raw = parsed as Record<string, unknown>;
	const version = raw.schema_version;
	if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
		throw invalid("have no valid schema_version");
	}
	if (version > AGENTS_VERSION) {
		throw invalid(
			`use schema_version ${version}, newer than this ShipFR supports (${AGENTS_VERSION})`,
		);
	}
	const list = raw.agents ?? [];
	if (!Array.isArray(list)) throw invalid("have an `agents` value that is not a list");
	const seen = new Set<string>();
	const agents = list.map((item: unknown, index): AgentProfile => {
		const entry = item as Record<string, unknown> | null;
		const ok =
			typeof entry === "object" &&
			entry !== null &&
			typeof entry.name === "string" &&
			AGENT_NAME.test(entry.name) &&
			!seen.has(entry.name) &&
			(entry.client === undefined || typeof entry.client === "string") &&
			(entry.notes === undefined || typeof entry.notes === "string") &&
			typeof entry.added_at === "string";
		if (!ok) {
			throw invalid(
				`have an invalid profile at index ${index} (it needs a valid, unique name and added_at; client and notes are text)`,
			);
		}
		seen.add(entry.name as string);
		return {
			name: entry.name as string,
			client: (entry.client as string | undefined) ?? null,
			notes: (entry.notes as string | undefined) ?? null,
			added_at: entry.added_at as string,
		};
	});
	return { exists: true, raw, rawAgents: list, agents };
}
