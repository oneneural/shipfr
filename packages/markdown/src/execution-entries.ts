import { editSource } from "./edit-source.ts";
import { revisionOf } from "./revision.ts";

/** The kinds of entry an execution file holds (ADR 0014; `Workspace`, ADR 0030). */
export type ExecutionEntryKind =
	| "Progress"
	| "Handoff"
	| "Workspace"
	| "Resumed"
	| "Submitted"
	| "Ended";

/** One entry as written: its heading, its facts, its text and its level-3 fields, read without judging them. */
export interface ExecutionEntrySource {
	readonly kind: ExecutionEntryKind;
	/** The number after `Progress`, `Handoff`, `Workspace` or `Resumed`; null for `Submitted` and `Ended`. */
	readonly n: number | null;
	/** The heading's 1-based line in the body. */
	readonly line: number;
	/** The `- Label: value` lines right after the heading, in file order. */
	readonly facts: readonly (readonly [label: string, value: string])[];
	/** The Markdown up to the first level-3 heading, without blank lines at its start and end. */
	readonly text: string;
	/** Each level-3 heading and its Markdown, without blank lines at its start and end, in file order. */
	readonly fields: readonly (readonly [name: string, value: string])[];
}

/** An execution file's body as read: text before the first entry, the entries, and other level-2 headings. */
export interface ExecutionBody {
	readonly preamble: string;
	readonly entries: readonly ExecutionEntrySource[];
	/** Level-2 headings that are not entries, with their 1-based line in the body: kept, and not entries. */
	readonly unknown: readonly { readonly heading: string; readonly line: number }[];
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const ENTRY = /^(?:(Progress|Handoff|Workspace|Resumed) ([1-9]\d*)|(Submitted|Ended))$/;
const FACT = /^- ([A-Z][A-Za-z]*(?: [A-Za-z]+)*): (.*)$/;

interface Line {
	readonly text: string;
	/** True inside fenced code, the fence lines included. */
	readonly fenced: boolean;
	/** The ATX heading's level outside fenced code; 0 otherwise. */
	readonly level: number;
	/** The heading's text, for a heading. */
	readonly heading: string;
}

/** The body's lines, each marked as fenced or as a heading outside fences (CommonMark's fence rule). */
function linesOf(body: string): Line[] {
	const lines: Line[] = [];
	let fence: string | null = null;
	for (const text of body.split(/\r?\n/)) {
		const marker = FENCE.exec(text)?.[1];
		if (marker !== undefined) {
			const closes =
				fence !== null &&
				marker[0] === fence[0] &&
				marker.length >= fence.length &&
				text.trim() === marker;
			const opens = fence === null;
			if (opens) fence = marker;
			else if (closes) fence = null;
			lines.push({ text, fenced: true, level: 0, heading: "" });
			continue;
		}
		const atx = fence === null ? ATX.exec(text) : null;
		lines.push({
			text,
			fenced: fence !== null,
			level: atx === null ? 0 : (atx[1] as string).length,
			heading: atx === null ? "" : (atx[2] ?? ""),
		});
	}
	return lines;
}

/** Drops blank lines at the start and end and joins with LF. */
function trimmed(lines: readonly string[]): string {
	let start = 0;
	let end = lines.length;
	while (start < end && (lines[start] as string).trim() === "") start++;
	while (end > start && (lines[end - 1] as string).trim() === "") end--;
	return lines.slice(start, end).join("\n");
}

/**
 * Reads an execution file's body by ADR 0014's entry rules: an entry is a level-2 ATX heading of a known form outside
 * fenced code, running to the next level-1 or level-2 heading outside fenced code; inside it, the facts, the text up
 * to the first level-3 heading, then the level-3 fields. Lenient: what isn't an entry is kept and reported, never
 * refused. Pure.
 */
export function readExecutionBody(body: string): ExecutionBody {
	const lines = linesOf(body);
	const preamble: string[] = [];
	const unknown: { heading: string; line: number }[] = [];
	const found: { kind: ExecutionEntryKind; n: number | null; line: number; lines: Line[] }[] = [];
	// Where lines go: the preamble, an entry, or nowhere (after a level-1 or unknown level-2 heading).
	let into: Line[] | null = null;
	let beforeFirst = true;
	lines.forEach((line, index) => {
		if (line.level === 1 || line.level === 2) {
			const known = line.level === 2 ? ENTRY.exec(line.heading) : null;
			beforeFirst = false;
			if (known === null) {
				if (line.level === 2) unknown.push({ heading: line.heading, line: index + 1 });
				into = null;
				return;
			}
			const entry = {
				kind: (known[1] ?? known[3]) as ExecutionEntryKind,
				n: known[2] === undefined ? null : Number(known[2]),
				line: index + 1,
				lines: [] as Line[],
			};
			found.push(entry);
			into = entry.lines;
			return;
		}
		if (beforeFirst) preamble.push(line.text);
		else (into as Line[] | null)?.push(line);
	});
	return {
		preamble: trimmed(preamble),
		entries: found.map(({ kind, n, line, lines: inside }) => ({
			kind,
			n,
			line,
			...partsOf(inside),
		})),
		unknown,
	};
}

/**
 * One entry as written (ADR 0015's last handoff): from its heading at the body's 1-based `line` to the next level-1 or
 * level-2 heading outside fenced code, without blank lines at its end. Pure.
 */
export function entrySource(body: string, line: number): string {
	const lines = linesOf(body);
	const kept: string[] = [];
	for (let i = line - 1; i < lines.length; i++) {
		const current = lines[i] as Line;
		if (i > line - 1 && (current.level === 1 || current.level === 2)) break;
		kept.push(current.text);
	}
	return trimmed(kept);
}

function partsOf(lines: readonly Line[]): Pick<ExecutionEntrySource, "facts" | "text" | "fields"> {
	let i = 0;
	while (i < lines.length && (lines[i] as Line).text.trim() === "") i++;
	const facts: [string, string][] = [];
	for (; i < lines.length; i++) {
		const line = lines[i] as Line;
		const fact = line.fenced ? null : FACT.exec(line.text);
		if (fact === null) break;
		facts.push([fact[1] as string, (fact[2] as string).trim()]);
	}
	const text: string[] = [];
	for (; i < lines.length && (lines[i] as Line).level !== 3; i++)
		text.push((lines[i] as Line).text);
	const fields: [string, string[]][] = [];
	for (; i < lines.length; i++) {
		const line = lines[i] as Line;
		if (line.level === 3) fields.push([line.heading, []]);
		else fields.at(-1)?.[1].push(line.text);
	}
	return {
		facts,
		text: trimmed(text),
		fields: fields.map(([name, value]) => [name, trimmed(value)] as const),
	};
}

/** One entry to write: its heading (`Progress 1`, `Ended`), facts, text and fields, in the order to write them. */
export interface NewExecutionEntry {
	readonly heading: string;
	readonly facts: readonly (readonly [label: string, value: string])[];
	readonly text?: string;
	readonly fields?: readonly (readonly [name: string, value: string])[];
}

/**
 * One entry as ADR 0014 writes it, with LF newlines: the heading, a blank line, the facts, then the text and each
 * field after a blank line. Text and field values lose blank lines at their start and end; empty ones are left out.
 * The caller has checked the text (no heading of level 1 to 3, no open fence).
 */
export function formatExecutionEntry(entry: NewExecutionEntry): string {
	const parts = [`## ${entry.heading}`];
	if (entry.facts.length > 0) {
		parts.push(entry.facts.map(([label, value]) => `- ${label}: ${value}`).join("\n"));
	}
	const text = trimmed((entry.text ?? "").split(/\r?\n/));
	if (text !== "") parts.push(text);
	for (const [name, value] of entry.fields ?? []) {
		const shown = trimmed(value.split(/\r?\n/));
		if (shown !== "") parts.push(`### ${name}`, shown);
	}
	return `${parts.join("\n\n")}\n`;
}

/** What `appendExecutionEntry` gives: the new bytes and their revision, or why the frontmatter can't take the end. */
export type AppendEntryResult =
	| { readonly ok: true; readonly bytes: Uint8Array; readonly revision: string }
	| { readonly ok: false; readonly message: string };

const encoder = new TextEncoder();

/**
 * Appends one entry after the file's last byte: a newline first when the file doesn't end with one, then a blank
 * line, then the entry in the file's newline (the one ending its first line). Entries in `before` go first, each
 * after a blank line, in the same bytes (ADR 0030: a Workspace entry with the entry it goes with). With `end`, `ended_at` and `outcome`
 * are first inserted before the closing `---` (ADR 0014: the frontmatter changes once). Every other byte is kept.
 * Pure: returns new bytes and never writes.
 */
export function appendExecutionEntry(
	bytes: Uint8Array,
	input: {
		readonly entry: NewExecutionEntry;
		readonly before?: readonly NewExecutionEntry[];
		readonly end?: { readonly ended_at: string; readonly outcome: string };
	},
): AppendEntryResult {
	let base = bytes;
	if (input.end !== undefined) {
		const edited = editSource(bytes, {
			fields: [
				{ key: "ended_at", value: input.end.ended_at, quote: true },
				{ key: "outcome", value: input.end.outcome },
			],
			expectedRevision: revisionOf(bytes),
		});
		if (!edited.ok) {
			const { error } = edited;
			return {
				ok: false,
				message:
					"message" in error
						? error.message
						: "diagnostics" in error
							? (error.diagnostics[0]?.message ?? error.code)
							: error.code,
			};
		}
		base = edited.bytes;
	}
	const newline = newlineOf(base);
	const LF = 0x0a;
	const ends = base.length === 0 || base[base.length - 1] === LF;
	const entries = [...(input.before ?? []), input.entry]
		.map((entry) => formatExecutionEntry(entry).replaceAll("\n", newline))
		.join(newline);
	const tail = `${ends ? "" : newline}${newline}${entries}`;
	const added = encoder.encode(tail);
	const out = new Uint8Array(base.length + added.length);
	out.set(base, 0);
	out.set(added, base.length);
	return { ok: true, bytes: out, revision: revisionOf(out) };
}

/** The newline ending the file's first line; LF when it has none. */
function newlineOf(bytes: Uint8Array): string {
	const lf = bytes.indexOf(0x0a);
	return lf > 0 && bytes[lf - 1] === 0x0d ? "\r\n" : "\n";
}

/** Agent text as read for ADR 0014's rules: its text and level-3 fields, and what would break the entries around it. */
export interface EntryText {
	/** The Markdown before the first level-3 heading outside fenced code, without blank lines at its start and end. */
	readonly text: string;
	/** Each level-3 heading outside fenced code (its 1-based line) and its Markdown, trimmed as `text`. */
	readonly fields: readonly {
		readonly name: string;
		readonly line: number;
		readonly value: string;
	}[];
	/** Every ATX heading outside fenced code: its level and 1-based line. */
	readonly headings: readonly { readonly level: number; readonly line: number }[];
	/** The 1-based lines of setext heading underlines (`===` or `---` under a paragraph line). */
	readonly setext: readonly number[];
	/** The 1-based line of a code fence that is never closed; null when every fence closes. */
	readonly openFence: number | null;
}

const SETEXT = /^ {0,3}(?:=+|-+)[ \t]*$/;
/** A line that can't be a paragraph's last line before a setext underline: a list item, a quote, an indented code line. */
const NOT_PARAGRAPH = /^(?: {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)| {0,3}>| {4}|\t)/;

/**
 * Reads text an agent sends for an execution entry (ADR 0014): split at level-3 headings outside fenced code into the
 * text and fields, with the ATX headings, setext underlines and an unclosed fence it holds, so core can refuse text
 * that would break the entries around it. Lines count from 1 in the text as given. Pure.
 */
export function readEntryText(input: string): EntryText {
	const lines = linesOf(input);
	const headings: { level: number; line: number }[] = [];
	const setext: number[] = [];
	// The open fence's marker and line, by the rule `linesOf` applies.
	let fence: { readonly marker: string; readonly line: number } | null = null;
	const text: string[] = [];
	const fields: { name: string; line: number; lines: string[] }[] = [];
	lines.forEach((line, index) => {
		const n = index + 1;
		const marker = FENCE.exec(line.text)?.[1];
		if (marker !== undefined) {
			if (fence === null) fence = { marker, line: n };
			else if (
				marker[0] === fence.marker[0] &&
				marker.length >= fence.marker.length &&
				line.text.trim() === marker
			) {
				fence = null;
			}
		}
		if (line.level > 0) headings.push({ level: line.level, line: n });
		const previous = lines[index - 1];
		if (
			!line.fenced &&
			SETEXT.test(line.text) &&
			previous !== undefined &&
			!previous.fenced &&
			previous.level === 0 &&
			previous.text.trim() !== "" &&
			!SETEXT.test(previous.text) &&
			!NOT_PARAGRAPH.test(previous.text)
		) {
			setext.push(n);
		}
		if (line.level === 3) {
			fields.push({ name: line.heading, line: n, lines: [] });
			return;
		}
		(fields.at(-1)?.lines ?? text).push(line.text);
	});
	return {
		text: trimmed(text),
		fields: fields.map(({ name, line, lines: value }) => ({ name, line, value: trimmed(value) })),
		headings,
		setext,
		openFence: (fence as { readonly line: number } | null)?.line ?? null,
	};
}
