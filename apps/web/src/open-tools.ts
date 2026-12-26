import { useSyncExternalStore } from "react";
import { cookieText, cookieValue, writeCookie } from "./lib/cookies.ts";
import type { FolderFacts, FolderPlan } from "./open-folder.ts";
import {
	type CommandTool,
	folderCommand,
	hasLink,
	type LinkTool,
	TOOLS,
	toolLink,
} from "./open-links.ts";

// SHIP-420: which tools the Open in menu shows, the one the shortcut opens, and what that key does. The choices are
// ShipFR's own fixed words, so they are a plain cookie like the theme; the prompt's wording is private and is kept apart
// (`wording.ts`). The rules are in docs/open-in.md.

/** A tool of the menu. */
export type Tool = LinkTool | CommandTool;

export interface ToolChoices {
	/** The tools the menu shows, in its order. */
	readonly shown: readonly Tool[];
	/** The one the shortcut opens; null when none is chosen. Never a hidden one. */
	readonly preferred: Tool | null;
}

/** Without a choice: every tool, and no default. */
const NO_CHOICE: ToolChoices = { shown: TOOLS, preferred: null };

const TOOLS_COOKIE = "shipfr_tools";

function toolOf(text: string | undefined): Tool | null {
	return TOOLS.find((tool) => tool === text) ?? null;
}

/**
 * The choices a cookie's text keeps: `<default>.<hidden>.<hidden>…`, the default empty when there is none. It names the
 * tools that are hidden, never those that show, so a tool a later ShipFR adds shows. A name this ShipFR doesn't know, one
 * a tool had before it was renamed or one of a newer ShipFR, says nothing here.
 */
export function toolsFromValue(text: string | undefined): ToolChoices {
	if (text === undefined || text === "") return NO_CHOICE;
	const [first, ...rest] = text.split(".");
	const hidden = new Set(rest.map(toolOf));
	const shown = TOOLS.filter((tool) => !hidden.has(tool));
	const preferred = toolOf(first);
	return { shown, preferred: preferred !== null && shown.includes(preferred) ? preferred : null };
}

/** The text that keeps the choices; null when there is nothing to keep. */
export function toolsValue({ shown, preferred }: ToolChoices): string | null {
	const hidden = TOOLS.filter((tool) => !shown.includes(tool));
	if (hidden.length === 0 && preferred === null) return null;
	return [preferred ?? "", ...hidden].join(".");
}

/** The choices with a tool shown or hidden. Hiding the default leaves none. */
export function showTool(choices: ToolChoices, tool: Tool, show: boolean): ToolChoices {
	return {
		shown: TOOLS.filter((each) => (each === tool ? show : choices.shown.includes(each))),
		preferred: !show && choices.preferred === tool ? null : choices.preferred,
	};
}

const listeners = new Set<() => void>();

function changed(): void {
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

let cached: { readonly text: string | undefined; readonly choices: ToolChoices } | null = null;

function read(): ToolChoices {
	const text = cookieValue(document.cookie, TOOLS_COOKIE);
	if (cached === null || cached.text !== text) cached = { text, choices: toolsFromValue(text) };
	return cached.choices;
}

/** The person's tools, kept current as this page or, once it is in view again, another tab changes them. */
export function useTools(): ToolChoices {
	return useSyncExternalStore(subscribe, read);
}

/** Changes the person's tools, from what the cookie holds now: another tab may have changed them since this one drew. */
export function changeTools(change: (now: ToolChoices) => ToolChoices): void {
	writeCookie(cookieText(TOOLS_COOKIE, toolsValue(change(read()))));
	changed();
}

if (typeof document !== "undefined") {
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible") changed();
	});
}

/** What the shortcut does for an issue. */
export type DefaultStep =
	/** The folder isn't certain, or there is something to tell first: the menu, where the person sees it and chooses. */
	| { readonly kind: "menu" }
	/** The tool's own link. */
	| { readonly kind: "link"; readonly tool: Tool; readonly folder: string; readonly href: string }
	/** The notice of what leaves the machine: only its button opens the tool. */
	| { readonly kind: "cowork"; readonly folder: string }
	/** The command that opens the folder and the prompt, each to copy. */
	| { readonly kind: "command"; readonly tool: CommandTool; readonly folder: string };

/**
 * What the shortcut does (SHIP-420): the default tool in the issue's folder, only when that folder is certain by
 * `folderPlan`'s rule: the menu would have it chosen already. Otherwise the menu: with no default, on another machine's
 * page, with a folder to pick, or when the tool can't take the folder or the prompt. So too when the work tree the
 * issue's live attempt works in isn't found: the menu would choose the checkout, but it says what is missing, and a key
 * that opens at once would not.
 */
export function defaultStep(
	preferred: Tool | null,
	facts: FolderFacts,
	plan: FolderPlan,
	prompt: string,
	platform?: string,
): DefaultStep {
	const menu: DefaultStep = { kind: "menu" };
	if (preferred === null || plan.kind !== "folders") return menu;
	const { attempt } = facts;
	if (attempt !== null && attempt.repository !== null && attempt.folder === null) return menu;
	const folder = plan.folders.find(({ id }) => id === plan.chosen)?.path;
	if (folder === undefined) return menu;
	if (!hasLink(preferred)) {
		if (folderCommand(preferred, folder) === null) return menu;
		return { kind: "command", tool: preferred, folder };
	}
	if (preferred === "claude-cowork") {
		// Its own prompt is made with the notice; here only the folder is asked about.
		if (!toolLink(preferred, folder, "", platform).ok) return menu;
		return { kind: "cowork", folder };
	}
	const link = toolLink(preferred, folder, prompt, platform);
	return link.ok ? { kind: "link", tool: preferred, folder, href: link.href } : menu;
}
