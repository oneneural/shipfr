import { isolateHistory } from "@codemirror/commands";
import {
	type ChangeSet,
	type ChangeSpec,
	EditorSelection,
	EditorState,
	type Extension,
	type SelectionRange,
	type StateCommand,
	StateEffect,
	StateField,
	type TransactionSpec,
} from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { hiddenIn, LITERAL } from "./editing.ts";
import { childrenOf, nodeAt, type SyntaxNode, treeOf } from "./language.ts";
import { type Span, textStart } from "./live-view.ts";
import { hasLoneCr, lineText, lineTextAt, planned } from "./source.ts";
import { placeAt } from "./tables.ts";

/**
 * Bold, italic, strikethrough, code and links. A command writes and takes away marks and nothing else, and it checks
 * itself: the text it would give is read again, and where that isn't the same words in the same formatting but for
 * what was asked, nothing is written. So odd Markdown is left alone rather than damaged.
 */

interface Kind {
	readonly node: string;
	/** The marks to try, in order: the second for where Markdown can't read the first. */
	readonly marks: readonly string[];
}

const KINDS = {
	bold: { node: "StrongEmphasis", marks: ["**", "__"] },
	italic: { node: "Emphasis", marks: ["*", "_"] },
	strike: { node: "Strikethrough", marks: ["~~"] },
	code: { node: "InlineCode", marks: ["`", "``"] },
} as const satisfies Record<string, Kind>;
export type InlineKind = keyof typeof KINDS;

/** Elements whose text can hold other marks. Any other element is formatted whole or not at all. */
const CONTAINERS = ["StrongEmphasis", "Emphasis", "Strikethrough", "Link"];

/** A footnote's reference, `[^1]`, which this parser reads as a link. Any mark in it or code around it ends it. */
const isNote = (
	state: EditorState,
	{ name, from, to }: Pick<SyntaxNode, "name" | "from" | "to">,
): boolean => name === "Link" && /^\[\^[^\]\s]+\]$/.test(state.sliceDoc(from, to));

/** The blocks whose text can be formatted. */
const TEXT = /^(?:Paragraph|Task|TableCell|(?:ATX|Setext)Heading[1-6])$/;

// Reading ------------------------------------------------------------------------------------------------------------

/** A block's own text: without its list, quote and heading marks. */
interface Leaf {
	readonly node: SyntaxNode;
	readonly from: number;
	readonly to: number;
}

function leavesIn(state: EditorState, from: number, to: number): Leaf[] {
	const found: Leaf[] = [];
	treeOf(state, to).iterate({
		from,
		to,
		enter: ({ name, node }) => {
			if (!TEXT.test(name)) return;
			const marks = childrenOf(node, "HeaderMark");
			const last = marks.at(-1);
			let end = node.to;
			if (name.startsWith("Setext") && last !== undefined)
				end = lineText(state, state.doc.lineAt(last.from).number - 1).to;
			else if (marks.length > 1 && last !== undefined) end = last.from;
			const hidden = hiddenIn(state, node);
			const start = Math.max(node.from, textStart(state, node.from), hidden?.text ?? 0);
			end = Math.min(end, hidden?.end ?? end);
			if (end > start) found.push({ node, from: start, to: end });
			return false;
		},
	});
	return found;
}

/** Whether any of the range is text that can be formatted. */
export function hasText(state: EditorState, from: number, to: number): boolean {
	let found = false;
	treeOf(state, to).iterate({
		from,
		to,
		enter: ({ name, node }) => {
			if (found) return false;
			if (TEXT.test(name)) {
				const end = hiddenIn(state, node)?.end ?? node.to;
				found = trimmed(state, Math.max(from, node.from), Math.min(to, end)) !== null;
				return false;
			}
			return;
		},
	});
	return found;
}

const isSpace = (text: string): boolean => /^\s$/.test(text);

/** Whether the character before `pos` is the backslash of a line break written `\`. */
function endsInBreak(state: EditorState, pos: number): boolean {
	const line = lineTextAt(state, pos);
	return (
		pos === line.to &&
		line.number < state.doc.lines &&
		/(?:^|[^\\])(?:\\\\)*\\$/.test(line.text.slice(0, pos - line.from))
	);
}

/** A range without the space, line marks and line breaks at its ends, which no mark can stand beside; null for none. */
function trimmed(state: EditorState, from: number, to: number): Span | null {
	const at = (pos: number): string => state.sliceDoc(pos, pos + 1);
	while (from < to) {
		const start = textStart(state, from);
		if (from < start) from = start;
		else if (isSpace(at(from))) from += 1;
		else break;
	}
	while (to > from) {
		const { from: line, number } = state.doc.lineAt(to);
		if (line > from && to <= textStart(state, to)) to = lineText(state, number - 1).to;
		else if (isSpace(at(to - 1)) || endsInBreak(state, to)) to -= 1;
		else break;
	}
	return from < to ? { from, to } : null;
}

/** The two marks of a node, or for a link its brackets and its address; null when it has no text between them. */
function marksOf(node: SyntaxNode): readonly [Span, Span] | null {
	const marks = childrenOf(node).filter(({ name }) => name.endsWith("Mark"));
	const [open] = marks;
	const close = node.name === "Link" ? marks[1] : marks.at(-1);
	if (open === undefined || close === undefined || close.from <= open.to) return null;
	return [
		{ from: open.from, to: open.to },
		{ from: close.from, to: node.to },
	];
}

/** Text with one kind of mark left out, and what each of its characters is. */
interface Reading {
	readonly text: string;
	/** Every other element, with its place in `text`. */
	readonly elements: readonly string[];
	/** Whether each character has the kind. */
	readonly on: Uint8Array;
	/** Whether each character is no word of the text: a space, a mark, an address. */
	readonly silent: Uint8Array;
	/** The place in `text` of a place in the document. */
	readonly at: (pos: number) => number;
}

/** `bare`: addresses in the text may stop being links of themselves, as they do in code. */
function read(state: EditorState, name: string, { from, to }: Span, bare = false): Reading {
	const cuts: Span[] = [];
	const own: Span[] = [];
	const silent: Span[] = [];
	const others: { readonly name: string; readonly span: Span }[] = [];
	treeOf(state, to).iterate({
		from,
		to,
		enter: (ref) => {
			if (ref.name === "Table") {
				// What is between the cells is no word of the text.
				let last = ref.from;
				for (const cell of childrenOf(ref.node, "TableCell")) {
					silent.push({ from: last, to: cell.from });
					last = cell.to;
				}
				silent.push({ from: last, to: ref.to });
			}
			// A pipe has its backslash in a cell's code too, where it is no element.
			if (ref.name === "Escape" && state.sliceDoc(ref.from, ref.to) === "\\|") return;
			if (ref.name === name) {
				const marks = marksOf(ref.node);
				if (marks !== null) {
					cuts.push(...marks);
					own.push({ from: marks[0].to, to: marks[1].from });
					return;
				}
			}
			const parent = ref.node.parent?.name;
			const inLink = parent === "Link" || parent === "Image";
			const mark =
				/Mark(?:er)?$/.test(ref.name) || (inLink && /^(?:URL|LinkTitle|LinkLabel)$/.test(ref.name));
			if (
				mark ||
				/^(?:HTMLTag|Comment|ProcessingInstruction)$/.test(ref.name) ||
				isNote(state, ref)
			)
				silent.push({ from: ref.from, to: ref.to });
			if (mark && parent === name) return;
			if (bare && ref.name === "URL" && !inLink) return;
			others.push({ name: ref.name, span: { from: ref.from, to: ref.to } });
		},
	});
	cuts.sort((a, b) => a.from - b.from);
	const at = (pos: number): number => {
		let gone = 0;
		for (const cut of cuts) {
			if (cut.from >= pos) break;
			gone += Math.min(pos, cut.to) - cut.from;
		}
		return Math.max(from, Math.min(to, pos)) - from - gone;
	};
	let text = "";
	let last = from;
	for (const cut of cuts) {
		text += state.sliceDoc(last, cut.from);
		last = cut.to;
	}
	text += state.sliceDoc(last, to);
	const marked = (spans: readonly Span[]): Uint8Array => {
		const flags = new Uint8Array(text.length);
		for (const span of spans) flags.fill(1, at(span.from), at(span.to));
		return flags;
	};
	const quiet = marked(silent);
	for (let place = 0; place < text.length; place++) {
		const char = text[place] ?? "";
		if (isSpace(char) || (char === "\\" && /^\r?\n/.test(text.slice(place + 1, place + 3))))
			quiet[place] = 1;
	}
	return {
		text,
		elements: others.map(({ name, span }) => `${name} ${at(span.from)} ${at(span.to)}`).sort(),
		on: marked(own),
		silent: quiet,
		at,
	};
}

/** Whether every word from `from` to `to` has the kind, and there is one. */
function covers({ on, silent }: Reading, from: number, to: number): boolean {
	let words = false;
	for (let place = from; place < to; place++) {
		if (silent[place] === 1) continue;
		if (on[place] !== 1) return false;
		words = true;
	}
	return words;
}

const hasWords = ({ silent }: Reading, from: number, to: number): boolean =>
	silent.subarray(from, to).includes(0);

/** Whether `after` is `before` with the words of these ranges, and no other, turned on or off. */
function isAsked(before: Reading, after: Reading, ranges: readonly Span[], on: boolean): boolean {
	if (before.text !== after.text) return false;
	if (before.elements.join("\n") !== after.elements.join("\n")) return false;
	const wanted = Uint8Array.from(before.on);
	for (const { from, to } of ranges) wanted.fill(on ? 1 : 0, before.at(from), before.at(to));
	return wanted.every((flag, place) => before.silent[place] === 1 || flag === after.on[place]);
}

// Writing ------------------------------------------------------------------------------------------------------------

/** The element that only partly holds `pos` inside it, if a mark can't be put into it: then all of it is formatted. */
function grown(state: EditorState, leaf: Leaf, span: Span, kind: string): Span {
	let { from, to } = span;
	const visit = (parent: SyntaxNode): void => {
		for (const child of childrenOf(parent)) {
			if (child.to <= from || child.from >= to) continue;
			if (CONTAINERS.includes(child.name) && !isNote(state, child)) visit(child);
			else if (child.name !== kind && !child.name.endsWith("Mark")) {
				if (child.name === "HardBreak" || child.parent?.name === "Link") continue;
				from = Math.min(from, child.from);
				to = Math.max(to, child.to);
			}
		}
	};
	visit(leaf.node);
	return trimmed(state, from, to) ?? span;
}

/** A line break written with a backslash or two spaces. */
const LINE_BREAK = /(?:(?<!\\)(?:\\\\)*\\| {2,})\r?\n/g;

/**
 * The pieces of a range that one pair of marks each can hold. Where the range starts or ends inside another element,
 * it is cut at that element's edge, so no two pairs of marks ever cross. `kind` is the element whose marks go.
 */
function pieces(
	state: EditorState,
	parent: SyntaxNode,
	{ from, to }: Span,
	kind: string,
	found: Span[],
): void {
	const inside = (node: SyntaxNode): SyntaxNode[] =>
		childrenOf(node).flatMap((child) => (child.name === kind ? inside(child) : [child]));
	const code = kind === KINDS.code.node;
	const push = (a: number, b: number): void => {
		// Code would show the backslash of a line break, and lose one written with spaces.
		const breaks = code ? [...state.sliceDoc(a, b).matchAll(LINE_BREAK)] : [];
		const ends = [...breaks.map((each) => a + each.index + each[0].length), b];
		let last = a;
		for (const each of ends) {
			const piece = trimmed(state, last, each);
			if (piece !== null) found.push(piece);
			last = each;
		}
	};
	let start = from;
	let end = to;
	for (const child of inside(parent)) {
		if (child.to <= start || child.from >= end || !CONTAINERS.includes(child.name)) continue;
		if (isNote(state, child)) {
			if (!code) continue;
			push(start, child.from);
			start = child.to;
			if (start >= end) return;
			continue;
		}
		const marks = marksOf(child);
		if (marks === null) continue;
		const inner = { from: marks[0].to, to: marks[1].from };
		const part = { from: Math.max(start, inner.from), to: Math.min(end, inner.to) };
		const all = trimmed(state, inner.from, inner.to);
		const own = trimmed(state, part.from, part.to);
		// Code shows the marks it holds, so it goes inside them.
		if (!code && own !== null && own.from === all?.from && own.to === all.to) {
			start = Math.min(start, child.from);
			end = Math.max(end, child.to);
			continue;
		}
		push(start, child.from);
		if (own !== null) pieces(state, child, own, kind, found);
		start = child.to;
		if (start >= end) return;
	}
	push(start, end);
}

/** The change that takes these marks away and puts others around these pieces. One that stays is left where it is. */
function marking(state: EditorState, cuts: readonly Span[], wraps: readonly Wrap[]): ChangeSpec[] {
	const puts = wraps.flatMap(({ from, to, mark }) => [
		{ from, insert: mark },
		{ from: to, insert: mark },
	]);
	const left = [...cuts];
	const kept = puts.filter((put) => {
		const at = left.findIndex(
			(cut) =>
				(cut.to === put.from || cut.from === put.from) &&
				state.sliceDoc(cut.from, cut.to) === put.insert,
		);
		if (at < 0) return true;
		left.splice(at, 1);
		return false;
	});
	return [...left.map(({ from, to }) => ({ from, to })), ...kept];
}

interface Wrap extends Span {
	/** The mark at both its ends. */
	readonly mark: string;
}

interface Made {
	readonly changes: ChangeSet;
	/** The words that were formatted, in the text before. */
	readonly words: Span;
}

/** Whether every word of the selection has the kind, or what is typed next will. */
export function inlineOn(state: EditorState, kind: InlineKind): boolean {
	const { from, to, empty } = state.selection.main;
	if (empty) {
		const waiting = state.field(pending, false);
		return (
			waiting?.kinds.includes(kind) === true || nodeAt(state, from, [KINDS[kind].node]) !== null
		);
	}
	const leaves = leavesIn(state, from, to);
	const [first] = leaves;
	const last = leaves.at(-1);
	if (first === undefined || last === undefined) return false;
	const reading = read(state, KINDS[kind].node, { from: first.node.from, to: last.node.to });
	return covers(reading, reading.at(Math.max(from, first.from)), reading.at(to));
}

/** The nodes of a name under `parent` that touch the range, the outer ones first. */
function nodesIn(parent: SyntaxNode, name: string, { from, to }: Span): SyntaxNode[] {
	return childrenOf(parent).flatMap((child) => {
		if (child.to < from || child.from > to) return [];
		return [...(child.name === name ? [child] : []), ...nodesIn(child, name, { from, to })];
	});
}

/**
 * The change that gives the words of a range the kind, or takes it from them when all have it. A block's words get
 * marks of their own, and so do a table cell's; code among them is left out. Null when Markdown can't say it.
 */
function format(state: EditorState, kind: InlineKind, from: number, to: number): Made | null {
	const { node: name, marks } = KINDS[kind];
	const leaves = leavesIn(state, from, to);
	const [first] = leaves;
	const last = leaves.at(-1);
	if (first === undefined || last === undefined) return null;
	const region = { from: first.node.from, to: last.node.to };
	if (hasLoneCr(state, Math.min(from, region.from), Math.max(to, region.to))) return null;
	const bare = kind === "code";
	const before = read(state, name, region, bare);
	const parts = leaves.flatMap((leaf) => {
		const own = trimmed(state, Math.max(from, leaf.from), Math.min(to, leaf.to));
		if (own === null) return [];
		const span = grown(state, leaf, own, name);
		return hasWords(before, before.at(span.from), before.at(span.to)) ? [{ leaf, span }] : [];
	});
	if (parts.length === 0) return null;
	const spans = parts.map(({ span }) => span);
	const on = !spans.every((span) => covers(before, before.at(span.from), before.at(span.to)));

	for (const given of marks) {
		const cuts: Span[] = [];
		const wraps: Wrap[] = [];
		for (const { leaf, span } of parts) {
			const touching = nodesIn(leaf.node, name, span).flatMap((node) => {
				const own = marksOf(node);
				return own === null ? [] : [{ node, own }];
			});
			const markOf = (own: readonly [Span, Span]): string =>
				given === marks[0] ? state.sliceDoc(own[0].from, own[0].to) : given;
			const wrap = (parent: SyntaxNode, range: Span | null, mark: string): void => {
				if (range === null) return;
				const found: Span[] = [];
				pieces(state, parent, range, name, found);
				for (const each of found) wraps.push({ ...each, mark });
			};
			if (on) {
				let whole = span;
				for (const { own } of touching)
					whole = {
						from: Math.min(whole.from, own[0].to),
						to: Math.max(whole.to, own[1].from),
					};
				cuts.push(...touching.flatMap(({ own }) => own));
				const [nearest] = touching;
				wrap(leaf.node, whole, nearest === undefined ? given : markOf(nearest.own));
				continue;
			}
			for (const { node, own } of touching) {
				if (own[1].from <= span.from || own[0].to >= span.to) continue;
				cuts.push(...own);
				wrap(node, trimmed(state, own[0].to, Math.max(own[0].to, span.from)), markOf(own));
				wrap(node, trimmed(state, Math.min(own[1].from, span.to), own[1].from), markOf(own));
			}
		}
		const changes = state.changes(marking(state, cuts, wraps));
		if (changes.empty) continue;
		const next = state.update({ changes, annotations: planned.of(true) }).state;
		const after = read(
			next,
			name,
			{ from: changes.mapPos(region.from, -1), to: changes.mapPos(region.to, 1) },
			bare,
		);
		// Four tildes in a row are a mark to this parser and only text to the reading view.
		if (kind === "strike" && tildes(next) > tildes(state)) continue;
		const words = { from: spans[0]?.from ?? from, to: spans.at(-1)?.to ?? to };
		if (isAsked(before, after, spans, on)) return { changes, words };
	}
	return null;
}

const tildes = (state: EditorState): number => state.doc.toString().match(/~{3,}/g)?.length ?? 0;

const formatted = (
	changes: ChangeSet | ChangeSpec,
	selection: EditorSelection | SelectionRange,
): TransactionSpec => ({
	changes,
	selection,
	annotations: [planned.of(true), isolateHistory.of("full")],
	userEvent: "input.format",
	scrollIntoView: true,
});

// With nothing selected ----------------------------------------------------------------------------------------------

/** Formatting the person asked for with nothing selected: it is written with the first words typed there. */
interface Pending extends Span {
	readonly kinds: readonly InlineKind[];
}

const setPending = StateEffect.define<Pending | null>();

const pending = StateField.define<Pending | null>({
	create: () => null,
	update(value, tr) {
		for (const effect of tr.effects) if (effect.is(setPending)) return effect.value;
		if (value === null || (!tr.docChanged && tr.selection === undefined)) return value;
		// An input method writes as it goes: its words are formatted once they are chosen.
		if (tr.isUserEvent("input.type.compose")) {
			const from = tr.changes.mapPos(value.from, -1);
			const to = tr.changes.mapPos(value.to, 1);
			const { head } = tr.state.selection.main;
			return head >= from && head <= to ? { ...value, from, to } : null;
		}
		return null;
	},
});

const around = (kinds: readonly InlineKind[]): { open: string; close: string } => {
	const marks = kinds.map((kind) => KINDS[kind].marks[0]);
	return { open: marks.join(""), close: [...marks].reverse().join("") };
};

/** Waiting marks as the page shows them around the cursor. */
class WaitingMark extends WidgetType {
	readonly mark: string;
	constructor(mark: string) {
		super();
		this.mark = mark;
	}
	override eq(other: WaitingMark): boolean {
		return other.mark === this.mark;
	}
	override toDOM(): HTMLElement {
		const mark = document.createElement("span");
		mark.className = "lv-mark";
		mark.setAttribute("aria-hidden", "true");
		mark.textContent = this.mark;
		return mark;
	}
}

/** The marks drawn around the cursor while they wait for words: they aren't in the text. */
const waitingMarks = EditorView.decorations.compute([pending], (state) => {
	const value = state.field(pending);
	if (value === null) return Decoration.none;
	const { open, close } = around(value.kinds);
	return Decoration.set([
		Decoration.widget({ widget: new WaitingMark(open), side: -1 }).range(value.from),
		Decoration.widget({ widget: new WaitingMark(close), side: 1 }).range(value.to),
	]);
});

function isWritten(state: EditorState, span: Span, kinds: readonly InlineKind[]): boolean {
	return kinds.every((kind) => {
		const node = nodeAt(state, span.from, [KINDS[kind].node]);
		return node !== null && node.from < span.from && node.to > span.to;
	});
}

/** Puts the waiting marks around the first words typed. */
const writePending = EditorState.transactionFilter.of((tr) => {
	const { startState: state } = tr;
	const value = state.field(pending, false);
	if (value == null || !tr.docChanged || tr.annotation(planned)) return tr;
	if (!tr.isUserEvent("input.type") || tr.isUserEvent("input.type.compose")) return tr;
	let typed: string | null = null;
	let count = 0;
	tr.changes.iterChanges((from, to, _fromB, _toB, text) => {
		count += 1;
		if (from === value.from && to === value.from) typed = text.toString();
	});
	if (count !== 1 || typed === null || (typed as string).includes("\n")) return tr;
	const { from } = value;
	// A cell the row was short of comes with the pipe that closes it.
	const end =
		placeAt(state, from)?.cell.missing === true ? (/[ \t]*\|$/.exec(typed)?.[0] ?? "") : "";
	// The space that keeps a backslash off the pipe isn't needed before a closing mark.
	const text = (typed as string)
		.slice(0, (typed as string).length - end.length)
		.replace(/^\\ $/, "\\");
	if (text.trim() === "") {
		const at = from + text.length;
		return [tr, { effects: setPending.of({ ...value, from: at, to: at }) }];
	}
	const { open, close } = around(value.kinds);
	const lead = text.length - text.trimStart().length;
	const inside = { from: from + lead + open.length, to: from + open.length + text.length };
	const spec: TransactionSpec = {
		changes: { from, insert: text.slice(0, lead) + open + text.slice(lead) + close + end },
		selection: EditorSelection.cursor(inside.to),
		annotations: [planned.of(true), isolateHistory.of("before")],
		userEvent: "input.type",
		scrollIntoView: true,
	};
	const { state: next } = state.update(spec);
	return isWritten(next, inside, value.kinds) ? spec : tr;
});

/** After an input method's words are chosen: puts the waiting marks around them. */
export const writeComposed: StateCommand = ({ state, dispatch }) => {
	const value = state.field(pending, false);
	if (value == null || value.to === value.from) return false;
	const { open, close } = around(value.kinds);
	const made = state.update({
		changes: [
			{ from: value.from, insert: open },
			{ from: value.to, insert: close },
		],
		selection: EditorSelection.cursor(state.selection.main.head + open.length),
		effects: setPending.of(null),
		annotations: planned.of(true),
		userEvent: "input.format",
	});
	const inside = { from: value.from + open.length, to: value.to + open.length };
	dispatch(
		isWritten(made.state, inside, value.kinds)
			? made
			: state.update({ effects: setPending.of(null) }),
	);
	return true;
};

/** What decides the marks written with typed words. */
export const pendingMarks: Extension = [pending, waitingMarks, writePending];

/** Out of formatted text at its end, back into it from just after it: the cursor moves, and no mark is written. */
function cross(state: EditorState, kind: InlineKind): TransactionSpec | null {
	const { head } = state.selection.main;
	const { node: name, marks } = KINDS[kind];
	const move = (at: number): TransactionSpec => ({
		selection: EditorSelection.cursor(at),
		annotations: planned.of(true),
		userEvent: "select",
		scrollIntoView: true,
	});
	const node = nodeAt(state, head, [name]);
	const own = node === null ? null : marksOf(node);
	if (own !== null) {
		const between = state.sliceDoc(Math.min(head, own[1].from), own[1].from);
		if (head >= own[0].to && head <= own[1].from && /^[*_~`]*$/.test(between))
			return move(own[1].to);
		if (head === own[1].to) return move(own[1].from);
	}
	// `**some |**` isn't bold while it ends in a space: going out of it puts the space after the marks.
	const mark = marks[0];
	const line = lineTextAt(state, head);
	const before = line.text.slice(0, head - line.from);
	const after = line.text.slice(head - line.from);
	const space = /[ \t]+$/.exec(before)?.[0].length ?? 0;
	if (space === 0 || !after.startsWith(mark) || after.startsWith(mark + mark[0])) return null;
	const end = head - space;
	const opened = before.lastIndexOf(mark);
	if (opened < 0 || !/^\S/.test(before.slice(opened + mark.length))) return null;
	const spec = formatted(
		[
			{ from: end, insert: mark },
			{ from: head, to: head + mark.length },
		],
		EditorSelection.cursor(head + mark.length),
	);
	const { state: next } = state.update(spec);
	const made = nodeAt(next, end, [name]);
	return made?.to === end + mark.length ? spec : null;
}

/** The word to format with nothing selected: the one the cursor is inside of, or at the edge of when it is formatted. */
function wordHere(state: EditorState, kind: InlineKind): Span | null {
	const { head } = state.selection.main;
	const word = state.wordAt(head);
	if (word === null) return null;
	const inside = word.from < head && head < word.to;
	return inside || nodeAt(state, head, [KINDS[kind].node]) !== null ? word : null;
}

/**
 * Turns a kind on or off: for the selected words; with nothing selected, for the word the cursor is in, else for what
 * is typed next.
 */
export const toggleInline =
	(kind: InlineKind): StateCommand =>
	({ state, dispatch }) => {
		const { main } = state.selection;
		if (main.empty) {
			const literal = nodeAt(state, main.head, LITERAL);
			if (literal !== null && (literal.name !== "Table" || placeAt(state, main.head) === null))
				return false;
			const waiting = state.field(pending, false) ?? null;
			if (waiting === null) {
				const crossed = cross(state, kind);
				if (crossed !== null) {
					dispatch(state.update(crossed));
					return true;
				}
			}
			const word = waiting === null ? wordHere(state, kind) : null;
			if (word === null) {
				// In code nothing else can be formatted, and an address is no place for marks.
				if (nodeAt(state, main.head, ["InlineCode", "URL", "WikiLink"]) !== null) return false;
				const kinds = waiting?.kinds ?? [];
				const next = kinds.includes(kind)
					? kinds.filter((each) => each !== kind)
					: [...kinds, kind];
				// Code goes innermost: marks inside it would be its text.
				next.sort((a, b) => Number(a === "code") - Number(b === "code"));
				const at = { from: main.head, to: main.head };
				dispatch(
					state.update({
						effects: setPending.of(next.length === 0 ? null : { ...at, kinds: next }),
					}),
				);
				return true;
			}
			const made = format(state, kind, word.from, word.to);
			if (made === null) return false;
			const at = made.changes.mapPos(main.head, main.head === word.to ? -1 : 1);
			dispatch(state.update(formatted(made.changes, EditorSelection.single(at))));
			return true;
		}
		const made = format(state, kind, main.from, main.to);
		if (made === null) return false;
		const { changes, words } = made;
		const [from, to] = [changes.mapPos(words.from, 1), changes.mapPos(words.to, -1)];
		dispatch(
			state.update(
				formatted(
					changes,
					main.anchor <= main.head
						? EditorSelection.single(from, to)
						: EditorSelection.single(to, from),
				),
			),
		);
		return true;
	};

// Links --------------------------------------------------------------------------------------------------------------

export interface LinkHere {
	/** The address as a person writes it, or "" for a link still to be made. */
	readonly address: string;
	readonly exists: boolean;
}

const plainAddress = (source: string): string =>
	source.replace(/^<([\s\S]*)>$/, "$1").replace(/\\([!-/:-@[-`{-~])/g, "$1");

/**
 * An address as Markdown holds one: in angle brackets where a space or a bracket in it would end it, and with its pipes
 * escaped in a table.
 */
function addressSource(state: EditorState, address: string): string {
	const text = address.replace(/\s+/g, " ").trim();
	const made = /[\s()<>\\]/.test(text) ? `<${text.replace(/[\\<>]/g, "\\$&")}>` : text;
	return placeAt(state, state.selection.main.head) === null ? made : made.replaceAll("|", "\\|");
}

function linkNode(state: EditorState): SyntaxNode | null {
	const { from, to } = state.selection.main;
	const node = nodeAt(state, from, ["Link"]);
	return node !== null && node.from <= from && node.to >= to && childrenOf(node, "URL").length > 0
		? node
		: null;
}

/** The link the selection is in, or the one it could become; null where there is neither. */
export function linkHere(state: EditorState): LinkHere | null {
	const { main } = state.selection;
	const url = linkNode(state)?.getChild("URL") ?? null;
	if (url !== null)
		return { address: plainAddress(state.sliceDoc(url.from, url.to)), exists: true };
	if (main.empty) return null;
	const leaves = leavesIn(state, main.from, main.to).filter(
		(leaf) => trimmed(state, Math.max(main.from, leaf.from), Math.min(main.to, leaf.to)) !== null,
	);
	return leaves.length === 1 ? { address: "", exists: false } : null;
}

/** Gives the selected words this address, or the link the cursor is in; an empty one takes the link away. */
export const setLink =
	(address: string, userEvent = "input.format"): StateCommand =>
	({ state, dispatch }) => {
		const { main } = state.selection;
		const send = (changes: ChangeSpec, before: Span | null, on = true): boolean => {
			const set = state.changes(changes);
			if (set.empty) return true;
			const spec = formatted(
				set,
				EditorSelection.single(
					set.mapPos(main.anchor, main.anchor <= main.head ? 1 : -1),
					set.mapPos(main.head, main.anchor < main.head ? -1 : 1),
				),
			);
			const tr = state.update({ ...spec, userEvent });
			if (before !== null) {
				const leaf = leavesIn(state, before.from, before.to)[0]?.node;
				if (leaf === undefined) return false;
				const old = read(state, "Link", leaf);
				const now = read(tr.state, "Link", {
					from: set.mapPos(leaf.from, -1),
					to: set.mapPos(leaf.to, 1),
				});
				if (!isAsked(old, now, [before], on)) return false;
			}
			dispatch(tr);
			return true;
		};
		const source = addressSource(state, address);
		const node = linkNode(state);
		if (node !== null) {
			const [url] = childrenOf(node, "URL");
			const marks = marksOf(node);
			if (url === undefined || marks === null) return false;
			const text = { from: marks[0].to, to: marks[1].from };
			if (source === "") return send([...marks], text, false);
			if (plainAddress(state.sliceDoc(url.from, url.to)) === address.trim()) return true;
			return send({ from: url.from, to: url.to, insert: source }, text);
		}
		if (source === "" || linkHere(state) === null) return false;
		const [leaf] = leavesIn(state, main.from, main.to).filter(
			(each) => trimmed(state, Math.max(main.from, each.from), Math.min(main.to, each.to)) !== null,
		);
		if (leaf === undefined) return false;
		const own = trimmed(state, Math.max(main.from, leaf.from), Math.min(main.to, leaf.to));
		if (own === null) return false;
		const found: Span[] = [];
		pieces(state, leaf.node, grown(state, leaf, own, "Link"), "Link", found);
		const [piece] = found;
		if (piece === undefined || found.length > 1) return false;
		if (
			nodesIn(leaf.node, "Link", piece).some((each) => each.to > piece.from && each.from < piece.to)
		)
			return false;
		return send(
			[
				{ from: piece.from, insert: "[" },
				{ from: piece.to, insert: `](${source})` },
			],
			piece,
		);
	};
