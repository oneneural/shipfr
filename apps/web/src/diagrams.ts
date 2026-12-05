/**
 * Mermaid diagrams in Markdown (SHIP-305.4): the renderer's settings, its colours from the app's tokens, and the rules
 * the drawn SVG is cleaned by before it reaches the page. Pure, so node tests it; only the renderer imports it
 * (`diagram-render.ts`), so it loads with mermaid, on a page with a diagram. apps/web/docs/markdown.md says what a
 * diagram may and may not do.
 */

/**
 * Mermaid's settings. Strict security (its output sanitised, no click callbacks), plain SVG text for labels (no
 * HTML inside the diagram), the dagre layout (mermaid 12 defaults to ELK, which isn't bundled: its license is outside
 * the allowlist) and the app's own theme. Errors are thrown, never drawn into the page.
 */
export const DIAGRAM_CONFIG = {
	startOnLoad: false,
	securityLevel: "strict",
	layout: "dagre",
	theme: "base",
	htmlLabels: false,
	suppressErrorRendering: true,
	// Messages at the app's 14 px, as every other label (mermaid's default is 16).
	sequence: { messageFontSize: 14 },
} as const;

/**
 * The settings a diagram's own frontmatter or `%%{init}%%` may not change: mermaid's own secure keys, and ours, so a
 * file can't turn on HTML labels, pick ELK, or bring its own CSS or theme.
 */
export const DIAGRAM_SECURE_KEYS: readonly string[] = [
	"secure",
	"securityLevel",
	"startOnLoad",
	"maxTextSize",
	"maxEdges",
	"suppressErrorRendering",
	"layout",
	"theme",
	"themeVariables",
	"themeCSS",
	"fontFamily",
	"darkMode",
	"htmlLabels",
	"look",
];

/** The app's colours a diagram is drawn in, each an opaque `#rrggbb` (mermaid's colour library can't read oklch). */
export interface DiagramTokens {
	readonly background: string;
	readonly foreground: string;
	readonly muted: string;
	readonly mutedForeground: string;
	readonly border: string;
	readonly primary: string;
}

/** The base theme's variables for the app's tokens: nodes on the muted surface, text and lines as the app's. */
export function diagramThemeVariables(
	tokens: DiagramTokens,
	dark: boolean,
): Record<string, string | boolean> {
	return {
		darkMode: dark,
		background: tokens.background,
		fontFamily: '"Inter Variable", ui-sans-serif, system-ui, sans-serif',
		fontSize: "14px",
		// Flat, as the rest of the app: mermaid's light grey shadow glows in the dark theme.
		dropShadow: "none",
		mainBkg: tokens.muted,
		primaryColor: tokens.muted,
		primaryTextColor: tokens.foreground,
		primaryBorderColor: tokens.border,
		secondaryColor: tokens.background,
		secondaryTextColor: tokens.foreground,
		secondaryBorderColor: tokens.border,
		tertiaryColor: tokens.background,
		tertiaryTextColor: tokens.foreground,
		tertiaryBorderColor: tokens.border,
		textColor: tokens.foreground,
		titleColor: tokens.foreground,
		lineColor: tokens.mutedForeground,
		nodeBorder: tokens.border,
		clusterBkg: tokens.background,
		clusterBorder: tokens.border,
		edgeLabelBackground: tokens.background,
		noteBkgColor: tokens.muted,
		noteTextColor: tokens.foreground,
		noteBorderColor: tokens.border,
		actorBkg: tokens.muted,
		actorBorder: tokens.border,
		actorTextColor: tokens.foreground,
		actorLineColor: tokens.mutedForeground,
		signalColor: tokens.foreground,
		signalTextColor: tokens.foreground,
		labelBoxBkgColor: tokens.muted,
		labelBoxBorderColor: tokens.border,
		labelTextColor: tokens.foreground,
		loopTextColor: tokens.foreground,
		activationBkgColor: tokens.muted,
		activationBorderColor: tokens.mutedForeground,
		sequenceNumberColor: tokens.background,
		pie1: tokens.primary,
	};
}

/** The SVG elements a drawn diagram keeps; `a` is unwrapped (its contents kept); anything else is dropped whole. */
const KEPT_ELEMENTS = new Set([
	"svg",
	"g",
	"defs",
	"style",
	"title",
	"desc",
	"path",
	"rect",
	"circle",
	"ellipse",
	"line",
	"polyline",
	"polygon",
	"text",
	"tspan",
	"textPath",
	"marker",
	"symbol",
	"clipPath",
	"mask",
	"pattern",
	"linearGradient",
	"radialGradient",
	"stop",
	"filter",
	"feBlend",
	"feColorMatrix",
	"feComposite",
	"feDropShadow",
	"feFlood",
	"feGaussianBlur",
	"feMerge",
	"feMergeNode",
	"feMorphology",
	"feOffset",
]);

export function elementRule(localName: string): "keep" | "unwrap" | "drop" {
	if (localName === "a") return "unwrap";
	return KEPT_ELEMENTS.has(localName) ? "keep" : "drop";
}

/** `url(#part)`, a reference to a part of the same diagram, quoted or not: the one `url()` a diagram keeps. */
const LOCAL_URL = /url\(\s*(["']?)#[A-Za-z0-9_:.-]+\1\s*\)/gi;

/**
 * Whether CSS from a diagram can't load anything or reach outside itself: no `url()` but to the diagram's own parts,
 * no image functions, no at-rules, no `expression()`, and no escapes (`\72` could spell any of them).
 */
export function cssIsSafe(css: string): boolean {
	const rest = css.replace(LOCAL_URL, "");
	return !/url\s*\(|image-set|image\s*\(|cross-fade|element\s*\(|expression\s*\(|@|\\/i.test(rest);
}

/**
 * Whether an attribute stays on a kept element: no event handler, no link but to the diagram's own parts, and no
 * value that loads anything.
 */
export function keepAttribute(name: string, value: string): boolean {
	const lower = name.toLowerCase();
	if (lower.startsWith("on")) return false;
	if (lower === "src") return false;
	if (lower === "href" || lower.endsWith(":href")) return /^#[A-Za-z0-9_:.-]+$/.test(value.trim());
	return cssIsSafe(value);
}

/** The selector's parts, split at commas outside parentheses and brackets. */
function selectorParts(selector: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let start = 0;
	for (let at = 0; at < selector.length; at++) {
		const char = selector[at];
		if (char === "(" || char === "[") depth++;
		else if (char === ")" || char === "]") depth--;
		else if (char === "," && depth === 0) {
			parts.push(selector.slice(start, at));
			start = at + 1;
		}
	}
	parts.push(selector.slice(start));
	return parts.map((part) => part.trim());
}

/** Whether every part of a style rule's selector starts at the diagram itself (`#id`), so it styles nothing else. */
export function scopedSelector(selector: string, id: string): boolean {
	const scope = `#${id}`;
	return selectorParts(selector).every(
		(part) =>
			part.startsWith(scope) &&
			(part.length === scope.length || /^[\s.:[>+~]/.test(part.slice(scope.length))),
	);
}
