import { useSyncExternalStore } from "react";
import { cookieText, cookieValue, writeCookie } from "./lib/cookies.ts";

/**
 * Whether the sidebar is collapsed to its icon rail by hand (SHIP-299.6): `[`, the palette's Toggle the sidebar, or
 * the button at its foot. A cookie like the theme and the issue view (`lib/cookies.ts`), so the choice outlives the
 * service's port. Below 768 px the sidebar is the rail whatever the choice (the `rail` variant in `styles.css`).
 */
export const SIDEBAR_COOKIE = "shipfr_sidebar";

/** Collapsed when the cookie says exactly `collapsed`, otherwise open. */
export function sidebarCollapsedFromCookie(cookies: string): boolean {
	return cookieValue(cookies, SIDEBAR_COOKIE) === "collapsed";
}

/** The cookie that keeps a choice; open, the default, is kept by clearing it. */
export function sidebarCookie(collapsed: boolean): string {
	return cookieText(SIDEBAR_COOKIE, collapsed ? "collapsed" : null);
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** Whether the sidebar is collapsed by hand, read from its cookie, following a change at once. */
export function useSidebarCollapsed(): boolean {
	return useSyncExternalStore(subscribe, () => sidebarCollapsedFromCookie(document.cookie));
}

/** Collapses the sidebar if it is open, or opens it, and keeps the choice. */
export function toggleSidebar(): void {
	writeCookie(sidebarCookie(!sidebarCollapsedFromCookie(document.cookie)));
	for (const listener of listeners) listener();
}

/**
 * The popup class of a tooltip that names an icon whose label shows beside it in the open sidebar: shown only in the
 * rail, which a window under 768 px makes even when the sidebar isn't collapsed by hand.
 */
export function railTooltip(collapsed: boolean): string | undefined {
	return collapsed ? undefined : "md:hidden";
}
