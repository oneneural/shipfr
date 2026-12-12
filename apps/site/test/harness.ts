import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, gzipSync, zstdCompressSync } from "node:zlib";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll } from "vitest";
import { bindTestPort } from "../../../test/ports.ts";

// The site's browser tests (`*.e2e.test.ts`) drive the installed Google Chrome with playwright-core (no browser
// download), as apps/shipfr/test/web-harness.ts does, against the built site in apps/site/dist, served here as
// Cloudflare serves it: a folder's index.html for its path, 404.html with status 404 for a miss, and text compressed as
// the browser asks (SHIP-383: the layout tests must see the page arrive as visitors get it). A Chrome elsewhere
// can be named with SHIPFR_TEST_CHROME. In CI (`CI` set) a missing Chrome fails the run; elsewhere the suites skip.

/** The built site. */
export const DIST = fileURLToPath(new URL("../dist/", import.meta.url));

/**
 * Every file the build wrote under `folder` of the built site (all of it when empty), relative to it and joined with
 * `/` as in a URL. Node lists a folder's files with the system's separator, `\` on Windows (SHIP-364.19).
 */
export function builtFiles(folder = ""): string[] {
	return readdirSync(join(DIST, folder), { recursive: true, encoding: "utf8" }).map((entry) =>
		entry.split(sep).join("/"),
	);
}

const TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".json": "application/json",
	".svg": "image/svg+xml",
	".png": "image/png",
	".mp4": "video/mp4",
	".webp": "image/webp",
	".woff2": "font/woff2",
	".xml": "application/xml",
	".txt": "text/plain; charset=utf-8",
};

/**
 * The types Cloudflare compresses for shipfr.dev: text, SVG and JSON, never a font, an image or a video (woff2 is
 * compressed already). Checked on the live site on 2026-12-12: HTML, CSS and SVG come with `content-encoding`, the
 * font with its plain `content-length`.
 */
const COMPRESSIBLE = /^(text\/|image\/svg\+xml|application\/(json|xml))/;

/**
 * The encoding Cloudflare picks for a request's `Accept-Encoding`, its first choice first: zstd (what Chrome gets,
 * since it asks for `gzip, deflate, br, zstd`), then Brotli, then gzip. Undefined: the body goes as it is.
 */
function encodingFor(accepted: string | undefined): "zstd" | "br" | "gzip" | undefined {
	const names = new Set((accepted ?? "").split(",").map((part) => part.split(";")[0]?.trim()));
	return (["zstd", "br", "gzip"] as const).find((name) => names.has(name));
}

/** A body in an encoding from encodingFor, at each library's default level. */
function compress(body: Buffer, encoding: "zstd" | "br" | "gzip" | undefined): Buffer {
	if (encoding === "zstd") return zstdCompressSync(body);
	if (encoding === "br") return brotliCompressSync(body);
	if (encoding === "gzip") return gzipSync(body);
	return body;
}

/**
 * A request header for a test of a page that arrives in two parts: `<ms> <text>` sends an HTML page uncompressed up to
 * the first `<text>` in it, waits `<ms>`, then sends the rest, as a slow network or a busy server may. Set it with
 * `PageOptions.pauseAt`. The live site has nothing like it.
 */
const PAUSE_HEADER = "x-shipfr-test-pause";

/** The pause a request's PAUSE_HEADER asks for, for an HTML page; undefined for none. */
function pauseFor(
	value: string | string[] | undefined,
	type: string,
): { ms: number; at: string } | undefined {
	const match = typeof value === "string" ? /^(\d+) (.+)$/.exec(value) : null;
	if (match === null || !type.startsWith("text/html")) return undefined;
	return { ms: Number(match[1]), at: match[2] ?? "" };
}

/** The file a path serves: itself, its index.html, or `<path>.html`; undefined for a miss. */
function fileFor(pathname: string): string | undefined {
	const path = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "");
	for (const candidate of [path, join(path, "index.html"), `${path.replace(/\/$/, "")}.html`]) {
		const file = join(DIST, candidate);
		if (file.startsWith(DIST) && existsSync(file) && statSync(file).isFile()) return file;
	}
	return undefined;
}

/** Serves apps/site/dist on a test port (test/ports.ts). Throws when the site isn't built. */
export async function serveDist(): Promise<{ url: string; close(): Promise<void> }> {
	if (!existsSync(join(DIST, "index.html"))) {
		throw new Error(`no built site in ${DIST}: run pnpm build:site first`);
	}
	const server = createServer((request, response) => {
		const { pathname } = new URL(request.url ?? "/", "http://localhost");
		const file = fileFor(pathname);
		const status = file === undefined ? 404 : 200;
		const served = file ?? join(DIST, "404.html");
		const type = TYPES[extname(served)] ?? "application/octet-stream";
		const pause = pauseFor(request.headers[PAUSE_HEADER], type);
		const encoding =
			COMPRESSIBLE.test(type) && pause === undefined
				? encodingFor(request.headers["accept-encoding"])
				: undefined;
		response.writeHead(status, {
			"content-type": type,
			...(encoding === undefined ? {} : { "content-encoding": encoding, vary: "accept-encoding" }),
		});
		const body = readFileSync(served);
		const at = pause === undefined ? -1 : body.indexOf(pause.at);
		if (request.method === "HEAD") response.end();
		else if (pause === undefined || at < 0) response.end(compress(body, encoding));
		else {
			response.write(body.subarray(0, at));
			setTimeout(() => response.end(body.subarray(at)), pause.ms);
		}
	});
	const port = await bindTestPort(
		(candidate) =>
			new Promise<number | undefined>((resolve, reject) => {
				const failed = (error: NodeJS.ErrnoException): void => {
					server.off("listening", listening);
					if (error.code === "EADDRINUSE") resolve(undefined);
					else reject(error);
				};
				const listening = (): void => {
					server.off("error", failed);
					resolve(candidate);
				};
				server.once("error", failed);
				server.once("listening", listening);
				server.listen(candidate, "127.0.0.1");
			}),
	);
	return { url: `http://127.0.0.1:${port}`, close: () => closeServer(server) };
}

function closeServer(server: Server): Promise<void> {
	server.closeAllConnections();
	return new Promise((resolve, reject) =>
		server.close((error) => (error ? reject(error) : resolve())),
	);
}

async function launch(): Promise<Browser | string> {
	const path = process.env.SHIPFR_TEST_CHROME;
	try {
		return await chromium.launch(
			path === undefined
				? { channel: "chrome", headless: true }
				: { executablePath: path, headless: true },
		);
	} catch (error) {
		const reason = `Chrome could not start: ${(error as Error).message.split("\n")[0]}`;
		if (process.env.CI !== undefined) throw new Error(`${reason} (CI needs the browser tests)`);
		return reason;
	}
}

const chrome = await launch();
if (typeof chrome === "string")
	process.stderr.write(`Skipping the site's browser tests. ${chrome}\n`);

/** This test file's Chrome, or null when there is none here (the suite is then skipped). */
export const browser: Browser | null = typeof chrome === "string" ? null : chrome;

let site: Promise<{ url: string; close(): Promise<void> }> | undefined;

/** The origin the test file's pages are served from, started on first use and stopped after the file. */
export function siteUrl(): Promise<string> {
	site ??= serveDist();
	return site.then(({ url }) => url);
}

afterAll(async () => {
	await browser?.close();
	await (await site)?.close();
});

/**
 * How a page opens: the window, the system's settings, JavaScript, a script run before the page's own, what to do with
 * the page before it loads (routing a request, say), and which load event to wait for (`load` by default).
 */
export interface PageOptions {
	readonly width?: number;
	readonly height?: number;
	readonly colorScheme?: "light" | "dark";
	readonly reducedMotion?: boolean;
	readonly javaScript?: boolean;
	readonly init?: string;
	readonly before?: (page: Page) => Promise<void>;
	readonly waitUntil?: "load" | "domcontentloaded";
	/** Send the page's HTML in two parts: up to the first `text` in it, then the rest `ms` later (PAUSE_HEADER). */
	readonly pauseAt?: { readonly text: string; readonly ms: number };
}

/** An open page, every URL it requested (not `data:`), the errors it threw, and how to close it. */
export interface OpenPage {
	readonly page: Page;
	readonly url: string;
	readonly requests: string[];
	readonly pageErrors: string[];
	close(): Promise<void>;
}

/** Opens `path` of the built site in a fresh browser context (its own storage), and waits for it to load. */
export async function openPage(path: string, options: PageOptions = {}): Promise<OpenPage> {
	if (browser === null) throw new Error("no Chrome here");
	const url = await siteUrl();
	const context = await browser.newContext({
		viewport: { width: options.width ?? 1280, height: options.height ?? 800 },
		colorScheme: options.colorScheme ?? "light",
		reducedMotion: options.reducedMotion === true ? "reduce" : "no-preference",
		javaScriptEnabled: options.javaScript ?? true,
	});
	if (options.init !== undefined) await context.addInitScript(options.init);
	if (options.pauseAt !== undefined)
		await context.setExtraHTTPHeaders({
			[PAUSE_HEADER]: `${options.pauseAt.ms} ${options.pauseAt.text}`,
		});
	const page = await context.newPage();
	const requests: string[] = [];
	const pageErrors: string[] = [];
	page.on("request", (request) => {
		if (!request.url().startsWith("data:")) requests.push(request.url());
	});
	page.on("pageerror", (error) => pageErrors.push(error.message));
	await options.before?.(page);
	await page.goto(`${url}${path}`, { waitUntil: options.waitUntil ?? "load" });
	return { page, url, requests, pageErrors, close: () => context.close() };
}

/**
 * An init script that refuses the page's first `play()` as a browser does when it won't play a video unasked (iOS Low
 * Power Mode, Safari's "Never Auto-Play"): it rejects with a `NotAllowedError`, at once (a microtask) when `delay` is 0,
 * else after `delay` ms. `window.__refused` settles once the page's own handlers have had the refusal. Later calls play,
 * as a press of Play does.
 */
export function refuseAutoplay(delay: number): string {
	return `(() => {
		const play = HTMLMediaElement.prototype.play;
		let refused = false;
		let delivered = () => {};
		window.__refused = new Promise((resolve) => { delivered = resolve; });
		HTMLMediaElement.prototype.play = function () {
			if (refused) return play.call(this);
			refused = true;
			const error = new DOMException("The browser won't play this video unasked.", "NotAllowedError");
			const refusal = ${delay} === 0
				? Promise.reject(error)
				: new Promise((resolve, reject) => setTimeout(() => reject(error), ${delay}));
			refusal.catch(() => setTimeout(delivered));
			return refusal;
		};
	})();`;
}

/** Runs a script in the page and returns its value (the tests compile without the DOM's types). */
export async function js<T>(page: Page, expression: string): Promise<T> {
	return (await page.evaluate(expression)) as T;
}
