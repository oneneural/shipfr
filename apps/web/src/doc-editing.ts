import type { DocumentDetail, MountView, ProjectSummary } from "@shipfr/contracts";
import { isArchived } from "./state.ts";

/**
 * Editing a document's source in the browser (SHIP-305.5, ADR 0020): the draft and its rules, kept pure so they are
 * tested without a page. The editor holds its own text; a read of the document (a live event refetches it) never
 * replaces text the person hasn't saved (AC-5): it is offered as theirs.
 */

/** A version of the document as the editor sees it: its source with LF line breaks, and the revision it was read at. */
export interface DocVersion {
	readonly source: string;
	readonly revision: string;
}

/** Where the draft is with saving. */
type DraftPhase =
	| { readonly kind: "editing" }
	| { readonly kind: "saving" }
	| { readonly kind: "saved"; readonly at: number }
	| { readonly kind: "failed"; readonly message: string; readonly lost: boolean }
	/** A save was refused because the file changed since: theirs is shown beside the person's text. */
	| { readonly kind: "conflict" }
	/** The file was removed or moved while it was being edited. */
	| { readonly kind: "gone" }
	/** The document can no longer be written here: its mount or its project became read-only. */
	| { readonly kind: "read_only"; readonly message: string };

export interface Draft {
	/** What the text was opened or last saved from: its source is what "unsaved" compares with, its revision what a save sends. */
	readonly base: DocVersion;
	/** The editor's text. */
	readonly text: string;
	/** A newer version on disk the person hasn't taken yet; null when there is none. */
	readonly theirs: DocVersion | null;
	readonly phase: DraftPhase;
}

/** Why a save didn't land. */
export type SaveRefusal =
	| { readonly kind: "conflict"; readonly theirs: DocVersion }
	| { readonly kind: "gone" }
	| { readonly kind: "read_only"; readonly message: string }
	| { readonly kind: "failed"; readonly message: string; readonly lost: boolean };

/**
 * Text as the editor holds it: CRLF read as LF (the service writes the file's own line endings back, and keeps those
 * of the lines left alone). A lone CR stays, as text.
 */
export function editorText(text: string): string {
	return text.replace(/\r\n/g, "\n");
}

/** A document's source as the editor shows it: the frontmatter as it is in the file, then the body. */
export function versionOf(document: DocumentDetail): DocVersion {
	return {
		source: editorText((document.frontmatter_source ?? "") + document.body),
		revision: document.revision,
	};
}

export function openDraft(version: DocVersion): Draft {
	return { base: version, text: version.source, theirs: null, phase: { kind: "editing" } };
}

/** Whether the editor holds text that isn't in the file it was opened or last saved from. */
export function isDirty(draft: Draft): boolean {
	return draft.text !== draft.base.source;
}

/** The draft's steps: each answers a new draft, or the same one when nothing changes. */
export const draftStep = {
	/** The person typed. */
	edit(draft: Draft, text: string): Draft {
		if (text === draft.text) return draft;
		const phase: DraftPhase =
			draft.phase.kind === "saving" ||
			draft.phase.kind === "conflict" ||
			draft.phase.kind === "gone"
				? draft.phase
				: draft.phase.kind === "read_only"
					? draft.phase
					: { kind: "editing" };
		return { ...draft, text, phase };
	},

	/**
	 * The document was read again (a live event, or after a refusal). With no unsaved text the editor takes it; with
	 * unsaved text it is offered as theirs, never put in place of the person's (AC-5).
	 */
	read(read: Draft, version: DocVersion): Draft {
		// A file that reads again after it was gone (restored, or moved back) can be saved again.
		const draft: Draft =
			read.phase.kind === "gone" ? { ...read, phase: { kind: "editing" } } : read;
		if (version.revision === draft.base.revision) {
			return draft.theirs === null ? draft : { ...draft, theirs: null };
		}
		if (version.source === draft.text) {
			return { ...draft, base: version, theirs: null };
		}
		if (!isDirty(draft) && draft.phase.kind !== "saving") {
			return { ...draft, base: version, text: version.source, theirs: null };
		}
		if (draft.theirs?.revision === version.revision) return draft;
		return { ...draft, theirs: version };
	},

	saving(draft: Draft): Draft {
		return { ...draft, phase: { kind: "saving" } };
	},

	/** The save landed: `version` is the document as written. Text typed meanwhile stays, unsaved. */
	saved(draft: Draft, version: DocVersion, at: number): Draft {
		const theirs =
			draft.theirs === null || draft.theirs.revision === version.revision ? null : draft.theirs;
		return { ...draft, base: version, theirs, phase: { kind: "saved", at } };
	},

	refused(draft: Draft, refusal: SaveRefusal): Draft {
		switch (refusal.kind) {
			case "conflict":
				return { ...draft, theirs: refusal.theirs, phase: { kind: "conflict" } };
			case "gone":
				return { ...draft, phase: { kind: "gone" } };
			case "read_only":
				return { ...draft, phase: { kind: "read_only", message: refusal.message } };
			case "failed":
				return {
					...draft,
					phase: { kind: "failed", message: refusal.message, lost: refusal.lost },
				};
		}
	},

	/** Drops the person's text for theirs. */
	takeTheirs(draft: Draft): Draft {
		if (draft.theirs === null) return draft;
		return openDraft(draft.theirs);
	},

	/** Keeps the person's text, to be saved over theirs: the next save sends their revision. */
	keepMine(draft: Draft): Draft {
		if (draft.theirs === null) return draft;
		return { ...draft, base: draft.theirs, theirs: null, phase: { kind: "editing" } };
	},
};

/**
 * Why a document can't be edited here, in a sentence; null when it can: its mount says it isn't editable (ADR 0017),
 * or its project is archived, of a newer format, invalid or unavailable (core's writable-project rule).
 */
export function editBlock(
	project: Pick<ProjectSummary, "state" | "archived_at">,
	mount: Pick<MountView, "key" | "editable"> | undefined,
): string | null {
	if (isArchived(project))
		return "Read-only: the project is archived, so ShipFR doesn't write its files.";
	switch (project.state) {
		case "read_only":
			return "Read-only: the project uses a newer file format than this ShipFR, so its files aren't written.";
		case "invalid":
			return "Read-only: the project's descriptor has problems, so ShipFR won't write its files until they are fixed.";
		case "missing":
			return "Read-only: the project's folder is unavailable.";
		case "ok":
			break;
	}
	if (mount === undefined) return "Read-only: ShipFR can't tell which mount holds this document.";
	if (mount.editable === false) {
		return `Read-only: mount \`${mount.key}\` isn't editable (\`editable: false\` in .shipfr/project.md), so ShipFR doesn't write it.`;
	}
	return null;
}

/**
 * The text the preview renders: the source without its frontmatter block (an opening `---` line and the next `---`
 * line), as the document view shows the body. It approximates ShipFR's own reading; the saved view is the truth.
 */
export function previewText(source: string): string {
	const lines = source.split("\n");
	if (lines[0]?.trimEnd() !== "---") return source;
	const close = lines.findIndex((line, at) => at > 0 && /^(---|\.\.\.)\s*$/.test(line));
	if (close < 0) return source;
	return lines.slice(close + 1).join("\n");
}

/** One line of the conflict view: in both texts, only in theirs, or only in the person's. */
export interface DiffLine {
	readonly kind: "same" | "theirs" | "mine";
	readonly text: string;
}

// Past this many cells the longest-common-subsequence table is too big: the view compares the ends only.
const DIFF_CELLS = 4_000_000;

/** Their text against the person's, line by line: what only theirs has comes before what only the person's has. */
export function lineDiff(theirs: string, mine: string): DiffLine[] {
	const a = theirs.split("\n");
	const b = mine.split("\n");
	let head = 0;
	while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
	let tail = 0;
	while (
		tail < a.length - head &&
		tail < b.length - head &&
		a[a.length - 1 - tail] === b[b.length - 1 - tail]
	) {
		tail += 1;
	}
	const same = (text: string): DiffLine => ({ kind: "same", text });
	const out: DiffLine[] = a.slice(0, head).map(same);
	const midA = a.slice(head, a.length - tail);
	const midB = b.slice(head, b.length - tail);
	if (midA.length * midB.length > DIFF_CELLS) {
		for (const text of midA) out.push({ kind: "theirs", text });
		for (const text of midB) out.push({ kind: "mine", text });
	} else {
		out.push(...middle(midA, midB));
	}
	for (const text of a.slice(a.length - tail)) out.push(same(text));
	return out;
}

function middle(a: readonly string[], b: readonly string[]): DiffLine[] {
	const n = a.length;
	const m = b.length;
	const width = m + 1;
	// lengths[i * width + j]: the longest common subsequence of a[i..] and b[j..].
	const lengths = new Uint32Array((n + 1) * width);
	for (let i = n - 1; i >= 0; i -= 1) {
		for (let j = m - 1; j >= 0; j -= 1) {
			lengths[i * width + j] =
				a[i] === b[j]
					? (lengths[(i + 1) * width + j + 1] ?? 0) + 1
					: Math.max(lengths[(i + 1) * width + j] ?? 0, lengths[i * width + j + 1] ?? 0);
		}
	}
	const out: DiffLine[] = [];
	const theirs: DiffLine[] = [];
	const mine: DiffLine[] = [];
	const flush = (): void => {
		out.push(...theirs.splice(0), ...mine.splice(0));
	};
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (a[i] === b[j]) {
			flush();
			out.push({ kind: "same", text: a[i] ?? "" });
			i += 1;
			j += 1;
		} else if ((lengths[(i + 1) * width + j] ?? 0) >= (lengths[i * width + j + 1] ?? 0)) {
			theirs.push({ kind: "theirs", text: a[i] ?? "" });
			i += 1;
		} else {
			mine.push({ kind: "mine", text: b[j] ?? "" });
			j += 1;
		}
	}
	for (; i < n; i += 1) theirs.push({ kind: "theirs", text: a[i] ?? "" });
	for (; j < m; j += 1) mine.push({ kind: "mine", text: b[j] ?? "" });
	flush();
	return out;
}

/** The file line a document's body starts on (ADR 0027): after its frontmatter's lines, when it has one. */
export function bodyLineOf(frontmatter: string | null): number {
	return frontmatter === null ? 1 : frontmatter.split("\n").length;
}

const ATX = /^ {0,3}#{1,6}(?:[ \t]|$)/;

/**
 * A heading as `appendDoc` names it (ADR 0027): its own line when it is an ATX heading, so core reads its text exactly
 * as it reads the document; a setext heading's text line with its level. With its file line, it names one heading.
 */
export function headingQuery(
	body: string,
	heading: { readonly line: number; readonly level: number; readonly text: string },
): string {
	const raw = body.split(/\r?\n/)[heading.line - 1] ?? heading.text;
	return ATX.test(raw) ? raw.trim() : `${"#".repeat(heading.level)} ${raw.trim()}`;
}
