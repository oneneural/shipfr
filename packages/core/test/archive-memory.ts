import type {
	ArchiveEntry,
	ArchiveSink,
	ShipfrEntry,
	ShipfrFileRead,
	ShipfrFilesReader,
} from "../src/index.ts";

// `.shipfr/` and zip archives in memory, for `export archive` (ADR 0025) and backups (ADR 0032).

const encoder = new TextEncoder();

type Held = Uint8Array | "symlink" | "other" | "unreadable";

/** `.shipfr/` in memory: each path's bytes, or what else it is. `beforeRead` runs before each read. */
export class MemoryShipfrFiles implements ShipfrFilesReader {
	readonly files = new Map<string, Held>();
	reads = 0;
	lists = 0;
	beforeRead: ((path: string, read: number) => void) | undefined;
	beforeList: ((list: number) => void) | undefined;

	set(path: string, held: string | Held): this {
		this.files.set(
			path,
			typeof held === "string" && !KINDS.has(held) ? encoder.encode(held) : (held as Held),
		);
		return this;
	}

	async listShipfrFiles(): Promise<{ kind: "listed"; entries: ShipfrEntry[] }> {
		this.lists += 1;
		this.beforeList?.(this.lists);
		const entries = [...this.files]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(
				([path, held]): ShipfrEntry => ({
					path,
					kind: held instanceof Uint8Array ? "file" : held,
					size: held instanceof Uint8Array ? held.length : 0,
					modifiedAt: "2026-12-01T10:00:00.000Z",
				}),
			);
		return { kind: "listed", entries };
	}

	async readShipfrFile(_root: string, path: string, limit: number): Promise<ShipfrFileRead> {
		this.reads += 1;
		this.beforeRead?.(path, this.reads);
		const held = this.files.get(path);
		if (held === undefined) return { kind: "refused", reason: "missing" };
		if (!(held instanceof Uint8Array)) return { kind: "refused", reason: "symlink" };
		if (held.length > limit) return { kind: "refused", reason: "too_large" };
		return { kind: "read", bytes: held, modifiedAt: "2026-12-01T10:00:00.000Z" };
	}
}

const KINDS = new Set(["symlink", "other", "unreadable"]);

/** An archive in memory: what was added, and whether it was committed or aborted. */
export class MemoryArchives {
	readonly opened: string[] = [];
	entries: ArchiveEntry[] = [];
	committed = false;
	/** Whether the last file opened was asked for at mode 0600. */
	private = false;
	aborted = false;
	existing = new Set<string>();
	real: ((target: string) => string) | undefined;
	failAdd: ((entry: ArchiveEntry) => void) | undefined;

	writer() {
		return {
			open: async (target: string, options?: { readonly private?: boolean }) => {
				this.opened.push(target);
				this.private = options?.private === true;
				if (this.existing.has(target)) return { kind: "exists" as const };
				this.entries = [];
				const sink: ArchiveSink = {
					add: async (entry) => {
						this.failAdd?.(entry);
						this.entries.push(entry);
					},
					commit: async () => {
						if (this.existing.has(target)) return { kind: "exists" as const };
						this.committed = true;
						return { kind: "written" as const, bytes: 1234 };
					},
					abort: async () => {
						this.aborted = true;
					},
				};
				return { kind: "opened" as const, sink, real: this.real?.(target) ?? target };
			},
		};
	}
}
