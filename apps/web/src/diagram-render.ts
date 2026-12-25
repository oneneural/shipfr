import mermaid from "mermaid";
import {
	cssIsSafe,
	DIAGRAM_CONFIG,
	DIAGRAM_SECURE_KEYS,
	type DiagramTokens,
	diagramThemeVariables,
	elementRule,
	keepAttribute,
	scopedSelector,
} from "./diagrams.ts";

/**
 * Draws Mermaid diagrams (SHIP-305.4). This module, and mermaid with it, loads only when a page shows a diagram
 * (`components/diagram.tsx` imports it on demand), so the app's first load doesn't carry it. Each diagram is drawn
 * with the settings and colours of `diagrams.ts`, then its SVG is cleaned by that module's rules before the page gets
 * it: the page inserts the nodes this returns, never markup.
 */

/** What drawing a diagram gave: its SVG to show, or why it couldn't be drawn (mermaid's message). */
export type DiagramResult =
	| { readonly kind: "drawn"; readonly svg: SVGSVGElement }
	| { readonly kind: "failed"; readonly message: string };

const SVG_NS = "http://www.w3.org/2000/svg";

let drawn = 0;
let queue: Promise<unknown> = Promise.resolve();

/**
 * Draws one diagram in the theme shown. Diagrams are drawn one at a time, as mermaid's settings are global.
 * IDs are `md-diagram-<n>`, so a diagram's parts never take an ID the app uses.
 */
export function drawDiagram(text: string, dark: boolean): Promise<DiagramResult> {
	const next = queue.then(() => draw(text, dark));
	queue = next.catch(() => undefined);
	return next;
}

async function draw(text: string, dark: boolean): Promise<DiagramResult> {
	// Text is measured as it is drawn: in Inter, not in whatever font shows before it loads.
	await document.fonts.load('14px "Inter Variable"').catch(() => undefined);
	drawn += 1;
	const id = `md-diagram-${drawn}`;
	mermaid.initialize({
		...DIAGRAM_CONFIG,
		secure: [...DIAGRAM_SECURE_KEYS],
		darkMode: dark,
		themeVariables: diagramThemeVariables(tokens(), dark),
	});
	try {
		const { svg } = await mermaid.render(id, text);
		const clean = cleanSvg(svg, id);
		return clean === null
			? { kind: "failed", message: "The drawn diagram couldn't be read." }
			: { kind: "drawn", svg: clean };
	} catch (error) {
		return { kind: "failed", message: messageOf(error) };
	} finally {
		// Mermaid draws in a scratch element on the page and leaves it behind when drawing fails. `styles.css` names it too.
		document.getElementById(`d${id}`)?.remove();
	}
}

/** Mermaid's message for a diagram it couldn't parse or draw, at most a screenful. */
function messageOf(error: unknown): string {
	const message =
		error instanceof Error
			? error.message
			: typeof error === "object" &&
					error !== null &&
					"str" in error &&
					typeof error.str === "string"
				? error.str
				: String(error);
	return message.length > 2000 ? `${message.slice(0, 2000)}…` : message;
}

/** The app's colours as the page shows them now, each made opaque over the background. */
function tokens(): DiagramTokens {
	const style = getComputedStyle(document.documentElement);
	const token = (name: string): string => style.getPropertyValue(name).trim();
	const background = opaque(token("--background"), null, 1);
	return {
		background,
		foreground: opaque(token("--foreground"), background, 1),
		muted: opaque(token("--muted"), background, 1),
		mutedForeground: opaque(token("--muted-foreground"), background, 1),
		// The app's own border is faint (8%): a diagram's outlines are drawn half way to the muted text.
		border: opaque(token("--muted-foreground"), background, 0.5),
		primary: opaque(token("--primary"), background, 1),
	};
}

/** A CSS colour as `#rrggbb`, painted over `under` at `alpha`, read back from a one-pixel canvas. */
function opaque(color: string, under: string | null, alpha: number): string {
	const canvas = document.createElement("canvas");
	canvas.width = 1;
	canvas.height = 1;
	const context = canvas.getContext("2d", { willReadFrequently: true });
	if (context === null) return under ?? "#ffffff";
	context.fillStyle = under ?? "#ffffff";
	context.fillRect(0, 0, 1, 1);
	context.globalAlpha = alpha;
	context.fillStyle = color;
	context.fillRect(0, 0, 1, 1);
	const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data;
	return `#${[red, green, blue].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The SVG mermaid drew, cleaned by `diagrams.ts`'s rules, as a node of this page; null if it isn't one SVG. Mermaid
 * serialises it as HTML (`innerHTML`), so it is read back as HTML, in an inert document where nothing runs or loads.
 */
function cleanSvg(markup: string, id: string): SVGSVGElement | null {
	const { body } = new DOMParser().parseFromString(markup, "text/html");
	const root = body.firstElementChild;
	if (
		root === null ||
		body.childElementCount !== 1 ||
		root.namespaceURI !== SVG_NS ||
		root.localName !== "svg"
	) {
		return null;
	}
	cleanElement(root, id);
	root.setAttribute("id", id);
	return document.importNode(root, true) as unknown as SVGSVGElement;
}

/** Cleans an element's attributes, then its children: each kept, unwrapped or dropped. */
function cleanElement(element: Element, id: string): void {
	for (const { name, value } of [...element.attributes]) {
		if (!keepAttribute(name, value)) element.removeAttribute(name);
	}
	if (element.localName === "style") {
		element.textContent = scopedCss(element.textContent ?? "", id);
		return;
	}
	for (const child of [...element.children]) {
		const rule = child.namespaceURI === SVG_NS ? elementRule(child.localName) : "drop";
		if (rule === "drop") {
			child.remove();
			continue;
		}
		cleanElement(child, id);
		if (rule === "unwrap") child.replaceWith(...child.childNodes);
	}
}

/**
 * The style rules of a diagram's `<style>` that style only the diagram (`#id …`) and load nothing, and its keyframes;
 * every other rule (imports, fonts, anything page-wide) is dropped.
 */
function scopedCss(css: string, id: string): string {
	const sheet = new CSSStyleSheet();
	try {
		sheet.replaceSync(css);
	} catch {
		return "";
	}
	const kept: string[] = [];
	for (const rule of sheet.cssRules) {
		if (rule instanceof CSSStyleRule) {
			if (scopedSelector(rule.selectorText, id) && cssIsSafe(rule.style.cssText)) {
				kept.push(rule.cssText);
			}
		} else if (rule instanceof CSSKeyframesRule) {
			const frames = [...rule.cssRules];
			if (
				frames.every((frame) => frame instanceof CSSKeyframeRule && cssIsSafe(frame.style.cssText))
			) {
				kept.push(rule.cssText);
			}
		}
	}
	return kept.join("\n");
}
