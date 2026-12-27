import { isolateHistory } from "@codemirror/commands";
import {
	type EditorState,
	type Extension,
	Prec,
	StateEffect,
	StateField,
	type Transaction,
} from "@codemirror/state";
import {
	type Command,
	EditorView,
	keymap,
	showTooltip,
	type Tooltip,
	ViewPlugin,
	type ViewUpdate,
} from "@codemirror/view";
import { place, say } from "./beside.ts";
import { LITERAL } from "./editing.ts";
import { type IconName, icon } from "./icons.ts";
import { nodeAt } from "./language.ts";
import { lookups, type Sought, type Suggestion, type Suggestions } from "./lookups.ts";

/**
 * The menu of issues, records and documents that an ID, `[[` or `@` opens. Only typing one opens it, and only a row
 * that is marked takes Enter or Tab: a search marks its best match when each word typed starts one of its name, and an
 * ID, which is a reference as it stands, marks none until an arrow does. All else stays as it was typed.
 */

type By = Sought["by"];

interface Menu {
	readonly by: By;
	/** Where the ID, the `[[` or the `@` starts, and the cursor after what is typed. */
	readonly from: number;
	readonly to: number;
	/** What is looked for: the text without its `[[` or `@`. */
	readonly query: string;
	readonly found: Suggestions;
	/** The marked row's key. */
	readonly active: string | null;
	/** Null while there is nothing to show, and while an input method composes: it takes no key then. */
	readonly tip: Tooltip | null;
}

const close = StateEffect.define<null>();
const mark = StateEffect.define<string>();
/** The input method is done with its words. */
const composed = StateEffect.define<null>();

const LISTBOX = "lv-suggest";
const optionId = ({ key }: Suggestion): string => `${LISTBOX}-${encodeURIComponent(key)}`;

// When it opens ------------------------------------------------------------------------------------------------------

/** What each may hold, from its start to the cursor. */
const TYPED: Readonly<Record<By, RegExp>> = {
	id: /^([A-Za-z][A-Za-z0-9]*-[1-9][0-9.]{0,30})$/,
	wiki: /^\[\[((?:[^\s[\]|#][^[\]|#\r\n]{0,80})?)$/,
	any: /^@((?:[^\s@][^\r\n]{0,80})?)$/,
};

/** Characters after which an ID or an `@` is more of a word, a path, an address or an escape. */
const JOINED = /[\p{L}\p{M}\p{N}_./\\@#&=+:$!-]$/u;
/** What would make the reference written before it another word. */
const GOES_ON = /^[\p{L}\p{M}\p{N}_/-]/u;

/** Text that is code, an address, HTML or metadata. */
const PLAIN = [
	...LITERAL.filter((name) => name !== "Table"),
	"InlineCode",
	"Image",
	"Autolink",
	"URL",
	"HTMLTag",
	"Comment",
	"ProcessingInstruction",
];

/** Code, an address or a tag that is still being typed, which Markdown reads as text until it is closed. */
function isUnclosed(before: string): boolean {
	const text = before.replace(/(?<![`\\])(`+)(?!`)(?:.*?[^`])\1(?!`)/g, "");
	return /(?<!\\)`/.test(text) || /\]\([^()]*$/.test(text) || /<(?:[A-Za-z/!?][^<>]*)?$/.test(text);
}

/** Whether an odd number of backslashes ends the text, so that what comes next is escaped. */
function isEscaped(before: string): boolean {
	let at = before.length;
	while (before[at - 1] === "\\") at -= 1;
	return (before.length - at) % 2 === 1;
}

/** Whether a `[[` before the cursor has no `]` after it: what comes next is in that link. */
function inWikiLink(before: string): boolean {
	const at = before.lastIndexOf("[[");
	return at !== -1 && !before.includes("]", at);
}

function opensAt(state: EditorState, by: By, from: number, head: number): boolean {
	const line = state.doc.lineAt(head);
	const before = line.text.slice(0, from - line.from);
	const after = state.sliceDoc(head, head + 2);
	if (by === "wiki") {
		// `\[[` is text, `![[` an image, and of three brackets the last two are the link's.
		if (/(?:!|\[)$/.test(before) || isEscaped(before)) return false;
		if (after.startsWith("[")) return false;
	} else if (JOINED.test(before) || GOES_ON.test(after) || inWikiLink(before)) return false;
	if (isUnclosed(before)) return false;
	if (nodeAt(state, head, by === "wiki" ? PLAIN : [...PLAIN, "WikiLink"]) !== null) return false;
	const link = nodeAt(state, head, ["Link"]);
	return link === null || link.getChild("URL") === null;
}

/** The menu a typed character opens: an `@`, the second `[`, or the first digit of an ID. */
function opened(tr: Transaction): { readonly by: By; readonly from: number } | null {
	if (!tr.docChanged || !tr.isUserEvent("input.type") || tr.isUserEvent("input.type.compose"))
		return null;
	const { state } = tr;
	const { main } = state.selection;
	let typed = "";
	let count = 0;
	tr.changes.iterChanges((_fromA, _toA, _fromB, toB, text) => {
		count += 1;
		if (toB === main.head) typed = text.toString();
	});
	if (count !== 1 || !main.empty || !/^[@[1-9]$/.test(typed)) return null;
	const { head } = main;
	const start = ((): { by: By; from: number } | null => {
		if (typed === "@") return { by: "any", from: head - 1 };
		if (typed === "[")
			return state.sliceDoc(head - 2, head) === "[[" ? { by: "wiki", from: head - 2 } : null;
		const id = /[A-Za-z][A-Za-z0-9]*-[1-9]$/.exec(state.sliceDoc(Math.max(0, head - 40), head));
		return id === null ? null : { by: "id", from: head - id[0].length };
	})();
	return start !== null && opensAt(state, start.by, start.from, head) ? start : null;
}

// What it holds ------------------------------------------------------------------------------------------------------

const NONE: Suggestions = { options: [], total: 0, note: null };
const isEmpty = ({ options, note }: Suggestions): boolean => options.length === 0 && note === null;

/** The menu for the text from `from` to the cursor; null once that is nothing it could be for. */
function read(
	state: EditorState,
	{ by, from }: Pick<Menu, "by" | "from">,
	before: Menu | null,
	composing = false,
): Menu | null {
	const { main } = state.selection;
	if (!main.empty || main.head <= from || state.field(place) !== "text") return null;
	const to = main.head;
	if (composing) {
		return before === null ? null : { ...before, from, to, tip: null };
	}
	const query = TYPED[by].exec(state.sliceDoc(from, to))?.[1];
	if (query === undefined) return null;
	const same = before !== null && before.query === query;
	// More letters never match what fewer didn't.
	const none = before !== null && !same && isEmpty(before.found) && query.startsWith(before.query);
	let found = none ? NONE : state.facet(lookups).suggest.find({ by, text: query });
	if (found === null) return null;
	const ended = query === "" || /\s$/.test(query);
	// Words that match nothing are ordinary writing.
	if (isEmpty(found) && query !== "" && ended) return null;
	// A list that comes later doesn't move the mark from the row the person saw it on.
	const seen = same ? activeOf(before) : null;
	if (seen !== null && !found.options.some(({ key }) => key === seen.key))
		found = { ...found, options: [...found.options.slice(0, -1), seen] };
	const best = found.options[0];
	const active = seen?.key ?? (by === "id" || ended || best?.sure !== true ? null : best.key);
	const shown = found.options.length > 0 || (found.note !== null && by !== "id");
	const tip = !shown
		? null
		: before?.tip?.pos === from
			? before.tip
			: { pos: from, above: false, create };
	return { by, from, to, query, found, active, tip };
}

export const suggesting = StateField.define<Menu | null>({
	create: () => null,
	update(value, tr) {
		const { state } = tr;
		for (const effect of tr.effects) {
			if (effect.is(close)) return null;
			if (effect.is(mark) && value !== null) return { ...value, active: effect.value };
		}
		if (value === null) {
			const start = opened(tr);
			return start === null ? null : read(state, start, null);
		}
		if (tr.docChanged && !tr.isUserEvent("input.type") && !tr.isUserEvent("delete")) return null;
		const from = tr.changes.mapPos(value.from, 1);
		const now = { by: value.by, from };
		if (tr.isUserEvent("input.type.compose")) return read(state, now, value, true);
		if (tr.docChanged || tr.effects.some((effect) => effect.is(composed)))
			return read(state, now, value);
		if (state.selection.main.head !== value.to || !state.selection.main.empty) return null;
		if (state.field(place) !== "text") return null;
		// The host knows more: the same words may match more now.
		return tr.startState.facet(lookups) === state.facet(lookups)
			? value
			: read(state, now, value, false);
	},
	provide: (field) => [
		showTooltip.from(field, (value) => value?.tip ?? null),
		EditorView.contentAttributes.from(field, (value): Record<string, string> => {
			if (value === null || value.tip === null || value.found.options.length === 0) return {};
			const active = activeOf(value);
			return {
				"aria-haspopup": "listbox",
				"aria-autocomplete": "list",
				"aria-controls": LISTBOX,
				...(active === null ? {} : { "aria-activedescendant": optionId(active) }),
			};
		}),
	],
});

/** The row that Enter and Tab take; null when they are the text's. */
export const activeOf = ({ found, active }: Menu): Suggestion | null =>
	found.options.find(({ key }) => key === active) ?? null;

// How it looks -------------------------------------------------------------------------------------------------------

const ICONS: Readonly<Record<Suggestion["kind"], IconName>> = {
	issue: "issue",
	record: "record",
	document: "document",
};

const span = (className: string, text: string): HTMLSpanElement => {
	const made = document.createElement("span");
	made.className = className;
	made.textContent = text;
	return made;
};

/** An option's ID and title, as they are said once it is chosen. */
const nameOf = ({ id, title }: Suggestion): string => (id === null ? title : `${id} ${title}`);

function rowOf(view: EditorView, option: Suggestion): HTMLElement {
	const row = document.createElement("div");
	row.id = optionId(option);
	row.setAttribute("role", "option");
	if (option.text === null) row.setAttribute("aria-disabled", "true");
	row.title = option.detail === null ? nameOf(option) : `${nameOf(option)}, ${option.detail}`;
	const detail = option.why ?? option.detail;
	// The spaces are for its name: the row itself sets its parts apart.
	row.append(
		icon(ICONS[option.kind]),
		...(option.id === null ? [] : [span("lv-suggest-id", option.id), " "]),
		span("lv-menu-label", option.title),
		...(detail === null ? [] : [" ", span("lv-suggest-detail", detail)]),
	);
	row.addEventListener("click", () => {
		choose(view, option);
	});
	return row;
}

const create: Tooltip["create"] = (view) => {
	const dom = document.createElement("div");
	dom.className = "lv-float lv-menu lv-suggest";
	// A press keeps the focus in the text.
	dom.addEventListener("mousedown", (event) => event.preventDefault());
	const list = document.createElement("div");
	list.id = LISTBOX;
	list.setAttribute("role", "listbox");
	list.setAttribute("aria-label", "Issues and documents");
	const foot = document.createElement("div");
	foot.className = "lv-suggest-foot";
	dom.append(list, foot);
	let drawn: Suggestions | null = null;
	const show = ({ found, active }: Menu): void => {
		const { options, total, note } = found;
		if (found !== drawn) {
			drawn = found;
			list.hidden = options.length === 0;
			list.replaceChildren(...options.map((option) => rowOf(view, option)));
		}
		options.forEach((option, at) => {
			list.children[at]?.setAttribute("aria-selected", String(option.key === active));
		});
		const told = note ?? (total > options.length ? `${options.length} of ${total}` : null);
		foot.replaceChildren(
			...(told === null ? [] : [span("lv-suggest-note", told)]),
			...(active === null && options.length > 0 ? [span("lv-suggest-hint", "↓ to choose")] : []),
		);
		foot.hidden = foot.children.length === 0;
	};
	const reveal = (): void =>
		list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
	const now = view.state.field(suggesting);
	if (now !== null) show(now);
	return {
		dom,
		offset: { x: 0, y: 4 },
		mount: reveal,
		update: ({ state, startState }) => {
			const now = state.field(suggesting);
			if (now === null || now === startState.field(suggesting)) return;
			show(now);
			view.requestMeasure({ read: () => {}, write: reveal, key: dom });
		},
	};
};

/** How long a person has stopped typing before the count is said over their letters. */
const SAY_MS = 500;

/** How long after an answer Enter is still for the text the person saw before it. */
const ANSWER_MS = 400;

/** Asks the host for what it hasn't read, and says how many match. */
const telling = ViewPlugin.fromClass(
	class {
		private timer = 0;
		private said: string | null = null;
		/** When an answer marked a row where none was. */
		private answered = Number.NEGATIVE_INFINITY;
		private readonly view: EditorView;
		constructor(view: EditorView) {
			this.view = view;
		}
		update({ state, startState }: ViewUpdate): void {
			const now = state.field(suggesting);
			const before = startState.field(suggesting);
			if (now === before) return;
			const learnt = startState.facet(lookups) !== state.facet(lookups);
			window.clearTimeout(this.timer);
			this.answered =
				now?.query === before?.query && now?.active != null && before?.active == null && learnt
					? performance.now()
					: Number.NEGATIVE_INFINITY;
			if (now === null) {
				this.said = null;
				return;
			}
			const { suggest } = state.facet(lookups);
			const opening = before === null || before.from !== now.from;
			if (opening || suggest !== startState.facet(lookups).suggest)
				suggest.ask({ by: now.by, text: now.query }, opening);
			this.timer = window.setTimeout(() => {
				const text = countOf(now);
				if (text === null || text === this.said) return;
				this.said = text;
				this.view.dispatch({ effects: EditorView.announce.of(text) });
			}, SAY_MS);
		}
		/** Whether the marked row came only now, so that Enter isn't for it. */
		justAnswered(): boolean {
			return performance.now() - this.answered < ANSWER_MS;
		}
		destroy(): void {
			window.clearTimeout(this.timer);
		}
	},
	{
		eventHandlers: {
			compositionend(_event, view) {
				// Once the input method's last change is in the text.
				const settle = (tries: number): void => {
					if (!view.dom.isConnected || view.state.field(suggesting) === null) return;
					if (!view.composing) view.dispatch({ effects: composed.of(null) });
					else if (tries > 0) window.setTimeout(() => settle(tries - 1), 30);
				};
				window.setTimeout(() => settle(5), 30);
			},
		},
	},
);

/** What is said of the menu once the person stops typing. */
function countOf({ by, query, found, active, tip }: Menu): string | null {
	const { options, total, note } = found;
	if (options.length === 0) {
		if (note !== null) return tip === null ? null : note;
		return by === "id" || query === "" ? null : "No match";
	}
	const count = total === 1 ? "1 match" : `${total} matches`;
	return active === null ? `${count}, Down Arrow to choose` : count;
}

// What it writes -----------------------------------------------------------------------------------------------------

/**
 * The reference in place of what was typed for it, as one change to undo. Null where the new text wouldn't read it as
 * one. A rule of the editor may refuse the change: then the transaction only says why.
 */
export function written(state: EditorState, option: Suggestion): Transaction | null {
	const now = state.field(suggesting);
	const { text } = option;
	if (now === null || text === null) return null;
	// The brackets that close it may be there already.
	const closed = now.by === "wiki" && state.sliceDoc(now.to, now.to + 2) === "]]";
	const to = closed ? now.to + 2 : now.to;
	const effects = [close.of(null), EditorView.announce.of(nameOf(option))];
	if (state.sliceDoc(now.from, to) === text)
		return state.update({ selection: { anchor: to }, effects, userEvent: "select" });
	// Not `planned`: every rule for typed text holds for this too, a table's first of all.
	const tr = state.update({
		changes: { from: now.from, to, insert: text },
		selection: { anchor: now.from + text.length },
		effects,
		annotations: isolateHistory.of("full"),
		userEvent: "input.complete",
		scrollIntoView: true,
	});
	return tr.docChanged && !isWritten(tr.state, text) ? null : tr;
}

function choose(view: EditorView, option: Suggestion): void {
	const tr = written(view.state, option);
	if (tr === null) {
		say(view, `${option.title}: ${option.why ?? "Markdown can't write it here"}`);
		return;
	}
	view.dispatch(tr);
	// A rule that writes the change its own way leaves the effects out.
	if (view.state.field(suggesting) !== null) view.dispatch({ effects: close.of(null) });
	view.focus();
}

/** Whether the text before the cursor is the reference, read as one. */
function isWritten(state: EditorState, text: string): boolean {
	const to = state.selection.main.head;
	const from = to - text.length;
	if (state.sliceDoc(from, to) !== text) return false;
	if (!text.startsWith("[[")) return true;
	const link = nodeAt(state, from + 2, ["WikiLink"]);
	return link !== null && link.from === from && link.to === to;
}

// Its keys -----------------------------------------------------------------------------------------------------------

/** A key of the menu while it is shown: any other time the key is the text's. */
const whileShown =
	(run: (view: EditorView, menu: Menu) => boolean): Command =>
	(view) => {
		const now = view.state.field(suggesting);
		return now !== null && now.tip !== null && run(view, now);
	};

const move = (by: 1 | -1): Command =>
	whileShown((view, { found: { options }, active }) => {
		const at = options.findIndex(({ key }) => key === active);
		const next = at < 0 ? (by > 0 ? 0 : options.length - 1) : at + by;
		const option = options[(next + options.length) % options.length];
		if (option === undefined) return false;
		view.dispatch({ effects: mark.of(option.key) });
		return true;
	});

const take = whileShown((view, now) => {
	const option = activeOf(now);
	if (option === null || view.plugin(telling)?.justAnswered() === true) return false;
	choose(view, option);
	return true;
});

export const suggestMenu: Extension = [
	suggesting,
	telling,
	Prec.high(
		keymap.of([
			{ key: "ArrowDown", run: move(1) },
			{ key: "ArrowUp", run: move(-1) },
			{ key: "Enter", run: take },
			{ key: "Tab", run: take },
			{
				key: "Escape",
				run: whileShown((view) => {
					view.dispatch({ effects: close.of(null) });
					return true;
				}),
			},
		]),
	),
];
