import {
	deleteCharBackward,
	deleteCharForward,
	redo,
	redoDepth,
	undo,
	undoDepth,
} from "@codemirror/commands";
import { EditorSelection, EditorState, type Extension, type StateCommand } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
	bytesOf,
	hash,
	type Random,
	random,
	type Sample,
	samples,
} from "../../../test/markdown-samples.ts";
import {
	backspace,
	deleteForward,
	enter,
	indentItem,
	lineBreak,
	outdentItem,
	toggleTaskAt,
} from "../src/editor/editing.ts";
import {
	blankLine,
	copyLinesDown,
	copyLinesUp,
	deleteLines,
	moveLinesDown,
	moveLinesUp,
} from "../src/editor/lines.ts";
import { draw } from "../src/editor/live-view.ts";
import { writing } from "../src/editor/markdown-editor.ts";
import {
	breakCell,
	enterCell,
	leaveTable,
	nextCell,
	wholeLines,
} from "../src/editor/table-editing.ts";
import { cellsOf, placeIn, tablesOf, tableWrong } from "./table-reading.ts";

/**
 * The byte check (SHIP-224.1 AC-2): seeded edits, as keys make them, over every sample. What the file may hold after
 * each is worked out here, from its text before the edit and the cursor's place, and never read from what the editor
 * says it changed. At the end everything is undone, and the file must be the original again.
 */

const SEED = Number(process.env.SHIPFR_EDITOR_SEED ?? 2241);
/** Edits for each file; more for a longer run: `SHIPFR_EDITOR_EDITS=400 pnpm vitest run --project web editor-bytes`. */
const EDITS = Number(process.env.SHIPFR_EDITOR_EDITS ?? 40);

/** A longer run has the time its edits need. */
const TIMEOUT = Math.max(5_000, EDITS * 100);

export interface Failure {
	readonly file: string;
	readonly edit: string;
	readonly why: string;
	readonly before: string;
	readonly after: string;
}

interface Made {
	readonly state: EditorState;
	readonly name: string;
	/** What was selected, and what was typed over it. */
	readonly from: number;
	readonly to: number;
	readonly typed?: string;
	/** What is wrong with the text after the edit; null when it is what the edit may give. */
	readonly wrong: (before: string, after: string) => string | null;
}

/** What a command gives. The two stock ones that ask for a view read only its state. */
function run(state: EditorState, command: StateCommand | typeof deleteCharBackward): EditorState {
	let next = state;
	(command as StateCommand)({
		state,
		dispatch: (tr) => {
			next = tr.state;
		},
	});
	return next;
}

/** The commands of one key, in the order the editor asks them. */
const firstOf =
	(...commands: readonly StateCommand[]): StateCommand =>
	(target) =>
		commands.some((command) => command(target));

const lineStart = (text: string, at: number): number =>
	at === 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1;
/** Where the line at `at` ends, before its break. */
function lineEnd(text: string, at: number): number {
	const lf = text.indexOf("\n", at);
	if (lf < 0) return text.length;
	return lf > at && text[lf - 1] === "\r" ? lf - 1 : text[lf] === "\n" ? lf : text.length;
}

/** The line break in use at a place: its own line's, else that of the line before, else LF. */
function breakAt(text: string, at: number): string {
	const lf = text.indexOf("\n", at);
	const end = lf >= 0 ? lf : text.lastIndexOf("\n", at - 1);
	return end > 0 && text[end - 1] === "\r" ? "\r\n" : "\n";
}

const exactly =
	(wanted: string) =>
	(_before: string, after: string): string | null =>
		after === wanted ? null : "the text isn't what the key gives";

/** What was put in at `from` in place of what was there up to `to`; null when anything else changed. */
function insertedAt(before: string, after: string, from: number, to: number): string | null {
	const tail = before.length - to;
	const fits =
		after.length >= from + tail &&
		after.startsWith(before.slice(0, from)) &&
		after.endsWith(before.slice(to));
	return fits ? after.slice(from, after.length - tail) : null;
}

const MARKS =
	/^(?:[ \t>]|#{1,6}(?=[ \t]|$)|(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)|\[[ xX]\](?=[ \t]|$))*/;
const breaks = /\r?\n/;
const withoutMarks = (line: string): string => line.replace(MARKS, "");
const withoutIndent = (line: string): string => line.replace(/^[ \t>]*/, "");

/**
 * An edit of one line's marks: the words stay as they were, in order; the lines above are the same bytes; those below
 * have only their indent changed; and only blank lines came or went. `at` is the line, from 0, and `joined` how many
 * lines up or down it may have been joined to.
 */
function onlyMarks(before: string, after: string, at: number, joined: number): string | null {
	const text = (all: string): string => all.split(breaks).map(withoutMarks).join("");
	if (text(before) !== text(after)) return "the words changed";
	const old = before.split("\n");
	const now = after.split("\n");
	const top = Math.max(0, at - joined);
	for (let line = 0; line < top; line++) if (old[line] !== now[line]) return "a line above changed";
	const filled = (lines: string[]): string[] =>
		lines.map((line) => line.replace(/\r$/, "")).filter((line) => withoutIndent(line) !== "");
	const below = filled(old.slice(at + 1 + joined)).map(withoutIndent);
	const kept = filled(now).map(withoutIndent);
	if (below.length > 0 && kept.slice(-below.length).join("\n") !== below.join("\n"))
		return "a line below lost more than its indent";
	return null;
}

const either =
	(...rules: readonly ((before: string, after: string) => string | null)[]) =>
	(before: string, after: string): string | null => {
		let why: string | null = null;
		for (const rule of rules) {
			why = rule(before, after);
			if (why === null) return null;
		}
		return why;
	};

/** The rules every edit keeps, whatever it did. */
function endings(before: string, after: string): string | null {
	const bareLf = /(^|[^\r])\n/;
	const crlf = before.includes("\r\n") && !bareLf.test(before);
	if (crlf && bareLf.test(after)) return "a CRLF file got a bare LF";
	if (before.includes("\n") && !before.includes("\r") && after.includes("\r"))
		return "an LF file got a CR";
	if (/\r(?!\n)/.test(after) && !/\r(?!\n)/.test(before)) return "a CR lost its LF";
	return null;
}

const TYPED = [
	"x",
	"word",
	" ",
	"é",
	"👍",
	"|",
	"*",
	"#",
	"- ",
	"日本",
	"`",
	"\n",
	"a\nb",
	"\r\n",
	"\\",
];
/** Whole rows, as a person copies them out of a table or a file. */
const ROWS = ["| p | q |\n", "| p |\n| - |\n| q |\n", "p | q |\n| r | s", "| p | q | r | s | t |"];

/** One edit as a person makes it: a place or a selection first, by the editor's own rules, then a key. */
function edit(start: EditorState, rnd: Random): Made | null {
	const before = start.doc.toString();
	const { length } = before;
	// Most of the corpus is frontmatter: most edits go to the text after it, and some to where marks are.
	const body = /^---\r?\n[\s\S]*?\n---\r?\n/.exec(before)?.[0].length ?? 0;
	let at = rnd.int(4) === 0 ? rnd.int(length + 1) : body + rnd.int(length - body + 1);
	if (rnd.int(2) === 0) {
		const marks = [
			...before.slice(body).matchAll(/^[ \t>]*(?:[-*+]|\d+[.)]|#+|>)[ \t]+(?:\[[ xX]\] )?/gm),
		];
		const mark = marks.length === 0 ? undefined : rnd.pick(marks);
		if (mark !== undefined)
			at = Math.min(length, body + mark.index + mark[0].length + rnd.int(3) * rnd.int(8));
	}
	const cells = rnd.int(3) === 0 ? cellsOf(before) : [];
	if (cells.length > 0) at = placeIn(before, rnd.pick(cells), rnd);
	const whole = (place: number): number =>
		/[\uDC00-\uDFFF]/.test(before[place] ?? "") ? place + 1 : place;
	at = whole(at);
	const other =
		rnd.int(4) === 0
			? whole(
					Math.min(
						length,
						at + rnd.pick([0, 5, 30, cells.length > 0 ? 300 : 30]) * rnd.int(2) + rnd.int(30),
					),
				)
			: at;
	const state = start.update({
		selection: EditorSelection.single(at, other),
		userEvent: "select.pointer",
	}).state;
	const { from, to } = state.selection.main;
	const caret = from === to;
	const line = before.slice(0, from).split("\n").length - 1;
	const newline = breakAt(before, from);
	const put = (text: string): string => before.slice(0, from) + text + before.slice(to);

	const made = ((): Omit<Made, "from" | "to"> | null => {
		switch (rnd.int(cells.length > 0 ? 16 : 15)) {
			case 0:
			case 1:
			case 2: {
				const text = rnd.pick(TYPED);
				return {
					state: state.update({
						changes: { from, to, insert: state.toText(text) },
						selection: EditorSelection.cursor(from + text.length),
						userEvent: "input.type",
					}).state,
					name: "type",
					typed: text,
					wrong: exactly(put(text.replace(/\r?\n/g, newline))),
				};
			}
			case 15: {
				// In a table: beside one or in plain text, pasted rows are text as any other.
				if (cells.length === 0 || !caret) return null;
				const text = rnd.pick(ROWS);
				return {
					state: state.update({
						changes: { from, to, insert: state.toText(text) },
						selection: EditorSelection.cursor(from + text.length),
						userEvent: "input.paste",
					}).state,
					name: "paste rows",
					typed: text,
					wrong: exactly(put(text.replace(/\r?\n/g, newline))),
				};
			}
			case 3: {
				if (caret) return null;
				return {
					state: state.update({
						changes: { from, to },
						selection: { anchor: from },
						userEvent: "delete.selection",
					}).state,
					name: "delete a selection",
					wrong: exactly(put("")),
				};
			}
			case 4:
			case 5: {
				if (!caret) return null;
				const own = run(state, backspace);
				return {
					state: own === state ? run(state, deleteCharBackward) : own,
					name: "Backspace",
					wrong: either(
						(old, now) => {
							const gone = old.length - now.length;
							const size = old.slice(0, from).endsWith("\r\n") ? 2 : gone;
							return gone === size &&
								gone <= 20 &&
								now === old.slice(0, from - gone) + old.slice(from)
								? null
								: "more than one character is gone";
						},
						(old, now) => onlyMarks(old, now, line, 2),
					),
				};
			}
			case 6: {
				if (!caret) return null;
				const own = run(state, deleteForward);
				return {
					state: own === state ? run(state, deleteCharForward) : own,
					name: "Delete",
					wrong: either(
						(old, now) => {
							const gone = old.length - now.length;
							return gone <= 20 && now === old.slice(0, from) + old.slice(from + gone)
								? null
								: "more than one character is gone";
						},
						(old, now) => onlyMarks(old, now, line, 2),
					),
				};
			}
			case 7:
			case 8:
				return {
					state: run(state, firstOf(enterCell, enter)),
					name: "Enter",
					wrong: either(
						(old, now) => {
							const text = insertedAt(old, now, from, to);
							return text !== null &&
								/^(?:\r?\n[ \t>]*){1,2}(?:(?:[-*+]|\d{1,10}[.)])[ \t]+(?:\[ \] )?|`{3,}|~{3,})?$/.test(
									text,
								) &&
								text.replace(/\r?\n/g, "").length < 80
								? null
								: "Enter wrote more than a line's start";
						},
						(old, now) => (caret ? onlyMarks(old, now, line, 1) : "the selection isn't gone"),
					),
				};
			case 9:
				return {
					state: run(state, firstOf(breakCell, lineBreak)),
					name: "Shift+Enter",
					wrong: (old, now) => {
						const text = insertedAt(old, now, from, to);
						return text !== null && /^\\?\r?\n[ \t>]*$/.test(text)
							? null
							: "Shift+Enter wrote more than a line break";
					},
				};
			case 10: {
				let next = state;
				toggleTaskAt(
					state,
					(tr) => {
						next = tr.state;
					},
					from,
				);
				return {
					state: next,
					name: "check",
					wrong: (old, now) => {
						if (old === now) return null;
						let first = 0;
						while (old[first] === now[first]) first += 1;
						const flipped = /[xX]/.test(old[first] ?? "") ? " " : "x";
						return now === old.slice(0, first) + flipped + old.slice(first + 1) &&
							/\[[ xX]\]/.test(old.slice(first - 1, first + 2))
							? null
							: "more than one box changed";
					},
				};
			}
			case 11: {
				const end = lineEnd(before, to);
				return {
					state: run(state, firstOf(leaveTable, blankLine)),
					name: "Mod+Enter",
					wrong: exactly(
						before.slice(0, end) +
							breakAt(before, end) +
							(/^[ \t]*/.exec(before.slice(lineStart(before, to), end))?.[0] ?? "") +
							before.slice(end),
					),
				};
			}
			case 12:
			case 13: {
				const out = rnd.int(2) === 0;
				return {
					state: run(state, firstOf(nextCell(out), out ? outdentItem : indentItem)),
					name: out ? "Shift+Tab" : "Tab",
					wrong: (old, now) => {
						// The item may start above the cursor's line, where its text goes on.
						const strip = (all: string): string[] =>
							all
								.split(breaks)
								.map(withoutIndent)
								.filter((each) => each !== "");
						const a = strip(old);
						const b = strip(now);
						const changed = a.filter((each, at) => each !== b[at]);
						if (a.length !== b.length || changed.length > 1) return "more than the indent changed";
						const at = a.findIndex((each, index) => each !== b[index]);
						return at < 0 || b[at] === a[at]?.replace(/^\d+/, "1")
							? null
							: "the item's text changed";
					},
				};
			}
			default: {
				const [name, command] = rnd.pick([
					["delete a line", wholeLines("delete", deleteLines)],
					["copy a line", wholeLines("copy", copyLinesUp)],
					["copy a line", wholeLines("copy", copyLinesDown)],
					["move a line up", wholeLines("move", moveLinesUp)],
					["move a line down", wholeLines("move", moveLinesDown)],
				] as const);
				const lines = before.split(breaks);
				const last = before.slice(0, to).split("\n").length - 1;
				// A selection that ends at a line's start leaves that line out.
				const until = to > from && to === lineStart(before, to) ? last - 1 : last;
				const block = lines.slice(line, until + 1);
				const above = lines.slice(0, line);
				const below = lines.slice(until + 1);
				const wanted =
					name === "delete a line"
						? [...above, ...below]
						: name === "copy a line"
							? [...above, ...block, ...block, ...below]
							: name === "move a line up"
								? above.length === 0
									? lines
									: [...above.slice(0, -1), ...block, ...above.slice(-1), ...below]
								: below.length === 0
									? lines
									: [...above, ...below.slice(0, 1), ...block, ...below.slice(1)];
				return {
					state: run(state, command),
					name,
					wrong: (old, now) => {
						// Byte for byte, unless the file mixes its endings: there the lines are compared.
						const mixed = old.replaceAll("\r\n", "").includes("\n") && old.includes("\r\n");
						const same = mixed
							? now.split(breaks).join("\n") === wanted.join("\n")
							: now === wanted.join(newline);
						// It is refused only where it would cost a table, as a fence's last line moved over one does.
						const costs = tablesOf(wanted.join(newline)).length < tablesOf(old).length;
						return same || (now === old && costs) ? null : "the lines aren't those the key gives";
					},
				};
			}
		}
	})();
	return made === null ? null : { ...made, from, to };
}

export interface Report {
	readonly failures: Failure[];
	readonly edits: number;
	readonly changed: number;
}

/** Edits one file many times: half the edits start from the file as it was, half go on from the last one. */
export function check(sample: Sample, extensions: readonly Extension[], edits = EDITS): Report {
	const failures: Failure[] = [];
	const { name, text: original, bom, bytes } = sample;
	const open = (): EditorState => EditorState.create({ doc: original, extensions });
	let state = open();
	const fail = (edit: string, why: string, before: string): void => {
		failures.push({ file: name, edit, why, before, after: state.doc.toString() });
	};
	const saved = (): Buffer => bytesOf(state.doc.toString(), bom);
	if (!saved().equals(bytes)) fail("open", "opening and saving the file changes it", original);
	const rnd = random(SEED ^ hash(name));
	let made = 0;
	let changed = 0;
	for (let count = 0; count < edits; count++) {
		const start = rnd.int(2) === 0 ? open() : state;
		const before = start.doc.toString();
		let next: Made | null;
		try {
			next = edit(start, rnd);
			// Every text a person can reach is drawn, wherever the cursor is.
			if (next !== null) {
				const { doc, selection } = next.state;
				const { head } = selection.main;
				draw(next.state, { from: head, to: Math.min(doc.length, head + 400) }, "touched");
			}
		} catch (error) {
			fail("any", `the edit threw: ${String(error)}`, before);
			continue;
		}
		if (next === null) continue;
		state = next.state;
		made += 1;
		const after = state.doc.toString();
		if (after !== before) changed += 1;
		const { from, to, typed = "" } = next;
		const why =
			tableWrong({ before, after, from, to, typed, key: next.name }, next.wrong) ??
			endings(before, after);
		if (why !== null) fail(`${next.name} ${from}-${to}`, why, before);
	}
	const end = state.doc.toString();
	while (undoDepth(state) > 0) state = run(state, undo);
	if (!saved().equals(bytes)) fail("undo", "undoing everything isn't the original file", original);
	while (redoDepth(state) > 0) state = run(state, redo);
	if (state.doc.toString() !== end) fail("redo", "redoing everything isn't the edited file", end);
	return { failures, edits: made, changed };
}

/** A failure where its text differs, to read in the test's output. */
export function told({ file, edit, why, before, after }: Failure): string {
	let at = 0;
	while (at < before.length && before[at] === after[at]) at += 1;
	const near = (text: string): string => JSON.stringify(text.slice(Math.max(0, at - 40), at + 50));
	return `${file}: ${edit}: ${why} (seed ${SEED})\n  before ${near(before)}\n  after  ${near(after)}`;
}

/** How many files the property test is split into, so they run at the same time. */
const PARTS = 4;

/** How many tests a part's files are split into: each stays well under a test's 5 s on a loaded machine. */
export const HALVES = [0, 1];

/** One part of the property test (`editor-bytes-1.test.ts` to `-4`). */
export function bytesPart(part: number): void {
	const own = samples().filter((_, at) => at % PARTS === part - 1);
	describe(`edits change only what was typed, part ${part} of ${PARTS}`, () => {
		it.each(HALVES)(
			`${EDITS} edits in each file, seed ${SEED}, half %i`,
			{ timeout: TIMEOUT },
			(half) => {
				const files = own.filter((_, at) => at % HALVES.length === half);
				const reports = files.map((file) => check(file, writing));
				const failures = reports.flatMap((report) => report.failures);
				expect(failures.slice(0, 5).map(told)).toEqual([]);
				// The edits really happen: a check whose keys do nothing would pass too.
				const changed = reports.reduce((sum, report) => sum + report.changed, 0);
				expect(changed).toBeGreaterThan((files.length * EDITS) / 2);
			},
		);
	});
}
