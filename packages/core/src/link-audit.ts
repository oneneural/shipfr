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
} from "@shipfr/contracts";
import { parseDocument, parseSource, readLinks } from "@shipfr/markdown";
import { loadNamed } from "./cross-projects.ts";
import { folderOf } from "./doc-links.ts";
import { type BodyImage, compare, isAbsoluteAddress, type Planned } from "./export-archive.ts";
import type { ContentReader, RegistryReader } from "./ports.ts";
import { resolveAddress } from "./relative-address.ts";

// The link audit (ADR 0032): every link of a project, read from the bytes a backup's pass 1 read, each with how it
// stood on the source, and the links whose target the backup doesn't carry. Reads only; the restore's half (SHIP-345.4)
// resolves the same links again on the target.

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
	/** The images issue bodies name, as pass 1 found them. */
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
		for (const link of cross) {
			const linked = named.get(link.to.project_uid);
			const at_source: BackupLinkState =
				linked === undefined || linked.kind === "not_registered"
					? "not_registered"
					: linked.kind === "unavailable"
						? "unavailable"
						: linked.archived
							? "archived"
							: linked.issues.has(link.to.issue_uid)
								? "resolved"
								: "unresolved";
			add({ ...link, at_source }, "other_project");
		}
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
					{ kind: "image", from, to, at_source: reason === "symlink" ? "unresolved" : "resolved" },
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

function listOf(value: unknown): readonly unknown[] {
	return Array.isArray(value) ? value : [];
}

/** `from`, `kind`, then `to`, joined by a character no path, UID or key holds. */
function sortKey(link: BackupLink): string {
	const to = typeof link.to === "string" ? link.to : `${link.to.project_uid}/${link.to.issue_uid}`;
	return `${link.from}\u0000${link.kind}\u0000${to}`;
}
