import { redo, undo, undoDepth } from "@codemirror/commands";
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
	type BlockKind,
	codeBlock,
	insertBlock,
	type NewBlock,
	setBlock,
	setQuote,
} from "../src/editor/blocks.ts";
import { toggleTaskTree } from "../src/editor/editing.ts";
import { type InlineKind, setLink, toggleInline } from "../src/editor/inline.ts";
import { writing } from "../src/editor/markdown-editor.ts";
import type { Failure } from "./editor-bytes.ts";
import { HALVES } from "./editor-bytes.ts";
import { bodyOf, type Letter, lettersOf } from "./markdown-reading.ts";
import { cellsOf, placeIn, TABLE_COMMANDS } from "./table-reading.ts";

/**
 * The byte check of the formatting commands (SHIP-224.2 AC-2): each command, on seeded selections of every sample.
 * What it may have done is worked out here from the text before it: which characters may come and go, and what
 * another Markdown parser (micromark) reads in the text before and after. One undo must give every byte back.
 */

const SEED = Number(process.env.SHIPFR_EDITOR_SEED ?? 2242);
/** Commands for each file: `SHIPFR_EDITOR_EDITS=400 pnpm vitest run --project web editor-commands` runs more. */
const EDITS = Number(process.env.SHIPFR_EDITOR_EDITS ?? 12);
/** A longer run has the time its commands need. */
const TIMEOUT = Math.max(10_000, EDITS * 1_000);

type Rule = (before: string, after: string, from: number, to: number) => string | null;

interface Tried {
	readonly name: string;
	readonly command: StateCommand;
	readonly wrong: Rule;
	readonly inTable?: true;
}

const withLetters = (letters: readonly Letter[]): string =>
	letters.map(({ char }) => char).join("");
const without = (list: readonly string[], drop: (each: string) => boolean): string =>
	list.filter((each) => !drop(each)).join(",");

/** The same characters in the same order when those a command may write are left out of both. */
const sameBut =
	(written: RegExp): ((before: string, after: string) => boolean) =>
	(before, after) =>
		before.replace(written, "") === after.replace(written, "");

/** From the first to the last character that differs, in the text before. */
function changed(before: string, after: string): { from: number; to: number } {
	let from = 0;
	while (from < before.length && before[from] === after[from]) from += 1;
	let tail = 0;
	const most = Math.min(before.length, after.length) - from;
	while (tail < most && before[before.length - 1 - tail] === after[after.length - 1 - tail])
		tail += 1;
	return { from, to: before.length - tail };
}

const TEXT = (letter: Letter): boolean =>
	!letter.blocks.some((block) => /^(?:code|html|thematicBreak|definition)$/.test(block));

/** Bold, italic, strikethrough or code, turned on or off. */
const inlineRule =
	(kind: InlineKind | "link", written: RegExp, on?: boolean): Rule =>
	(before, after, from, to) => {
		if (!sameBut(written)(before, after)) return "more than its marks changed";
		const old = lettersOf(before);
		const now = lettersOf(after);
		if (withLetters(old) !== withLetters(now)) return "the words changed";
		const own = (mark: string): boolean =>
			mark === kind ||
			(kind === "link" && mark.startsWith("link ")) ||
			(kind === "code" && mark === "address");
		const has = (letter: Letter | undefined): boolean => letter?.marks.some(own) ?? false;
		const inside = ({ at }: Letter): boolean => at !== null && at >= from && at < to;
		const wholes = new Set(
			old.flatMap(({ whole }) =>
				whole !== null && whole.from < to && whole.to > from ? [whole.from] : [],
			),
		);
		const picked = old.filter((letter) => inside(letter) && TEXT(letter));
		const wanted = on ?? !picked.every(has);
		for (let index = 0; index < old.length; index++) {
			const a = old[index];
			const b = now[index];
			if (a === undefined || b === undefined) return "a letter is gone";
			if (a.blocks.join() !== b.blocks.join()) return `a block changed at ${a.char}`;
			if (without(a.marks, own) !== without(b.marks, own))
				return `another mark changed at ${a.char}`;
			// What is formatted whole, and letters whose place isn't known, may go with the ones beside them.
			if (a.at === null || (a.whole !== null && wholes.has(a.whole.from))) continue;
			if (/^[[\]|!]$/.test(a.char) || inWiki(before, a.at)) continue;
			if (from === to || before.startsWith("\\\\", a.at)) continue;
			if (has(b) !== (inside(a) && TEXT(a) ? wanted : has(a)))
				return `${a.char} at ${a.at} is ${has(b) ? "" : "not "}${kind}`;
		}
		return null;
	};

const inWiki = (text: string, at: number): boolean => {
	const open = text.lastIndexOf("[[", at);
	return open >= 0 && /^\[\[[^\]\n]*\]\]/.exec(text.slice(open))?.[0].length !== undefined
		? at < open + (/^\[\[[^\]\n]*\]\]/.exec(text.slice(open))?.[0].length ?? 0)
		: false;
};

const lineOf = (text: string, at: number): number => text.slice(0, at).split("\n").length - 1;

/** The blocks a selection touches: the lines selected, as a person counts them. */
function selectedLines(text: string, from: number, to: number): { first: number; last: number } {
	const first = lineOf(text, from);
	const last = lineOf(text, to);
	return { first, last: to > from && text[to - 1] === "\n" ? Math.max(first, last - 1) : last };
}

/** A command on whole blocks: only marks, indents and blank lines change, and no block that isn't selected. */
const blockRule =
	(
		written: RegExp,
		allowed: (a: readonly string[], b: readonly string[], levels: number) => boolean,
	): Rule =>
	(before, after, from, to) => {
		if (!sameBut(written)(before, after)) return "more than its marks changed";
		const { first, last } = selectedLines(before, from, to);
		const old = lettersOf(before);
		const now = lettersOf(after);
		if (withLetters(old) !== withLetters(now)) return "the words changed";
		const leaves = new Set<number>();
		for (const { leaf, block } of old)
			if (lineOf(before, block.to) >= first && lineOf(before, block.from) <= last) leaves.add(leaf);
		// An item with no text has no letters, so what is nested in it is found by its indent.
		before.split("\n").forEach((line, at) => {
			const mark = /^([\s>]*)(?:[-*+]|\d+[.)])(?:[ \t]+\[[ xX]\])?\s*$/.exec(line);
			if (mark === null || at < first || at > last) return;
			const next = old.find(({ block }) => lineOf(before, block.from) > at);
			if (next === undefined) return;
			const start = before.lastIndexOf("\n", next.block.from - 1) + 1;
			const indent = /^[\s>]*/.exec(before.slice(start))?.[0].length ?? 0;
			if (indent > (mark[1] ?? "").length && next.blocks.some((each) => each.startsWith("item")))
				leaves.add(next.leaf);
		});
		const least = Math.min(...leaves);
		const most = Math.max(...leaves);
		// A selected item takes along what is nested in it: all that is deeper than the least deep one selected.
		const depthOf = (letter: Letter | undefined): number =>
			letter?.blocks.filter((block) => block.startsWith("item")).length ?? 0;
		// An item selected with the ones it is nested in can lose a level with each of them.
		const depths = old.filter(({ leaf }) => leaves.has(leaf)).map(depthOf);
		const depth = Math.min(...depths.filter((each) => each > 0));
		const levels = Math.max(...depths) - Math.min(...depths) + 1;
		let nested = true;
		for (let index = 0; index < old.length; index++) {
			const a = old[index];
			const b = now[index];
			if (a === undefined || b === undefined) return "a letter is gone";
			if (a.marks.join() !== b.marks.join()) return `a mark changed at ${a.char}`;
			if (a.blocks.join() === b.blocks.join()) continue;
			if (a.leaf > most) nested &&= depthOf(a) >= depth;
			if (a.leaf < least || (a.leaf > most && !nested))
				return `a block that isn't selected changed: ${a.blocks} to ${b.blocks} at ${a.char}`;
			if (!allowed(a.blocks, b.blocks, levels))
				return `${a.blocks} became ${b.blocks} at ${a.char}`;
		}
		return null;
	};

const count = (blocks: readonly string[], start: string): number =>
	blocks.filter((block) => block.startsWith(start)).length;
const marksOnly = (a: readonly string[], b: readonly string[], levels: number): boolean => {
	const rest = (all: readonly string[]): string =>
		without(all, (each) => /^(?:h\d|item)/.test(each));
	return rest(a) === rest(b) && Math.abs(count(a, "item") - count(b, "item")) <= levels;
};
const quotesOnly = (a: readonly string[], b: readonly string[]): boolean =>
	without(a, (each) => each === "quote") === without(b, (each) => each === "quote") &&
	Math.abs(count(a, "quote") - count(b, "quote")) === 1;

/** A new block: all of it in one place, with nothing taken away but the mark typed for it. */
const insertRule =
	(block: string, text: RegExp): Rule =>
	(before, after) => {
		if (after === before) return null;
		const { from, to } = changed(before, after);
		if (from !== to) return "something was taken away";
		const size = after.length - before.length;
		// Where the text beside it starts alike, the same change can be read a few characters earlier.
		let added = after.slice(from, from + size);
		for (let at = from; !text.test(added.replace(/\r/g, "")); at--) {
			if (at === 0 || after[at - 1] !== after[at + size - 1])
				return `it wrote ${JSON.stringify(added)}`;
			added = after.slice(at - 1, at - 1 + size);
		}
		const old = lettersOf(before);
		const now = lettersOf(after);
		const key = ({ char, marks, blocks }: Letter): string => `${char} ${marks} ${blocks}`;
		const a = old.map(key);
		const b = now.map(key);
		const kept = b.length - a.length;
		// An empty code block or table has no letters; a divider is one.
		if (block === "thematicBreak") {
			const at = a.findIndex((each, index) => each !== b[index]);
			const made = b.splice(at < 0 ? a.length : at, 1)[0] ?? "";
			if (kept !== 1 || !made.includes("thematicBreak")) return "it isn't a divider";
		} else if (kept !== 0) return "letters came or went";
		return a.join("\n") === b.join("\n") ? null : "another block changed";
	};

const codeRule: Rule = (before, after, from, to) => {
	if (after === before) return null;
	const strip = (text: string): string => text.replace(/[\s>`]/g, "");
	if (strip(before) !== strip(after)) return "more than a fence and its indent changed";
	const { first } = selectedLines(before, from, to);
	const old = lettersOf(before);
	const now = lettersOf(after);
	const key = ({ char, blocks }: Letter): string => `${char} ${blocks}`;
	const above = old.filter(({ block }) => lineOf(before, block.to) < first).map(key);
	const same = now.slice(0, above.length).map(key);
	if (above.join("\n") !== same.join("\n")) return "a block above changed";
	// A selected item takes along what is nested in it, down to the closing fence.
	const end = changed(before, after).to;
	const below = old.filter(({ block }) => block.from > end).map(key);
	const tail = now.slice(now.length - below.length).map(key);
	return below.join("\n") === tail.join("\n") ? null : "a block below changed";
};

const boxRule: Rule = (before, after) => {
	if (before.length !== after.length) return "more than a box changed";
	for (let at = 0; at < before.length; at++)
		if (before[at] !== after[at] && !/\[[ xX]\]/.test(before.slice(at - 1, at + 2)))
			return "more than a box changed";
	return null;
};

/** A table's own command, on a cell: the cursor goes to one. */
const TABLE: readonly Tried[] = TABLE_COMMANDS.map(([name, command, wrong]) => ({
	name,
	command,
	wrong,
	inTable: true,
}));

const INLINE: readonly (readonly [InlineKind, RegExp])[] = [
	["bold", /[*_]/g],
	["italic", /[*_]/g],
	["strike", /~/g],
	["code", /`/g],
];
const BLOCKS: readonly BlockKind[] = ["text", "h1", "h2", "h3", "bullet", "number", "task"];
const PLACES: readonly (readonly [NewBlock, string, RegExp])[] = [
	["code", "code", /^[\s>]*```\n[\s>]*\n[\s>]*```[\s>]*$/],
	["diagram", "code", /^[\s>]*```mermaid\n[\s>]*\n[\s>]*```[\s>]*$/],
	["rule", "thematicBreak", /^[\s>]*(?:---|\*\*\*)[\s>]*$/],
	["table", "table", /^[\s>]*(?:\|[ |-]*\|[\s>]*){4}$/],
];
/** What a block command may write or take: marks, numbers, boxes, the lines under headings, breaks and indents. */
const BLOCK_MARKS = /[\s#>=\-*+\d.)[\]xX\\]/g;

const COMMANDS: readonly Tried[] = [
	...INLINE.flatMap(([kind, marks]) =>
		Array.from({ length: 3 }, () => ({
			name: kind,
			command: toggleInline(kind),
			wrong: inlineRule(kind, marks),
		})),
	),
	{
		name: "link",
		command: setLink("https://new.example/a_b"),
		wrong: (before, after, from, to) => {
			// A link's own address may change: the letters and the other marks may not.
			const drop = (text: string): string =>
				text.replaceAll("https://new.example/a_b", "").replace(/[[\]()]/g, "");
			const { from: start, to: end } = changed(before, after);
			const gone = before.slice(start, end);
			if (gone === "" || /^\S*$/.test(gone))
				return withLetters(lettersOf(before)) === withLetters(lettersOf(after))
					? null
					: "the words changed";
			return drop(before) === drop(after)
				? inlineRule("link", /[^\s\S]/g, true)(after, after, from, to)
				: "more than a link changed";
		},
	},
	{
		name: "unlink",
		command: setLink(""),
		wrong: (before, after) =>
			withLetters(lettersOf(before)) === withLetters(lettersOf(after)) ? null : "the words changed",
	},
	...BLOCKS.map((kind) => ({
		name: kind,
		command: setBlock(kind),
		wrong: blockRule(BLOCK_MARKS, marksOnly),
	})),
	{ name: "quote", command: setQuote(), wrong: blockRule(/[\s>]/g, quotesOnly) },
	{ name: "quote", command: setQuote(), wrong: blockRule(/[\s>]/g, quotesOnly) },
	...PLACES.map(([kind, block, text]) => ({
		name: kind,
		command: insertBlock(kind),
		wrong: insertRule(block, text),
	})),
	{ name: "code block", command: codeBlock, wrong: codeRule },
	...TABLE,
	{ name: "check with those under it", command: toggleTaskTree, wrong: boxRule },
];

/** The line break rules every command keeps. */
function endings(before: string, after: string): string | null {
	const bareLf = /(^|[^\r])\n/;
	if (before.includes("\r\n") && !bareLf.test(before) && bareLf.test(after))
		return "a CRLF file got a bare LF";
	if (before.includes("\n") && !before.includes("\r") && after.includes("\r"))
		return "an LF file got a CR";
	return /\r(?!\n)/.test(after) && !/\r(?!\n)/.test(before) ? "a CR lost its LF" : null;
}

/** A place or a selection as a person makes one: words, parts of them, or several blocks. */
function selectionIn(text: string, rnd: Random): { from: number; to: number } {
	const body = bodyOf(text);
	const whole = (at: number): number => (/[\uDC00-\uDFFF]/.test(text[at] ?? "") ? at + 1 : at);
	const place = (): number => whole(body + rnd.int(text.length - body + 1));
	const at = place();
	const size = rnd.pick([0, 0, 4, 12, 40, 40, 200]);
	const other = size === 0 ? at : whole(Math.min(text.length, at + 1 + rnd.int(size)));
	if (size === 0 || rnd.int(2) === 0) return { from: at, to: other };
	// Most selections are of whole words.
	const words = [...text.slice(at, other + 20).matchAll(/[\p{L}\p{N}]+/gu)];
	const first = rnd.int(Math.max(1, words.length));
	const start = words[first];
	const end = words[Math.min(words.length - 1, first + rnd.int(4))];
	if (start === undefined || end === undefined) return { from: at, to: other };
	return { from: at + start.index, to: at + end.index + end[0].length };
}

export interface Report {
	readonly failures: Failure[];
	/** How often each command was pressed, and how often it wrote something. */
	readonly pressed: Map<string, { tried: number; wrote: number }>;
}

export function checkCommands(
	sample: Sample,
	extensions: readonly Extension[],
	edits = EDITS,
): Report {
	const { name, text: original, bom, bytes } = sample;
	const failures: Failure[] = [];
	const pressed: Report["pressed"] = new Map();
	const rnd = random(SEED ^ hash(name));
	const run = (state: EditorState, command: StateCommand): EditorState => {
		let next = state;
		command({
			state,
			dispatch: (tr) => {
				next = tr.state;
			},
		});
		return next;
	};
	const open = (): EditorState => EditorState.create({ doc: original, extensions });
	let state = open();
	for (let done = 0; done < edits; done++) {
		if (rnd.int(3) === 0) state = open();
		const before = state.doc.toString();
		const place = selectionIn(before, rnd);
		const { name: edit, command, wrong, inTable } = rnd.pick(COMMANDS);
		const cells = inTable === true || rnd.int(6) === 0 ? cellsOf(before) : [];
		if (inTable === true && cells.length === 0) continue;
		if (cells.length > 0) {
			// From a place in one cell to one in a cell near it.
			const at = rnd.int(cells.length);
			const near = Math.min(cells.length - 1, at + rnd.pick([0, 0, 1, 4]));
			place.from = placeIn(before, cells[at], rnd);
			place.to = rnd.int(2) === 0 ? place.from : placeIn(before, cells[near], rnd);
			if (place.to < place.from) [place.from, place.to] = [place.to, place.from];
		}
		// Few places are in a link, so a command for one goes to one.
		const links = edit === "unlink" ? [...before.matchAll(/\[[^[\]\n]+\]\([^()\n]+\)/g)] : [];
		const [link] = links.length > 0 ? [rnd.pick(links)] : [];
		if (edit === "unlink" && link === undefined) continue;
		if (link !== undefined) place.from = place.to = link.index + 2;
		const at = state.update({
			selection: rnd.int(2)
				? EditorSelection.single(place.from, place.to)
				: EditorSelection.single(place.to, place.from),
			userEvent: "select.pointer",
		}).state;
		const { from, to } = at.selection.main;
		const depth = undoDepth(at);
		let next: EditorState;
		try {
			next = run(at, command);
		} catch (error) {
			failures.push({ file: name, edit, why: `it threw: ${String(error)}`, before, after: before });
			continue;
		}
		const after = next.doc.toString();
		const seen = pressed.get(edit) ?? { tried: 0, wrote: 0 };
		pressed.set(edit, { tried: seen.tried + 1, wrote: seen.wrote + (after === before ? 0 : 1) });
		if (after === before) continue;
		const fail = (why: string): void => {
			failures.push({ file: name, edit: `${edit} ${from}-${to}`, why, before, after });
		};
		const why = wrong(before, after, from, to) ?? endings(before, after);
		if (why !== null) fail(why);
		if (after.slice(0, bodyOf(before)) !== before.slice(0, bodyOf(before)))
			fail("frontmatter changed");
		if (undoDepth(next) !== depth + 1) fail("it isn't one step to undo");
		const undone = run(next, undo);
		if (undone.doc.toString() !== before) fail("one undo doesn't give the text back");
		if (run(undone, redo).doc.toString() !== after) fail("redo doesn't give the command back");
		// Commands go on from each other's text, but a wrong one doesn't fail those after it.
		if (why === null) state = next;
	}
	while (undoDepth(state) > 0) state = run(state, undo);
	if (!bytesOf(state.doc.toString(), bom).equals(bytes))
		failures.push({
			file: name,
			edit: "undo",
			why: "undoing everything isn't the original file",
			before: original,
			after: state.doc.toString(),
		});
	return { failures, pressed };
}

export function toldOf({ file, edit, why, before, after }: Failure): string {
	const { from } = changed(before, after);
	const near = (text: string): string =>
		JSON.stringify(text.slice(Math.max(0, from - 60), from + 100));
	return `${file}: ${edit}: ${why} (seed ${SEED})\n  before ${near(before)}\n  after  ${near(after)}`;
}

/** How many files the test is split into, so they run at the same time. */
const PARTS = 4;

export function commandsPart(part: number): void {
	const own = samples()
		.filter(({ text }) => text.length < 6_000)
		.filter((_, at) => at % PARTS === part - 1);
	describe(`commands change only what they format, part ${part} of ${PARTS}`, () => {
		it.each(HALVES)(
			`${EDITS} commands in each file, seed ${SEED}, half %i`,
			{ timeout: TIMEOUT },
			(half) => {
				const files = own.filter((_, at) => at % HALVES.length === half);
				const reports = files.map((file) => checkCommands(file, writing));
				const failures = reports.flatMap((report) => report.failures);
				const total = new Map<string, { tried: number; wrote: number }>();
				for (const { pressed } of reports)
					for (const [name, { tried, wrote }] of pressed) {
						const seen = total.get(name) ?? { tried: 0, wrote: 0 };
						total.set(name, { tried: seen.tried + tried, wrote: seen.wrote + wrote });
					}
				if (process.env.SHIPFR_EDITOR_TOLD)
					process.stdout.write(
						`${failures.length} ${[...total].map(([name, { tried, wrote }]) => `${name} ${wrote}/${tried}`).join(", ")}\n${failures
							.slice(0, Number(process.env.SHIPFR_EDITOR_TOLD))
							.map(toldOf)
							.join("\n")}\n`,
					);
				expect(failures.slice(0, 5).map(toldOf)).toEqual([]);
				// A command that never writes would pass too.
				for (const [name, { tried, wrote }] of total)
					if (tried > 20) expect(wrote, name).toBeGreaterThan(0);
			},
		);
	});
}
