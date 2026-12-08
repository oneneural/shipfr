import { useSyncExternalStore } from "react";
import { cookieText, cookieValue, writeCookie } from "./lib/cookies.ts";

/**
 * How an opened issue shows: as a full page in place of the list (the default, decision-23), or in a pane beside it
 * (SHIP-11.5). The choice is a cookie like the theme (`lib/cookies.ts`), made in the issues' Display menu (SHIP-289.8).
 */
export type IssueView = "page" | "pane";

export const ISSUE_VIEW_COOKIE = "shipfr_issue_view";

/** The pane when the cookie says exactly `pane`, otherwise the full page. */
export function issueViewFromCookie(cookies: string): IssueView {
	return cookieValue(cookies, ISSUE_VIEW_COOKIE) === "pane" ? "pane" : "page";
}

/** The cookie that keeps a choice; the full page, the default, is kept by clearing it. */
export function issueViewCookie(view: IssueView): string {
	return cookieText(ISSUE_VIEW_COOKIE, view === "pane" ? "pane" : null);
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** The chosen view, read from its cookie, so every part of the page shows the same one and follows a change at once. */
export function useIssueView(): IssueView {
	return useSyncExternalStore(subscribe, () => issueViewFromCookie(document.cookie));
}

/** Keeps a new choice and applies it at once: an issue open in the list's view shows the new way. */
export function chooseIssueView(view: IssueView): void {
	writeCookie(issueViewCookie(view));
	for (const listener of listeners) listener();
}

/**
 * Whether a path opens an issue (`/projects/<ref>/issues/<issue>`, or under the Backlog or Blocked view or a saved
 * view, `/projects/<ref>/backlog/issues/<issue>`, `/projects/<ref>/views/<view>/issues/<issue>`), whatever view shows it.
 */
export function opensAnIssue(pathname: string): boolean {
	return /^\/projects\/[^/]+\/(?:(?:backlog|blocked|views\/[^/]+)\/)?issues\/[^/]+\/?$/.test(
		pathname,
	);
}

/**
 * Which list a path is, or opens an issue over: the project's ref, with the view when it is Backlog, Blocked or a saved
 * view (`ATL`, `ATL/backlog`, `ATL/views/view-2`, as `listKey` names them); null for any other path.
 */
function issuesOf(pathname: string): string | null {
	const match =
		/^\/projects\/([^/]+)(\/(?:backlog|blocked|views\/[^/]+))?(?:\/issues\/[^/]+)?\/?$/.exec(
			pathname,
		);
	return match === null ? null : `${match[1]}${match[2] ?? ""}`;
}

/**
 * Whether a path is the list `list` names (`listKey` in `view.ts`), or opens an issue over it: the project's ref in
 * any case or encoding.
 */
export function isListPath(pathname: string, list: string): boolean {
	const at = issuesOf(pathname);
	if (at === null) return false;
	try {
		return decodeURIComponent(at).toLowerCase() === list.toLowerCase();
	} catch {
		return false;
	}
}

/**
 * Whether a navigation goes between one list (a project's Issues, Backlog or Blocked) and the issues opened over it.
 * The list stays mounted then, under the full page or beside the pane, and keeps its own scroll, so the router's
 * scroll restoration must leave it alone: the router saves a position only after a scroll event, which comes with the
 * next frame, and would put back a stale one when a row opens sooner (SHIP-13.13).
 */
export function keepsListMounted(from: string, to: string): boolean {
	const project = issuesOf(from);
	return project !== null && project === issuesOf(to);
}

/** What the router keeps with a history entry that a list opened (a row's link, or Enter): the list's key. */
export interface FromList {
	readonly fromList?: string;
}

/**
 * Whether the entry before this one is the list, so going back returns to it rather than adding an entry. `list` is
 * the list's key (`listKey` in `view.ts`: the project's ref in URLs, with `/backlog` or `/blocked` for those views).
 * The browser keeps the state across a reload, so this holds after one too.
 */
export function opensFromList(state: FromList | undefined, list: string): boolean {
	return state?.fromList === list;
}
