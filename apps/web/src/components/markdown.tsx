import {
	CRITERIA_SECTION_LABEL,
	type CriteriaSection,
	type IssueStatus,
	SITE_LEFT_OUT_TITLE,
	type SiteLeftOutKind,
	type SitePageLinks,
	type SiteTarget,
	type WorkflowState,
} from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import {
	AlertOctagon,
	AlertTriangle,
	Check,
	ChevronRight,
	Copy,
	FileText,
	ImageOff,
	Info,
	Lightbulb,
	Link as LinkIcon,
	type LucideIcon,
	MessageSquareWarning,
} from "lucide-react";
import {
	Children,
	type ComponentProps,
	type CSSProperties,
	cloneElement,
	createContext,
	isValidElement,
	type MouseEvent,
	type ReactElement,
	type ReactNode,
	useContext,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { imageQuery } from "../api.ts";
import { mayAskNow, useConnection } from "../connection.ts";
import { type BodyCriteria, type BodyCriterion, criterionLabel, withoutId } from "../criteria.ts";
import {
	IMAGE_CHIP_TEXT,
	type ImageChipReason,
	type ImageSource,
	imageAddressOf,
	imageUrl,
} from "../images.ts";
import type { IssueParts, PartLines } from "../issue-sections.ts";
import { cn } from "../lib/cn.ts";
import { ApiError } from "../state.ts";
import { StatesContext, statusLabel } from "../statuses.ts";
import { DiagramBlock, isDiagramFence } from "./diagram.tsx";
import { highlightCode } from "./highlight.ts";
import {
	anchorHeadings,
	CALLOUT_PROPERTY,
	type CalloutKind,
	calloutOf,
	drawPart,
	groupDetails,
	ISSUE_REF_PROPERTY,
	linkIssueRefs,
	markCallouts,
	RECORD_REF_PROPERTY,
	slugify,
	WIKI_SECTION_PROPERTY,
	WIKI_TARGET_PROPERTY,
	wikiLinks,
} from "./markdown-extras.ts";
import { Progress } from "./progress.tsx";
import { StatusIcon } from "./status-icon.tsx";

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
 * of the project's documents (at a section, for `#section` or `b.md#section`, SHIP-305.2), and `open` goes there
 * inside the app. `sectionHref` names the page of one of this document's own sections by its heading's slug, so a
 * heading's anchor links to it; without it, the anchor only scrolls.
 */
export interface DocLinks {
	resolve(href: string | undefined): string | null;
	open(page: string): void;
	sectionHref?(slug: string): string;
}

/** A plain left click, which the app handles; any other (a new tab, a modifier) is the browser's. */
export function plainClick(event: MouseEvent): boolean {
	return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

const LINK_CLASS =
	"text-foreground underline decoration-muted-foreground/60 underline-offset-4 transition-colors duration-100 hover:decoration-foreground";

/**
 * The static site's rendering (ADR 0034): every link, reference and image the page may hold, decided by core, and who
 * is told of each one shown as text because the site doesn't hold it. Set, the body renders with no button, script or
 * `style` attribute, and nothing that needs the service.
 */
export interface StaticRendering {
	readonly links: SitePageLinks;
	leftOut(kind: SiteLeftOutKind, target: string): void;
}

const StaticContext = createContext<StaticRendering | undefined>(undefined);

/** A key of a link map, never one of `Object`'s own. */
function lookup<T>(map: Readonly<Record<string, T>>, key: string): T | undefined {
	return Object.hasOwn(map, key) ? map[key] : undefined;
}

/** A heading's anchor on a page of the static site: `#md-<slug>`, as `anchorHeadings` names it. */
function sectionAnchor(section: string): string {
	let decoded = section;
	try {
		decoded = decodeURIComponent(section);
	} catch {
		// Kept as written.
	}
	return `#md-${slugify(decoded, new Map())}`;
}

/** A link to a page of the static site, or text when it isn't there (titled so) or the map doesn't name it. */
function StaticTargetLink({
	site,
	target,
	section,
	children,
	fallbackTitle,
}: {
	site: StaticRendering;
	target: SiteTarget | undefined;
	section: string;
	children: ReactNode;
	fallbackTitle?: string | undefined;
}): ReactElement {
	if (target?.kind === "page") {
		return (
			<a
				href={`${target.href}${section === "" ? "" : sectionAnchor(section)}`}
				className={LINK_CLASS}
			>
				{children}
			</a>
		);
	}
	if (target?.kind === "left_out") {
		site.leftOut(target.what, target.target);
		return (
			<span data-left-out={target.what} title={SITE_LEFT_OUT_TITLE}>
				{children}
			</span>
		);
	}
	return <span title={fallbackTitle}>{children}</span>;
}

/** A body's link on a page of the static site: the page it leads to, `http`, `https` or `mailto` as written, or text. */
function StaticLink({
	site,
	href,
	children,
}: {
	site: StaticRendering;
	href: string | undefined;
	children: ReactNode;
}): ReactElement {
	const raw = href ?? "";
	const hash = raw.indexOf("#");
	const address = hash === -1 ? raw : raw.slice(0, hash);
	const section = hash === -1 ? "" : raw.slice(hash + 1);
	if (address === "" && section !== "") {
		return (
			<a href={sectionAnchor(section)} className={LINK_CLASS}>
				{children}
			</a>
		);
	}
	const target = lookup(site.links.addresses, address);
	if (target !== undefined) {
		return (
			<StaticTargetLink site={site} target={target} section={section}>
				{children}
			</StaticTargetLink>
		);
	}
	const safe = safeHref(href);
	if (safe === null) return <span title={href}>{children}</span>;
	return (
		<a href={safe} rel="noopener noreferrer" className={LINK_CLASS}>
			{children}
		</a>
	);
}

function SafeLink({
	href,
	children,
	docLinks,
}: ComponentProps<"a"> & { docLinks?: DocLinks | undefined }): ReactElement {
	const site = useContext(StaticContext);
	if (site !== undefined) {
		return (
			<StaticLink site={site} href={href}>
				{children}
			</StaticLink>
		);
	}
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

/**
 * An image that isn't shown: its alt text, why (when the page knows), and its address or resolved path. Bodies that
 * don't resolve images (comments, milestones, the overview) show every image this way, with no reason.
 */
function ImageChip({
	address,
	alt,
	reason,
	title,
}: {
	address: string;
	alt: string | undefined;
	reason?: ImageChipReason;
	title?: string;
}): ReactElement {
	return (
		<span
			data-image-chip={reason ?? ""}
			className="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-border bg-muted/50 px-1.5 py-0.5 align-middle text-muted-foreground text-xs"
			title={title ?? (reason === undefined ? "Images aren't loaded" : IMAGE_CHIP_TEXT[reason])}
		>
			<ImageOff className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
			<span className="text-foreground">{alt === undefined || alt === "" ? "Image" : alt}</span>
			{reason === undefined ? null : <span className="shrink-0">{IMAGE_CHIP_TEXT[reason]}</span>}
			{address === "" ? null : <span className="truncate font-mono">{address}</span>}
		</span>
	);
}

/** Where the body's images resolve (SHIP-305.3); none: every image is a chip. Read through context, as issue IDs are. */
const ImagesContext = createContext<ImageSource | undefined>(undefined);

/** An image in the body: a local one shown when the service allows it, anything else a chip saying why. */
function MarkdownImage({ src, alt }: ComponentProps<"img">): ReactElement {
	const source = useContext(ImagesContext);
	const site = useContext(StaticContext);
	const address = typeof src === "string" ? src : "";
	if (site !== undefined) {
		const image = lookup(site.links.images, address);
		if (image !== undefined) {
			return (
				<img
					src={image.src}
					alt={alt ?? ""}
					width={image.width}
					height={image.height}
					// Lazy, so the server rendering writes no preload link before the page.
					loading="lazy"
					data-local-image=""
				/>
			);
		}
		if (address.trim() !== "") site.leftOut("image", address);
		return (
			<span data-image-left-out="" title={SITE_LEFT_OUT_TITLE}>
				{alt === undefined || alt === "" ? "Image" : alt}
			</span>
		);
	}
	if (source === undefined) return <ImageChip address={address} alt={alt} />;
	const kind = imageAddressOf(address);
	if (kind.kind === "chip") return <ImageChip address={address} alt={alt} reason={kind.reason} />;
	return <LocalImage source={source} src={address} alt={alt} />;
}

/**
 * A local image (SHIP-305.3): its type and pixel size first (`showImage`), so the box is reserved at its aspect ratio
 * before the bytes load and the text doesn't jump; then the bytes from the service, fitting the column. A refusal, or
 * bytes that then fail to load, is a chip with the reason and the path.
 */
function LocalImage({
	source,
	src,
	alt,
}: {
	source: ImageSource;
	src: string;
	alt: string | undefined;
}): ReactElement {
	const query = useQuery(imageQuery(source, src));
	const [failed, setFailed] = useState(false);
	// The address names the project and the path, so it is asked for only of this page's own service (SHIP-517).
	useConnection();
	const asked = useRef<string | undefined>(undefined);
	if (mayAskNow()) asked.current = imageUrl(source, src);
	if (query.isPending) {
		return (
			<span
				data-image-pending=""
				role="img"
				aria-label={alt === undefined || alt === "" ? "Image" : alt}
				className="inline-block h-6 w-40 max-w-full rounded-sm bg-muted align-middle"
			/>
		);
	}
	if (query.isError) {
		const error = query.error instanceof ApiError ? query.error.error : null;
		const given = error?.code === "not_found.image" ? error.details?.reason : undefined;
		const resolved = error?.details?.resolved;
		return (
			<ImageChip
				address={typeof resolved === "string" ? resolved : src}
				alt={alt}
				reason={
					typeof given === "string" && given in IMAGE_CHIP_TEXT
						? (given as ImageChipReason)
						: "unreadable"
				}
				title={error?.message ?? IMAGE_CHIP_TEXT.unreadable}
			/>
		);
	}
	const image = query.data;
	if (failed) return <ImageChip address={image.path} alt={alt} reason="failed" />;
	return (
		<img
			src={asked.current}
			alt={alt ?? ""}
			width={image.width}
			height={image.height}
			decoding="async"
			data-local-image={image.path}
			title={alt === undefined || alt === "" ? undefined : alt}
			className="my-1 inline-block h-auto max-w-full rounded-sm border border-border align-middle"
			onError={() => setFailed(true)}
		/>
	);
}

/** An issue an ID in the text names, as the page knows it from its project's list (SHIP-273.5). */
export interface IssueRefTarget {
	readonly id: string;
	readonly title: string | null;
	readonly status: IssueStatus | null;
	/** Its project's workflow states, to name and draw the status. */
	readonly states: readonly WorkflowState[];
	/** The issue's page in the app. */
	readonly href: string;
}

/** A document a record ID in the text names (ADR 0017): one of the project's documents with that `id`. */
export interface RecordRefTarget {
	readonly id: string;
	readonly title: string;
	/** Its frontmatter `status` (`accepted` for a decision); null when it has none. */
	readonly status: string | null;
	/** The document's page in the app. */
	readonly href: string;
}

/**
 * Issue IDs in the text (SHIP-273.5): `keys` are the registered projects' keys, whose `KEY-n` become links; `find`
 * names the issue an ID is, or null when the page doesn't know it (still loading, or no such issue), which shows the
 * plain ID; `open` goes to an issue's page inside the app. Record IDs too (SHIP-282.11): `records` are the IDs of the
 * project's documents that one document has, and `findRecord` names it.
 */
export interface IssueRefs {
	readonly keys: ReadonlySet<string>;
	find(id: string): IssueRefTarget | null;
	open(href: string): void;
	readonly records?: ReadonlySet<string>;
	findRecord?(id: string): RecordRefTarget | null;
	/** Where a wiki link's target leads (ADR 0027); null while the project's documents aren't known yet. */
	findWiki?(target: string): WikiTarget | null;
}

/** Where a wiki link leads: one of the project's documents, or why none (several have the name or ID, or none). */
export type WikiTarget =
	| {
			readonly kind: "document";
			readonly path: string;
			readonly title: string;
			/** The document's page in the app, at a section's slug when given. */
			href(slug: string | null): string;
	  }
	| { readonly kind: "ambiguous"; readonly paths: readonly string[] }
	| { readonly kind: "missing" };

/** The page's issue IDs, read through context so the body isn't parsed again when a status changes. */
const IssueRefsContext = createContext<IssueRefs | undefined>(undefined);

/** An issue ID: a link to the issue with its live status (`ATL-12 · In Progress`), or the plain ID when unknown. */
function IssueRefLink({ id }: { id: string }): ReactElement {
	const refs = useContext(IssueRefsContext);
	const site = useContext(StaticContext);
	if (site !== undefined) return <StaticRefLink site={site} id={id} kind="issue" />;
	const target = refs?.find(id) ?? null;
	if (refs === undefined || target === null) return <>{id}</>;
	const label = target.status === null ? "No status" : statusLabel(target.status, target.states);
	return (
		<a
			href={target.href}
			data-issue-ref={id}
			title={target.title ?? undefined}
			className="inline-flex items-baseline gap-1 rounded-[4px] px-0.5 text-foreground underline-offset-4 transition-colors duration-100 hover:bg-muted hover:underline"
			onClick={(event) => {
				if (!plainClick(event)) return;
				event.preventDefault();
				refs.open(target.href);
			}}
		>
			<span aria-hidden="true" className="self-center">
				<StatesContext.Provider value={target.states}>
					<StatusIcon status={target.status} />
				</StatesContext.Provider>
			</span>
			<span className="font-mono text-[0.92em]">{id}</span>
			<span className="text-muted-foreground">· {label}</span>
		</a>
	);
}

/** A record ID: a link to its document with its title on hover and its status (`decision-42 · accepted`). */
function RecordRefLink({ id }: { id: string }): ReactElement {
	const refs = useContext(IssueRefsContext);
	const site = useContext(StaticContext);
	if (site !== undefined) return <StaticRefLink site={site} id={id} kind="record" />;
	const target = refs?.findRecord?.(id) ?? null;
	if (refs === undefined || target === null) return <>{id}</>;
	return (
		<a
			href={target.href}
			data-record-ref={id}
			title={target.title}
			className="inline-flex items-baseline gap-1 rounded-[4px] px-0.5 text-foreground underline-offset-4 transition-colors duration-100 hover:bg-muted hover:underline"
			onClick={(event) => {
				if (!plainClick(event)) return;
				event.preventDefault();
				refs.open(target.href);
			}}
		>
			<FileText
				className="size-3.5 shrink-0 self-center text-muted-foreground"
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<span className="font-mono text-[0.92em]">{id}</span>
			{target.status === null ? null : (
				<span className="text-muted-foreground">· {target.status}</span>
			)}
		</a>
	);
}

/** An issue or record ID on a page of the static site: its page with its status, text titled when left out, or text. */
function StaticRefLink({
	site,
	id,
	kind,
}: {
	site: StaticRendering;
	id: string;
	kind: "issue" | "record";
}): ReactElement {
	const target = lookup(kind === "issue" ? site.links.issues : site.links.records, id);
	if (target?.kind === "page") {
		return (
			<a
				href={target.href}
				data-issue-ref={kind === "issue" ? id : undefined}
				data-record-ref={kind === "record" ? id : undefined}
				title={target.title}
				className={LINK_CLASS}
			>
				<span className="font-mono">{id}</span>
				{target.status === null ? null : <span className="ref-status"> · {target.status}</span>}
			</a>
		);
	}
	return (
		<StaticTargetLink site={site} target={target} section="">
			{id}
		</StaticTargetLink>
	);
}

/**
 * A wiki link (ADR 0027): a link to the document its target names, opened in the app, at the section's heading when it
 * names one (slugged as headings are); `[[#section]]` is a section of this document. Shown as its text while the
 * project's documents load; a target no document is, or one several are, is marked text that says why.
 */
function WikiLink({
	target,
	section,
	docLinks,
	children,
}: {
	target: string;
	section: string;
	docLinks: DocLinks | undefined;
	children: ReactNode;
}): ReactElement {
	const refs = useContext(IssueRefsContext);
	const site = useContext(StaticContext);
	if (site !== undefined) {
		if (target === "") {
			return section === "" ? (
				<>{children}</>
			) : (
				<a href={sectionAnchor(encodeURIComponent(section))} className={LINK_CLASS}>
					{children}
				</a>
			);
		}
		return (
			<StaticTargetLink
				site={site}
				target={lookup(site.links.wiki, target)}
				section={section === "" ? "" : encodeURIComponent(section)}
			>
				{children}
			</StaticTargetLink>
		);
	}
	const slug = section === "" ? null : slugify(section, new Map());
	const link = (page: string, open: (page: string) => void, title?: string): ReactElement => (
		<a
			href={page}
			data-wiki-link={target}
			title={title}
			className={LINK_CLASS}
			onClick={(event) => {
				if (!plainClick(event)) return;
				event.preventDefault();
				open(page);
			}}
		>
			{children}
		</a>
	);
	if (target === "") {
		const page = slug === null ? null : (docLinks?.resolve(`#${encodeURIComponent(slug)}`) ?? null);
		if (page === null || docLinks === undefined) return <>{children}</>;
		return link(page, docLinks.open);
	}
	const found = refs?.findWiki?.(target) ?? null;
	if (refs === undefined || found === null) return <>{children}</>;
	if (found.kind === "document") {
		return link(found.href(slug), docLinks?.open ?? refs.open, found.title);
	}
	const why =
		found.kind === "missing"
			? `No document of this project is “${target}”.`
			: `“${target}” names more than one document: ${found.paths.join(", ")}.`;
	return (
		<span
			data-wiki-broken={found.kind}
			title={why}
			className="cursor-help text-muted-foreground underline decoration-destructive decoration-dotted underline-offset-4"
		>
			{children}
			<span className="sr-only"> ({why})</span>
		</span>
	);
}

/** GitHub's callouts as the design draws them: an icon and label in the kind's colour, the text as written. */
const CALLOUTS: Readonly<
	Record<CalloutKind, { label: string; icon: LucideIcon; tone: string; text: string }>
> = {
	note: {
		label: "Note",
		icon: Info,
		tone: "border-callout-note bg-callout-note/6",
		text: "text-callout-note",
	},
	tip: {
		label: "Tip",
		icon: Lightbulb,
		tone: "border-callout-tip bg-callout-tip/6",
		text: "text-callout-tip",
	},
	important: {
		label: "Important",
		icon: MessageSquareWarning,
		tone: "border-callout-important bg-callout-important/6",
		text: "text-callout-important",
	},
	warning: {
		label: "Warning",
		icon: AlertTriangle,
		tone: "border-callout-warning bg-callout-warning/6",
		text: "text-callout-warning",
	},
	caution: {
		label: "Caution",
		icon: AlertOctagon,
		tone: "border-callout-caution bg-callout-caution/6",
		text: "text-callout-caution",
	},
};

function Callout({ kind, children }: { kind: CalloutKind; children: ReactNode }): ReactElement {
	const { label, icon: Icon, tone, text } = CALLOUTS[kind];
	return (
		<div
			data-callout={kind}
			className={cn("my-3 rounded-r-sm border-l-2 py-2 pr-3 pl-3 [&>*:last-child]:mb-0", tone)}
		>
			<p className={cn("mb-1 flex items-center gap-1.5 font-medium", text)}>
				<Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
				{label}
			</p>
			{children}
		</div>
	);
}

/** The little of hast the code block reads: its text, to copy, and its `code` element's language. */
interface HastNode {
	type: string;
	tagName?: string;
	value?: string;
	properties?: { readonly className?: unknown; readonly [property: string]: unknown };
	children?: HastNode[];
}

/** Whether a `pre` holds a ```mermaid fence, drawn as a diagram. */
function holdsDiagram(pre: HastNode | undefined): boolean {
	const code = pre?.children?.find((child) => child.type === "element" && child.tagName === "code");
	return isDiagramFence(code?.properties?.className);
}

function hastText(node: HastNode | undefined): string {
	if (node === undefined) return "";
	if (node.type === "text") return node.value ?? "";
	return (node.children ?? []).map(hastText).join("");
}

/** A code block with a Copy button: shown on hover, and on focus, so Tab reaches it. The check fades after a second. */
function CodeBlock({ text, children }: { text: string; children: ReactNode }): ReactElement {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 1000);
		return () => clearTimeout(timer);
	}, [copied]);
	return (
		<div className="group/code relative my-3">
			<pre className="overflow-x-auto overscroll-x-none rounded-sm border bg-muted/50 p-3 font-mono text-[12px] leading-5 [&>code]:bg-transparent [&>code]:p-0">
				{children}
			</pre>
			<button
				type="button"
				data-copy-code=""
				aria-label={copied ? "Copied" : "Copy code"}
				title={copied ? "Copied" : "Copy code"}
				onClick={() => {
					void navigator.clipboard?.writeText(text).then(() => setCopied(true));
				}}
				className="absolute top-1.5 right-1.5 flex size-7 items-center justify-center rounded-sm border bg-background text-muted-foreground opacity-0 transition-opacity duration-100 hover:text-foreground focus-visible:opacity-100 group-hover/code:opacity-100"
			>
				{copied ? (
					<Check className="size-3.5 text-primary" strokeWidth={2} aria-hidden="true" />
				) : (
					<Copy className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
				)}
			</button>
		</div>
	);
}

/**
 * A heading's anchor: shown on hover and focus, it scrolls the heading into view in whatever pane holds it. In a
 * document it is a link to the section's page (`docLinks.sectionHref`), so the URL names the section.
 */
function HeadingAnchor({
	id,
	docLinks,
}: {
	id: string;
	docLinks: DocLinks | undefined;
}): ReactElement {
	const page = docLinks?.sectionHref?.(id.replace(/^md-/, "")) ?? null;
	return (
		<a
			href={page ?? `#${id}`}
			data-heading-anchor=""
			aria-label="Link to this section"
			className="ml-1.5 inline-flex translate-y-px items-center align-middle text-muted-foreground opacity-0 transition-opacity duration-100 hover:text-foreground focus-visible:opacity-100 group-hover/heading:opacity-100"
			onClick={(event) => {
				if (!plainClick(event)) return;
				event.preventDefault();
				if (page !== null && docLinks !== undefined) docLinks.open(page);
				else document.getElementById(id)?.scrollIntoView({ block: "start" });
			}}
		>
			<LinkIcon className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
		</a>
	);
}

/**
 * A heading with its anchor when it has an ID; `extra` sits after the text (a criteria section's progress). A heading
 * of the body's top level (`node` carries its body line) also gets the page's append control, when it gives one.
 */
function Heading({
	as: Tag,
	className,
	id,
	docLinks,
	node,
	children,
	extra,
}: {
	as: "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
	className: string | undefined;
	id: string | undefined;
	docLinks: DocLinks | undefined;
	node: HastNode | undefined;
	children: ReactNode;
	extra?: ReactNode;
}): ReactElement {
	const appending = useContext(AppendContext);
	const site = useContext(StaticContext);
	const line = node?.properties?.[BODY_LINE_PROPERTY];
	return (
		<Tag id={id} className={cn("group/heading scroll-mt-4", className)}>
			{children}
			{id === undefined || site !== undefined ? null : (
				<HeadingAnchor id={id} docLinks={docLinks} />
			)}
			{appending === undefined || typeof line !== "number"
				? null
				: appending.control({ line, level: Number(Tag.slice(1)), text: hastText(node).trim() })}
			{extra}
		</Tag>
	);
}

/** A top-level heading of a body, as the append control is told it: its line in the body, level and text. */
export interface BodyHeadingAt {
	readonly line: number;
	readonly level: number;
	readonly text: string;
}

/** Appending under a document's headings (ADR 0027): the control each top-level heading shows after its anchor. */
export interface HeadingAppending {
	control(heading: BodyHeadingAt): ReactNode;
}

/** Read by the headings through context, so they keep their identity as the page's revision changes. */
const AppendContext = createContext<HeadingAppending | undefined>(undefined);

/**
 * Ticking a task-list box in an issue's body (SHIP-271.8): `bodyLine` is the file line the body starts on, and `tick`
 * is told the box's file line, what it should say, and the criterion's ID (null for any other item).
 */
export interface BoxTicking {
	readonly bodyLine: number;
	tick(line: number, checked: boolean, id: string | null): void;
}

/** A part of an issue's body to draw: which lines, of which body, and what it is called. */
export interface BodyPartOf {
	readonly of: IssueParts;
	readonly lines: PartLines;
	readonly name: string;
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
/**
 * The body's criteria and ticking, read by the components through context so they keep their identity as these change:
 * new components would remount the body, and a box ticked from the keyboard would lose its focus.
 */
const BodyContext = createContext<{
	readonly criteria: BodyCriteria | undefined;
	readonly ticking: BoxTicking | undefined;
	readonly mark: CriterionMark | undefined;
}>({ criteria: undefined, ticking: undefined, mark: undefined });

/** What a criterion's row says at its end: the mark of its evidence (SHIP-433.2). Set, the criteria draw as rows. */
export type CriterionMark = (item: BodyCriterion) => ReactNode;

function markdownComponents(variant: MarkdownVariant, docLinks: DocLinks | undefined): Components {
	const h = HEADINGS[variant];
	return {
		...SHARED,
		a: ({ node, ...props }) => {
			const wiki = node?.properties?.[WIKI_TARGET_PROPERTY];
			if (typeof wiki === "string") {
				const section = node?.properties?.[WIKI_SECTION_PROPERTY];
				return (
					<WikiLink
						target={wiki}
						section={typeof section === "string" ? section : ""}
						docLinks={docLinks}
					>
						{props.children}
					</WikiLink>
				);
			}
			const ref = node?.properties?.[ISSUE_REF_PROPERTY];
			if (typeof ref === "string") return <IssueRefLink id={ref} />;
			const record = node?.properties?.[RECORD_REF_PROPERTY];
			if (typeof record === "string") return <RecordRefLink id={record} />;
			return <SafeLink {...props} docLinks={docLinks} />;
		},
		h1: ({ node, id, children }) => (
			<Heading as="h1" className={h[0]} id={id} docLinks={docLinks} node={node}>
				{children}
			</Heading>
		),
		h2: ({ node, id, children }) => {
			const { criteria } = useContext(BodyContext);
			const section = sectionOf(node?.properties?.[SECTION_PROPERTY]);
			const progress = section === null ? undefined : criteria?.progress[section];
			return (
				<Heading
					as="h2"
					className={cn(h[1], progress !== undefined && "flex items-center gap-2")}
					id={id}
					docLinks={docLinks}
					node={node}
					extra={
						section === null || progress === undefined ? null : (
							<Progress
								checked={progress.checked}
								total={progress.total}
								label={`${CRITERIA_SECTION_LABEL[section]}: ${progress.checked} of ${progress.total} checked`}
								className="font-normal"
							/>
						)
					}
				>
					{children}
				</Heading>
			);
		},
		li: ({ node, className, children, ...props }) => {
			const { criteria, ticking, mark } = useContext(BodyContext);
			const line = node?.position?.start.line;
			const item = line === undefined ? undefined : criteria?.items.get(line);
			if (item !== undefined) {
				return (
					<CriterionItem item={item} ticking={ticking} mark={mark}>
						{children}
					</CriterionItem>
				);
			}
			const checked = className === "task-list-item" ? boxOf(children) : null;
			if (ticking !== undefined && line !== undefined && checked !== null) {
				return (
					<TaskItem line={ticking.bodyLine + line - 1} checked={checked} ticking={ticking}>
						{children}
					</TaskItem>
				);
			}
			// A read-only box, as in a document: still named by its text (SHIP-149).
			if (checked !== null) return <TaskItem checked={checked}>{children}</TaskItem>;
			return (
				<li className={className === "task-list-item" ? BOX_ITEM : "pl-0.5"} {...props}>
					{children}
				</li>
			);
		},
		h3: ({ node, id, children }) => (
			<Heading as="h3" className={h[2]} id={id} docLinks={docLinks} node={node}>
				{children}
			</Heading>
		),
		h4: ({ node, id, children }) => (
			<Heading as="h4" className={h[3]} id={id} docLinks={docLinks} node={node}>
				{children}
			</Heading>
		),
		h5: ({ node, id, children }) => (
			<Heading as="h5" className={h[4]} id={id} docLinks={docLinks} node={node}>
				{children}
			</Heading>
		),
		h6: ({ node, id, children }) => (
			<Heading as="h6" className={h[5]} id={id} docLinks={docLinks} node={node}>
				{children}
			</Heading>
		),
		p: ({ node: _node, ...props }) => (
			<p className={variant === "document" ? "my-3" : "my-2 leading-6"} {...props} />
		),
	};
}

/** An item with a checkbox: the box stands in the 24 px before its text, in the place of the list's marker. */
const BOX_ITEM = "relative list-none pl-6 [&>p]:my-0";

/**
 * How a list is set, given GFM's class for it. In one with checkboxes the plain items keep their marker (SHIP-581), and
 * are indented on their own, so their text lines up with the text beside a box.
 */
function useListClass(className: string | undefined): string {
	const rows = useContext(BodyContext).mark !== undefined;
	return cn(
		"my-2 flex flex-col marker:text-muted-foreground",
		className === "contains-task-list"
			? cn("[&>li:not(.list-none)]:ml-5.5", rows ? "[&>li:not([data-criterion])]:my-1" : "gap-1.5")
			: "gap-1 pl-5",
	);
}

const SHARED: Components = {
	img: ({ node: _node, src, alt }) => <MarkdownImage src={src} alt={alt} />,
	ul: ({ node: _node, className, ...props }) => (
		<ul className={cn("list-disc", useListClass(className))} {...props} />
	),
	ol: ({ node: _node, className, ...props }) => (
		<ol className={cn("list-decimal", useListClass(className))} {...props} />
	),
	input: ({ node: _node, ...props }) => (
		<input
			{...props}
			disabled
			className="absolute top-[5px] left-0 size-3.5 accent-primary disabled:opacity-100"
		/>
	),
	blockquote: ({ node, ...props }) => {
		const kind = calloutOf(node?.properties?.[CALLOUT_PROPERTY]);
		return kind === null ? (
			<blockquote className="my-3 border-l-2 pl-3 text-muted-foreground" {...props} />
		) : (
			<Callout kind={kind}>{props.children}</Callout>
		);
	},
	details: ({ node: _node, open, children }) => (
		<details
			open={open}
			className="group/details my-3 rounded-sm border px-3 py-2 [&>*:last-child]:mb-0 open:[&>summary]:mb-2"
		>
			{children}
		</details>
	),
	summary: ({ node: _node, children }) => (
		<summary className="-mx-1 flex cursor-pointer list-none items-center gap-1.5 rounded-[4px] px-1 font-medium [&::-webkit-details-marker]:hidden">
			<ChevronRight
				className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-100 group-open/details:rotate-90"
				strokeWidth={1.75}
				aria-hidden="true"
			/>
			{children}
		</summary>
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
	pre: ({ node, children }) => {
		const site = useContext(StaticContext);
		// On a static page: the code as it is, a diagram's source included, with no button and no script.
		if (site !== undefined) return <pre>{children}</pre>;
		const code = <CodeBlock text={hastText(node)}>{children}</CodeBlock>;
		return holdsDiagram(node) ? <DiagramBlock text={hastText(node)} source={code} /> : code;
	},
	table: ({ node: _node, ...props }) => (
		<div className="my-3 overflow-x-auto overscroll-x-none">
			<table className="w-full border-collapse text-left text-sm" {...props} />
		</div>
	),
	th: ({ node: _node, style, ...props }) => {
		const site = useContext(StaticContext);
		return (
			<th
				className={cn("border-b px-2 py-1.5 font-medium text-muted-foreground", alignClass(style))}
				style={site === undefined ? style : undefined}
				{...props}
			/>
		);
	},
	td: ({ node: _node, style, ...props }) => {
		const site = useContext(StaticContext);
		return (
			<td
				className={cn("border-b px-2 py-1.5", alignClass(style))}
				style={site === undefined ? style : undefined}
				{...props}
			/>
		);
	},
	del: ({ node: _node, ...props }) => <del className="text-muted-foreground" {...props} />,
};

/**
 * A table column's alignment as a class (`align-left`, `align-center`, `align-right`): a static page's policy blocks
 * every `style` attribute, so its stylesheet aligns by the class; the board keeps the style too.
 */
function alignClass(style: CSSProperties | undefined): string | undefined {
	const align = style?.textAlign;
	return align === "left" || align === "center" || align === "right" ? `align-${align}` : undefined;
}

/** Rendering may not change what an address says: links and images are judged by the components above. */
const keepUrl = (url: string): string => url;

/** One remark plugin, or a plugin and its options, as react-markdown takes them. */
type Pluggable = NonNullable<Options["remarkPlugins"]>[number];

/** GFM, then the extras (./markdown-extras.ts); the issue IDs and criteria headings join per page (`Markdown`). */
const REMARK: Pluggable[] = [remarkGfm, wikiLinks, groupDetails, markCallouts, anchorHeadings];

/** The hast property a top-level heading carries (`markBodyHeadings`): its line in the body, for appending under it. */
const BODY_LINE_PROPERTY = "dataBodyLine";

/**
 * Marks each heading of the body's top level with its line, as core counts the document's sections (ADR 0027): a
 * heading in a quote or a list is not one. Runs first, before any plugin regroups the tree.
 */
function markBodyHeadings() {
	return (tree: MdNode): void => {
		for (const node of tree.children ?? []) {
			const line = node.position?.start.line;
			if (node.type !== "heading" || line === undefined) continue;
			node.data = {
				...node.data,
				hProperties: { ...node.data?.hProperties, [BODY_LINE_PROPERTY]: line },
			};
		}
	};
}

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
	item: { readonly id: string | null },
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

/** Whether GFM's own box among an item's leading children is checked; null when it has none. */
function boxOf(children: ReactNode): boolean | null {
	for (const child of Children.toArray(children)) {
		if (typeof child === "string") {
			if (child.trim() === "") continue;
			return null;
		}
		if (!isValidElement<{ type?: unknown; checked?: unknown; children?: ReactNode }>(child)) {
			return null;
		}
		if (child.props.type === "checkbox") return child.props.checked === true;
		return child.type === "p" ? boxOf(child.props.children) : null;
	}
	return null;
}

/**
 * A task-list box drawn by hand (a disabled native box greys out its check). With `onTick` it is a real control:
 * focusable, Space or a click sets it (SHIP-271.8); without, it is read-only.
 */
function TaskBox({
	checked,
	onTick,
	dim,
	...label
}: {
	checked: boolean;
	onTick: ((checked: boolean) => void) | undefined;
	dim?: boolean;
	"aria-label"?: string;
	"aria-labelledby"?: string;
}): ReactElement {
	return (
		<span className={cn("absolute top-[4px] left-0 flex size-3.5", dim && "opacity-50")}>
			<input
				type="checkbox"
				checked={checked}
				disabled={onTick === undefined}
				readOnly={onTick === undefined}
				onChange={onTick === undefined ? undefined : (event) => onTick(event.currentTarget.checked)}
				{...label}
				className="peer size-3.5 appearance-none rounded-[3px] border border-muted-foreground/60 bg-background transition-colors duration-100 checked:border-status-done checked:bg-status-done focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid enabled:cursor-pointer enabled:hover:border-foreground"
			/>
			<Check
				className="pointer-events-none absolute inset-0 hidden size-3.5 p-0.5 text-background peer-checked:block"
				strokeWidth={3}
				aria-hidden="true"
			/>
		</span>
	);
}

/**
 * A task-list item that is no criterion: its box ticks when the page allows it (SHIP-271.8), and is read-only without
 * `ticking`. Either way its text names the box.
 */
function TaskItem({
	line,
	checked,
	ticking,
	children,
}: {
	checked: boolean;
	children: ReactNode;
} & (
	| { line: number; ticking: BoxTicking }
	| { line?: undefined; ticking?: undefined }
)): ReactElement {
	const id = useId();
	const rest = withoutBoxAndId(children, { id: null }, { leading: true });
	return (
		<li data-task-line={line} data-checked={checked ? "true" : "false"} className={BOX_ITEM}>
			<TaskBox
				checked={checked}
				aria-labelledby={id}
				onTick={
					ticking === undefined || line === undefined
						? undefined
						: (next) => ticking.tick(line, next, null)
				}
			/>
			<span id={id}>{rest}</span>
		</li>
	);
}

/**
 * One acceptance criterion or Definition of Done item, from core's reading of the body (ADR 0012): its box, its ID
 * apart, then its text as rendered. A removed item is struck through, says so, and its box can't be ticked. The
 * `data-*` attributes name the item for tests.
 */
function CriterionItem({
	item,
	ticking,
	mark,
	children,
}: {
	item: BodyCriterion;
	ticking: BoxTicking | undefined;
	mark: CriterionMark | undefined;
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
			className={cn(
				BOX_ITEM,
				"group/criterion flex items-baseline gap-2",
				// A row of its own, its mark at the end; under 560 px the mark goes under the text.
				mark !== undefined &&
					"border-b border-border/60 py-1.5 leading-6 [&>span:first-child]:top-[11px]",
			)}
		>
			<TaskBox
				checked={item.checked}
				dim={item.removed}
				aria-label={criterionLabel(item)}
				onTick={
					ticking === undefined || item.removed
						? undefined
						: (next) => ticking.tick(item.line, next, item.id)
				}
			/>
			{item.id === null ? null : (
				<span className="shrink-0 font-mono text-[12px] text-muted-foreground">{item.id}</span>
			)}
			{mark === undefined ? (
				<span className={cn("min-w-0", item.removed && "text-muted-foreground")}>{rest}</span>
			) : (
				<span className="flex min-w-0 flex-1 flex-col items-start @min-[560px]:flex-row @min-[560px]:items-baseline @min-[560px]:gap-2">
					<span
						className={cn("min-w-0 @min-[560px]:flex-1", item.removed && "text-muted-foreground")}
					>
						{rest}
					</span>
					{mark(item)}
				</span>
			)}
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
 * elements, never `innerHTML`. Raw HTML in the text is shown as text (only an exact `<details>` section is read),
 * images load only from the project through the service, and only where the page names their source (`images`), fenced code is highlighted from a pinned set of languages and can be copied, a ```mermaid fence is drawn as a diagram (./diagram.tsx), and only `http`,
 * `https` and `mailto` links leave the app; a document's relative link to another of the project's documents opens it
 * in the app (`docLinks`), and an issue ID opens that issue (`issueRefs`). Callouts and heading anchors as on GitHub.
 * See apps/web/docs/markdown.md.
 */
export function Markdown({
	text,
	variant = "issue",
	docLinks,
	criteria,
	ticking,
	mark,
	part,
	issueRefs,
	images,
	appending,
	site,
}: {
	text: string;
	variant?: MarkdownVariant;
	docLinks?: DocLinks;
	/** An issue's criteria, placed on their body lines: each item shows as a criterion (ADR 0012). */
	criteria?: BodyCriteria | null;
	/** Lets the reader tick the body's task-list boxes (SHIP-271.8); without it they are read-only. */
	ticking?: BoxTicking;
	/** What each criterion's row ends with; without it the criteria are a plain list. */
	mark?: CriterionMark | undefined;
	/** Draws only this part of an issue's body (`issue-sections.ts`); `text` stays the whole body. */
	part?: BodyPartOf | undefined;
	/** The registered projects' issue IDs, shown as links with their status (SHIP-273.5); without it, plain text. */
	issueRefs?: IssueRefs | undefined;
	/** Where the body's local images resolve (SHIP-305.3); without it, every image is a chip. */
	images?: ImageSource | undefined;
	/** Lets the reader append under the body's top-level headings (ADR 0027); without it they have no control. */
	appending?: HeadingAppending | undefined;
	/**
	 * Renders for the static site (ADR 0034): links only from its map, images from its assets or as alt text, Mermaid as
	 * its source, no buttons and no `style` attribute. Nothing then needs a provider or the service.
	 */
	site?: StaticRendering | undefined;
}): ReactElement {
	const placed = criteria ?? undefined;
	const siteKey = site?.links.key ?? null;
	const siteRecords = site === undefined ? undefined : Object.keys(site.links.records).join("\n");
	const staticKeys = useMemo(() => (siteKey === null ? undefined : new Set([siteKey])), [siteKey]);
	const staticRecords = useMemo(
		() =>
			siteRecords === undefined ? undefined : new Set(siteRecords.split("\n").filter(Boolean)),
		[siteRecords],
	);
	const keys = site === undefined ? issueRefs?.keys : staticKeys;
	const records = site === undefined ? issueRefs?.records : staticRecords;
	const components = useMemo(() => markdownComponents(variant, docLinks), [variant, docLinks]);
	const body = useMemo(() => ({ criteria: placed, ticking, mark }), [placed, ticking, mark]);
	const whole = part?.of;
	const lines = part?.lines;
	const appendable = appending !== undefined;
	const remark = useMemo((): Pluggable[] => {
		const plugins = [...(appendable ? [markBodyHeadings] : []), ...REMARK];
		if (keys !== undefined) plugins.push([linkIssueRefs, keys, records]);
		if (placed !== undefined) plugins.push([markCriteriaHeadings, placed]);
		if (whole !== undefined && lines !== undefined) plugins.push([drawPart, whole, lines]);
		return plugins;
	}, [keys, records, placed, appendable, whole, lines]);
	// The same footnote may be in two parts of a page: each part's own IDs.
	const footnotes = useMemo(
		() => (part === undefined ? undefined : { clobberPrefix: `${part.name}-` }),
		[part],
	);
	return (
		<div
			className={cn(
				"[&>*:first-child]:mt-0",
				variant === "document" ? "max-w-[72ch] text-[15px] leading-[26px]" : "text-sm",
			)}
		>
			<BodyContext.Provider value={body}>
				<StaticContext.Provider value={site}>
					<IssueRefsContext.Provider value={issueRefs}>
						<ImagesContext.Provider value={images}>
							<AppendContext.Provider value={appending}>
								<ReactMarkdown
									remarkPlugins={remark}
									rehypePlugins={REHYPE}
									remarkRehypeOptions={footnotes}
									components={components}
									urlTransform={keepUrl}
								>
									{text}
								</ReactMarkdown>
							</AppendContext.Provider>
						</ImagesContext.Provider>
					</IssueRefsContext.Provider>
				</StaticContext.Provider>
			</BodyContext.Provider>
		</div>
	);
}
