import type { Page } from "playwright-core";
import { js } from "./web-harness.ts";

// SHIP-581: how a list is drawn, item by item, for the board's tests and the exported site's.

/** A list with checkboxes and plain items, each kind nested in the other, then the same in a numbered list. */
export const MIXED_LISTS = `- [ ] Box one
- Plain one
  - Plain in plain
  - [x] Box in plain
- [x] Box two
  - Plain in box
    - Plain deeper

Between them.

1. [ ] Box first
2. Number two
   - [ ] Box in number
   - Plain in number
3. Number three

Then an ordinary one.

- Ordinary
`;

/** One item as it is drawn. */
export interface DrawnItem {
	/** The item's first text. */
	readonly text: string;
	/** The marker Chrome draws beside it, such as "•" or "2.", or null for none. */
	readonly marker: string | null;
	/** Whether it has a checkbox of its own. */
	readonly box: boolean;
	/** Where its text starts, in px from its list's left edge. */
	readonly left: number;
}

/**
 * Every list item under `selector`, in order. The marker is the one in Chrome's own accessibility tree, which holds a
 * marker only when it lays one out: a computed `list-style` alone doesn't say that.
 */
export async function drawnItems(page: Page, selector: string): Promise<DrawnItem[]> {
	const items = await js<Omit<DrawnItem, "marker">[]>(
		page,
		`[...document.querySelectorAll(${JSON.stringify(`${selector} li`)})].map((item) => {
			const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
			let text = walker.nextNode();
			while (text !== null && text.data.trim() === "") text = walker.nextNode();
			const range = document.createRange();
			range.selectNodeContents(text);
			const box = item.querySelector("input");
			return {
				text: text.data.trim(),
				box: box !== null && box.closest("li") === item,
				left: range.getClientRects()[0].left - item.parentElement.getBoundingClientRect().left,
			};
		})`,
	);
	const session = await page.context().newCDPSession(page);
	try {
		const { root } = await session.send("DOM.getDocument", { depth: 0 });
		const { nodeIds } = await session.send("DOM.querySelectorAll", {
			nodeId: root.nodeId,
			selector: `${selector} li`,
		});
		const { nodes } = await session.send("Accessibility.getFullAXTree");
		const byId = new Map(nodes.map((node) => [node.nodeId, node]));
		const markers = new Map<number, string>();
		for (const node of nodes) {
			if (node.role?.value !== "ListMarker") continue;
			let owner = node.parentId === undefined ? undefined : byId.get(node.parentId);
			while (owner !== undefined && owner.role?.value !== "listitem") {
				owner = owner.parentId === undefined ? undefined : byId.get(owner.parentId);
			}
			if (owner?.backendDOMNodeId === undefined) continue;
			markers.set(owner.backendDOMNodeId, String(node.name?.value ?? "").trim());
		}
		const drawn: DrawnItem[] = [];
		for (const [at, nodeId] of nodeIds.entries()) {
			const { node } = await session.send("DOM.describeNode", { nodeId });
			const item = items[at];
			if (item === undefined) throw new Error("the list changed while it was read");
			drawn.push({ ...item, marker: markers.get(node.backendNodeId) ?? null });
		}
		return drawn;
	} finally {
		await session.detach();
	}
}
