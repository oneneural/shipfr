/**
 * The site's addresses and the copy every page shares, verbatim from the approved design (docs/design/website,
 * decision-71). A command shown here matches the released CLI.
 */
export const SITE = {
	url: "https://shipfr.dev",
	repo: "https://github.com/oneneural/shipfr",
	youtube: "https://www.youtube.com/@ShipFR",
	install: "npm install -g @oneneural/shipfr",
	nodeNote: "Needs Node 24.16 or later. macOS, Linux and Windows.",
	headline: "Plan, document and ship with your coding agents.",
	line: "Issues, docs and decisions in one place. A powerful agent harness for solo developers building complex software.",
	kicker: "Plans are cheap. This ship is for real.",
} as const;
