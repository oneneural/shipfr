import type { Outcome, Scope } from "./api.ts";
import type { ImportProject } from "./import.ts";
import type { IssueCriteria } from "./issue.ts";
import type { SecretPattern } from "./secrets.ts";

// `shipfr export site` (SHIP-357.8, ADR 0034's static site): selected issues, documents and decisions as a folder of
// HTML pages that open from `file://`, with local search, links that stay inside the folder and no network request,
// and a manifest, `shipfr-site.json`.

/** The manifest's format version: it stays 1 while keys are only added (ADR 0034). */
export const SITE_MANIFEST_VERSION = 1;

/** The manifest's name, at the top of the site's folder. */
export const SITE_MANIFEST_NAME = "shipfr-site.json";

/** The most plain text the search index keeps of one page, in UTF-8 bytes (ADR 0034). */
export const SITE_SEARCH_TEXT_MAX = 32 * 1024;

/** The title a link to a record or document the site doesn't hold carries (ADR 0034). */
export const SITE_LEFT_OUT_TITLE = "Not in this snapshot";

export type SitePageKind = "index" | "issue" | "document";

/** One page, as the manifest lists it. */
export interface SiteManifestPage {
	/** Relative to the site's folder, `/`-separated. */
	readonly path: string;
	readonly kind: SitePageKind;
	/** The issue's ID or the document's record ID; null for the index and documents without one. */
	readonly id: string | null;
	readonly title: string;
	/** The record file's revision (`sha256:` and the hex digest); null for the index. */
	readonly revision: string | null;
}

/** One file of the site, as the manifest lists it. */
export interface SiteManifestFile {
	readonly path: string;
	readonly size: number;
	/** The hexadecimal SHA-256 of the bytes. */
	readonly sha256: string;
}

/** What a page links to that the site doesn't hold. */
export type SiteLeftOutKind = "issue" | "document" | "image";

export interface SiteLeftOut {
	/** The issue ID, the document's path from the project root or record ID, or the image's address as written. */
	readonly target: string;
	readonly kind: SiteLeftOutKind;
	/** The pages linking to it, sorted. */
	readonly from: readonly string[];
}

/** `SiteLeftOut` as the command answers it, with why: never in the manifest, which is published with the site. */
export interface SiteLeftOutWhy extends SiteLeftOut {
	/** For an image the exclusions leave out: its mount's, or `.shipfr`, a hidden folder and `node_modules`. */
	readonly reason?: "excluded";
}

/** A kind of secret a page was written with, because the export said `--allow-secret`. */
export interface SiteAllowedSecret {
	/** The page, relative to the site's folder. */
	readonly path: string;
	readonly pattern: SecretPattern;
}

/**
 * A secret a page was written with, as the command answers it: where it is, never its value. The manifest has only its
 * page and kind (`SiteAllowedSecret`), since it is published with the site.
 */
export interface SiteAllowedSecretAt extends SiteAllowedSecret {
	/** The part of `source` that holds it (`body`, or a frontmatter key); the page's own field when `source` is null. */
	readonly field: string;
	/** Its 1-based line in `source`; in the page's field when `source` is null. */
	readonly line: number;
	/** The project file it is from, relative to the project root; null when no selected file writes it. */
	readonly source: string | null;
	/** How many of this kind the line holds, when more than one. */
	readonly count?: number;
}

/** The issue filters of a selection, as given; each key only when given. */
export interface SiteIssueQuery {
	readonly status?: readonly string[];
	readonly label?: readonly string[];
	readonly milestone?: readonly string[];
	readonly epic?: readonly string[];
	readonly cycle?: readonly string[];
	readonly release?: readonly string[];
}

/** The selection, as the flags gave it. */
export interface SiteSelection {
	readonly issues: {
		readonly refs: readonly string[];
		/** Null when no filter was given. */
		readonly query: SiteIssueQuery | null;
		readonly view: string | null;
		readonly all: boolean;
	};
	readonly docs: readonly string[];
	readonly decisions: boolean;
	readonly comments: boolean;
}

/** `shipfr-site.json` (ADR 0034). Keys are written in this order. */
export interface SiteManifest {
	readonly shipfr_site: typeof SITE_MANIFEST_VERSION;
	/** The ShipFR that wrote the site. */
	readonly shipfr_version: string;
	readonly project: {
		readonly uid: string;
		readonly key: string | null;
		readonly name: string | null;
	};
	readonly title: string;
	readonly selection: SiteSelection;
	/** Sorted by path. */
	readonly pages: readonly SiteManifestPage[];
	/** Every file but the manifest, sorted by path. */
	readonly files: readonly SiteManifestFile[];
	/** Sorted by kind, then target. */
	readonly left_out: readonly SiteLeftOut[];
	/** Every kind of secret of every page, each once, sorted by path, then pattern. */
	readonly allowed_secrets: readonly SiteAllowedSecret[];
}

export interface ExportSiteInput {
	readonly scope: Scope;
	/** The folder to write, absolute; `<scope.cwd>/<project folder name>-site` when omitted. Never replaced. */
	readonly output?: string;
	/** The site's title; the project's name when omitted. */
	readonly title?: string;
	/** Issues by readable ID (any case) or UID. */
	readonly issues?: readonly string[];
	/** `issue list`'s filters (ADR 0031's query): every issue that matches is selected. */
	readonly status?: readonly string[];
	readonly label?: readonly string[];
	readonly milestone?: readonly string[];
	readonly epic?: readonly string[];
	readonly cycle?: readonly string[];
	readonly release?: readonly string[];
	/** A saved view (`view-2` or its UID): its issues, narrowed by any filter given. */
	readonly view?: string;
	/** Every issue of the project. */
	readonly all_issues?: boolean;
	/** Mount keys, or paths from the project root (a document or a folder of documents). */
	readonly docs?: readonly string[];
	/** Adds the documents of the `decision` series. */
	readonly decisions?: boolean;
	/** Shows each issue's comments on its page. */
	readonly comments?: boolean;
	/** Writes the pages that hold a secret, each secret named in the answer's `allowed_secrets`, with a warning. */
	readonly allow_secret?: boolean;
}

/** What `export site` wrote. */
export interface SiteExport {
	readonly project: ImportProject;
	/** The folder's absolute path. */
	readonly output: string;
	readonly title: string;
	readonly issues: number;
	readonly documents: number;
	readonly images: number;
	/** Every file the folder holds, the manifest included. */
	readonly files: number;
	/** Their bytes added up. */
	readonly bytes: number;
	readonly left_out: readonly SiteLeftOutWhy[];
	/** Every secret of every page, sorted by path, pattern, source and line. */
	readonly allowed_secrets: readonly SiteAllowedSecretAt[];
}

/**
 * Writes a static site. Beside `ShipfrApi`, like `ArchiveExporter`: only the process that asked writes the folder, never
 * the service, so no HTTP route or MCP tool writes a path its caller names (ADR 0034's amendment to ADR 0025).
 */
export interface SiteExporter {
	exportSite(input: ExportSiteInput): Promise<Outcome<SiteExport>>;
}

// The renderer: the web app's static entry (`apps/web/src/static/render.tsx`), which renders the pages with the board's
// own Markdown component. Core gives it the records and every link already decided; it gives back HTML.

/** Where a link leads: a page of the site (relative to the linking page), or a record the site doesn't hold. */
export type SiteTarget =
	| {
			readonly kind: "page";
			readonly href: string;
			readonly title: string;
			/** The issue's status label or the document's status, shown beside a reference; null when none. */
			readonly status: string | null;
	  }
	| {
			readonly kind: "left_out";
			/** What the manifest's `left_out` lists it as. */
			readonly what: "issue" | "document";
			/** The issue ID, or the document's record ID or path from the project root. */
			readonly target: string;
	  };

/** An image a page shows: its file in the site, relative to the page. */
export interface SiteImage {
	readonly src: string;
	readonly width: number;
	readonly height: number;
}

/**
 * Every link one page's Markdown may hold, decided by core. A link, reference or image not listed here is plain text,
 * or its alt text; `http`, `https` and `mailto` links stay as they are.
 */
export interface SitePageLinks {
	/** The project's key, whose `KEY-n` in the text are issue references; null when it has none. */
	readonly key: string | null;
	/** By issue ID, uppercase. */
	readonly issues: Readonly<Record<string, SiteTarget>>;
	/** By record ID (`decision-1`). */
	readonly records: Readonly<Record<string, SiteTarget>>;
	/** Relative link addresses, as written without their `#` part. */
	readonly addresses: Readonly<Record<string, SiteTarget>>;
	/** Wiki link targets, as written. */
	readonly wiki: Readonly<Record<string, SiteTarget>>;
	/** Image addresses, as written. */
	readonly images: Readonly<Record<string, SiteImage>>;
	/**
	 * Set when the body can't be drawn: it is then plain text, to show as it is with no link, and these are the records and
	 * images it leaves out.
	 */
	readonly undrawn?: readonly { readonly kind: SiteLeftOutKind; readonly target: string }[];
}

/** An issue another issue names (parent, child, prerequisite): a link when the site holds it. */
export interface SiteIssueLink {
	readonly id: string;
	readonly title: string | null;
	/** Relative to the page; null when the site doesn't hold it. */
	readonly href: string | null;
}

export interface SiteComment {
	readonly author: string | null;
	readonly created_at: string | null;
	readonly body: string;
	readonly links: SitePageLinks;
}

export interface SiteIssuePage {
	readonly kind: "issue";
	readonly path: string;
	readonly id: string;
	readonly title: string;
	/** The status's label in the project's workflow. */
	readonly status: string | null;
	readonly type: string | null;
	readonly priority: string | null;
	readonly labels: readonly string[];
	readonly assignee: string | null;
	/** `m-1 Beta`, as text. */
	readonly milestone: string | null;
	readonly epic: string | null;
	readonly parent: SiteIssueLink | null;
	readonly children: readonly SiteIssueLink[];
	readonly blocked_by: readonly SiteIssueLink[];
	readonly criteria: IssueCriteria | null;
	readonly body: string | null;
	/** The file line the body starts on, to place the criteria. */
	readonly body_line: number | null;
	/** Null without `--comments`. */
	readonly comments: readonly SiteComment[] | null;
	readonly links: SitePageLinks;
}

export interface SiteDocumentPage {
	readonly kind: "document";
	readonly path: string;
	readonly id: string | null;
	readonly title: string;
	readonly status: string | null;
	/** The frontmatter's `date`, as written; null when none. */
	readonly date: string | null;
	/** The document's path from the project root. */
	readonly source: string;
	readonly body: string;
	readonly links: SitePageLinks;
}

/** One page in the search index. */
export interface SiteSearchEntry {
	readonly id: string | null;
	readonly kind: "issue" | "document";
	readonly title: string;
	/** Relative to the site's folder. */
	readonly page: string;
	/** Plain text, at most `SITE_SEARCH_TEXT_MAX` bytes. */
	readonly text: string;
}

export interface SiteIndexPage {
	readonly kind: "index";
	readonly path: "index.html";
	readonly title: string;
	readonly project: { readonly key: string | null; readonly name: string | null };
	/** What was selected, one line each (`Issues: ATL-1, ATL-2`). */
	readonly selection: readonly string[];
	readonly issues: readonly SiteListed[];
	readonly documents: readonly SiteListed[];
	readonly search: readonly SiteSearchEntry[];
}

export interface SiteListed {
	readonly id: string | null;
	readonly title: string;
	readonly status: string | null;
	readonly href: string;
}

export type SitePage = SiteIndexPage | SiteIssuePage | SiteDocumentPage;

/** Renders a site's pages: one HTML document for each page given, by path. */
export interface SiteRenderer {
	render(pages: readonly SitePage[]): Promise<readonly SiteRendered[]>;
}

export interface SiteRendered {
	readonly path: string;
	readonly html: string;
	/** Each record or image the page shows as text because the site doesn't hold it, as rendered. */
	readonly left_out: readonly { readonly kind: SiteLeftOutKind; readonly target: string }[];
	/** The renderer failed on this page, so it has no HTML: core gives it again with its bodies as text. */
	readonly undrawn?: true;
}
