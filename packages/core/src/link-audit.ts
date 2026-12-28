import type {
	BackupLeavingReason,
	BackupLink,
	BackupLinkKind,
	BackupLinkLeaving,
	BackupLinkMapping,
	BackupLinkState,
	CrossProjectEntry,
	DocLink,
	ExportSkipped,
	ProjectDetail,
	RestoreLinkMissing,
	RestoreLinks,
	RestoreLinkWhy,
} from "@shipfr/contracts";
import {
	parseDocument,
	parseSource,
	readLinks,
	resolveWikiTarget,
	type WikiIndex,
} from "@shipfr/markdown";
import { type LinkedSet, loadNamed } from "./cross-projects.ts";
import { folderOf } from "./doc-links.ts";
import { type BodyImage, compare, isAbsoluteAddress, type Planned } from "./export-archive.ts";
import type { ContentReader, RegistryReader } from "./ports.ts";
import { resolveAddress } from "./relative-address.ts";

// The link audit (ADR 0032): every link of a project, read from the bytes a backup's pass 1 read, each with how it
// stood on the source, and the links whose target the backup doesn't carry. Reads only. The target's half
// (`resolveOnTarget`, SHIP-345.5) resolves the links backup.json lists again against what the target holds, without
// auditing the project a second time.

/** A record folder's link to its issue (`issue_uid`). */
const ISSUE_CHILDREN = [
	".shipfr/comments/",
	".shipfr/reviews/",
	".shipfr/evidence/",
	".shipfr/git-links/",
	".shipfr/requests/",
	".shipfr/executions/",
];

/** An issue's links to its planning records, and the folder each record is in. */
const RECORD_LINKS: readonly (readonly [BackupLinkKind, string])[] = [
	["milestone_uid", ".shipfr/milestones/"],
	["epic_uid", ".shipfr/epics/"],
	["cycle_uid", ".shipfr/cycles/"],
	["release_uid", ".shipfr/releases/"],
];

export interface LinkAudit {
	/** Every link, sorted by `from`, `kind`, then `to`. */
	readonly links: readonly BackupLink[];
	/** The links whose target the backup doesn't carry, in the same order. */
	readonly leaving: readonly BackupLinkLeaving[];
}

export interface LinkAuditInput {
	readonly project: ProjectDetail;
	/** Pass 1's files, the Markdown ones with their bytes. */
	readonly files: readonly Planned[];
	readonly skipped: readonly ExportSkipped[];
	/** The images issue bodies name, and those left out that another record names, as pass 1 found them. */
	readonly images: readonly BodyImage[];
	/** The body and wiki links of the documents and issues, as `listDocLinks` checked them. */
	readonly docLinks: readonly DocLink[];
}

/** One file's frontmatter and body, parsed from pass 1's bytes. */
interface Parsed {
	readonly path: string;
	readonly data: Readonly<Record<string, unknown>>;
}

export async function auditLinks(
	ports: { readonly content: ContentReader; readonly registry?: RegistryReader | undefined },
	input: LinkAuditInput,
): Promise<LinkAudit> {
	const { project } = input;
	const inArchive = new Set(input.files.map((file) => file.path));
	const skipped = new Map(input.skipped.map((file) => [file.path, file.reason]));
	const records: Parsed[] = [];
	const documents: { readonly path: string; readonly body: string }[] = [];
	for (const file of input.files) {
		if (file.bytes === null) continue;
		if (file.path.startsWith(".shipfr/")) {
			const parsed = parseSource(file.bytes);
			if (parsed.ok) records.push({ path: file.path, data: parsed.data as Parsed["data"] });
		} else if (file.role === "document") {
			const name = file.path.slice(file.path.lastIndexOf("/") + 1);
			const parsed = parseDocument(file.bytes, name);
			if (parsed.ok) documents.push({ path: file.path, body: parsed.body });
		}
	}
	const uidsIn = (folder: string): Set<string> =>
		new Set(
			records
				.filter((record) => record.path.startsWith(folder))
				.map((record) => record.data.uid)
				.filter((uid): uid is string => typeof uid === "string"),
		);
	const issueUids = uidsIn(".shipfr/issues/");
	const executionUids = uidsIn(".shipfr/executions/");

	const links = new Map<string, BackupLink>();
	const leaving = new Map<string, BackupLinkLeaving>();
	const add = (link: BackupLink, why?: BackupLeavingReason): void => {
		const key = sortKey(link);
		if (links.has(key)) return;
		links.set(key, link);
		if (why !== undefined) leaving.set(key, { ...link, why });
	};
	const toUid = (
		kind: BackupLinkKind,
		from: string,
		uid: unknown,
		known: ReadonlySet<string>,
	): void => {
		if (typeof uid !== "string" || uid === "") return;
		add({ kind, from, to: uid, at_source: known.has(uid) ? "resolved" : "unresolved" });
	};

	// Another project's issues, read once per project and only for the issues named (ADR 0013).
	const cross: {
		readonly kind: BackupLinkKind;
		readonly from: string;
		readonly to: BackupLinkMapping;
	}[] = [];
	const entry = (kind: BackupLinkKind, from: string, value: unknown): void => {
		if (typeof value === "string") {
			toUid(kind, from, value, issueUids);
			return;
		}
		if (typeof value !== "object" || value === null) return;
		const { project_uid, issue_uid } = value as Record<string, unknown>;
		if (typeof project_uid !== "string" || typeof issue_uid !== "string") return;
		if (project_uid === project.uid) toUid(kind, from, issue_uid, issueUids);
		else cross.push({ kind, from, to: { project_uid, issue_uid } });
	};

	for (const record of records) {
		const { path, data } = record;
		if (path.startsWith(".shipfr/issues/")) {
			for (const value of listOf(data.blocked_by)) entry("blocked_by", path, value);
			for (const value of listOf(data.related)) entry("related", path, value);
			if (data.duplicate_of !== undefined && data.duplicate_of !== null) {
				entry("duplicate_of", path, data.duplicate_of);
			}
			toUid("parent_uid", path, data.parent_uid, issueUids);
			for (const [kind, folder] of RECORD_LINKS) toUid(kind, path, data[kind], uidsIn(folder));
			for (const document of listOf(data.documents)) {
				if (typeof document !== "string" || document === "") continue;
				const reason = skipped.get(document);
				if (reason !== undefined) {
					add({ kind: "document", from: path, to: document, at_source: "resolved" }, "skipped");
				} else {
					add({
						kind: "document",
						from: path,
						to: document,
						at_source: inArchive.has(document) ? "resolved" : "unresolved",
					});
				}
			}
		} else if (path.startsWith(".shipfr/releases/")) {
			for (const uid of listOf(data.shipped)) toUid("shipped", path, uid, issueUids);
		} else if (path.startsWith(".shipfr/controls/")) {
			toUid("execution", path, data.execution_uid, executionUids);
		} else if (path === ".shipfr/project.md") {
			for (const repository of project.repositories ?? []) {
				add(
					{
						kind: "repository",
						from: path,
						to: repository.key,
						at_source: repository.local === null ? "unresolved" : "resolved",
					},
					"bound_repository",
				);
			}
		}
		if (ISSUE_CHILDREN.some((folder) => path.startsWith(folder))) {
			toUid("issue_uid", path, data.issue_uid, issueUids);
		}
	}

	if (cross.length > 0) {
		const named = await loadNamed(
			ports,
			project,
			cross.map(({ to }) => to as CrossProjectEntry),
		);
		for (const link of cross)
			add({ ...link, at_source: otherState(named, link.to) }, "other_project");
	}

	// Body and wiki links, as the project's link check found them.
	for (const link of input.docLinks) {
		const kind: BackupLinkKind = link.form === "relative" ? "body_link" : "wiki_link";
		const at_source: BackupLinkState = link.state === "resolved" ? "resolved" : "unresolved";
		const target = link.path;
		const out = target !== null && skipped.has(target);
		add({ kind, from: link.file, to: link.target, at_source }, out ? "skipped" : undefined);
	}

	// The images issue bodies name, as pass 1 found them.
	for (const image of input.images) {
		const to = image.path ?? image.address;
		const from = image.from;
		switch (image.outcome) {
			case "taken":
			case "already":
				add({ kind: "image", from, to, at_source: "resolved" });
				break;
			case "too_large":
				add({ kind: "image", from, to, at_source: "resolved" }, "too_large");
				break;
			case "left_out":
				// It is there, and the board shows it: only the backup is without it.
				add({ kind: "image", from, to, at_source: "resolved" }, "skipped");
				break;
			case "symlink":
			case "outside_root":
				add({ kind: "image", from, to, at_source: "unresolved" }, image.outcome);
				break;
			default:
				add({ kind: "image", from, to, at_source: "unresolved" });
		}
	}

	// The images documents name, against each document's folder: in the backup through a mount, or not.
	for (const document of documents) {
		// Every image is written `![`: a body without one is never parsed again here.
		if (!document.body.includes("![")) continue;
		const seen = new Set<string>();
		for (const link of readLinks(document.body, { images: true })) {
			if (link.kind !== "image" || seen.has(link.url)) continue;
			seen.add(link.url);
			const resolved = resolveAddress(link.url, folderOf(document.path));
			const from = document.path;
			if (!resolved.ok) {
				if (resolved.reason === "outside_root" || isAbsoluteAddress(link.url)) {
					add({ kind: "image", from, to: link.url, at_source: "unresolved" }, "outside_root");
				}
				continue;
			}
			const to = resolved.path;
			const reason = skipped.get(to);
			if (reason !== undefined) {
				add(
					{
						kind: "image",
						from,
						to,
						// A document's own mount refuses an excluded image, on the board too.
						at_source: reason === "symlink" || reason === "excluded" ? "unresolved" : "resolved",
					},
					reason === "too_large" ? "too_large" : reason === "symlink" ? "symlink" : "skipped",
				);
			} else {
				add({ kind: "image", from, to, at_source: inArchive.has(to) ? "resolved" : "unresolved" });
			}
		}
	}

	const sorted = [...links.keys()].sort(compare);
	return {
		links: sorted.map((key) => links.get(key) as BackupLink),
		leaving: sorted
			.map((key) => leaving.get(key))
			.filter((link): link is BackupLinkLeaving => link !== undefined),
	};
}

/** How another project's issue stands on this machine (ADR 0013's disclosure). */
function otherState(named: LinkedSet, to: BackupLinkMapping): BackupLinkState {
	const linked = named.get(to.project_uid);
	if (linked === undefined || linked.kind === "not_registered") return "not_registered";
	if (linked.kind === "unavailable") return "unavailable";
	if (linked.archived) return "archived";
	return linked.issues.has(to.issue_uid) ? "resolved" : "unresolved";
}

/** The kinds and states `backup.json`'s links may hold. */
const LINK_KINDS: ReadonlySet<string> = new Set<BackupLinkKind>([
	"blocked_by",
	"related",
	"duplicate_of",
	"parent_uid",
	"milestone_uid",
	"epic_uid",
	"cycle_uid",
	"release_uid",
	"shipped",
	"issue_uid",
	"execution",
	"document",
	"body_link",
	"wiki_link",
	"image",
	"repository",
]);
const LINK_STATES: ReadonlySet<string> = new Set<BackupLinkState>([
	"resolved",
	"unresolved",
	"archived",
	"unavailable",
	"not_registered",
]);

/** Whether a value of `backup.json`'s `links` is a link as the audit writes one. */
export function isBackupLink(value: unknown): value is BackupLink {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const { kind, from, to, at_source } = value as Record<string, unknown>;
	if (typeof kind !== "string" || !LINK_KINDS.has(kind)) return false;
	if (typeof at_source !== "string" || !LINK_STATES.has(at_source)) return false;
	if (typeof from !== "string" || from === "") return false;
	// Any text, the empty one too: an image written `![shot]()` is recorded with an empty `to`.
	if (typeof to === "string") return true;
	if (typeof to !== "object" || to === null || Array.isArray(to)) return false;
	const mapping = to as Record<string, unknown>;
	return typeof mapping.project_uid === "string" && typeof mapping.issue_uid === "string";
}

/** The record folder each UID link names. */
const UID_FOLDERS: Readonly<Partial<Record<BackupLinkKind, string>>> = {
	blocked_by: ".shipfr/issues/",
	related: ".shipfr/issues/",
	duplicate_of: ".shipfr/issues/",
	parent_uid: ".shipfr/issues/",
	shipped: ".shipfr/issues/",
	issue_uid: ".shipfr/issues/",
	milestone_uid: ".shipfr/milestones/",
	epic_uid: ".shipfr/epics/",
	cycle_uid: ".shipfr/cycles/",
	release_uid: ".shipfr/releases/",
	execution: ".shipfr/executions/",
};

/** A set of content files, as a link resolves against it: the paths, each record folder's UIDs, the wiki lookups. */
export interface LinkHolding {
	readonly files: ReadonlySet<string>;
	/** By folder (`.shipfr/issues/`), the UIDs of its records. */
	readonly uids: ReadonlyMap<string, ReadonlySet<string>>;
	readonly wiki: WikiIndex;
}

/** What a restore's target holds, and what the backup carried, for `resolveOnTarget`. */
interface LinkTarget {
	/** The target's files: the backup's to be written (a dry run), or the restored folder's. */
	readonly here: LinkHolding;
	/** The backup's content part. */
	readonly carried: LinkHolding;
	/** The repository keys the project binds on this machine. */
	readonly bound: ReadonlySet<string>;
	/** Other projects' issues, read on this machine (ADR 0013). */
	readonly other: LinkedSet;
}

/** The mappings of other projects' issues among the links that resolved on the source: what `loadNamed` reads. */
function otherProjectLinks(links: readonly BackupLink[]): CrossProjectEntry[] {
	return links
		.filter((link) => link.at_source === "resolved" && typeof link.to !== "string")
		.map((link) => link.to as CrossProjectEntry);
}

/** Reads the other projects the links name, on this machine. */
export function readOtherProjects(
	ports: { readonly content: ContentReader; readonly registry?: RegistryReader | undefined },
	uid: string,
	links: readonly BackupLink[],
): Promise<LinkedSet> {
	return loadNamed(ports, { uid }, otherProjectLinks(links));
}

/**
 * The target's half of the link audit (ADR 0032): each link backup.json lists, resolved again against the target.
 * A link that resolved on the source and doesn't here is missing, with why; one that didn't resolve on the source is
 * listed apart, never as a loss. Reads nothing: the target's holdings are given.
 */
export function resolveOnTarget(links: readonly BackupLink[], target: LinkTarget): RestoreLinks {
	const missing: RestoreLinkMissing[] = [];
	const already: BackupLink[] = [];
	const kinds = new Map<BackupLinkKind, { links: number; missing: number; already: number }>();
	for (const link of links) {
		const counted = kinds.get(link.kind) ?? { links: 0, missing: 0, already: 0 };
		kinds.set(link.kind, counted);
		counted.links += 1;
		if (link.at_source !== "resolved") {
			counted.already += 1;
			already.push(link);
			continue;
		}
		const why = whyMissing(link, target);
		if (why === null) continue;
		counted.missing += 1;
		missing.push({ kind: link.kind, from: link.from, to: link.to, why });
	}
	const byKey = (a: BackupLink | RestoreLinkMissing, b: BackupLink | RestoreLinkMissing): number =>
		compare(sortKey(a), sortKey(b));
	return {
		checked: links.length,
		by_kind: [...kinds]
			.sort(([a], [b]) => compare(a, b))
			.map(([kind, counted]) => ({
				kind,
				links: counted.links,
				missing: counted.missing,
				already_unresolved: counted.already,
			})),
		missing: missing.sort(byKey),
		already_unresolved: already.sort(byKey),
	};
}

/** Why a link that resolved on the source doesn't resolve on the target; null when it does. */
function whyMissing(link: BackupLink, target: LinkTarget): RestoreLinkWhy | null {
	const { here, carried } = target;
	const { to } = link;
	if (link.kind === "repository") {
		return typeof to === "string" && target.bound.has(to) ? null : "not_bound";
	}
	if (typeof to !== "string") {
		const state = otherState(target.other, to);
		return state === "resolved" ? null : state === "unresolved" ? "missing" : state;
	}
	const folder = UID_FOLDERS[link.kind];
	if (folder !== undefined) {
		if (here.uids.get(folder)?.has(to) === true) return null;
		return carried.uids.get(folder)?.has(to) === true ? "missing" : "not_in_backup";
	}
	if (link.kind === "wiki_link") {
		if (resolveWikiTarget(to, here.wiki).kind === "document") return null;
		return resolveWikiTarget(to, carried.wiki).kind === "document" ? "missing" : "not_in_backup";
	}
	// A document, a body link's path from the project root, or an image's path.
	const holds = (holding: LinkHolding): boolean =>
		holding.files.has(to) || holding.files.has(to.normalize("NFC"));
	if (holds(here)) return null;
	return holds(carried) ? "missing" : "not_in_backup";
}

function listOf(value: unknown): readonly unknown[] {
	return Array.isArray(value) ? value : [];
}

/** `from`, `kind`, then `to`, joined by a character no path, UID or key holds. */
function sortKey(link: Pick<BackupLink, "from" | "kind" | "to">): string {
	const to = typeof link.to === "string" ? link.to : `${link.to.project_uid}/${link.to.issue_uid}`;
	return `${link.from}\u0000${link.kind}\u0000${to}`;
}
