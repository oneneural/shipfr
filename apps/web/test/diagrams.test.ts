import { describe, expect, it } from "vitest";
import { isDiagramFence } from "../src/components/diagram.tsx";
import {
	cssIsSafe,
	DIAGRAM_CONFIG,
	DIAGRAM_SECURE_KEYS,
	diagramThemeVariables,
	elementRule,
	keepAttribute,
	scopedSelector,
} from "../src/diagrams.ts";

describe("isDiagramFence", () => {
	it("is a code element whose language is mermaid, any case", () => {
		expect(isDiagramFence(["language-mermaid"])).toBe(true);
		expect(isDiagramFence(["language-Mermaid"])).toBe(true);
		expect(isDiagramFence(["hljs", "language-mermaid"])).toBe(true);
	});

	it.each([[["language-ts"]], [["mermaid"]], [[]], [undefined], ["language-mermaid"], [[1]]])(
		"is not %j",
		(classes) => {
			expect(isDiagramFence(classes)).toBe(false);
		},
	);
});

describe("elementRule", () => {
	it.each([
		"svg",
		"g",
		"path",
		"rect",
		"text",
		"tspan",
		"marker",
		"defs",
		"style",
		"title",
		"desc",
		"polygon",
		"line",
	])("keeps %s", (name) => {
		expect(elementRule(name)).toBe("keep");
	});

	it("unwraps a link, keeping what it holds", () => {
		expect(elementRule("a")).toBe("unwrap");
	});

	it.each([
		"script",
		"foreignObject",
		"image",
		"iframe",
		"object",
		"embed",
		"use",
		"animate",
		"set",
		"div",
		"img",
		"unknown",
	])("drops %s", (name) => {
		expect(elementRule(name)).toBe("drop");
	});
});

describe("keepAttribute", () => {
	it.each([
		["class", "node default"],
		["id", "md-diagram-1-flowchart-A-0"],
		["d", "M0,0L10,10"],
		["fill", "url(#md-diagram-1-gradient)"],
		["marker-end", "url(#md-diagram-1_flowchart-v2-pointEnd)"],
		["style", "fill:#f9f;stroke:#333;stroke-width:4px"],
		["href", "#md-diagram-1-arrow"],
		["xlink:href", "#md-diagram-1-arrow"],
		["role", "graphics-document document"],
		["aria-roledescription", "flowchart-v2"],
	])("keeps %s=%j", (name, value) => {
		expect(keepAttribute(name, value)).toBe(true);
	});

	it.each([
		["onload", "alert(1)"],
		["onclick", "x"],
		["ONMOUSEOVER", "x"],
		["href", "https://example.test/"],
		["href", "javascript:alert(1)"],
		["xlink:href", "data:image/svg+xml,<svg/>"],
		["src", "x"],
		["fill", "url(https://example.test/x.svg#a)"],
		["style", "background:url(https://example.test/a.png)"],
		["style", "fill:red;background-image:image-set('https://example.test/a.png' 1x)"],
		["style", "fill:u\\72l(https://example.test/)"],
		["style", "@import 'https://example.test/a.css'"],
	])("drops %s=%j", (name, value) => {
		expect(keepAttribute(name, value)).toBe(false);
	});
});

describe("cssIsSafe", () => {
	it("allows colours, sizes and references to the diagram's own parts", () => {
		expect(cssIsSafe("fill: #fff; stroke: rgb(1, 2, 3); font-size: 14px")).toBe(true);
		expect(cssIsSafe("marker-end: url(#md-diagram-1-arrow)")).toBe(true);
		expect(cssIsSafe('marker-end: url("#md-diagram-1-arrow")')).toBe(true);
	});

	it.each([
		"background: url(/v1/service)",
		"background: url( https://example.test/ )",
		"background: url('//example.test/a')",
		"background: image-set('a.png' 1x)",
		"background: -webkit-image-set('a.png' 1x)",
		"background: cross-fade(url(#a), url(#b), 50%)",
		"@import url(#a)",
		"@font-face { src: local(x) }",
		"width: expression(alert(1))",
		"color: \\72 ed",
	])("refuses %j", (css) => {
		expect(cssIsSafe(css)).toBe(false);
	});
});

describe("scopedSelector", () => {
	const id = "md-diagram-3";

	it.each([
		"#md-diagram-3",
		"#md-diagram-3 .node rect",
		"#md-diagram-3 .a, #md-diagram-3 .b",
		"#md-diagram-3>g",
		"#md-diagram-3 :is(.a, .b)",
		"#md-diagram-3.dark text",
		"#md-diagram-3:hover",
		"#md-diagram-3[data-x]",
	])("keeps %j", (selector) => {
		expect(scopedSelector(selector, id)).toBe(true);
	});

	it.each([
		"body",
		"#md-diagram-3 .a, body",
		"#md-diagram-30 .a",
		"#md-diagram-3-x",
		".node",
		"* , #md-diagram-3",
		"",
		":root",
	])("refuses %j", (selector) => {
		expect(scopedSelector(selector, id)).toBe(false);
	});
});

describe("diagramThemeVariables", () => {
	const light = {
		background: "#fcfdfa",
		foreground: "#1f2a1c",
		muted: "#f2f4ef",
		mutedForeground: "#5e6858",
		border: "#e8e9e6",
		primary: "#4a7a1f",
	};

	it("draws in the app's colours and font", () => {
		const vars = diagramThemeVariables(light, false);
		expect(vars).toMatchObject({
			darkMode: false,
			background: light.background,
			mainBkg: light.muted,
			primaryColor: light.muted,
			primaryTextColor: light.foreground,
			textColor: light.foreground,
			lineColor: light.mutedForeground,
			primaryBorderColor: light.border,
			fontSize: "14px",
			dropShadow: "none",
		});
		expect(vars.fontFamily).toMatch(/^"Inter Variable"/);
	});

	it("says when it is dark", () => {
		expect(diagramThemeVariables(light, true).darkMode).toBe(true);
	});
});

describe("the renderer's settings", () => {
	it("are strict, dagre and plain SVG labels", () => {
		expect(DIAGRAM_CONFIG).toMatchObject({
			startOnLoad: false,
			securityLevel: "strict",
			layout: "dagre",
			theme: "base",
			htmlLabels: false,
			suppressErrorRendering: true,
			sequence: { messageFontSize: 14 },
		});
		// The top-level setting wins over `flowchart.htmlLabels`, which mermaid 12 warns is deprecated.
		expect(DIAGRAM_CONFIG).not.toHaveProperty("flowchart");
	});

	it("can't be changed by a diagram's own config", () => {
		for (const key of [
			"secure",
			"securityLevel",
			"startOnLoad",
			"maxTextSize",
			"maxEdges",
			"layout",
			"theme",
			"themeVariables",
			"themeCSS",
			"fontFamily",
			"darkMode",
			"htmlLabels",
			"look",
			"suppressErrorRendering",
		]) {
			expect(DIAGRAM_SECURE_KEYS).toContain(key);
		}
	});
});
