/**
 * Names the docs' code blocks that scroll. Expressive Code makes a block wider than its column a focusable region
 * (`tabindex="0"`, `role="region"`) once its ResizeObserver sees it, and takes that back when the block fits, but gives
 * the region no name: two on a page would be two landmarks with one empty name (axe's landmark-unique). While a block
 * is a region, it is named after its title, or else the heading above it.
 */
import { regionLabels } from "../lib/regions.ts";

const HEADING = "h2, h3, h4, h5, h6";

/** The text of the last heading before the element in the page's content, or "This page" when none comes before. */
function headingAbove(element: Element): string {
	const content = element.closest(".sl-markdown-content");
	let top: Element | null = element;
	while (top !== null && top.parentElement !== content) top = top.parentElement;
	for (
		let sibling = top?.previousElementSibling;
		sibling;
		sibling = sibling.previousElementSibling
	) {
		// Starlight wraps each heading with its anchor link in a div.sl-heading-wrapper.
		const heading = sibling.matches(HEADING)
			? sibling
			: sibling.querySelector(`:scope > :is(${HEADING})`);
		if (heading !== null) return heading.textContent?.trim() ?? "";
	}
	return "This page";
}

/** A block's title, as its frame shows it, unless it is the shell blocks' "terminal". */
function titleOf(pre: Element): string | undefined {
	const title = pre.closest("figure")?.querySelector("figcaption .title")?.textContent?.trim();
	return title === undefined || title === "" || title === "terminal" ? undefined : title;
}

const blocks = [...document.querySelectorAll<HTMLElement>(".expressive-code pre")];
const labels = regionLabels(
	blocks.map((pre) => titleOf(pre) ?? headingAbove(pre)),
	"code",
);

for (const [index, pre] of blocks.entries()) {
	const label = labels[index] ?? "Code";
	const name = (): void => {
		if (pre.getAttribute("role") === "region") pre.setAttribute("aria-label", label);
		else pre.removeAttribute("aria-label");
	};
	name();
	new MutationObserver(name).observe(pre, { attributes: true, attributeFilter: ["role"] });
}
