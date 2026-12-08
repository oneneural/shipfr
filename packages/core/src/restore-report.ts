import type {
	BackupLink,
	BackupRow,
	ExecutionState,
	ExportFileRole,
	ExportSkipped,
	RestoreAttachments,
	RestoreIdentity,
	RestoreIdentityDiffer,
	RestoreImport,
	RestoreLinks,
	RestoreNotCarriedWhy,
	RestoreSealLost,
} from "@shipfr/contracts";
import { isRecordTarget, parseSource, wikiIndex } from "@shipfr/markdown";
import { isLive } from "./claims.ts";
import { compare } from "./export-archive.ts";
import { isIssueId } from "./issue-ids.ts";
import type { LinkHolding } from "./link-audit.ts";
import type { ExecutionsRead } from "./ports.ts";

// ADR 0032's restore report (SHIP-345.5), the parts read from bytes: each record's identity, what a set of files holds
// for the link audit, the identity and attachment comparisons, and `ok`. The bytes are the ones step 1 read (the
// backup's, and so the target's after an apply wrote and hashed them) or, for `verify`, the restored folder's.

/** A Markdown file's identity: its UID and readable ID, and for an execution its issue and whether its file ended it. */
export interface FileIdentity {
	readonly path: string;
	readonly uid: string | null;
	readonly id: string | null;
	/** An execution's `issue_uid`; null for any other file. */
	readonly issueUid: string | null;
	/** An execution whose file records no end (`ended_at` and `outcome` both missing). */
	readonly open: boolean;
}

/**
 * The identity of a Markdown file in `.shipfr/` or a document, from its frontmatter; null when it has none, or neither a
 * UID nor an ID. Only the frontmatter is parsed, never a body.
 */
export function identityOf(path: string, bytes: Uint8Array): FileIdentity | null {
	if (!/\.(md|markdown)$/i.test(path)) return null;
	const parsed = parseSource(bytes);
	if (!parsed.ok) return null;
	const data = parsed.data as Readonly<Record<string, unknown>>;
	const text = (value: unknown): string | null =>
		typeof value === "string" && value !== "" ? value : null;
	const uid = text(data.uid);
	const id = text(data.id);
	const execution = path.startsWith(".shipfr/executions/");
	if (uid === null && id === null) return null;
	return {
		path,
		uid,
		id,
		issueUid: execution ? text(data.issue_uid) : null,
		open: execution && data.ended_at == null && data.outcome == null,
	};
}

/** A set of files as links resolve against it: every path, the UIDs by record folder, the documents' wiki lookups. */
export function holdingOf(
	files: readonly { readonly path: string; readonly role: ExportFileRole }[],
	identities: ReadonlyMap<string, FileIdentity>,
): LinkHolding {
	const uids = new Map<string, Set<string>>();
	for (const file of files) {
		const identity = identities.get(file.path);
		if (identity?.uid == null || !file.path.startsWith(".shipfr/")) continue;
		const folder = file.path.slice(0, file.path.lastIndexOf("/") + 1);
		const set = uids.get(folder) ?? new Set<string>();
		set.add(identity.uid);
		uids.set(folder, set);
	}
	const documents = files
		.filter((file) => file.role === "document")
		.map((file) => {
			const id = identities.get(file.path)?.id ?? null;
			return { path: file.path, id: id !== null && isRecordTarget(id) ? id : null };
		});
	return {
		files: new Set(files.map((file) => file.path)),
		uids,
		wiki: wikiIndex(documents),
	};
}

/**
 * Every record's UID and ID here compared with the backup's, and the project's own UID and key. A file missing here
 * is `files.missing`'s, not counted twice.
 */
export function compareIdentity(
	backup: { readonly uid: string; readonly key: string | null },
	here: { readonly uid: string; readonly key: string | null },
	carried: ReadonlyMap<string, FileIdentity>,
	read: ReadonlyMap<string, FileIdentity>,
	missing: ReadonlySet<string>,
): RestoreIdentity {
	const differ: RestoreIdentityDiffer[] = [];
	const descriptor = ".shipfr/project.md";
	if (backup.uid !== here.uid) {
		differ.push({ path: descriptor, field: "uid", backup: backup.uid, here: here.uid });
	}
	if (backup.key !== here.key) {
		differ.push({ path: descriptor, field: "key", backup: backup.key, here: here.key });
	}
	let checked = 0;
	for (const [path, was] of carried) {
		if (missing.has(path)) continue;
		checked += 1;
		if (path === descriptor) continue;
		const now = read.get(path);
		for (const field of ["uid", "id"] as const) {
			const value = now?.[field] ?? null;
			if (value !== was[field]) differ.push({ path, field, backup: was[field], here: value });
		}
	}
	return {
		checked,
		differ: differ.sort((a, b) => compare(a.path, b.path) || compare(a.field, b.field)),
	};
}

/** The images and documents the backup carried, how they are here, and the images bodies name it never carried. */
export function attachmentsOf(
	files: readonly { readonly path: string; readonly role: ExportFileRole }[],
	skipped: readonly ExportSkipped[],
	links: readonly BackupLink[],
	missing: readonly string[],
	changed: readonly string[],
): RestoreAttachments {
	const roles = new Map(files.map((file) => [file.path, file.role]));
	const attachment = (path: string): boolean => {
		const role = roles.get(path);
		return role === "image" || role === "document";
	};
	const skips = new Map(skipped.map((file) => [file.path, file.reason]));
	const seen = new Set<string>();
	const notCarried: { from: string; to: string; why: RestoreNotCarriedWhy }[] = [];
	for (const link of links) {
		if (link.kind !== "image" || typeof link.to !== "string" || roles.has(link.to)) continue;
		const key = `${link.from}\u0000${link.to}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const skip = skips.get(link.to);
		const why: RestoreNotCarriedWhy =
			skip !== undefined
				? skip
				: outsideRoot(link.to)
					? "outside_root"
					: link.at_source === "resolved"
						? // The one image a backup leaves out that resolved on the source: larger than limits.image_bytes.
							"too_large"
						: "missing";
		notCarried.push({ from: link.from, to: link.to, why });
	}
	return {
		images: files.filter((file) => file.role === "image").length,
		documents: files.filter((file) => file.role === "document").length,
		missing: missing.filter(attachment),
		changed: changed.filter(attachment),
		not_carried: notCarried.sort((a, b) => compare(a.from, b.from) || compare(a.to, b.to)),
	};
}

/** An image address that leaves the project root: absolute, with a scheme, or climbing out. */
function outsideRoot(address: string): boolean {
	return (
		address.startsWith("/") ||
		address.startsWith("\\") ||
		address.startsWith("../") ||
		address === ".." ||
		/^[A-Za-z][A-Za-z0-9+.-]*:/.test(address)
	);
}

/** Of the backup's claims, the ones live here now: the same issue, generation and grant time, and live. */
export function carriedLive(
	read: ExecutionsRead,
	claims: readonly BackupRow[],
	now: number,
): { readonly live: number; readonly carried: number } {
	if (read.kind !== "read") return { live: 0, carried: 0 };
	const time = { now, stepped: false };
	let live = 0;
	let carried = 0;
	for (const [issueUid, record] of read.claims) {
		if (isLive(record, time, read.epoch.epoch)) live += 1;
		else continue;
		const from = claims.some(
			(row) =>
				row.issue_uid === issueUid &&
				row.generation === record.generation &&
				row.claimed_at === record.claimedAt,
		);
		if (from) carried += 1;
	}
	return { live, carried };
}

/** A count by state, sorted by state. */
export function byState(
	states: readonly ExecutionState[],
): { readonly state: ExecutionState; readonly count: number }[] {
	const counts = new Map<ExecutionState, number>();
	for (const state of states) counts.set(state, (counts.get(state) ?? 0) + 1);
	return [...counts].sort(([a], [b]) => compare(a, b)).map(([state, count]) => ({ state, count }));
}

/**
 * The commands to go on with an issue's work after a restore, only for an ID of the readable form: an ID is file text,
 * and a backup's could hold anything a shell would run.
 */
export function handoffCommands(issue: string | null): string[] {
	return issue === null || !isIssueId(issue)
		? []
		: [`shipfr issue claim ${issue} --start`, `shipfr execution show ${issue}`];
}

/** ADR 0032's `ok`: nothing the source had is lost here, bar a key a person hasn't trusted yet. */
export function reportOk(parts: {
	readonly identity: RestoreIdentity | null;
	readonly files: { readonly missing: readonly string[]; readonly changed: readonly string[] };
	readonly links: RestoreLinks;
	readonly lost: readonly RestoreSealLost[];
	readonly import: RestoreImport;
	readonly carriedLive: number;
}): boolean {
	return (
		(parts.identity === null || parts.identity.differ.length === 0) &&
		parts.files.missing.length === 0 &&
		parts.files.changed.length === 0 &&
		parts.links.missing.length === 0 &&
		parts.lost.every((lost) => lost.why === "not_trusted") &&
		parts.import !== "skipped" &&
		parts.carriedLive === 0
	);
}
