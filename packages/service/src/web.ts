import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * The headers on every page, asset and sign-in answer: nothing from elsewhere, no framing, no referrer. Script runs
 * only from the app's own files. Inline style is allowed for Mermaid diagrams, which style their own SVG as they are
 * drawn (SHIP-305.4); a style can't run code, and every load stays on this origin (ADR 0007).
 */
export const PAGE_HEADERS: Readonly<Record<string, string>> = {
	"content-security-policy": [
		"default-src 'self'",
		"script-src 'self'",
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data:",
		"font-src 'self'",
		"connect-src 'self'",
		"frame-ancestors 'none'",
		"base-uri 'none'",
		"form-action 'none'",
	].join("; "),
	"x-content-type-options": "nosniff",
	"referrer-policy": "no-referrer",
};

const TYPES: Readonly<Record<string, string>> = {
	html: "text/html; charset=utf-8",
	js: "text/javascript; charset=utf-8",
	css: "text/css; charset=utf-8",
	svg: "image/svg+xml",
	png: "image/png",
	ico: "image/x-icon",
	woff2: "font/woff2",
	txt: "text/plain; charset=utf-8",
};

/** A file of the built web app: its bytes and how to send them. */
export interface WebFile {
	readonly body: Uint8Array;
	readonly type: string;
	/** Hashed assets never change under their name; everything else is read again each time. */
	readonly immutable: boolean;
}

/**
 * The built web app in `root`: `index.html`, files beside it, and the hashed files in `assets/`. Only plain names
 * are served (letters, digits, `.`, `_`, `-`, never starting with a dot), so no request reaches outside `root`.
 */
export interface WebApp {
	/** The file at a request path such as `/assets/index-1a2b.js`, or undefined when there is none. */
	file(path: string): Promise<WebFile | undefined>;
	/** `index.html`, the page for every app route; undefined when the app isn't built. */
	page(): Promise<WebFile | undefined>;
}

const SERVED = /^\/(?:assets\/)?([A-Za-z0-9_-][A-Za-z0-9._-]*)$/;

/** The app read from its files on each request, for a checkout, where a rebuild shows on the next reload. */
export function createWebApp(root: string): WebApp {
	const read = async (relative: string): Promise<WebFile | undefined> => {
		const extension = relative.slice(relative.lastIndexOf(".") + 1);
		// Only the table's own extensions: `/x.constructor` is no file.
		const type = Object.hasOwn(TYPES, extension) ? TYPES[extension] : undefined;
		if (type === undefined) return undefined;
		try {
			return {
				body: await readFile(join(root, relative)),
				type,
				immutable: relative.startsWith("assets/"),
			};
		} catch {
			return undefined;
		}
	};
	return {
		file: (path) => (SERVED.test(path) ? read(path.slice(1)) : Promise.resolve(undefined)),
		page: () => read("index.html"),
	};
}

/**
 * The app read whole as the service starts, for the installed package (SHIP-421): an upgrade replaces the package's
 * files while the older service may go on, and that one must keep serving the pages made for its own API.
 */
export async function loadWebApp(root: string): Promise<WebApp> {
	const files = createWebApp(root);
	const held = new Map<string, WebFile>();
	const list = async (folder: string): Promise<string[]> => readdir(folder).catch(() => []);
	const paths = [
		...(await list(root)).map((name) => `/${name}`),
		...(await list(join(root, "assets"))).map((name) => `/assets/${name}`),
	];
	for (const path of paths) {
		const file = await files.file(path);
		if (file !== undefined) held.set(path, file);
	}
	return {
		file: async (path) => held.get(path),
		page: async () => held.get("/index.html"),
	};
}

/** What the service answers for the app when this shipfr has no web app built. */
export const NO_WEB_APP = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>ShipFR</title></head>
<body><p>This shipfr has no web app built. In the repository, run <code>pnpm build:web</code>.</p></body></html>
`;
