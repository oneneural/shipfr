// Stands in for KaTeX (vite.config.ts), which mermaid loads only to draw `$$…$$` math in HTML labels. ShipFR draws
// labels as plain SVG text (src/diagrams.ts), where mermaid shows math as written, so KaTeX is never needed and never
// enters the build.

/** The one call mermaid makes; never reached while labels are plain SVG text. */
function renderToString(): never {
	throw new Error("Math in diagram labels isn't drawn: ShipFR shows it as written.");
}

// biome-ignore lint/style/noDefaultExport: mermaid imports KaTeX's default export.
export default { renderToString };
