import type {
	Diagnostic,
	DocMount,
	DocRenamePlan,
	Outcome,
	ParsedSource,
	ProjectDetail,
	RenameBrokenLink,
	RenameLineChange,
	RenamePlanFile,
} from "@shipfr/contracts";
import {
	type BodyLineEdit,
	bodyLines,
	editDocument,
	editSource,
	parseDocument,
	revisionOf,
	type WikiIndex,
	wikiIndex,
	wikiNameKey,
} from "@shipfr/markdown";
import { folderOf } from "./doc-links.ts";
import { checkPathForm, isMarkdownName, windowsMadeProblem } from "./doc-paths.ts";
import {
	collectDocuments,
	findDocument,
	findDocumentOrRecord,
	refusedDocument,
	resolveMounts,
} from "./docs.ts";
import { publish } from "./events.ts";
import { isDefaultExcluded } from "./exclusions.ts";
import { ISSUES_FOLDER } from "./issue-view.ts";
import { documentBytes } from "./limits.ts";
import { failure, success } from "./outcome.ts";
import {
	type Clock,
	type ContentStore,
	type EventSink,
	type FieldEdit,
	type InterruptedWrite,
	type KeyedOperation,
	PortFailure,
	type RuntimeStore,
	type WriteEntry,
	type WriteJournal,
} from "./ports.ts";
import { rewriteLinks, spliced, type TextSplice } from "./rename-links.ts";
import { invalid, readOnly, windowsRefusal, writableMount } from "./write-docs.ts";

// A document's rename (ADR 0027, SHIP-330.6): the plan of every file it touches, and the steps that carry it out. The
// planner only reads; `carryOut` writes each step under its own journal entry, and `settleRename` finishes or undoes a
// rename a process left open.

const encoder = new TextEncoder();

/** A file the rename writes, with what it writes there. */
interface PlannedFile {
	readonly plan: RenamePlanFile;
	/** A document's mount; null for an issue. */
	readonly mount: DocMount | null;
	/** An issue's file name in `.shipfr/issues/`; null for a document. */
	readonly name: string | null;
	readonly uid: string | null;
	/** A document's whole new text, without a byte order mark. */
	readonly source: string | null;
	/** The moved document's new bytes, written at `to`. */
	readonly bytes: Uint8Array | null;
	/** An issue's field and body line edits. */
	readonly fields: readonly FieldEdit[];
	readonly lines: readonly BodyLineEdit[];
}

/** A rename planned: the plan the caller sees, and what each step writes. */
export interface PlannedRename {
	readonly plan: DocRenamePlan;
	readonly fromMount: DocMount;
	readonly toMount: DocMount;
	/** The document's revision now: removed only while it still has it. */
	readonly fromRevision: string;
	/** The moved document, written at `to`; null when resuming (it is there already). */
	readonly moved: PlannedFile | null;
	/** The files whose links change, by path. */
	readonly referrers: readonly PlannedFile[];
	/**
	 * A case-only rename on a volume that finds a name under another case: `from` and `to` are one file, so it is
	 * moved in place (through a name of its own, `inPlaceTemp`) and never removed.
	 */
	readonly inPlace: boolean;
}

/**
 * Plans the rename of the document `from` (a path or a record ID) to `to`, reading every document and issue of the
 * project and writing nothing. Resuming (`settleRename`), `to` is already there with the moved text and is read as any
 * other document, and `from` is left out: it only waits to be removed.
 */
export async function planRename(
	content: ContentStore,
	project: ProjectDetail,
	asked: { readonly from: string; readonly to: string },
	resume = false,
): Promise<Outcome<PlannedRename>> {
	if (typeof asked.from !== "string" || asked.from === "") {
		return invalid("Name the document to rename by its path or record ID.", "from", {});
	}
	if (typeof asked.to !== "string" || asked.to === "") {
		return invalid("Give the document's new path.", "to", {});
	}
	const found = await findDocumentOrRecord(content, project, asked.from);
	let from: string;
	let fromMount: DocMount;
	let fromRevision: string;
	// A settle of a case-only rename finds `from` under the new spelling: it is gone, as a moved `from` is.
	const movedInPlace = resume && found.kind === "found" && found.document.path === asked.to;
	if (found.kind === "found" && !movedInPlace) {
		from = found.document.path;
		fromMount = found.mount;
		fromRevision = found.document.revision;
	} else if (found.kind === "found" || (resume && found.reason === "missing")) {
		// Found here only as `to` (`movedInPlace`, a settle's).
		// A settle asks what still links a `from` that is gone: its mount is the one that holds its path.
		const held = writableMount(project, asked.from);
		if (!held.ok) return held;
		from = asked.from;
		fromMount = held.value;
		fromRevision = "";
	} else {
		return refusedDocument(project, asked.from, found);
	}
	if (fromMount.editable === false) return readOnly(from, fromMount);
	const form = checkPathForm(asked.to);
	if (!form.ok) {
		return invalid(`${JSON.stringify(asked.to)} can't be the new path: ${form.why}.`, "path_form", {
			hint: "Give the path relative to the project root, with `/` between folders.",
			path: asked.to,
		});
	}
	const to = form.path;
	const windows = await windowsMadeProblem(to, (folder) =>
		content.folderExists(project.path, folder),
	);
	if (windows !== null) return windowsRefusal(`${to} can't be the new path`, windows, to);
	if (isDefaultExcluded(to)) {
		return invalid(
			`${to} can't be the new path: it is inside \`.shipfr\`, a hidden folder or \`node_modules\`.`,
			"excluded",
			{ path: to },
		);
	}
	if (!isMarkdownName(to)) {
		return invalid(
			`${to} can't be the new path: it is not a .md or .markdown file.`,
			"not_markdown",
			{
				path: to,
			},
		);
	}
	if (to === from) {
		return invalid(`${from} is already the document's path.`, "same_path", { path: to });
	}
	const place = writableMount(project, to);
	if (!place.ok) return place;
	const toMount = place.value;
	let inPlace = false;
	const taken = !resume && (await content.inspectMount(project.path, to)).kind !== "missing";
	if (taken) {
		const same = await sameFile(content, project.path, from, to);
		if (same === "folder") {
			return invalid(
				`${to} differs from ${from} only in case, in a folder too: rename that folder itself, outside ShipFR, then the document. Nothing was written.`,
				"case_only_folder",
				{ path: to },
			);
		}
		inPlace = same === "file";
	}
	if (taken && !inPlace) {
		return failure(
			"conflict.document_exists",
			`${to} already exists, so ${from} was not renamed and nothing was written.`,
			{
				hint: "Choose another path, or move that file away first.",
				details: { path: to },
			},
		);
	}

	const { owner } = await collectDocuments(content, project, await resolveMounts(content, project));
	const listed = [...owner.keys()];
	// A settle's `from` may be gone already: wiki links still name it as they did before the move.
	const named = listed.includes(from) ? listed : [...listed, from];
	const before = wikiIndex(named.filter((path) => path !== to).map((path) => ({ path, id: null })));
	const after = wikiIndex(
		[...listed.filter((path) => path !== from && path !== to), to].map((path) => ({
			path,
			id: null,
		})),
	);
	const moved = (path: string): string => (path === from ? to : path);
	const willBreak: RenameBrokenLink[] = [];
	const referrers: PlannedFile[] = [];
	let movedFile: PlannedFile | null = null;

	for (const [path, { mount, file }] of owner) {
		if (resume && path === from) continue;
		const max = documentBytes(content);
		if (file.size > max) continue;
		const read = await content.readDocument(project.path, mount.mount.path, file, max);
		if (read.kind !== "read") continue;
		const own = path === from;
		const planned = planDocument(read.bytes, path, {
			to,
			moved: own ? to : null,
			links: {
				base: folderOf(path),
				newBase: own ? folderOf(to) : folderOf(path),
				moved,
				before,
				after,
			},
			from,
		});
		if (planned === null) continue;
		if (own) fromRevision = planned.revision;
		for (const link of planned.unwritable) willBreak.push({ path, line: link.line, why: link.why });
		if (!own && planned.changes.length === 0) continue;
		if (!own && mount.mount.editable === false) {
			for (const change of planned.changes) {
				willBreak.push({
					path,
					line: change.line,
					why: `it is in mount \`${mount.mount.key}\`, which says \`editable: false\``,
				});
			}
			continue;
		}
		const entry: PlannedFile = {
			plan: {
				path,
				kind: "document",
				action: own ? "move" : "edit",
				id: null,
				revision: planned.revision,
				new_revision: planned.newRevision,
				changes: planned.changes,
			},
			mount: mount.mount,
			name: null,
			uid: null,
			source: planned.source,
			bytes: own ? planned.bytes : null,
			fields: [],
			lines: [],
		};
		if (own) movedFile = entry;
		else referrers.push(entry);
	}
	if (!resume && movedFile === null) {
		return failure("not_found.document", `${from} could not be read, so it was not renamed.`, {
			details: { path: from, reason: "missing" },
		});
	}

	const issues = await content.listIssueFiles(project.path);
	if (issues.kind === "read") {
		for (const name of issues.names) {
			const read = await content.readIssueFile(project.path, name);
			if (read.kind !== "read" || !read.source.ok) continue;
			const planned = planIssue(read.source, read.bytes, { from, to, moved, before, after });
			const path = `${ISSUES_FOLDER}/${name}`;
			for (const link of planned.unwritable)
				willBreak.push({ path, line: link.line, why: link.why });
			if (planned.changes.length === 0) continue;
			const { data } = read.source;
			referrers.push({
				plan: {
					path,
					kind: "issue",
					action: "edit",
					id: typeof data.id === "string" ? data.id : null,
					revision: read.source.revision,
					new_revision: null,
					changes: planned.changes,
				},
				mount: null,
				name,
				uid: typeof data.uid === "string" ? data.uid : null,
				source: null,
				bytes: null,
				fields: planned.fields,
				lines: planned.lines,
			});
		}
	}
	referrers.sort((a, b) => (a.plan.path < b.plan.path ? -1 : a.plan.path > b.plan.path ? 1 : 0));
	willBreak.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
	const files = [
		...(movedFile === null ? [] : [movedFile.plan]),
		...referrers.map((file) => file.plan),
	];
	const digest = revisionOf(
		encoder.encode(
			JSON.stringify({
				from,
				to,
				files: files.map(({ path, revision, changes }) => ({ path, revision, changes })),
				will_break: willBreak,
			}),
		),
	);
	return success({
		plan: { from, to, digest, files, will_break: willBreak },
		fromMount,
		toMount,
		fromRevision,
		moved: movedFile,
		referrers,
		inPlace,
	});
}

/**
 * Whether `to`, which the volume finds, is `from` itself under another case (ADR 0027, a case-only rename): the same
 * file, by its volume and file number, that its folder lists under `from`'s name. `folder` when the two paths' folders
 * differ too, which a move inside one folder can't change; `other` for any other file.
 */
async function sameFile(
	content: ContentStore,
	root: string,
	from: string,
	to: string,
): Promise<"file" | "folder" | "other"> {
	if (from.toLowerCase() !== to.toLowerCase()) return "other";
	const [was, now] = await Promise.all([
		content.documentIdentity(root, from),
		content.documentIdentity(root, to),
	]);
	if (was === null || now === null || was.id !== now.id) return "other";
	const name = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
	if (now.listed !== name(from)) return "other";
	return folderOf(from) === folderOf(to) ? "file" : "folder";
}

/** The hidden name in `from`'s folder a case-only rename moves the document through: `.<name>.rename-<8 hex>`. */
export function inPlaceTemp(from: string, revision: string): string {
	const slash = from.lastIndexOf("/");
	return `${from.slice(0, slash + 1)}.${from.slice(slash + 1)}.rename-${revision.slice("sha256:".length, "sha256:".length + 8)}`;
}

/** One document's side of a rename: its new text and bytes, its changed lines, and the links it can't rewrite. */
interface DocumentPlan {
	readonly revision: string;
	readonly newRevision: string;
	readonly source: string;
	readonly bytes: Uint8Array;
	readonly changes: RenameLineChange[];
	readonly unwritable: { readonly line: number; readonly why: string }[];
}

function planDocument(
	bytes: Uint8Array,
	path: string,
	rename: {
		readonly from: string;
		readonly to: string;
		/** The moved document's new path; null for any other document. */
		readonly moved: string | null;
		readonly links: Parameters<typeof rewriteLinks>[1];
	},
): DocumentPlan | null {
	const name = path.slice(path.lastIndexOf("/") + 1);
	const parsed = parseDocument(bytes, name);
	if (!parsed.ok) return null;
	const revision = parsed.revision;
	const unwritable: { line: number; why: string }[] = [];
	// A `superseded_by` that names the document by path follows it (ADR 0027); one by record ID needs nothing.
	let currentParsed = parsed;
	const superseded = parsed.frontmatter?.superseded_by;
	if (typeof superseded === "string" && superseded.normalize("NFC") === rename.from) {
		const edited = editDocument(bytes, {
			fields: [{ key: "superseded_by", value: rename.to }],
			expectedRevision: revision,
		});
		const reparsed = edited.ok ? parseDocument(edited.bytes, name) : null;
		if (edited.ok && reparsed?.ok === true) {
			currentParsed = reparsed;
		} else {
			unwritable.push({ line: 1, why: "its `superseded_by` can't be edited in place" });
		}
	}
	const head = currentParsed.frontmatterSource ?? "";
	const headLines = lineCount(head);
	const rewrite = rewriteLinks(currentParsed.body, rename.links);
	for (const link of rewrite.unwritable) {
		unwritable.push({ line: link.line + headLines, why: link.why });
	}
	const before = (parsed.frontmatterSource ?? "") + parsed.body;
	const source = head + spliced(currentParsed.body, rewrite.splices);
	let newBytes = bytes;
	let newRevision = revision;
	if (source !== before) {
		const written = editDocument(bytes, { fields: [], source, expectedRevision: revision });
		if (!written.ok) return null;
		newBytes = written.bytes;
		newRevision = written.revision;
	}
	return {
		revision,
		newRevision,
		source,
		bytes: newBytes,
		changes: lineChanges(before, source, 0),
		unwritable,
	};
}

const textOf = new TextDecoder("utf-8", { ignoreBOM: true });

/**
 * The frontmatter lines an issue's `documents` edit changes, as the file has them (a block list's entry line, a flow
 * list's whole line), from the edit the write will make. Without the bytes, or when the edit adds or drops lines, the
 * key's line with the list written flow-style.
 */
function documentsLines(
	source: Extract<ParsedSource, { ok: true }>,
	bytes: Uint8Array | undefined,
	next: readonly string[],
	documents: readonly string[],
): RenameLineChange[] {
	const line = source.keyLines.get("documents") ?? 1;
	const flow: RenameLineChange[] = [
		{
			line,
			before: `documents: [${documents.join(", ")}]`,
			after: `documents: [${next.join(", ")}]`,
		},
	];
	if (bytes === undefined) return flow;
	const edited = editSource(bytes, {
		fields: [{ key: "documents", value: next }],
		expectedRevision: source.revision,
	});
	if (!edited.ok) return flow;
	const head = (text: string): string[] => text.split("\n").slice(0, source.bodyLine - 1);
	const was = head(textOf.decode(bytes));
	const now = head(textOf.decode(edited.bytes));
	if (was.length !== now.length) return flow;
	const changed: RenameLineChange[] = [];
	for (let index = 0; index < was.length; index += 1) {
		const before = (was[index] as string).replace(/\r$/, "");
		const after = (now[index] as string).replace(/\r$/, "");
		if (before !== after) changed.push({ line: index + 1, before, after });
	}
	return changed.length === 0 ? flow : changed;
}

/** One issue's side of a rename: its `documents` entries and body links, as field and body line edits. */
function planIssue(
	source: Extract<ParsedSource, { ok: true }>,
	bytes: Uint8Array | undefined,
	rename: {
		readonly from: string;
		readonly to: string;
		readonly moved: (path: string) => string;
		readonly before: WikiIndex;
		readonly after: WikiIndex;
	},
): {
	fields: FieldEdit[];
	lines: BodyLineEdit[];
	changes: RenameLineChange[];
	unwritable: { line: number; why: string }[];
} {
	const fields: FieldEdit[] = [];
	const changes: RenameLineChange[] = [];
	const unwritable: { line: number; why: string }[] = [];
	const documents = source.data.documents;
	if (
		Array.isArray(documents) &&
		documents.every((entry): entry is string => typeof entry === "string") &&
		documents.some((entry) => entry.normalize("NFC") === rename.from)
	) {
		const next = documents.map((entry) =>
			entry.normalize("NFC") === rename.from ? rename.to : entry,
		);
		fields.push({ key: "documents", value: next });
		changes.push(...documentsLines(source, bytes, next, documents));
	}
	const { body } = source;
	const rewrite = rewriteLinks(body, { base: "", newBase: "", ...rename });
	for (const link of rewrite.unwritable) {
		unwritable.push({ line: source.bodyLine + link.line - 1, why: link.why });
	}
	const lines = bodyLines(body);
	const edits: BodyLineEdit[] = [];
	const byLine = new Map<number, TextSplice[]>();
	// The splices are in order, and so are the lines.
	let index = 0;
	for (const splice of rewrite.splices) {
		while (index < lines.length - 1 && splice.start > (lines[index]?.end ?? 0)) index += 1;
		if (splice.end > (lines[index]?.end ?? -1)) {
			unwritable.push({
				line: source.bodyLine + lineCount(body.slice(0, splice.start)),
				why: "its address spans lines",
			});
			continue;
		}
		const line = lines[index];
		if (line === undefined) continue;
		edits.push({
			kind: "splice",
			line: index,
			start: splice.start - line.start,
			end: splice.end - line.start,
			text: splice.text,
		});
		const same = byLine.get(index);
		if (same === undefined) byLine.set(index, [splice]);
		else same.push(splice);
	}
	for (const [index, splices] of byLine) {
		const line = lines[index];
		if (line === undefined) continue;
		const text = body.slice(line.start, line.end);
		const shifted = splices.map((splice) => ({
			...splice,
			start: splice.start - line.start,
			end: splice.end - line.start,
		}));
		changes.push({ line: source.bodyLine + index, before: text, after: spliced(text, shifted) });
	}
	return { fields, lines: edits, changes, unwritable };
}

/** The lines `after` changes in `before`, numbered from `offset + 1`; a rename never adds or removes lines. */
function lineChanges(before: string, after: string, offset: number): RenameLineChange[] {
	if (before === after) return [];
	const old = before.split("\n");
	const next = after.split("\n");
	const changes: RenameLineChange[] = [];
	for (let at = 0; at < Math.max(old.length, next.length); at += 1) {
		const a = (old[at] ?? "").replace(/\r$/, "");
		const b = (next[at] ?? "").replace(/\r$/, "");
		if (a !== b) changes.push({ line: offset + at + 1, before: a, after: b });
	}
	return changes;
}

function lineCount(text: string): number {
	let count = 0;
	for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) count += 1;
	return count;
}

/** What `carryOut` and `settleRename` need: the files, the journal, the clock and where changes are told. */
export interface RenamePorts {
	readonly content: ContentStore;
	readonly runtime: RuntimeStore;
	readonly clock: Clock;
	readonly events?: EventSink;
}

/** What a rename's steps wrote, and what they could not. */
export interface CarriedOut {
	/** Documents written, by path, with their new revision. */
	readonly documents: readonly { readonly path: string; readonly revision: string }[];
	/** Issues written: file name, UID, ID, new revision and the keys whose bytes changed. */
	readonly issues: readonly {
		readonly name: string;
		readonly uid: string | null;
		readonly id: string | null;
		readonly revision: string;
		readonly edited: readonly string[];
	}[];
	/**
	 * Files skipped (changed, gone or refused while the rename ran), so their links still lead to `from`; and `from`
	 * itself when it was kept.
	 */
	readonly skipped: readonly { readonly path: string; readonly why: string }[];
	/** Whether `from` was removed (or was gone already). */
	readonly removed: boolean;
}

/**
 * A journal for one step of a rename: each step is a journaled write of its own (`doc.update`, `issue.edit`), so a
 * step killed mid-way settles as those writes do. Its entry ends when the step does.
 */
function stepJournal(
	ports: RenamePorts,
	project: ProjectDetail,
	operation: KeyedOperation,
	target: {
		readonly issueUid: string | null;
		readonly issueId: string | null;
		readonly expected: string | null;
	},
): { readonly journal: WriteJournal; end(): Promise<void> } {
	let open: string | null = null;
	return {
		journal: {
			begin: async (plan) => {
				open = await ports.runtime.beginWrite({
					projectUid: project.uid,
					operation,
					key: null,
					issueUid: target.issueUid,
					issueId: target.issueId,
					file: plan.file,
					expectedRevision: target.expected,
					newRevision: plan.newRevision,
					temps: plan.temps,
					planned: null,
					startedAt: ports.clock.now().toISOString(),
				});
			},
		},
		end: async () => {
			if (open === null) return;
			const id = open;
			open = null;
			await ports.runtime.endWrite(id, { key: null, receipt: null }, ports.clock.now());
		},
	};
}

/**
 * Writes a planned rename's referrers, then removes `from` (ADR 0027), each step under its own journal entry. `to` is
 * already in place, so every link resolves at every step: one not yet rewritten still leads to `from`. A file that
 * changed, went or is refused since the plan is skipped, and its links to `from` break once `from` is removed: `from`
 * is still removed, so the document is never left at two paths (a same-name move would make every wiki link by its
 * name ambiguous, and a record ID would name two documents). `from` stays only when it changed itself or can't be
 * removed.
 */
export async function carryOut(
	ports: RenamePorts,
	project: ProjectDetail,
	planned: PlannedRename,
): Promise<CarriedOut> {
	const documents: { path: string; revision: string }[] = [];
	const issues: {
		name: string;
		uid: string | null;
		id: string | null;
		revision: string;
		edited: readonly string[];
	}[] = [];
	const skipped: { path: string; why: string }[] = [];
	for (const file of planned.referrers) {
		const { plan } = file;
		if (file.name !== null) {
			const step = stepJournal(ports, project, "issue.edit", {
				issueUid: file.uid,
				issueId: plan.id,
				expected: plan.revision,
			});
			const write = await refusedAs(
				ports.content.editIssueFields(
					project.path,
					file.name,
					{
						fields: file.fields,
						...(file.lines.length === 0 ? {} : { lines: file.lines }),
						expectedRevision: plan.revision,
					},
					step.journal,
				),
			);
			await step.end();
			if (write.kind === "written") {
				issues.push({
					name: file.name,
					uid: file.uid,
					id: plan.id,
					revision: write.revision,
					edited: write.edited,
				});
			} else if (write.kind !== "unchanged") {
				skipped.push({ path: plan.path, why: whyNot(write.kind) });
			}
			continue;
		}
		if (file.mount === null || file.source === null) continue;
		const step = stepJournal(ports, project, "doc.update", {
			issueUid: null,
			issueId: null,
			expected: plan.revision,
		});
		const write = await refusedAs(
			ports.content.editDocument(
				project.path,
				{ mount: file.mount.path, path: plan.path },
				{ fields: [], source: file.source, expectedRevision: plan.revision },
				step.journal,
			),
		);
		await step.end();
		if (write.kind === "written") documents.push({ path: plan.path, revision: write.revision });
		else if (write.kind !== "unchanged") skipped.push({ path: plan.path, why: whyNot(write.kind) });
	}
	// A case-only rename moved `from` itself: there is nothing left to remove.
	if (planned.inPlace) return { documents, issues, skipped, removed: true };
	const gone = await refusedAs(
		ports.content.removeDocument(
			project.path,
			{ mount: planned.fromMount.path, path: planned.plan.from },
			planned.fromRevision,
		),
	);
	const removed = gone.kind === "removed" || gone.kind === "missing";
	if (!removed) {
		skipped.push({
			path: planned.plan.from,
			why:
				gone.kind === "refused"
					? `ShipFR can't remove it (${gone.message})`
					: "it changed while the rename ran",
		});
	}
	return { documents, issues, skipped, removed };
}

/**
 * A step's answer, or `refused` when the store refuses the file itself (a symbolic link, hard links, no write
 * permission): that file is skipped like one changed meanwhile, so a rename never stops part way on it, and a settle
 * that finishes one never fails every later write.
 */
async function refusedAs<T>(
	step: Promise<T>,
): Promise<T | { readonly kind: "refused"; readonly message: string }> {
	try {
		return await step;
	} catch (error) {
		if (error instanceof PortFailure) return { kind: "refused", message: error.error.message };
		throw error;
	}
}

function whyNot(kind: string): string {
	return kind === "stale"
		? "it changed while the rename ran"
		: kind === "missing"
			? "it was removed while the rename ran"
			: kind === "too_large"
				? "it would grow past the size limit"
				: "ShipFR can't edit it in place (a link, hard links, read-only, or a frontmatter it can't splice)";
}

/** The rename's own journal entry's plan: where the document goes. */
export interface RenameEntryPlan {
	readonly to: string;
	/** A case-only rename's hidden name in the folder, which holds the document between its two moves. */
	readonly temp?: string;
	/**
	 * Set only on an entry that keeps a settled rename's warnings until a write's answer carries them (`isToTell`):
	 * the rename is over, and nothing is left to settle.
	 */
	readonly warnings?: readonly Diagnostic[];
}

/**
 * Whether a journal entry only keeps warnings until a successful write tells them: a settled rename's (ADR 0027), or
 * a settled removal's file kept aside (ADR 0033). It settles no file, moves no claim epoch and blocks nothing.
 */
export function isToTell(entry: Pick<WriteEntry, "operation" | "planned">): boolean {
	return (
		(entry.operation === "doc.rename" ||
			entry.operation === "evidence.remove" ||
			entry.operation === "execution.remove") &&
		Array.isArray((entry.planned as RenameEntryPlan | null)?.warnings)
	);
}

/**
 * Tells what a rename's steps did (ADR 0027), the same for a rename that ran and one a later write finished
 * (`settleRename`): publishes `document.changed` for `to` (with `previous_path` when `from` went, so the watcher knows
 * the removal as ShipFR's own), for each document rewritten, and `issue.edited` for each issue; and returns a
 * `document.rename_incomplete` warning for each step it skipped.
 */
export async function reportRename(
	ports: RenamePorts,
	project: ProjectDetail,
	planned: PlannedRename,
	done: CarriedOut,
	to: { readonly revision: string; readonly actor: string | null },
): Promise<Diagnostic[]> {
	const { plan, toMount, fromMount } = planned;
	const where = { uid: project.uid, key: project.key, path: project.path };
	const by = to.actor === null ? {} : { actor: to.actor };
	publish(ports.events, {
		kind: "document.changed",
		origin: "shipfr",
		project: where,
		issue: null,
		// The old path only when it went: a rename that kept it (a file changed meanwhile) is a new document.
		document: { path: plan.to, mount: toMount.key, previous_path: done.removed ? plan.from : null },
		revision: to.revision,
		fields: null,
		...by,
	});
	for (const document of done.documents) {
		const mount = planned.referrers.find((file) => file.plan.path === document.path)?.mount;
		publish(ports.events, {
			kind: "document.changed",
			origin: "shipfr",
			project: where,
			issue: null,
			document: { path: document.path, mount: mount?.key ?? fromMount.key, previous_path: null },
			revision: document.revision,
			fields: null,
			...by,
		});
	}
	for (const issue of done.issues) {
		if (issue.uid === null) continue;
		publish(ports.events, {
			kind: "issue.edited",
			origin: "shipfr",
			project: where,
			issue: { uid: issue.uid, id: issue.id, file: issue.name, previous_file: null },
			revision: issue.revision,
			fields: issue.edited.filter((key) => key === "documents" || key === "body") as (
				| "documents"
				| "body"
			)[],
			...by,
		});
	}
	if (done.skipped.length === 0) return [];
	const shown = await findDocument(ports.content, project, plan.to);
	const id = shown.kind === "found" ? shown.document.id : null;
	return done.skipped.map((skip) => ({
		code: "document.rename_incomplete" as const,
		severity: "warning" as const,
		message: incomplete(plan, skip, done.removed, id),
	}));
}

/**
 * What a skipped step of a rename left (ADR 0027), for its `document.rename_incomplete` warning: a referrer whose links
 * now lead nowhere (or still to `from`, when it was kept), or `from` kept beside `to`, naming what then names both:
 * a shared file name, or the moved document's record ID `id`.
 */
function incomplete(
	plan: DocRenamePlan,
	skip: { readonly path: string; readonly why: string },
	removed: boolean,
	id: string | null,
): string {
	if (skip.path !== plan.from) {
		return removed
			? `${skip.path} still links ${plan.from}: ${skip.why}. Those links lead nowhere now; \`shipfr doc links --problems\` lists them.`
			: `${skip.path} still links ${plan.from}: ${skip.why}. ${plan.from} was kept, so they still lead to it.`;
	}
	const name = plan.to.slice(plan.to.lastIndexOf("/") + 1).replace(/\.(md|markdown)$/i, "");
	const both = [
		wikiNameKey(plan.from) === wikiNameKey(plan.to)
			? `a wiki link by its name ([[${name}]])`
			: null,
		id === null ? null : `its record ID ${id}`,
	].filter((part): part is string => part !== null);
	return `${plan.from} was kept: ${skip.why}. It and ${plan.to} both exist now${
		both.length === 0 ? "" : `, so ${both.join(" and ")} ${both.length > 1 ? "name" : "names"} both`
	}: compare them and remove one.`;
}

/** What settling a rename did: the entry `blocked`, if it is, and the warnings for the write that settled it. */
export interface RenameSettle {
	readonly block: { readonly currentRevision: string | null; readonly blockedAt: string } | null;
	readonly warnings: readonly Diagnostic[];
	/**
	 * The entry that keeps `warnings` until they are told (`isToTell`): ended by the write whose answer carries them,
	 * left for the next write when that one fails. Null when nothing waits.
	 */
	readonly toTell: string | null;
}

/**
 * Settles a rename a process left open (ADR 0027), after the steps' own entries are settled. The entry's file is
 * `from` with the revision it had, and its new revision is the one written at `to`:
 * - `to` is not there: the rename never created it, and it wrote nothing else first, so it is over;
 * - `to` has the revision written and `from` is gone: it was killed after its last step, so the move is told (its
 *   `document.changed` with `previous_path`) and it is over;
 * - `to` has the revision written: the rename is finished from the files as they are now, planned again: each link
 *   still leading to `from` is rewritten, then `from` is removed if it still has its revision. It is told as the
 *   rename itself would tell it (`reportRename`): its events, and its warnings on the write that settled it, kept on
 *   an entry of their own (`isToTell`) until a write that succeeds carries them. When
 *   `from` is kept (it changed after the kill, or can't be removed), the entry is also `blocked`, so the next rename
 *   touching either file says so until someone has looked;
 * - anything else: `to` was changed or made by someone else meanwhile, so ShipFR can't tell what to remove. Nothing is
 *   written and the entry is `blocked`: both files stay, so no link breaks, but a wiki link by a name they share, or
 *   a record ID, names both until one is removed.
 */
export async function settleRename(
	ports: RenamePorts,
	project: ProjectDetail,
	entry: InterruptedWrite,
): Promise<RenameSettle> {
	const { content, runtime, clock } = ports;
	const entryPlan = entry.planned as RenameEntryPlan | null;
	// Warnings a settle before this one kept: told now, ended once a write's answer carries them.
	if (isToTell(entry))
		return { block: null, warnings: entryPlan?.warnings ?? [], toTell: entry.id };
	const to = entryPlan?.to;
	const end = async (): Promise<RenameSettle> => {
		await runtime.endWrite(entry.id, { key: null, receipt: null }, clock.now());
		return { block: null, warnings: [], toTell: null };
	};
	const block = async (
		current: string | null,
		warnings: readonly Diagnostic[] = [],
	): Promise<RenameSettle> => {
		const at = clock.now();
		await runtime.blockWrite(entry.id, current, at);
		return {
			block: { currentRevision: current, blockedAt: at.toISOString() },
			warnings,
			toTell: null,
		};
	};
	if (typeof to !== "string") return end();
	if (typeof entryPlan?.temp === "string") {
		return settleInPlace(ports, project, entry, { to, temp: entryPlan.temp }, { end, block });
	}
	const there = await content.documentRevision(project.path, to);
	if (there.kind === "missing") return end();
	if (there.kind !== "read" || there.revision !== entry.newRevision) {
		return block(there.kind === "read" ? there.revision : null);
	}
	const left = await content.documentRevision(project.path, entry.file);
	if (left.kind === "missing") {
		// Killed after the last step, `from`'s removal, before the entry ended: the move is told now, so the watcher
		// takes the removal as ShipFR's own. The referrers it rewrote aren't in the entry, so they aren't told again.
		// Only when no file still links `from`, though: links left mean the rename never reached its last step, so
		// someone else removed `from` (or a referrer was skipped), and `to` is told as a new document. A `to` that
		// isn't found as a document in a mount is told by no event: the watcher reports what it sees.
		const shown = await findDocument(content, project, to);
		if (shown.kind === "found") {
			const still = await planRename(content, project, { from: entry.file, to }, true);
			const finished = still.ok && still.value.referrers.length === 0;
			publish(ports.events, {
				kind: "document.changed",
				origin: "shipfr",
				project: { uid: project.uid, key: project.key, path: project.path },
				issue: null,
				document: {
					path: to,
					mount: shown.mount.key,
					previous_path: finished ? entry.file : null,
				},
				revision: there.revision,
				fields: null,
			});
		}
		return end();
	}
	const planned = await planRename(content, project, { from: entry.file, to }, true);
	if (!planned.ok) return block(left.kind === "read" ? left.revision : null);
	const fromRevision =
		entry.expectedRevision !== null && planned.value.fromRevision === entry.expectedRevision
			? planned.value.fromRevision
			: // `from` changed after the kill: its links are finished, and it stays.
				"";
	let done: CarriedOut;
	try {
		done = await carryOut(ports, project, { ...planned.value, fromRevision });
	} catch (error) {
		// Anything else the store refuses: blocked, both paths kept, rather than every later write failing.
		if (!(error instanceof PortFailure)) throw error;
		return block(left.kind === "read" ? left.revision : null);
	}
	const warnings = await reportRename(ports, project, planned.value, done, {
		revision: there.revision,
		actor: null,
	});
	if (!done.removed) {
		// A kept `from` stays blocked, so it is seen even when no answer carries these warnings.
		const kept = await content.documentRevision(project.path, entry.file);
		return block(kept.kind === "read" ? kept.revision : null, warnings);
	}
	return keepToTell(ports, entry, to, warnings, end);
}

/**
 * Ends a settled rename's entry, or, with warnings, replaces it by one that keeps them until a write's answer carries
 * them (`isToTell`).
 */
async function keepToTell(
	ports: RenamePorts,
	entry: InterruptedWrite,
	to: string,
	warnings: readonly Diagnostic[],
	end: () => Promise<RenameSettle>,
): Promise<RenameSettle> {
	const { runtime, clock } = ports;
	if (warnings.length === 0) return end();
	// Kept until a write's answer carries them: the new entry is made before this one ends, so a kill between the two
	// loses nothing.
	const toTell = await runtime.beginWrite({
		projectUid: entry.projectUid,
		operation: "doc.rename",
		key: null,
		issueUid: null,
		issueId: null,
		file: entry.file,
		expectedRevision: entry.expectedRevision,
		newRevision: entry.newRevision,
		temps: [],
		planned: { to, warnings } satisfies RenameEntryPlan,
		startedAt: clock.now().toISOString(),
	});
	await runtime.endWrite(entry.id, { key: null, receipt: null }, clock.now());
	return { block: null, warnings, toTell };
}

/**
 * Settles a case-only rename a process left open (ADR 0027): `from` and `to` are one file on this volume, moved
 * through the hidden name `temp`, so the file is found by where it is:
 * - at `temp` with the revision it had: killed between the two moves, so it is moved on to `to` and the rename
 *   finished; a `temp` changed since, or a `to` someone made meanwhile, leaves it there and the entry `blocked`;
 * - its folder lists it under `from`'s name: killed before the first move, so nothing was written and it is over;
 * - listed under `to`'s name: killed after the moves, so the links still leading to `from` are rewritten;
 * - gone, or anything else: over when gone, else `blocked`, with nothing written.
 */
async function settleInPlace(
	ports: RenamePorts,
	project: ProjectDetail,
	entry: InterruptedWrite,
	names: { readonly to: string; readonly temp: string },
	settle: {
		readonly end: () => Promise<RenameSettle>;
		readonly block: (current: string | null) => Promise<RenameSettle>;
	},
): Promise<RenameSettle> {
	const { content } = ports;
	const { to, temp } = names;
	const { end, block } = settle;
	const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
	const parked = await content.documentRevision(project.path, temp);
	if (parked.kind === "read") {
		if (parked.revision !== entry.expectedRevision) return block(parked.revision);
		const mount = writableMount(project, to);
		if (!mount.ok) return block(parked.revision);
		const moved = await refusedAs(
			content.moveDocument(
				project.path,
				{ mount: mount.value.path, path: temp },
				to,
				parked.revision,
			),
		);
		if (moved.kind !== "moved") return block(parked.revision);
	} else if (parked.kind === "missing") {
		const here = await content.documentIdentity(project.path, to);
		if (here === null || here.listed === nameOf(entry.file)) return end();
		if (here.listed !== nameOf(to)) return block(null);
	} else {
		return block(null);
	}
	const planned = await planRename(content, project, { from: entry.file, to }, true);
	if (!planned.ok) return block(null);
	let done: CarriedOut;
	try {
		done = await carryOut(ports, project, { ...planned.value, fromRevision: "", inPlace: true });
	} catch (error) {
		if (!(error instanceof PortFailure)) throw error;
		return block(null);
	}
	const now = await content.documentRevision(project.path, to);
	const warnings = await reportRename(ports, project, planned.value, done, {
		revision: now.kind === "read" ? now.revision : (entry.newRevision ?? ""),
		actor: null,
	});
	return keepToTell(ports, entry, to, warnings, end);
}
