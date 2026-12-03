import { CRITERIA_SECTION_LABEL, type CriteriaSection } from "@shipfr/contracts";
import { Check, ImageOff } from "lucide-react";
import {
	Children,
	type ComponentProps,
	cloneElement,
	isValidElement,
	type MouseEvent,
	type ReactElement,
	type ReactNode,
	useMemo,
} from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { type BodyCriteria, type BodyCriterion, criterionLabel, withoutId } from "../criteria.ts";
import { cn } from "../lib/cn.ts";
import { highlightCode } from "./highlight.ts";
import { Progress } from "./progress.tsx";

/** The only addresses a link in an issue may open. */
const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/**
 * The address a link may open, or null: only an absolute `http`, `https` or `mailto` URL, read the way a browser
 * reads it (so tabs, newlines and leading control characters can't hide another scheme). Relative paths are null too:
 * the page is the app, not the project folder.
 */
export function safeHref(href: string | undefined): string | null {
	if (href === undefined || href.trim() === "") return null;
	let url: URL;
	try {
		url = new URL(href);
	} catch {
		return null;
	}
	return LINK_PROTOCOLS.has(url.protocol) ? url.href : null;
}

/**
 * Links between documents (SHIP-13.5): `resolve` names the app page a relative address leads to, when it leads to one
 * of the project's documents, and `open` goes there inside the app.
 */
export interface DocLinks {
	resolve(href: string | undefined): string | null;
	open(page: string): void;
}

/** A plain left click, which the app handles; any other (a new tab, a modifier) is the browser's. */
function plainClick(event: MouseEvent): boolean {
	return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

const LINK_CLASS =
	"text-foreground underline decoration-muted-foreground/60 underline-offset-4 transition-colors duration-100 hover:decoration-foreground";

function SafeLink({
	href,
	children,
	docLinks,
}: ComponentProps<"a"> & { docLinks?: DocLinks | undefined }): ReactElement {
	const page = docLinks?.resolve(href) ?? null;
	if (page !== null && docLinks !== undefined) {
		return (
			<a
				href={page}
				data-doc-link=""
				className={LINK_CLASS}
				onClick={(event) => {
					if (!plainClick(event)) return;
					event.preventDefault();
					docLinks.open(page);
				}}
			>
				{children}
			</a>
		);
	}
	const safe = safeHref(href);
	if (safe === null) {
		return (
			<span title={href} className="text-foreground underline decoration-dotted underline-offset-4">
				{children}
			</span>
		);
	}
	return (
		<a href={safe} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
			{children}
		</a>
	);
}

/** An image is never fetched: its alt text and address are shown instead. */
function ImageChip({ src, alt }: ComponentProps<"img">): ReactElement {
	const address = typeof src === "string" ? src : "";
	return (
		<span
			className="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-border bg-muted/50 px-1.5 py-0.5 align-middle text-muted-foreground text-xs"
			title="Images aren't loaded"
		>
			<ImageOff className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
			<span className="text-foreground">{alt === undefined || alt === "" ? "Image" : alt}</span>
			{address === "" ? null : <span className="truncate font-mono">{address}</span>}
		</span>
	);
}

/** How text is set: an issue body in the app's dense UI size, or a document at the guide's reading size (15 / 26). */
export type MarkdownVariant = "issue" | "document";

/** The headings' sizes for each variant. */
const HEADINGS: Readonly<Record<MarkdownVariant, readonly string[]>> = {
	issue: [
		"mt-6 mb-2 font-semibold text-base",
		"mt-6 mb-2 font-semibold text-sm",
		"mt-5 mb-1.5 font-semibold text-sm",
		"mt-4 mb-1 font-medium text-sm",
		"mt-4 mb-1 font-medium text-sm",
		"mt-4 mb-1 font-medium text-muted-foreground text-sm",
	],
	document: [
		"mt-8 mb-3 font-semibold text-[24px] leading-8",
		"mt-8 mb-2 font-semibold text-[18px] leading-7",
		"mt-6 mb-2 font-semibold text-base",
		"mt-5 mb-1.5 font-semibold text-[15px]",
		"mt-4 mb-1 font-medium text-[15px]",
		"mt-4 mb-1 font-medium text-muted-foreground text-[15px]",
	],
};

/**
 * Each element with the app's tokens; no typography plugin. `node` is react-markdown's, never passed to the DOM.
 * Built per variant and per set of document links.
 */
function markdownComponents(
	variant: MarkdownVariant,
	docLinks: DocLinks | undefined,
	criteria: BodyCriteria | undefined,
): Components {
	const h = HEADINGS[variant];
	return {
		...SHARED,
		a: ({ node: _node, ...props }) => <SafeLink {...props} docLinks={docLinks} />,
		h1: ({ node: _node, ...props }) => <h1 className={h[0]} {...props} />,
		h2: ({ node, children, ...props }) => {
			const section = sectionOf(node?.properties?.[SECTION_PROPERTY]);
			const progress = section === null ? undefined : criteria?.progress[section];
			return (
				<h2 className={cn(h[1], progress !== undefined && "flex items-center gap-2")} {...props}>
					{children}
					{section === null || progress === undefined ? null : (
						<Progress
							checked={progress.checked}
							total={progress.total}
							label={`${CRITERIA_SECTION_LABEL[section]}: ${progress.checked} of ${progress.total} checked`}
							className="font-normal"
						/>
					)}
				</h2>
			);
		},
		li: ({ node, className, children, ...props }) => {
			const line = node?.position?.start.line;
			const item = line === undefined ? undefined : criteria?.items.get(line);
			if (item !== undefined) return <CriterionItem item={item}>{children}</CriterionItem>;
			return (
				<li
					className={className === "task-list-item" ? "relative pl-6 [&>p]:my-0" : "pl-0.5"}
					{...props}
				>
					{children}
				</li>
			);
		},
		h3: ({ node: _node, ...props }) => <h3 className={h[2]} {...props} />,
		h4: ({ node: _node, ...props }) => <h4 className={h[3]} {...props} />,
		h5: ({ node: _node, ...props }) => <h5 className={h[4]} {...props} />,
		h6: ({ node: _node, ...props }) => <h6 className={h[5]} {...props} />,
		p: ({ node: _node, ...props }) => (
			<p className={variant === "document" ? "my-3" : "my-2 leading-6"} {...props} />
		),
	};
}

const SHARED: Components = {
	img: ({ node: _node, ...props }) => <ImageChip {...props} />,
	ul: ({ node: _node, className, ...props }) => (
		<ul
			className={
				className === "contains-task-list"
					? "my-2 flex flex-col gap-1.5"
					: "my-2 flex list-disc flex-col gap-1 pl-5 marker:text-muted-foreground"
			}
			{...props}
		/>
	),
	ol: ({ node: _node, ...props }) => (
		<ol
			className="my-2 flex list-decimal flex-col gap-1 pl-5 marker:text-muted-foreground"
			{...props}
		/>
	),
	input: ({ node: _node, ...props }) => (
		<input
			{...props}
			disabled
			className="absolute top-[5px] left-0 size-3.5 accent-primary disabled:opacity-100"
		/>
	),
	blockquote: ({ node: _node, ...props }) => (
		<blockquote className="my-3 border-l-2 pl-3 text-muted-foreground" {...props} />
	),
	hr: ({ node: _node, ...props }) => <hr className="my-5" {...props} />,
	code: ({ node: _node, className, ...props }) => (
		<code
			className={cn(
				"rounded-[4px] bg-muted px-1 py-px font-mono text-[12px] [overflow-wrap:anywhere]",
				className,
			)}
			{...props}
		/>
	),
	pre: ({ node: _node, ...props }) => (
		<pre
			className="my-3 overflow-x-auto overscroll-x-none rounded-sm border bg-muted/50 p-3 font-mono text-[12px] leading-5 [&>code]:bg-transparent [&>code]:p-0"
			{...props}
		/>
	),
	table: ({ node: _node, ...props }) => (
		<div className="my-3 overflow-x-auto overscroll-x-none">
			<table className="w-full border-collapse text-left text-sm" {...props} />
		</div>
	),
	th: ({ node: _node, ...props }) => (
		<th className="border-b px-2 py-1.5 font-medium text-muted-foreground" {...props} />
	),
	td: ({ node: _node, ...props }) => <td className="border-b px-2 py-1.5" {...props} />,
	del: ({ node: _node, ...props }) => <del className="text-muted-foreground" {...props} />,
};

/** Rendering may not change what an address says: links and images are judged by the components above. */
const keepUrl = (url: string): string => url;

const REMARK: Options["remarkPlugins"] = [remarkGfm];

/** The hast property a criteria section's heading carries (`markCriteriaHeadings`), read by the `h2` component. */
const SECTION_PROPERTY = "dataCriteriaSection";

function sectionOf(value: unknown): CriteriaSection | null {
	return value === "acceptance_criteria" || value === "definition_of_done" ? value : null;
}

/** As much of an mdast node as `markCriteriaHeadings` reads. */
interface MdNode {
	type: string;
	depth?: number;
	position?: { start: { line: number } };
	children?: MdNode[];
	data?: { hProperties?: Record<string, unknown> };
}

/**
 * Marks the heading of each criteria section, so it shows the section's progress: the last level-1 or level-2 heading
 * before a list holding one of core's items. Core decided which lines are items (ADR 0012); this only finds the
 * heading above them, since a level-1 or level-2 heading ends a section.
 */
function markCriteriaHeadings(criteria: BodyCriteria) {
	return (tree: MdNode): void => {
		let heading: MdNode | null = null;
		for (const node of tree.children ?? []) {
			if (node.type === "heading" && (node.depth ?? 0) <= 2) {
				heading = node.depth === 2 ? node : null;
				continue;
			}
			if (node.type !== "list" || heading === null) continue;
			const item = (node.children ?? [])
				.map((child) => criteria.items.get(child.position?.start.line ?? 0))
				.find((found) => found !== undefined);
			if (item === undefined) continue;
			heading.data = {
				...heading.data,
				hProperties: { ...heading.data?.hProperties, [SECTION_PROPERTY]: item.section },
			};
		}
	};
}

/**
 * An item's rendered children without GFM's own box and the ID the file writes before the text, which the criterion
 * shows apart. In a loose list they sit inside a paragraph, so one element deep is searched too.
 */
function withoutBoxAndId(
	children: ReactNode,
	item: BodyCriterion,
	state: { leading: boolean },
): ReactNode[] {
	return Children.toArray(children).flatMap((child): ReactNode[] => {
		if (!state.leading) return [child];
		if (typeof child === "string") {
			// GFM puts the space after the box in a text of its own.
			if (child.trim() === "") return [];
			state.leading = false;
			const text = item.id === null ? child.trimStart() : withoutId(child);
			return text === "" ? [] : [text];
		}
		if (!isValidElement<{ type?: unknown; children?: ReactNode }>(child)) return [child];
		if (child.props.type === "checkbox") return [];
		if (
			child.type === "p" ||
			(typeof child.type === "function" && child.props.children !== undefined)
		) {
			const inner = withoutBoxAndId(child.props.children, item, state);
			state.leading = false;
			return [cloneElement(child, undefined, ...inner)];
		}
		state.leading = false;
		return [child];
	});
}

/**
 * One acceptance criterion or Definition of Done item, from core's reading of the body (ADR 0012): its box (read-only
 * here; SHIP-271.8 makes it tick), its ID apart, then its text as rendered. A removed item is struck through and says
 * so. The `data-*` attributes name the item for tests and for the box's later handler.
 */
function CriterionItem({
	item,
	children,
}: {
	item: BodyCriterion;
	children: ReactNode;
}): ReactElement {
	const rest = withoutBoxAndId(children, item, { leading: true });
	return (
		<li
			data-criterion={item.id ?? ""}
			data-section={item.section}
			data-line={item.line}
			data-checked={item.checked ? "true" : "false"}
			data-removed={item.removed ? "true" : "false"}
			className="relative flex items-baseline gap-2 pl-6 [&>p]:my-0"
		>
			{/* A real checkbox, read-only for now, drawn by hand: a disabled native box greys out its check. */}
			<span className={cn("absolute top-[4px] left-0 flex size-3.5", item.removed && "opacity-50")}>
				<input
					type="checkbox"
					checked={item.checked}
					disabled
					readOnly
					aria-label={criterionLabel(item)}
					className="peer size-3.5 appearance-none rounded-[3px] border border-muted-foreground/60 bg-background checked:border-status-done checked:bg-status-done"
				/>
				<Check
					className="pointer-events-none absolute inset-0 hidden size-3.5 p-0.5 text-background peer-checked:block"
					strokeWidth={3}
					aria-hidden="true"
				/>
			</span>
			{item.id === null ? null : (
				<span className="shrink-0 font-mono text-[12px] text-muted-foreground">{item.id}</span>
			)}
			<span className={cn("min-w-0", item.removed && "text-muted-foreground")}>{rest}</span>
			{item.removed ? (
				<span className="shrink-0 rounded-sm border px-1 text-muted-foreground text-xs leading-4">
					Removed
				</span>
			) : null}
		</li>
	);
}
/** Fenced code in a pinned language is highlighted offline (./highlight.ts); everything else stays as written. */
const REHYPE: Options["rehypePlugins"] = [highlightCode];

/**
 * Markdown from a file, safely: an issue's body or a document, as GitHub-flavoured Markdown turned into React
 * elements, never `innerHTML`. Raw HTML in the text is shown as text, images never load, fenced code is highlighted
 * from a pinned set of languages, and only `http`, `https` and `mailto` links leave the app; a document's relative
 * link to another of the project's documents opens it in the app (`docLinks`). See apps/web/docs/markdown.md.
 */
export function Markdown({
	text,
	variant = "issue",
	docLinks,
	criteria,
}: {
	text: string;
	variant?: MarkdownVariant;
	docLinks?: DocLinks;
	/** An issue's criteria, placed on their body lines: each item shows as a criterion (ADR 0012). */
	criteria?: BodyCriteria | null;
}): ReactElement {
	const placed = criteria ?? undefined;
	const components = useMemo(
		() => markdownComponents(variant, docLinks, placed),
		[variant, docLinks, placed],
	);
	const remark = useMemo<Options["remarkPlugins"]>(
		() => (placed === undefined ? REMARK : [remarkGfm, [markCriteriaHeadings, placed]]),
		[placed],
	);
	return (
		<div
			className={cn(
				"[&>*:first-child]:mt-0",
				variant === "document" ? "max-w-[72ch] text-[15px] leading-[26px]" : "text-sm",
			)}
		>
			<ReactMarkdown
				remarkPlugins={remark}
				rehypePlugins={REHYPE}
				components={components}
				urlTransform={keepUrl}
			>
				{text}
			</ReactMarkdown>
		</div>
	);
}
