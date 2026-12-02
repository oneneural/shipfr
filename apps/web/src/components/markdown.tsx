import { ImageOff } from "lucide-react";
import type { ComponentProps, ReactElement } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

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

function SafeLink({ href, children }: ComponentProps<"a">): ReactElement {
	const safe = safeHref(href);
	if (safe === null) {
		return (
			<span title={href} className="text-foreground underline decoration-dotted underline-offset-4">
				{children}
			</span>
		);
	}
	return (
		<a
			href={safe}
			target="_blank"
			rel="noopener noreferrer"
			className="text-foreground underline decoration-muted-foreground/60 underline-offset-4 transition-colors duration-100 hover:decoration-foreground"
		>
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
			title="Images in issues aren't loaded"
		>
			<ImageOff className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
			<span className="text-foreground">{alt === undefined || alt === "" ? "Image" : alt}</span>
			{address === "" ? null : <span className="truncate font-mono">{address}</span>}
		</span>
	);
}

/** Each element with the app's tokens; no typography plugin. `node` is react-markdown's, never passed to the DOM. */
const COMPONENTS: Components = {
	a: ({ node: _node, ...props }) => <SafeLink {...props} />,
	img: ({ node: _node, ...props }) => <ImageChip {...props} />,
	h1: ({ node: _node, ...props }) => (
		<h1 className="mt-6 mb-2 font-semibold text-base" {...props} />
	),
	h2: ({ node: _node, ...props }) => <h2 className="mt-6 mb-2 font-semibold text-sm" {...props} />,
	h3: ({ node: _node, ...props }) => (
		<h3 className="mt-5 mb-1.5 font-semibold text-sm" {...props} />
	),
	h4: ({ node: _node, ...props }) => <h4 className="mt-4 mb-1 font-medium text-sm" {...props} />,
	h5: ({ node: _node, ...props }) => <h5 className="mt-4 mb-1 font-medium text-sm" {...props} />,
	h6: ({ node: _node, ...props }) => (
		<h6 className="mt-4 mb-1 font-medium text-muted-foreground text-sm" {...props} />
	),
	p: ({ node: _node, ...props }) => <p className="my-2 leading-6" {...props} />,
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
	li: ({ node: _node, className, ...props }) => (
		<li
			className={className === "task-list-item" ? "relative pl-6 [&>p]:my-0" : "pl-0.5"}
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
	code: ({ node: _node, ...props }) => (
		<code
			className="rounded-[4px] bg-muted px-1 py-px font-mono text-[12px] [overflow-wrap:anywhere]"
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

/**
 * An issue's Markdown body, safely: GitHub-flavoured Markdown as React elements, never `innerHTML`. Raw HTML in the
 * text is shown as text, images never load, and only `http`, `https` and `mailto` links are links
 * (apps/web/docs/markdown.md).
 */
export function Markdown({ text }: { text: string }): ReactElement {
	return (
		<div className="text-sm [&>*:first-child]:mt-0">
			<ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS} urlTransform={keepUrl}>
				{text}
			</ReactMarkdown>
		</div>
	);
}
