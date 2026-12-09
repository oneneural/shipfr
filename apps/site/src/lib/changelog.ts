import { visit } from "unist-util-visit";
import { markdown, rewriteLinks } from "./reference.ts";

/** Keep the changelog's introduction and release sections, with the page supplying its title. */
export function releasedChangelog(source: string, pages: ReadonlyMap<string, string>): string {
	const tree = markdown.parse(source);
	const first = tree.children[0];
	if (first?.type === "heading" && first.depth === 1) tree.children.shift();

	let unreleased = false;
	tree.children = tree.children.filter((node) => {
		if (node.type === "heading" && node.depth === 2) {
			let title = "";
			visit(node, "text", (text) => {
				title += text.value;
			});
			unreleased = /^(?:Unreleased|\[Unreleased\])$/i.test(title.trim());
		}
		return !unreleased;
	});
	rewriteLinks(tree, "CHANGELOG.md", pages);
	return markdown.stringify(tree);
}
