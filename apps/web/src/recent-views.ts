import type { ProjectSummary } from "@shipfr/contracts";
import { boundLegacy, privateValue, updatePrivate } from "./private-cookies.ts";
import { projectRef } from "./state.ts";

/**
 * Where you were in each project (SHIP-337.12, ADR 0031 call 12): per project and per list, the list's URL (its
 * filters, sort and open issue), its selected row and its scroll. Kept in this browser only, in one cookie sealed with
 * the browser key (`private-cookies.ts`, ADR 0033), so it survives the new port at each service start
 * (`lib/cookies.ts`) and no other server on 127.0.0.1 can read it. Two browsers keep their own, as Linear does per
 * device.
 */
/** The cookie that kept the states before ADR 0033; now sealed as `shipfr_recent_views_sealed`, the same text. */
export const RECENT_VIEWS_COOKIE = "shipfr_recent_views";
/** How many project and list states the cookie keeps, newest first. */
export const MAX_RECENT_VIEWS = 20;
/**
 * The most the cookie's text may take with its old name (`shipfr_recent_views=<text>`): older states go first to stay
 * under it. Sealed, the cookie then stays under 4,000 bytes (ADR 0033).
 */
export const MAX_RECENT_BYTES = 2800;
/** The format's version, first in the value: a value of another version is ignored. */
const VERSION = "1";

/**
 * A project's list that keeps its place: Issues (`""`), Backlog, Blocked, or a saved view by the ref its URL names.
 * The same suffix `listKey` (`view.ts`) puts after the project's ref.
 */
export type ListRoute = "" | "backlog" | "blocked" | `views/${string}`;

/** One list as it was last shown. */
export interface RecentView {
	/** The project, by `projectTag` of its UID. */
	readonly project: string;
	readonly list: ListRoute;
	/** The URL's search values, as the address bar has them, without the `?` (`state=todo,in_progress&sort=priority`). */
	readonly search: string;
	/** The issue open over the list, by the ref its URL names; null when none is. */
	readonly open: string | null;
	/** The selected row's ref; null when none is. */
	readonly selected: string | null;
	/** How far the list was scrolled, in CSS pixels. */
	readonly scroll: number;
}

/**
 * A project's UID as the cookie keeps it: its last 16 letters and digits, lower case. The random end of a UID, so
 * two projects never share it in practice, at half the length.
 */
export function projectTag(uid: string): string {
	return uid
		.toLowerCase()
		.replace(/[^0-9a-z]/g, "")
		.slice(-16);
}

/** A list in the cookie: nothing for Issues, `b` Backlog, `x` Blocked, `v` and its ref a saved view. */
function listCode(list: ListRoute): string {
	if (list.startsWith("views/")) return `v${list.slice("views/".length)}`;
	return list === "backlog" ? "b" : list === "blocked" ? "x" : "";
}

function listOfCode(code: string): ListRoute | null {
	if (code === "") return "";
	if (code === "b") return "backlog";
	if (code === "x") return "blocked";
	if (code.startsWith("v") && code.length > 1 && !code.includes("/"))
		return `views/${code.slice(1)}`;
	return null;
}

/**
 * One state in the cookie: project, list, open issue, selected row (empty when it is the open one), scroll and
 * search, each URL-encoded (but for `=` and `&`) and joined by `:`. Every character is one a cookie value may hold.
 */
function entryText(view: RecentView): string {
	return [
		view.project,
		listCode(view.list),
		view.open ?? "",
		view.selected === null || view.selected === view.open ? "" : view.selected,
		view.scroll > 0 ? String(Math.round(view.scroll)) : "",
		view.search,
	]
		.map(cookieSafe)
		.join(":");
}

/** URL-encoded, but for `=` and `&`, which a cookie value may hold and every search has: it keeps states short. */
function cookieSafe(text: string): string {
	return encodeURIComponent(text).replaceAll("%3D", "=").replaceAll("%26", "&");
}

function entryOf(text: string): RecentView | null {
	const parts = text.split(":");
	if (parts.length !== 6) return null;
	let fields: string[];
	try {
		fields = parts.map(decodeURIComponent);
	} catch {
		return null;
	}
	const [project = "", code = "", open = "", selected = "", scroll = "", search = ""] = fields;
	const list = listOfCode(code);
	if (!/^[0-9a-z]{1,16}$/.test(project) || list === null) return null;
	const at = /^\d{1,9}$/.test(scroll) ? Number(scroll) : 0;
	return {
		project,
		list,
		search: search.startsWith("?") ? search.slice(1) : search,
		open: open === "" ? null : open,
		selected: selected !== "" ? selected : open === "" ? null : open,
		scroll: at,
	};
}

/** The states a cookie value holds, newest first; a value ShipFR didn't write, or of another version, holds none. */
export function decodeRecentViews(value: string | undefined): RecentView[] {
	if (value === undefined || value === "") return [];
	const [version, ...entries] = value.split("|");
	if (version !== VERSION) return [];
	const views: RecentView[] = [];
	for (const text of entries) {
		const view = entryOf(text);
		if (view === null || views.some((held) => sameList(held, view))) continue;
		views.push(view);
		if (views.length === MAX_RECENT_VIEWS) break;
	}
	return views;
}

/**
 * The cookie value for these states, newest first: at most 20, and as many of the newest as keep the whole cookie
 * within `MAX_RECENT_BYTES`. A state too big to fit alone is left out.
 */
export function encodeRecentViews(views: readonly RecentView[]): string {
	let value = VERSION;
	let kept = 0;
	for (const view of views) {
		if (kept === MAX_RECENT_VIEWS) break;
		const next = `${value}|${entryText(view)}`;
		if (`${RECENT_VIEWS_COOKIE}=${next}`.length > MAX_RECENT_BYTES) continue;
		value = next;
		kept++;
	}
	return value;
}

/** The text that keeps these states; null when there are none. */
export function recentViewsValue(views: readonly RecentView[]): string | null {
	const value = encodeRecentViews(views);
	return value === VERSION ? null : value;
}

function sameList(
	a: Pick<RecentView, "project" | "list">,
	b: Pick<RecentView, "project" | "list">,
) {
	return a.project === b.project && a.list.toLowerCase() === b.list.toLowerCase();
}

/** The states with `view` as the newest, in place of the one it replaces. */
export function rememberView(views: readonly RecentView[], view: RecentView): RecentView[] {
	return [view, ...views.filter((held) => !sameList(held, view))].slice(0, MAX_RECENT_VIEWS);
}

/** The states without the project's `list` (a saved view that was removed). */
export function forgetView(
	views: readonly RecentView[],
	projectUid: string,
	list: ListRoute,
): RecentView[] {
	const gone = { project: projectTag(projectUid), list };
	return views.filter((held) => !sameList(held, gone));
}

/** The project's newest state, or the newest of one of its lists. */
export function recentView(
	views: readonly RecentView[],
	projectUid: string,
	list?: ListRoute,
): RecentView | undefined {
	const project = projectTag(projectUid);
	return views.find(
		(view) => view.project === project && (list === undefined || sameList(view, { project, list })),
	);
}

/** The path of a list, with an issue open over it or not. */
function listPath(ref: string, list: ListRoute, open: string | null): string {
	const base = `/projects/${encodeURIComponent(ref)}`;
	const at = list === "" ? base : `${base}/${list.split("/").map(encodeURIComponent).join("/")}`;
	return open === null ? at : `${at}/issues/${encodeURIComponent(open)}`;
}

/** What a recovered navigation keeps in its history entry: the list's key (`listKey`), so the list puts back its place. */
export interface Recovered {
	readonly recovered?: string;
}

/** Where a recovered navigation goes, and the history state that says it was recovered. */
export interface RecoveredTarget {
	readonly href: string;
	readonly state: { readonly recovered: string };
}

/**
 * Where going to a project takes you (`list` undefined): its newest list as it was, the open issue too. Or where going
 * to one of its lists takes you: that list's filters, sort, selected row and scroll, with no issue open (the one that
 * was is the selected row). Null when there is nothing to recover: the plain link then goes.
 */
export function recoveredTarget(
	views: readonly RecentView[],
	project: Pick<ProjectSummary, "key" | "uid">,
	list?: ListRoute,
): RecoveredTarget | null {
	const view = recentView(views, project.uid, list);
	if (view === undefined) return null;
	const ref = projectRef(project);
	const open = list === undefined ? view.open : null;
	const search = view.search === "" ? "" : `?${view.search}`;
	return {
		href: `${listPath(ref, view.list, open)}${search}`,
		state: { recovered: view.list === "" ? ref : `${ref}/${view.list}` },
	};
}

// A scroll waiting to settle before it is kept. Each change is applied to the newest states, another tab's too
// (`updatePrivate`), so two tabs don't undo each other's.
let pendingScroll: { view: RecentView; timer: ReturnType<typeof setTimeout> } | null = null;

// An old plain cookie held up to 3,072 bytes: it is sealed within today's budget.
boundLegacy(RECENT_VIEWS_COOKIE, (text) => recentViewsValue(decodeRecentViews(text)));

/** The states this browser keeps. */
export function readRecentViews(): RecentView[] {
	return decodeRecentViews(privateValue(RECENT_VIEWS_COOKIE));
}

/** Keeps a list's state as the newest. A scroll alone is kept a moment later, once it settles. */
export function recordView(view: RecentView, settle = false): void {
	if (pendingScroll !== null) {
		clearTimeout(pendingScroll.timer);
		const waiting = pendingScroll.view;
		pendingScroll = null;
		if (!sameList(waiting, view)) write(waiting);
	}
	if (!settle) {
		write(view);
		return;
	}
	pendingScroll = { view, timer: setTimeout(flushRecentViews, SETTLE_MS) };
}

/** How long a scroll waits before it is kept. */
const SETTLE_MS = 300;

/** Keeps a scroll still waiting: as the list goes, and as the page is left. */
export function flushRecentViews(): void {
	if (pendingScroll === null) return;
	clearTimeout(pendingScroll.timer);
	const { view } = pendingScroll;
	pendingScroll = null;
	write(view);
}

/** Forgets a project's list in this browser: a saved view that was removed. */
export function forgetRecentView(projectUid: string, list: ListRoute): void {
	flushRecentViews();
	void updatePrivate(RECENT_VIEWS_COOKIE, (text) =>
		recentViewsValue(forgetView(decodeRecentViews(text), projectUid, list)),
	);
}

function write(view: RecentView): void {
	void updatePrivate(RECENT_VIEWS_COOKIE, (text) =>
		recentViewsValue(rememberView(decodeRecentViews(text), view)),
	);
}

if (typeof window !== "undefined") window.addEventListener("pagehide", flushRecentViews);

/** The list a project view is, for those that keep their place: Issues, Backlog and Blocked. */
export function listOfView(view: string): ListRoute | null {
	return view === "issues" ? "" : view === "backlog" || view === "blocked" ? view : null;
}

/** What `openRecovered` needs of the router. */
export interface Navigator {
	navigate(options: { href: string; state?: Recovered }): unknown;
}

/**
 * Goes to the project (`list` undefined) or one of its lists as this browser last showed it (`recoveredTarget`).
 * False when there is nothing to recover, and nothing is done: the plain link or path goes.
 */
export function openRecovered(
	router: Navigator,
	project: Pick<ProjectSummary, "key" | "uid">,
	list?: ListRoute,
): Promise<unknown> | null {
	flushRecentViews();
	const target = recoveredTarget(readRecentViews(), project, list);
	if (target === null) return null;
	return Promise.resolve(router.navigate({ href: target.href, state: target.state }));
}

/** What a palette item or command recovers instead of its plain path: a project, or one of its lists. */
export interface RecoverFrom {
	readonly project: Pick<ProjectSummary, "key" | "uid">;
	readonly list?: ListRoute;
}

/** The project's view as `RecoverFrom` names it: a list keeps its place, any other view has none. */
export function recoverView(
	project: Pick<ProjectSummary, "key" | "uid">,
	view: string,
): RecoverFrom | undefined {
	const list = listOfView(view);
	return list === null ? undefined : { project, list };
}

/**
 * A link's click that goes where `openRecovered` says instead, when there is something to recover. A click that opens
 * a new tab or window (a modifier, another button) follows the plain link.
 */
export function recoverOnClick(
	router: Navigator,
	project: Pick<ProjectSummary, "key" | "uid">,
	list?: ListRoute,
): (event: {
	readonly button: number;
	readonly metaKey: boolean;
	readonly ctrlKey: boolean;
	readonly shiftKey: boolean;
	readonly altKey: boolean;
	readonly defaultPrevented: boolean;
	preventDefault(): void;
}) => void {
	return (event) => {
		if (event.defaultPrevented || event.button !== 0) return;
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		if (openRecovered(router, project, list) !== null) event.preventDefault();
	};
}

/** Whether a path and search are a project's plain address, `/projects/<ref>`: what `shipfr open` opens. */
export function isProjectAddress(pathname: string, search: string): boolean {
	return /^\/projects\/[^/]+\/?$/.test(pathname) && (search === "" || search === "?");
}
