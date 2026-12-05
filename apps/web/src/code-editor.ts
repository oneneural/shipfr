import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import {
	defineLanguageFacet,
	HighlightStyle,
	Language,
	LanguageSupport,
	syntaxHighlighting,
} from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap, lineNumbers } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { GFM, type MarkdownConfig, parser } from "@lezer/markdown";

/**
 * The source editor (SHIP-305.5): CodeMirror 6 with Markdown colouring, loaded on demand (`import()`), so the app's
 * first load doesn't carry it. Only the pieces it needs: the view, history, the default keys and the Markdown parser
 * with GFM and a frontmatter block, not `@codemirror/lang-markdown`, which brings HTML, CSS and JavaScript grammars.
 * Its colours are classes, styled from the theme's variables in `styles.css`, so light and dark follow the app.
 */

export interface CodeEditorOptions {
	readonly text: string;
	/** The editor's accessible name. */
	readonly label: string;
	readonly onChange: (text: string) => void;
	/** Mod+S. */
	readonly onSave: () => void;
	/** Escape. */
	readonly onLeave: () => void;
}

export interface CodeEditor {
	/** Puts `text` in place of the editor's, as one change the person can undo. */
	setText(text: string): void;
	focus(): void;
	destroy(): void;
}

const FENCE = /^(---|\.\.\.)\s*$/;

/** A frontmatter block at the very start (`---` to the next `---` or `...` line): coloured as metadata, not Markdown. */
const frontmatter: MarkdownConfig = {
	defineNodes: [{ name: "Frontmatter", block: true, style: tags.meta }],
	parseBlock: [
		{
			name: "Frontmatter",
			before: "HorizontalRule",
			parse(cx, line) {
				if (cx.lineStart !== 0 || !/^---\s*$/.test(line.text)) return false;
				let end = line.text.length;
				while (cx.nextLine()) {
					end = cx.lineStart + line.text.length;
					if (FENCE.test(line.text)) {
						cx.nextLine();
						break;
					}
				}
				cx.addElement(cx.elt("Frontmatter", 0, end));
				return true;
			},
		},
	],
};

const markdown = new LanguageSupport(
	new Language(defineLanguageFacet(), parser.configure([GFM, frontmatter]), [], "markdown"),
);

const colours = HighlightStyle.define([
	{ tag: tags.meta, class: "tok-meta" },
	{ tag: tags.heading, class: "tok-heading" },
	{ tag: [tags.emphasis], class: "tok-emphasis" },
	{ tag: [tags.strong], class: "tok-strong" },
	{ tag: tags.strikethrough, class: "tok-strike" },
	{ tag: [tags.link, tags.url], class: "tok-link" },
	{ tag: tags.monospace, class: "tok-code" },
	{ tag: tags.quote, class: "tok-quote" },
	{ tag: [tags.list, tags.processingInstruction, tags.contentSeparator], class: "tok-mark" },
]);

export function mountCodeEditor(parent: HTMLElement, options: CodeEditorOptions): CodeEditor {
	const view = new EditorView({
		parent,
		state: EditorState.create({
			doc: options.text,
			extensions: [
				// Only LF breaks a line: a lone CR in the file stays text, as ShipFR keeps it.
				EditorState.lineSeparator.of("\n"),
				lineNumbers(),
				drawSelection(),
				history(),
				keymap.of([
					{
						key: "Mod-s",
						preventDefault: true,
						run: () => {
							options.onSave();
							return true;
						},
					},
					{
						key: "Escape",
						run: () => {
							options.onLeave();
							return true;
						},
					},
					...defaultKeymap,
					...historyKeymap,
				]),
				markdown,
				syntaxHighlighting(colours),
				EditorView.lineWrapping,
				EditorView.contentAttributes.of({
					"aria-label": options.label,
					"aria-multiline": "true",
					spellcheck: "true",
					autocapitalize: "off",
					"data-doc-editor": "",
				}),
				EditorView.updateListener.of((update) => {
					if (update.docChanged) options.onChange(update.state.doc.toString());
				}),
			],
		}),
	});
	return {
		setText(text) {
			if (text === view.state.doc.toString()) return;
			view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
		},
		focus() {
			view.focus();
		},
		destroy() {
			view.destroy();
		},
	};
}
