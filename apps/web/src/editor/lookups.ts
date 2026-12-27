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

/** What a person types to name something: an ID, a wiki link's target after `[[`, or words after an `@`. */
export interface Sought {
	readonly by: "id" | "wiki" | "any";
	readonly text: string;
}

/** Something the text can name, and the reference that names it. */
export interface Suggestion {
	/** Its own among all that can be named. */
	readonly key: string;
	readonly kind: "issue" | "record" | "document";
	readonly id: string | null;
	readonly title: string;
	readonly detail: string | null;
	/** What is written for it; null when Markdown can't name it, with `why`. */
	readonly text: string | null;
	readonly why?: string;
	/** Whether each word typed starts a word of its name: a best match that isn't sure waits to be picked. */
	readonly sure: boolean;
}

export interface Suggestions {
	/** The best matches, the best first. */
	readonly options: readonly Suggestion[];
	/** How many match in all. */
	readonly total: number;
	/** Why there may be more than this: still loading, or not to be had. */
	readonly note: string | null;
}

export interface Suggester {
	/** Reads what isn't known yet. `opening` when a menu opens: then also what is out of date, or failed before. */
	readonly ask: (sought: Sought, opening: boolean) => void;
	/** What matches in what the host knows now. Null when nothing here could be meant. */
	readonly find: (sought: Sought) => Suggestions | null;
}

export interface Lookups {
	readonly references: (text: string) => readonly Reference[];
	readonly wiki: (target: string) => WikiAnswer;
	readonly image: (address: string) => ImageAnswer;
	readonly highlight: (language: string, code: string) => readonly CodeSpan[];
	readonly diagram: (text: string) => DiagramAnswer;
	readonly suggest: Suggester;
}

export const NO_LOOKUPS: Lookups = {
	references: () => [],
	wiki: () => null,
	image: () => null,
	highlight: () => [],
	diagram: () => null,
	suggest: { ask: () => {}, find: () => null },
};

export const lookups = Facet.define<Lookups, Lookups>({
	combine: (values) => values[0] ?? NO_LOOKUPS,
});
