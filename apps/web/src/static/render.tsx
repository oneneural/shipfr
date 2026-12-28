import type {
	SiteLeftOutKind,
	SitePage,
	SiteRendered,
	SiteRenderer,
	SiteSearchEntry,
} from "@shipfr/contracts";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DocumentPage, IndexPage, IssuePage } from "./pages.tsx";
import { searchScript } from "./search.ts";
import { SITE_CSS } from "./site-css.ts";

// The static site's renderer (ADR 0034, call 10): a build entry of the web app that `apps/shipfr` loads only to export
// a site. It takes the pages core decided, with every link already chosen, and renders them with the board's own
// Markdown component through `renderToStaticMarkup`: no providers, no query cache, nothing that needs the service.
// It imports nothing the web app may not.

/**
 * The search index as JSON a `<script type="application/json">` holds: `<`, `>` and `&` escaped, and U+2028 and
 * U+2029 too, so no record text can close the element or be read as markup. `JSON.parse` gives the same text back.
 */
export function scriptJson(value: unknown): string {
	return JSON.stringify(value)
		.replace(/</g, "\\u003c")
		.replace(/>/g, "\\u003e")
		.replace(/&/g, "\\u0026")
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
}

/** Text as HTML text or an attribute's value. */
function escapeHtml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

/** A CSP source for an inline element's text: `'sha256-<base64>'` of its UTF-8 bytes. */
async function hashSource(text: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	let binary = "";
	for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
	return `'sha256-${btoa(binary)}'`;
}

/**
 * One page as a whole document: its policy allows only its own inline style and script (by hash), images from its
 * own folder, and nothing else, so no request leaves it.
 */
async function documentOf(
	title: string,
	body: string,
	script: string | null,
	data: readonly SiteSearchEntry[] | null,
): Promise<string> {
	const style = await hashSource(SITE_CSS);
	const scriptSource = script === null ? "'none'" : await hashSource(script);
	const policy = [
		"default-src 'none'",
		`style-src ${style}`,
		`script-src ${scriptSource}`,
		"img-src 'self' file:",
		"form-action 'none'",
		"base-uri 'none'",
	].join("; ");
	return [
		"<!DOCTYPE html>",
		'<html lang="en">',
		"<head>",
		'<meta charset="utf-8">',
		`<meta http-equiv="Content-Security-Policy" content="${policy}">`,
		'<meta name="viewport" content="width=device-width, initial-scale=1">',
		'<meta name="color-scheme" content="light dark">',
		'<meta name="referrer" content="no-referrer">',
		`<title>${escapeHtml(title)}</title>`,
		`<style>${SITE_CSS}</style>`,
		"</head>",
		"<body>",
		body,
		data === null
			? ""
			: `<script type="application/json" id="search-index">${scriptJson(data)}</script>`,
		script === null ? "" : `<script>${script}</script>`,
		"</body>",
		"</html>",
		"",
	].join("\n");
}

/** Renders every page (ADR 0034). The site's title is the index page's. */
async function render(pages: readonly SitePage[]): Promise<SiteRendered[]> {
	const index = pages.find((page) => page.kind === "index");
	const site = index?.title ?? "ShipFR";
	const script = searchScript();
	const rendered: SiteRendered[] = [];
	for (const page of pages) {
		const leftOut: { kind: SiteLeftOutKind; target: string }[] = [];
		const seen = new Set<string>();
		const sink = (kind: SiteLeftOutKind, target: string): void => {
			const key = `${kind}\n${target}`;
			if (seen.has(key)) return;
			seen.add(key);
			leftOut.push({ kind, target });
		};
		let element: ReactElement;
		let title: string;
		if (page.kind === "index") {
			element = <IndexPage page={page} />;
			title = page.title;
		} else if (page.kind === "issue") {
			element = <IssuePage page={page} site={site} leftOut={sink} />;
			title = `${page.id} ${page.title} · ${site}`;
		} else {
			element = <DocumentPage page={page} site={site} leftOut={sink} />;
			title = `${page.title} · ${site}`;
		}
		let body: string;
		try {
			body = renderToStaticMarkup(element);
		} catch (error) {
			if (page.kind === "index") throw error;
			// One page's text the Markdown library can't draw: the others are drawn, and core gives this one as text.
			rendered.push({ path: page.path, html: "", left_out: [], undrawn: true });
			continue;
		}
		const html =
			page.kind === "index"
				? await documentOf(title, body, script, page.search)
				: await documentOf(title, body, null, null);
		rendered.push({ path: page.path, html, left_out: leftOut });
	}
	return rendered;
}

/** The renderer `apps/shipfr` gives core's `export site`. */
export const siteRenderer: SiteRenderer = { render };
