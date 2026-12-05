// Stands in for elkjs (vite.config.ts), which mermaid imports for its ELK layout: elkjs is EPL-2.0 OR GPL-3.0-or-later,
// outside the pack's license allowlist, so it never enters the build. Diagrams use dagre (src/diagrams.ts), and a
// diagram can't ask for ELK; if anything ever did, this is the error it shows.

// biome-ignore lint/style/noDefaultExport: mermaid imports elkjs's default export.
export default class ELK {
	constructor() {
		throw new Error("The ELK layout isn't available: ShipFR draws diagrams with dagre.");
	}
}
