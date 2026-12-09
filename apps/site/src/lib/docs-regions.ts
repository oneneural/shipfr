/**
 * The docs pages' HTML step, a Sätteri hast plugin that astro.config.mjs adds to Astro's Markdown processor, so it runs
 * on every page, Markdown and MDX:
 *
 * - Each table is wrapped in a focusable region named after its caption or the heading above it. On a phone a wide
 *   table scrolls inside that region, which the keyboard can then scroll (axe's scrollable-region-focusable).
 * - Each `<ComingSoon />` gets the heading of the section it marks as `section`, so each note has its own name
 *   (landmark-unique).
 *
 * `planDocsRegions` decides it from the page's tree; the plugin applies the plan through Sätteri's edit calls.
 */
import { regionLabels } from "./regions.ts";

/** The part of a hast node (and of MDX's JSX nodes in it) this step reads. */
export interface HastNode {
	readonly type: string;
	readonly tagName?: string;
	readonly name?: string | null;
	readonly value?: string;
	readonly attributes?: readonly unknown[];
	readonly children?: readonly HastNode[];
}

/** What the step changes on one page. */
export interface DocsRegionsPlan {
	readonly tables: readonly { readonly node: HastNode; readonly label: string }[];
	readonly notes: readonly { readonly node: HastNode; readonly section: string }[];
}

/** The calls of Sätteri's hast context the plugin makes. */
export interface DocsRegionsContext {
	wrapNode(node: HastNode, parent: object): void;
	replaceNode(node: HastNode, replacement: object): void;
}

/** What a table's region is named after when no heading comes before it. */
const PAGE = "This page";

/** The text of a node and everything in it. */
function textOf(node: HastNode): string {
	if (node.type === "text") return node.value ?? "";
	return (node.children ?? []).map(textOf).join("");
}

/** Whether the node is a heading inside the page's content (the page's own title is not in it). */
function isHeading(node: HastNode): boolean {
	return node.type === "element" && /^h[2-6]$/.test(node.tagName ?? "");
}

/** The page's tables with their regions' names, and its ComingSoon notes with their sections, in document order. */
export function planDocsRegions(root: HastNode): DocsRegionsPlan {
	const tables: { node: HastNode; name: string }[] = [];
	const notes: { node: HastNode; section: string }[] = [];
	let heading: string | undefined;
	const visit = (node: HastNode): void => {
		for (const child of node.children ?? []) {
			if (isHeading(child)) {
				heading = textOf(child).trim();
			} else if (child.type === "element" && child.tagName === "table") {
				const caption = child.children?.find((part) => part.tagName === "caption");
				const name = (caption === undefined ? "" : textOf(caption).trim()) || heading || PAGE;
				tables.push({ node: child, name });
			} else if (child.type === "mdxJsxFlowElement" && child.name === "ComingSoon") {
				if (heading !== undefined) notes.push({ node: child, section: heading });
			} else {
				visit(child);
			}
		}
	};
	visit(root);
	const labels = regionLabels(
		tables.map(({ name }) => name),
		"table",
	);
	return {
		tables: tables.map(({ node }, index) => ({ node, label: labels[index] ?? `${PAGE}, table` })),
		notes,
	};
}

/** The plugin: astro.config.mjs pushes it onto the Markdown processor's `hastPlugins`, after Starlight's. */
export function docsRegionsPlugin(): {
	name: string;
	before: (root: HastNode, ctx: DocsRegionsContext) => void;
} {
	return {
		name: "shipfr-docs-regions",
		before(root, ctx) {
			const plan = planDocsRegions(root);
			for (const { node, label } of plan.tables) {
				ctx.wrapNode(node, {
					type: "element",
					tagName: "div",
					properties: { class: "docs-table", role: "region", tabindex: "0", "aria-label": label },
					children: [],
				});
			}
			for (const { node, section } of plan.notes) {
				ctx.replaceNode(node, {
					...node,
					attributes: [
						...(node.attributes ?? []),
						{ type: "mdxJsxAttribute", name: "section", value: section },
					],
				});
			}
		},
	};
}
