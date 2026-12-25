import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { Context } from "hono";

/** An answer smaller than this goes as it is: it fits a packet or two either way. */
const MIN_BYTES = 2048;

/** On a list of 800 issues level 4 takes no longer than level 1 and gives a smaller answer (docs/performance.md). */
const LEVEL = 4;

/** What gzip makes smaller: text. The fonts and images are compressed already, and an event stream is sent as it comes. */
const TEXT = /^(?:application\/json|text\/(?:html|css|javascript|plain))\b/;

const zip = promisify(gzip);

/**
 * Compresses an answer for a client on another machine (SHIP-410.2), when it says it takes gzip: over Wi-Fi a project's
 * list is a ninth of the size. The caller leaves out this machine's own clients, for which it only costs time. zlib
 * works off the main thread, so no other request waits for it.
 */
export async function compressAnswer(c: Context): Promise<void> {
	const { res } = c;
	if (c.req.method === "HEAD" || res.body === null || res.headers.has("content-encoding")) return;
	if (!TEXT.test(res.headers.get("content-type") ?? "")) return;
	// The answer depends on the header from here on, compressed or not, so a cache must keep them apart.
	res.headers.append("vary", "Accept-Encoding");
	if (!takesGzip(c.req.header("accept-encoding"))) return;
	const bytes = new Uint8Array(await res.arrayBuffer());
	const small = bytes.length < MIN_BYTES;
	const body = small ? bytes : await zip(bytes, { level: LEVEL });
	const headers = new Headers(res.headers);
	headers.set("content-length", String(body.length));
	if (!small) headers.set("content-encoding", "gzip");
	// Cleared first: Hono otherwise copies the old answer's headers, its length included, onto the new one.
	c.res = undefined;
	c.res = new Response(body as Uint8Array<ArrayBuffer>, { status: res.status, headers });
}

/** Whether an `Accept-Encoding` takes gzip: named, or by `*`, and not with `q=0`. */
export function takesGzip(header: string | undefined): boolean {
	let any = false;
	for (const part of (header ?? "").toLowerCase().split(",")) {
		const [name, ...parameters] = part.split(";").map((each) => each.trim());
		const refused = parameters.some((each) => /^q=0(?:\.0*)?$/.test(each));
		if (name === "gzip" || name === "x-gzip") return !refused;
		if (name === "*") any = !refused;
	}
	return any;
}
