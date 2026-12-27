/**
 * The site's addresses and the copy every page shares, verbatim from the approved design (docs/design/website,
 * decision-71). A command shown here matches the released CLI.
 */
export const SITE = {
	url: "https://shipfr.dev",
	repo: "https://github.com/oneneural/shipfr",
	youtube: "https://www.youtube.com/@ShipFR",
	/** "Send feedback" outside the docs: GitHub's issue chooser, the bug and feature forms and Discussions. */
	feedback: "https://github.com/oneneural/shipfr/issues/new/choose",
	install: "npm install -g @oneneural/shipfr",
	nodeNote: "Needs Node 24 (24.16.0 or later) or Node 26.1.0 or later. macOS, Linux and Windows.",
	headline: "Plan, document and ship with your coding agents.",
	line: "Issues, docs and decisions in one place. A powerful agent harness for solo developers building complex software.",
	kicker: "Plans are cheap. This ship is for real.",
} as const;

/**
 * "Send feedback" on a docs page: the Docs feedback form, with the page's address on shipfr.dev in its "Page" field
 * (the form's `page` id; a field's id in the query prefills it). A plain link, built at build time: nothing is sent to
 * us. Only the path comes from the page, so the address is always on shipfr.dev, whichever host built the site.
 */
export function docsFeedback(path: string): string {
	const page = new URL(path, SITE.url).href;
	return `${SITE.repo}/issues/new?template=docs.yml&page=${encodeURIComponent(page)}`;
}
