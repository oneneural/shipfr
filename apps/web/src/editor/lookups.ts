import { Facet } from "@codemirror/state";

/**
 * What the editor asks its host, so it knows no project, no address and no renderer. Each answers at once, from what
 * the host knows now: when it learns more, it gives the editor new lookups (`setLookups`) and the text is drawn again.
 */

/** An issue or record ID in a piece of text, that the host can name. */
export interface Reference {
	readonly from: number;
	readonly to: number;
	readonly title: string;
	/** Shown after the ID, as in a rendered body; null for none. */
	readonly status: string | null;
}

/** Where a wiki link leads: its document's title, or why it leads nowhere. Null while the host doesn't know. */
export type WikiAnswer = { readonly title: string } | { readonly missing: string } | null;

/** An image: where to load it from and its size, or what to say in its place. Null while the host doesn't know. */
export type ImageAnswer =
	| { readonly src: string; readonly width: number; readonly height: number }
	| { readonly refused: string }
	| null;

/** A diagram drawn from its text, or why it couldn't be. Null while the host is drawing it. */
export type DiagramAnswer = { readonly svg: SVGElement } | { readonly failed: string } | null;

/** A coloured piece of a code block, as places in its text. In order, and none overlaps another. */
export interface CodeSpan {
	readonly from: number;
	readonly to: number;
	readonly className: string;
}

export interface Lookups {
	readonly references: (text: string) => readonly Reference[];
	readonly wiki: (target: string) => WikiAnswer;
	readonly image: (address: string) => ImageAnswer;
	readonly highlight: (language: string, code: string) => readonly CodeSpan[];
	readonly diagram: (text: string) => DiagramAnswer;
}

export const NO_LOOKUPS: Lookups = {
	references: () => [],
	wiki: () => null,
	image: () => null,
	highlight: () => [],
	diagram: () => null,
};

export const lookups = Facet.define<Lookups, Lookups>({
	combine: (values) => values[0] ?? NO_LOOKUPS,
});
