import { lazyScreen, preloadAll } from "./lazy.ts";

// The open issue, as a pane or a page, is a chunk of its own with the Markdown renderer it draws the body with
// (SHIP-148): a project's list shows without it. Here, not in the issues screen, so the routes that open an issue can
// fetch it in their loaders without importing that screen.

export const IssueDetailPanel = lazyScreen(() =>
	import("./screens/issue-detail.tsx").then((m) => m.IssueDetailPanel),
);
export const IssuePage = lazyScreen(() =>
	import("./screens/issue-page.tsx").then((m) => m.IssuePage),
);

/** Fetches the open issue's chunks; nothing, at once, when they are in. */
export function preloadOpenIssue(): Promise<void> | undefined {
	return preloadAll(IssueDetailPanel.preload(), IssuePage.preload());
}
