import type { DiagramResult } from "../diagram-render.ts";

// Stands in for the diagram renderer (mermaid) in the static site's build (vite.static.config.ts): a static page shows
// a Mermaid block as its source and never draws it, so mermaid never enters that build.

/** Never reached: the static rendering has no `DiagramBlock`. */
export function drawDiagram(): Promise<DiagramResult> {
	return Promise.reject(new Error("A static page shows a diagram as its source."));
}
