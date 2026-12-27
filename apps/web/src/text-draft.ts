/**
 * A text a person edits in the browser and saves at the revision it was read at (SHIP-305.5, ADR 0020): a document's
 * source, an issue's description. The draft and its rules, kept pure so they are tested without a page. The editor
 * holds its own text; a read of the file (a live event refetches it) never replaces text the person hasn't saved: it
 * is offered as theirs.
 */

/** A version of the text as the editor sees it: with LF line breaks, and the revision it was read at. */
export interface TextVersion {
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
	/** It can no longer be written here: a document's mount, or the project, became read-only. */
	| { readonly kind: "read_only"; readonly message: string };

export interface Draft {
	/** What the text was opened or last saved from: its source is what "unsaved" compares with, its revision what a save sends. */
	readonly base: TextVersion;
	/** The editor's text. */
	readonly text: string;
	/** A newer version on disk the person hasn't taken yet; null when there is none. */
	readonly theirs: TextVersion | null;
	readonly phase: DraftPhase;
}

/** Why a save didn't land. */
export type SaveRefusal =
	| { readonly kind: "conflict"; readonly theirs: TextVersion }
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

export function openDraft(version: TextVersion): Draft {
	return { base: version, text: version.source, theirs: null, phase: { kind: "editing" } };
}

/** Whether the editor holds text that isn't in the file it was opened or last saved from. */
export function isDirty(draft: Draft): boolean {
	return draft.text !== draft.base.source;
}

/** A conflict is over once theirs is no longer another text. */
function settled(phase: DraftPhase): DraftPhase {
	return phase.kind === "conflict" ? { kind: "editing" } : phase;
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
	 * The text was read again (a live event, or after a refusal). With no unsaved text the editor takes it; with
	 * unsaved text it is offered as theirs, never put in place of the person's (AC-5).
	 */
	read(read: Draft, version: TextVersion): Draft {
		// A file that reads again after it was gone (restored, or moved back) can be saved again.
		const draft: Draft =
			read.phase.kind === "gone" ? { ...read, phase: { kind: "editing" } } : read;
		if (version.revision === draft.base.revision) {
			const same = version.source === draft.base.source;
			if (same) return draft.theirs === null ? draft : { ...draft, theirs: null };
			// The same file, read as less than was sent: a code block closed in it gave its sections back.
			return {
				...draft,
				base: version,
				text: isDirty(draft) ? draft.text : version.source,
				theirs: null,
			};
		}
		// Another part of the file changed, not this text: a save goes over the new revision.
		if (version.source === draft.base.source || version.source === draft.text) {
			return { ...draft, base: version, theirs: null, phase: settled(draft.phase) };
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

	/** The save landed: `version` is the text as the file has it now. Text typed meanwhile stays, unsaved. */
	saved(draft: Draft, version: TextVersion, at: number): Draft {
		const theirs =
			draft.theirs === null ||
			draft.theirs.revision === version.revision ||
			draft.theirs.source === version.source
				? null
				: draft.theirs;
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
