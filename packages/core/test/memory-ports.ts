import { posix } from "node:path";
import { formatNewFile, parseSource } from "@shipfr/markdown";
import type {
	ContentStore,
	DescriptorField,
	DescriptorRead,
	Ports,
	Registry,
	RegistryDecision,
	RegistryEntry,
	RegistrySnapshot,
} from "../src/index.ts";

const encoder = new TextEncoder();

/** Folders and descriptors in memory, keyed by absolute POSIX path. */
export class MemoryContent implements ContentStore {
	readonly folders = new Set<string>(["/"]);
	readonly descriptors = new Map<string, Uint8Array>();
	writes = 0;

	folder(path: string): this {
		for (let dir = path; dir !== "/"; dir = posix.dirname(dir)) this.folders.add(dir);
		return this;
	}

	descriptor(root: string, text: string): this {
		this.folder(root);
		this.descriptors.set(root, encoder.encode(text));
		return this;
	}

	async resolveDirectory(base: string, path: string): Promise<string | null> {
		const resolved = posix.resolve(base, path);
		return this.folders.has(resolved) ? resolved : null;
	}

	async findProjectRoot(start: string): Promise<string | null> {
		for (let dir = start; ; dir = posix.dirname(dir)) {
			if (this.descriptors.has(dir)) return dir;
			if (dir === "/") return null;
		}
	}

	async readDescriptor(root: string): Promise<DescriptorRead> {
		const bytes = this.descriptors.get(root);
		return bytes === undefined ? { kind: "missing" } : { kind: "read", source: parseSource(bytes) };
	}

	async createDescriptor(
		root: string,
		fields: readonly DescriptorField[],
	): Promise<"created" | "exists"> {
		if (this.descriptors.has(root)) return "exists";
		this.writes += 1;
		this.descriptors.set(root, formatNewFile(fields));
		return "created";
	}
}

export class MemoryRegistry implements Registry {
	readonly location = { dataFolder: "/data", registryPath: "/data/config.json" };
	entries: RegistryEntry[] = [];
	exists = false;
	writes = 0;

	with(...entries: RegistryEntry[]): this {
		this.entries.push(...entries);
		this.exists = true;
		return this;
	}

	async read(): Promise<RegistrySnapshot> {
		return { exists: this.exists, entries: [...this.entries] };
	}

	async update(decide: (current: RegistrySnapshot) => RegistryDecision): Promise<RegistryDecision> {
		const decision = decide(await this.read());
		if (decision.kind === "add") {
			this.entries.push(decision.entry);
			this.exists = true;
			this.writes += 1;
		}
		return decision;
	}
}

const NOW = new Date("2026-11-29T12:34:56.789Z");
export const NEW_UID = "019b3fa1-2ce8-7000-8000-0000000000aa";

export function memoryPorts(
	content = new MemoryContent(),
	registry = new MemoryRegistry(),
): Ports & {
	content: MemoryContent;
	registry: MemoryRegistry;
} {
	return {
		content,
		registry,
		clock: { now: () => NOW },
		ids: { uuid: () => NEW_UID },
	};
}

/** A v1 descriptor; `extra` lines are added before the closing delimiter. */
export function descriptorText(
	uid: string,
	key: string,
	name: string,
	extra: readonly string[] = [],
): string {
	return [
		"---",
		"schema_version: 1",
		`uid: "${uid}"`,
		`key: "${key}"`,
		`name: "${name}"`,
		...extra,
		"---",
		"",
		`${name} overview.`,
		"",
	].join("\n");
}

export const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
export const RESEARCH_UID = "019b3fa1-2ce8-7000-8000-000000000002";
