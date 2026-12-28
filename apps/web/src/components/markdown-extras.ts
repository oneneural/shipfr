import {
	type WikiLinkNode,
	wikiLinkFromMarkdown,
	wikiLinkSyntax,
} from "@shipfr/markdown/wiki-links";
import { type IssueParts, type PartLines, startsIn } from "../issue-sections.ts";

/**
 * The render-only extras over GitHub-flavoured Markdown (SHIP-273.5): issue IDs as links, wiki links, GitHub's
 * callouts, `<details>` sections and heading anchors. Each is a remark plugin over the mdast react-markdown builds; none reads
 * raw HTML beyond the exact `<details>` shapes below, so every other tag stays text (apps/web/docs/markdown.md).
 */

interface MdPoint {
	line: number;
	offset?: number;
}

/** As much of an mdast node as these plugins read and write. */
export interface MdNode {
	type: string;
	value?: string;
	depth?: number;
	checked?: boolean | null;
	position?: { start: MdPoint; end?: MdPoint };
	children?: MdNode[];
	data?: { hName?: string; hProperties?: Record<string, unknown> };
}

function withProperties(node: MdNode, properties: Record<string, unknown>): void {
	node.data = { ...node.data, hProperties: { ...node.data?.hProperties, ...properties } };
}

// Issue IDs ------------------------------------------------------------------------------------------------------

/**
 * A readable issue ID as core writes it (`ATL-12`, or `ATL-12.3` for a child, ADR 0017): a project key, a dash and a
 * number, then `.` and a number for each level, none with a leading zero.
 */
const ISSUE_ID = /\b([A-Z][A-Z0-9]{1,9})-([1-9][0-9]*(?:\.[1-9][0-9]*)*)\b/g;

/**
 * A record ID as ADR 0017 writes it (`decision-42`, `doc-1`): a series in lowercase, a dash and a number without a
 * leading zero, standing alone, so a file name (`doc-1-roadmap.md`), a path or a longer word never matches.
 */
const RECORD_ID = /(?<![\w./-])[a-z][a-z0-9]*-[1-9][0-9]*(?![\w/-]|\.[\w])/g;

/** Whether the text has anything of a record ID's form: only then are the project's records worth reading. */
export function mayNameRecords(text: string): boolean {
	return text.search(RECORD_ID) >= 0;
}

/** A piece of text: plain, an issue ID of one of the given projects, or a record ID of the given records. */
export type RefPart =
	| { readonly text: string }
	| { readonly id: string; readonly key: string }
	| { readonly record: string };

const NO_RECORDS: ReadonlySet<string> = new Set();

/**
 * Text cut at each issue ID whose key is one of `keys` and each record ID in `records`; any other `KEY-n` or
 * `series-n` stays text.
 */
export function splitIssueRefs(
	text: string,
	keys: ReadonlySet<string>,
	records: ReadonlySet<string> = NO_RECORDS,
): RefPart[] {
	const found: { index: number; length: number; part: RefPart }[] = [];
	for (const match of text.matchAll(ISSUE_ID)) {
		const key = match[1] ?? "";
		if (keys.has(key))
			found.push({ index: match.index, length: match[0].length, part: { id: match[0], key } });
	}
	if (records.size > 0) {
		for (const match of text.matchAll(RECORD_ID)) {
			if (records.has(match[0])) {
				found.push({ index: match.index, length: match[0].length, part: { record: match[0] } });
			}
		}
		found.sort((a, b) => a.index - b.index);
	}
	const parts: RefPart[] = [];
	let from = 0;
	for (const { index, length, part } of found) {
		if (index < from) continue;
		if (index > from) parts.push({ text: text.slice(from, index) });
		parts.push(part);
		from = index + length;
	}
	if (from < text.length) parts.push({ text: text.slice(from) });
	return parts;
}

/** The keys of `keys` that some ID in the text names, in first-seen order: the projects whose issues it needs. */
export function referencedKeys(text: string, keys: ReadonlySet<string>): string[] {
	const found = new Set<string>();
	for (const match of text.matchAll(ISSUE_ID)) {
		const key = match[1] ?? "";
		if (keys.has(key)) found.add(key);
	}
	return [...found];
}

/** The hast property an issue ID's link carries, read by the `a` component. */
export const ISSUE_REF_PROPERTY = "dataIssueRef";

/** The hast property a record ID's link carries (ADR 0017), read by the `a` component. */
export const RECORD_REF_PROPERTY = "dataRecordRef";

/** Nodes whose text is never an issue link: code, raw HTML, and links (a link never holds another). */
const NO_REFS = new Set([
	"code",
	"inlineCode",
	"html",
	"link",
	"linkReference",
	"definition",
	"issueRef",
	"recordRef",
	"wikiLink",
]);

/** A criterion's ID where an item starts (`AC-2`, `DOD-1:`), which the criterion shows apart: never a link. */
const LEADING_CRITERION = /^\s*(?:AC|DOD)-[1-9][0-9]*/;

/**
 * Turns each issue ID of a registered project in the body's text into a link node (`a` with `data-issue-ref`), which
 * the page shows with the issue's live status when it knows the issue, and as the plain ID otherwise; and each record
 * ID of `records`, the project's documents' IDs, into one with `data-record-ref` (SHIP-282.11).
 */
export function linkIssueRefs(
	keys: ReadonlySet<string>,
	records: ReadonlySet<string> = NO_RECORDS,
) {
	const visit = (node: MdNode): void => {
		const children = node.children;
		if (children === undefined || NO_REFS.has(node.type)) return;
		let leading = node.type === "listItem" && typeof node.checked === "boolean";
		const next: MdNode[] = [];
		for (const child of children) {
			if (child.type === "paragraph" && leading) {
				visitLeading(child);
				leading = false;
				next.push(child);
				continue;
			}
			leading = false;
			if (child.type !== "text") {
				visit(child);
				next.push(child);
				continue;
			}
			next.push(...refNodes(child.value ?? "", keys, records));
		}
		node.children = next;
	};
	/**
	 * A task item's first paragraph, whose leading criterion ID stays text, in the same text as what follows it (the
	 * criterion's rendering takes the ID from there).
	 */
	const visitLeading = (paragraph: MdNode): void => {
		const [first, ...others] = paragraph.children ?? [];
		const skip =
			first?.type === "text" ? (LEADING_CRITERION.exec(first.value ?? "")?.[0] ?? "") : "";
		if (first === undefined || skip === "") {
			visit(paragraph);
			return;
		}
		const parts = refNodes((first.value ?? "").slice(skip.length), keys, records);
		const head = parts[0];
		const leadingParts: MdNode[] =
			head?.type === "text"
				? [{ type: "text", value: skip + (head.value ?? "") }, ...parts.slice(1)]
				: [{ type: "text", value: skip }, ...parts];
		const rest: MdNode = { type: "paragraph", children: others };
		visit(rest);
		paragraph.children = [...leadingParts, ...(rest.children ?? [])];
	};
	return (tree: MdNode): void => {
		if (keys.size > 0 || records.size > 0) visit(tree);
	};
}

function refNodes(
	value: string,
	keys: ReadonlySet<string>,
	records: ReadonlySet<string>,
): MdNode[] {
	return splitIssueRefs(value, keys, records).map((part): MdNode => {
		if ("id" in part) {
			return {
				type: "issueRef",
				data: { hName: "a", hProperties: { [ISSUE_REF_PROPERTY]: part.id } },
				children: [{ type: "text", value: part.id }],
			};
		}
		if ("record" in part) {
			return {
				type: "recordRef",
				data: { hName: "a", hProperties: { [RECORD_REF_PROPERTY]: part.record } },
				children: [{ type: "text", value: part.record }],
			};
		}
		return { type: "text", value: part.text };
	});
}

// Callouts -------------------------------------------------------------------------------------------------------

/** GitHub's five callouts (alerts), by the word their marker names. */
const CALLOUT_KINDS = ["note", "tip", "important", "warning", "caution"] as const;
export type CalloutKind = (typeof CALLOUT_KINDS)[number];

/** The hast property a callout's block quote carries, read by the `blockquote` component. */
export const CALLOUT_PROPERTY = "dataCallout";

/** The marker alone on a block quote's first line, as GitHub reads it (any case). */
const CALLOUT_MARKER = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|$)/i;

export function calloutOf(value: unknown): CalloutKind | null {
	return CALLOUT_KINDS.find((kind) => kind === value) ?? null;
}

/**
 * Marks each block quote whose first line is `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` or `[!CAUTION]` as a
 * callout of that kind and drops the marker. The file keeps it, so the text still reads as a quote anywhere else.
 */
export function markCallouts() {
	const visit = (node: MdNode): void => {
		for (const child of node.children ?? []) visit(child);
		if (node.type !== "blockquote") return;
		const paragraph = node.children?.[0];
		const text = paragraph?.type === "paragraph" ? paragraph.children?.[0] : undefined;
		if (paragraph === undefined || text?.type !== "text") return;
		const marker = CALLOUT_MARKER.exec(text.value ?? "");
		if (marker === null) return;
		const rest = (text.value ?? "").slice(marker[0].length);
		const children = paragraph.children ?? [];
		paragraph.children =
			rest === "" ? children.slice(1) : [{ ...text, value: rest }, ...children.slice(1)];
		// A hard break right after the marker (`[!NOTE]\` or two spaces) would open the callout with an empty line.
		if (paragraph.children[0]?.type === "break") paragraph.children = paragraph.children.slice(1);
		if (paragraph.children.length === 0) node.children = node.children?.slice(1) ?? [];
		withProperties(node, { [CALLOUT_PROPERTY]: (marker[1] ?? "").toLowerCase() });
	};
	return (tree: MdNode): void => visit(tree);
}

// Collapsible sections -------------------------------------------------------------------------------------------

/** `<details>` or `<details open>`, then at most a `<summary>` of plain text: the only opening shape read. */
const DETAILS_OPEN = /^<details( open)?>\s*(?:<summary>([^<>]*)<\/summary>)?$/i;
const SUMMARY = /^<summary>([^<>]*)<\/summary>$/i;
const DETAILS_CLOSE = /^<\/details>$/i;

/** Containers whose children are blocks, where a section may stand. */
const BLOCK_PARENTS = new Set(["root", "blockquote", "listItem", "footnoteDefinition", "details"]);

interface OpenSection {
	readonly node: MdNode;
	/** The HTML nodes it was read from, put back as text when it is never closed. */
	readonly source: MdNode[];
	readonly body: MdNode[];
	summary: boolean;
}

function summaryNode(text: string): MdNode {
	return {
		type: "summary",
		data: { hName: "summary" },
		children: [{ type: "text", value: text.trim() }],
	};
}

/**
 * Pairs `<details>` (or `<details open>`) with a later `</details>` among the same parent's blocks, each an HTML block
 * of exactly that shape, and makes the blocks between them a collapsible section. A `<summary>` of plain text, in the
 * opening block or the next, is its label. Anything else, including attributes, other tags, markup in the summary
 * and a section never closed, stays as it was: raw HTML, shown as text.
 */
export function groupDetails() {
	const group = (children: MdNode[]): MdNode[] => {
		const out: MdNode[] = [];
		const open: OpenSection[] = [];
		const target = (): MdNode[] => open.at(-1)?.body ?? out;
		for (const child of children) {
			const html = child.type === "html" ? (child.value ?? "").trim() : null;
			const opening = html === null ? null : DETAILS_OPEN.exec(html);
			if (opening !== null) {
				const summary = opening[2];
				open.push({
					node: {
						type: "details",
						...(child.position === undefined ? {} : { position: child.position }),
						data: { hName: "details", hProperties: opening[1] === undefined ? {} : { open: true } },
					},
					source: [child],
					body: summary === undefined ? [] : [summaryNode(summary)],
					summary: summary !== undefined,
				});
				continue;
			}
			const current = open.at(-1);
			const summary = html === null ? null : SUMMARY.exec(html);
			if (
				current !== undefined &&
				summary !== null &&
				!current.summary &&
				current.body.length === 0
			) {
				current.body.push(summaryNode(summary[1] ?? ""));
				current.source.push(child);
				current.summary = true;
				continue;
			}
			if (current !== undefined && html !== null && DETAILS_CLOSE.test(html)) {
				open.pop();
				current.node.children = current.body;
				if (current.node.position !== undefined && child.position?.end !== undefined)
					current.node.position = { start: current.node.position.start, end: child.position.end };
				target().push(current.node);
				continue;
			}
			target().push(child);
		}
		// A section never closed is put back as it was written.
		for (let section = open.pop(); section !== undefined; section = open.pop()) {
			const body = section.summary ? section.body.slice(1) : section.body;
			target().push(...section.source, ...body);
		}
		return out;
	};
	const visit = (node: MdNode): void => {
		for (const child of node.children ?? []) visit(child);
		if (node.children !== undefined && BLOCK_PARENTS.has(node.type))
			node.children = group(node.children);
	};
	return (tree: MdNode): void => visit(tree);
}

// Heading anchors ------------------------------------------------------------------------------------------------

/** The prefix of a heading's element ID, so a heading never takes an ID the app or the browser's globals use. */
const HEADING_ID_PREFIX = "md-";

function plainText(node: MdNode): string {
	if (node.type === "text" || node.type === "inlineCode") return node.value ?? "";
	return (node.children ?? []).map(plainText).join("");
}

/**
 * A heading's slug as GitHub makes it: lower case, punctuation dropped, each space a dash; a repeat gets `-1`, `-2`.
 */
export function slugify(text: string, seen: Map<string, number>): string {
	const base = text
		.toLowerCase()
		.replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
		.replace(/ /g, "-");
	const count = seen.get(base);
	seen.set(base, (count ?? -1) + 1);
	return count === undefined ? base : `${base}-${count + 1}`;
}

/** A heading's ID, once it has one. */
function headingId(node: MdNode): string | null {
	const id = node.data?.hProperties?.id;
	return typeof id === "string" ? id : null;
}

/**
 * Gives each heading an ID from its slug (`md-<slug>`), which its anchor link scrolls to. One that has an ID keeps it:
 * a part of a body was numbered with the whole body.
 */
export function anchorHeadings() {
	return (tree: MdNode): void => {
		const seen = new Map<string, number>();
		const visit = (node: MdNode): void => {
			if (node.type === "heading") {
				if (headingId(node) !== null) return;
				const slug = slugify(plainText(node), seen);
				if (slug !== "") withProperties(node, { id: `${HEADING_ID_PREFIX}${slug}` });
				return;
			}
			for (const child of node.children ?? []) visit(child);
		};
		visit(tree);
	};
}

// Wiki links ---------------------------------------------------------------------------------------------------------

/** The hast properties a wiki link's `a` carries (ADR 0027), read by the `a` component: its target and its section. */
export const WIKI_TARGET_PROPERTY = "dataWikiTarget";
export const WIKI_SECTION_PROPERTY = "dataWikiSection";

/** A link's text, where a wiki link stays as written: a link never holds another. */
const IN_LINK = new Set(["link", "linkReference"]);

/** What a wiki link shows: its label, else its target and section as written. */
export function wikiText(link: Pick<WikiLinkNode, "target" | "section" | "label">): string {
	if (link.label !== null) return link.label;
	if (link.section === null) return link.target;
	return `${link.target}#${link.section}`;
}

/** The parts of a processor this plugin reads: where remark-parse takes syntax extensions. */
interface ParserData {
	micromarkExtensions?: unknown[];
	fromMarkdownExtensions?: unknown[];
}

/**
 * Wiki links (ADR 0027): `[[target#section|label]]` read by `@shipfr/markdown/wiki-links`, the same syntax the CLI,
 * MCP and the index read, so a wiki link is never in code, raw HTML or an image, and `\[[` is an escape. Each becomes
 * an `a` with its target and section, shown as its label or as written, which the `a` component resolves against the
 * project's documents; inside a link's text it stays as written.
 */
export function wikiLinks(this: unknown) {
	const data = (this as { data(): ParserData }).data();
	data.micromarkExtensions ??= [];
	data.micromarkExtensions.push(wikiLinkSyntax);
	data.fromMarkdownExtensions ??= [];
	data.fromMarkdownExtensions.push(wikiLinkFromMarkdown);
	return linkWikiLinks;
}

function linkWikiLinks(tree: MdNode): void {
	const visit = (node: MdNode, inLink: boolean): void => {
		for (const child of node.children ?? []) {
			if (child.type !== "wikiLink") {
				visit(child, inLink || IN_LINK.has(child.type));
				continue;
			}
			const link = child as MdNode & WikiLinkNode;
			if (inLink) {
				child.type = "text";
				child.value = `[[${link.inside}]]`;
				continue;
			}
			child.children = [{ type: "text", value: wikiText(link) }];
			child.data = {
				hName: "a",
				hProperties: {
					[WIKI_TARGET_PROPERTY]: link.target,
					[WIKI_SECTION_PROPERTY]: link.section ?? "",
				},
			};
		}
	};
	visit(tree, false);
}

// A part of a body -------------------------------------------------------------------------------------------------

/** Each body's tree, parsed once and shared by the parts drawn from it. */
const trees = new WeakMap<IssueParts, MdNode>();

/** Definitions are read wherever they stand, and draw nothing of their own. */
const DEFINITIONS = new Set(["definition", "footnoteDefinition"]);

/**
 * Draws one part of an issue's body (SHIP-433.2). The whole body is parsed, once for all its parts, and each part keeps
 * the blocks that start on its lines: the same blocks, headings' IDs and task-list lines as the body drawn whole. Every
 * link and footnote definition goes along, so one defined in another part still works.
 */
export function drawPart(this: unknown, body: IssueParts, part: PartLines) {
	const processor = this as { parser?: (document: string, file: unknown) => MdNode };
	const parse = processor.parser;
	if (parse === undefined) return;
	processor.parser = (document, file) => {
		let tree = trees.get(body);
		if (tree === undefined) {
			// A lone CR ends a line to Markdown and none to core, whose lines these are.
			tree = parse(document.replace(/\r(?!\n)/g, " "), file);
			// What reads the body as a whole, in the order the plugins run.
			linkWikiLinks(tree);
			groupDetails()(tree);
			markCallouts()(tree);
			anchorHeadings()(tree);
			trees.set(body, tree);
		}
		return partOf(tree, part);
	};
}

function partOf(tree: MdNode, part: PartLines): MdNode {
	const definitions: MdNode[] = [];
	const collect = (node: MdNode): void => {
		if (DEFINITIONS.has(node.type)) definitions.push(node);
		for (const child of node.children ?? []) collect(child);
	};
	collect(tree);
	const own = (tree.children ?? []).filter(
		(node) => node.position !== undefined && startsIn(part, node.position.start.line - 1),
	);
	// The plugins change the nodes, and the first definition of a name counts: all of them, in the body's order, first.
	return structuredClone({
		type: tree.type,
		children: [...definitions, ...own.filter((node) => !DEFINITIONS.has(node.type))],
	});
}

/** The part of a body whose heading has this ID, once some part of the body is drawn; null when none has. */
export function headingLine(body: IssueParts, id: string): number | null {
	const find = (node: MdNode): boolean =>
		(node.type === "heading" && headingId(node) === id) || (node.children ?? []).some(find);
	const found = trees.get(body)?.children?.find(find);
	return found?.position === undefined ? null : found.position.start.line - 1;
}

/** Whether a body's text was read: `headingLine` knows its headings. */
export function isParsed(body: IssueParts): boolean {
	return trees.has(body);
}
