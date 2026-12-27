import type { EditorState, StateCommand } from "@codemirror/state";
import { shortcutSteps } from "../commands.ts";
import {
	type BlockKind,
	blockKind,
	codeBlock,
	inQuote,
	insertBlock,
	setBlock,
	setQuote,
} from "./blocks.ts";
import { hiddenIn } from "./editing.ts";
import type { IconName } from "./icons.ts";
import { type InlineKind, inlineOn, linkHere, setLink, toggleInline } from "./inline.ts";
import { nodeAt } from "./language.ts";
import { type EditorShortcutId, editorShortcut } from "./shortcuts.ts";
import { tableAt } from "./tables.ts";

/** The formatting commands as the toolbar, the slash menu and the keys give them: one name, icon and shortcut each. */

export interface Format {
	readonly id: string;
	readonly label: string;
	readonly icon: IconName;
	readonly shortcut?: EditorShortcutId;
	readonly run: StateCommand;
	/** Whether the selected text has it now, for one that can be turned off. */
	readonly on?: (state: EditorState) => boolean;
}

const inline = (id: InlineKind, label: string): Format => ({
	id,
	label,
	icon: id,
	shortcut: id,
	run: toggleInline(id),
	on: (state) => inlineOn(state, id),
});

const block = (id: Exclude<BlockKind, "text">, label: string): Format => ({
	id,
	label,
	icon: id,
	...(id === "bullet" || id === "number" || id === "task" ? { shortcut: id } : {}),
	run: setBlock(id),
	on: (state) => blockKind(state) === id,
});

export const LINK: Format = {
	id: "link",
	label: "Link",
	icon: "link",
	shortcut: "link",
	// Asked only whether it can: the address comes from its field.
	run: ({ state, dispatch }) => {
		const here = linkHere(state);
		return here !== null && (here.exists || setLink("a")({ state, dispatch }));
	},
	on: (state) => linkHere(state)?.exists === true,
};

const HEADINGS = [
	block("h1", "Heading 1"),
	block("h2", "Heading 2"),
	block("h3", "Heading 3"),
] as const;
const LISTS = [
	block("bullet", "Bulleted list"),
	block("number", "Numbered list"),
	block("task", "Checklist"),
] as const;
const QUOTE: Format = { id: "quote", label: "Quote", icon: "quote", run: setQuote(), on: inQuote };

/** The toolbar's buttons, in groups. */
export const TOOLS: readonly (readonly Format[])[] = [
	[
		inline("bold", "Bold"),
		inline("italic", "Italic"),
		inline("strike", "Strikethrough"),
		inline("code", "Code"),
		LINK,
	],
	HEADINGS,
	[...LISTS, QUOTE],
];

/** Whether a command writes marks around words, and not a block. */
export const isInline = ({ id }: Format): boolean => id === LINK.id || id in INLINE;
const INLINE: Readonly<Record<InlineKind, true>> = {
	bold: true,
	italic: true,
	strike: true,
	code: true,
};

/** Every command a key runs, by the shortcut's ID. */
export const KEYED: ReadonlyMap<EditorShortcutId, Format> = new Map(
	[
		...TOOLS.flat(),
		{ id: "block", label: "Code block", icon: "block", shortcut: "block", run: codeBlock } as const,
	].flatMap((format: Format) => (format.shortcut === undefined ? [] : [[format.shortcut, format]])),
);

export interface MenuItem extends Format {
	/** Other words that find it. */
	readonly words: string;
	/** What a person types for it in Markdown, where it has no shortcut. */
	readonly typed: string;
}

/** The blocks the slash menu offers. It says what a block becomes, so it never turns one off. */
const MENU: readonly MenuItem[] = [
	...HEADINGS.map((each, at) => ({
		...each,
		run: setBlock(each.id as BlockKind, false),
		words: `h${at + 1} title`,
		typed: "#".repeat(at + 1),
	})),
	...LISTS.map((each) => ({
		...each,
		run: setBlock(each.id as BlockKind, false),
		words: { bullet: "unordered", number: "ordered", task: "todo task checkbox" }[each.id] ?? "",
		typed: "",
	})),
	{ ...QUOTE, run: setQuote(false), words: "blockquote", typed: ">" },
	{
		id: "block",
		label: "Code block",
		icon: "block",
		shortcut: "block",
		run: insertBlock("code"),
		words: "fence pre",
		typed: "```",
	},
	{
		id: "rule",
		label: "Divider",
		icon: "rule",
		run: insertBlock("rule"),
		words: "hr line rule separator",
		typed: "---",
	},
	{
		id: "table",
		label: "Table",
		icon: "table",
		run: insertBlock("table"),
		words: "grid",
		typed: "|--",
	},
	{
		id: "diagram",
		label: "Diagram",
		icon: "diagram",
		run: insertBlock("diagram"),
		words: "mermaid flowchart chart",
		typed: "```mermaid",
	},
];

/** The menu's rows for what was typed after the slash: those with a word that starts with it. */
export function matching(query: string): readonly MenuItem[] {
	const wanted = query.toLowerCase();
	return MENU.filter(({ label, words }) =>
		` ${label} ${words}`.toLowerCase().includes(` ${wanted}`),
	);
}

/** Whether a command would change something here: asked of the command itself, which writes nothing it can't. */
export const canRun = (state: EditorState, run: StateCommand): boolean =>
	run({ state, dispatch: () => {} });

const WHERE: readonly (readonly [string, readonly string[]])[] = [
	["in code", ["FencedCode", "CodeBlock", "InlineCode"]],
	["in frontmatter", ["Frontmatter"]],
	["in raw HTML", ["HTMLBlock", "CommentBlock", "ProcessingInstructionBlock"]],
	["in a link", ["Link", "LinkReference", "URL", "Autolink", "WikiLink"]],
];

/** Why a command does nothing here, to follow its name: "not in code". */
export function whyNot(state: EditorState, blocks = true): string {
	const { from, to } = state.selection.main;
	for (const [where, names] of WHERE)
		if (nodeAt(state, from, names) !== null || nodeAt(state, to, names) !== null)
			return `not ${where}`;
	// The words of a cell can be formatted: what can't be there is a block.
	if (tableAt(state, from) !== null || tableAt(state, to) !== null)
		return blocks ? "not in a table" : "Markdown can't write it here";
	const paragraph = nodeAt(state, from, ["Paragraph"]);
	if (paragraph !== null && hiddenIn(state, paragraph)?.name === "Table") return "not in a table";
	return "Markdown can't write it here";
}

export const isMac = (): boolean =>
	typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** A format's shortcut as chips show it (`⌘B`), and as `aria-keyshortcuts` names it (`Meta+B`). */
export function keysOf(id: EditorShortcutId): { readonly shown: string; readonly aria: string } {
	const mac = isMac();
	const [shortcut = []] = editorShortcut(id).keys;
	const aria = shortcut.map((step) =>
		step.map((key) => (key === "Mod" ? (mac ? "Meta" : "Control") : key)).join("+"),
	);
	return { shown: shortcutSteps(shortcut, mac).join(" "), aria: aria.join(" ") };
}
