import { posix } from "node:path";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { SITE } from "../data/site.ts";

export const markdown = unified()
	.use(remarkParse)
	.use(remarkGfm)
	.use(remarkStringify, { bullet: "-", fences: true });

/** Resolve a Markdown link against the file it came from, before publishing it at a different URL. */
export function rewriteLink(
	href: string,
	sourcePath: string,
	pages: ReadonlyMap<string, string>,
): string {
	if (/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(href)) return href;
	const boundary = href.search(/[?#]/);
	const path = boundary === -1 ? href : href.slice(0, boundary);
	const suffix = boundary === -1 ? "" : href.slice(boundary);
	const target = posix.normalize(posix.join(posix.dirname(sourcePath), path));
	return `${pages.get(target) ?? `${SITE.repo}/blob/main/${target}`}${suffix}`;
}

export function rewriteLinks(
	tree: ReturnType<typeof markdown.parse>,
	sourcePath: string,
	pages: ReadonlyMap<string, string>,
): void {
	visit(tree, (node) => {
		if (node.type === "link" || node.type === "image" || node.type === "definition") {
			node.url = rewriteLink(node.url, sourcePath, pages);
		}
	});
}

/**
 * The site rebuilds from main, so a reference page can show what no release has yet. Say so above the
 * reference, and point to the changelog's Unreleased section, which only CHANGELOG.md shows.
 */
function unreleasedNote(things: string): string {
	return [
		":::note[Built from the latest code]",
		`This page follows the code on \`main\`, so it can list ${things} that no release has yet. Those are under Unreleased in [\`CHANGELOG.md\`](${SITE.repo}/blob/main/CHANGELOG.md#unreleased).`,
		":::",
	].join("\n");
}

/** Keep the source document's headings below a Starlight title, with an edit link to the source. */
export function toDocsPage(input: {
	markdown: string;
	sourcePath: string;
	title: string;
	description: string;
	/** What the page lists, in the plural, for the note on unreleased surface: "commands". */
	things: string;
	pages: ReadonlyMap<string, string>;
}): string {
	const tree = markdown.parse(input.markdown);
	const first = tree.children[0];
	if (first?.type === "heading" && first.depth === 1) tree.children.shift();
	rewriteLinks(tree, input.sourcePath, input.pages);
	const editUrl = `${SITE.repo}/edit/main/${input.sourcePath}`;
	return [
		"---",
		`title: ${JSON.stringify(input.title)}`,
		`description: ${JSON.stringify(input.description)}`,
		`editUrl: ${JSON.stringify(editUrl)}`,
		"---",
		"",
		unreleasedNote(input.things),
		"",
		markdown.stringify(tree),
	].join("\n");
}

/**
 * Commander's rows start two spaces in, with a command, bracketed arguments and at least two spaces
 * before its description. This works under both "Commands:" and the CLI's named top-level groups.
 */
function commandsIn(help: string, topLevel: boolean): string[] {
	const blocks = help.split(/\r?\n\r?\n/);
	const lists = topLevel
		? blocks.filter((block) => !/^(?:Options|Arguments):/.test(block))
		: blocks.filter((block) => /^Commands:\r?\n/.test(block));
	const row = /^ {2}([a-z][a-z0-9-]*)(?: (?:\[[^\]\r\n]+\]|<[^>\r\n]+>))* {2,}\S/gm;
	return lists.flatMap((block) =>
		[...block.matchAll(row)].flatMap(([, name]) =>
			name === undefined || name === "help" ? [] : [name],
		),
	);
}

/** Walk the command tree by requesting the same help a terminal user sees. */
export async function cliReference(
	help: (argv: readonly string[]) => Promise<string>,
): Promise<string> {
	const sections: string[] = [];
	const walk = async (path: string[]): Promise<void> => {
		const output = await help(path.length === 0 ? ["help"] : [...path, "--help"]);
		const heading = path.length === 0 ? "Overview" : `shipfr ${path.join(" ")}`;
		const level = Math.min(6, Math.max(2, path.length + 1));
		sections.push(
			[`${"#".repeat(level)} ${heading}`, "", "```text", output.trimEnd(), "```", ""].join("\n"),
		);
		for (const command of commandsIn(output, path.length === 0)) await walk([...path, command]);
	};
	await walk([]);
	return sections.join("\n");
}
