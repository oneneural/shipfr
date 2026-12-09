import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { expect } from "vitest";
import type { machine } from "./harness.ts";

// The project `export site`'s tests share (SHIP-357.8): ATL with a guide holding an image, a Mermaid block, an aligned
// table, a wiki link and a link to a document the selection leaves out; a decision; two issues, one done with a body
// that links the guide and the other, and one whose title and body hold `</script><img src=x onerror=alert(1)>`.

type M = ReturnType<typeof machine>;

/** A 1 × 1 PNG. */
export const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	"base64",
);

export const HOSTILE = "</script><img src=x onerror=alert(1)>";

async function ok(m: M, args: readonly string[], stdin?: string): Promise<string> {
	const run = await m.run(args, m.home, undefined, stdin);
	expect(run.code, `${args.join(" ")}\n${run.stderr}`).toBe(0);
	return run.stdout;
}

/** Makes ATL in the home and answers its folder. */
export async function siteProject(m: M): Promise<string> {
	await ok(m, ["project", "create", "ATL", "--name", "Atlas"]);
	const root = join(m.home, "ShipFR", "atlas");
	const p = ["--project", "ATL"];
	writeFileSync(
		join(root, "docs", "guide.md"),
		[
			"# Guide",
			"",
			"## Install it",
			"",
			"See ATL-1, [[use-links]], [the hidden notes](hidden.md) and [the web](https://example.com/page).",
			"",
			"![flow](flow.png) ![remote](https://example.com/remote.png)",
			"",
			"```mermaid",
			"graph TD; A-->B",
			"```",
			"",
			"| left | middle | right |",
			"| :--- | :----: | ----: |",
			"| a | b | c |",
			"",
			"<script>alert(1)</script>",
			"",
		].join("\n"),
	);
	writeFileSync(join(root, "docs", "flow.png"), PNG);
	writeFileSync(join(root, "docs", "hidden.md"), "# Hidden\n\nNot in the snapshot.\n");
	await ok(m, ["doc", "create", "decisions", ...p, "--series", "decision", "--title", "Use links"]);
	await ok(
		m,
		[
			"issue",
			"create",
			...p,
			"--title",
			"Sign in with email",
			"--body-file",
			"-",
			"--ac",
			"A link signs you in",
		],
		"Read [the guide](docs/guide.md#install-it), decision-1 and ATL-2. ![flow](docs/flow.png)\n",
	);
	await ok(
		m,
		["issue", "create", ...p, "--title", `Hostile ${HOSTILE}`, "--body-file", "-"],
		`Body with ${HOSTILE} in it.\n`,
	);
	await ok(m, ["issue", "move", "ATL-1", ...p, "--to", "done"]);
	await ok(m, ["issue", "comment", "ATL-1", "Shipped, see [[guide]].", ...p, "--actor", "dana"]);
	return root;
}

/** Every file under `folder`, relative to it, sorted. */
export function filesUnder(folder: string): string[] {
	const found: string[] = [];
	const walk = (at: string): void => {
		for (const entry of readdirSync(at, { withFileTypes: true })) {
			const path = join(at, entry.name);
			if (entry.isDirectory()) walk(path);
			else found.push(relative(folder, path).split("\\").join("/"));
		}
	};
	walk(folder);
	return found.sort();
}

/**
 * Every link and image address of every page that is neither inside the site nor an `http`, `https` or `mailto`
 * address, and every `#section` naming no element of its page (AC-1). Empty when the site's links all resolve.
 */
export function brokenLinks(site: string): string[] {
	const broken: string[] = [];
	const pages = filesUnder(site).filter((path) => path.endsWith(".html"));
	const ids = new Map(
		pages.map((page) => [
			page,
			new Set(
				[...readFileSync(join(site, page), "utf8").matchAll(/\sid="([^"]*)"/g)].map((m) => m[1]),
			),
		]),
	);
	for (const page of pages) {
		const html = readFileSync(join(site, page), "utf8");
		for (const match of html.matchAll(/\s(href|src)="([^"]*)"/g)) {
			const address = (match[2] ?? "").replace(/&amp;/g, "&");
			if (/^(https?:|mailto:)/i.test(address)) continue;
			const [path = "", section] = address.split("#");
			if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("/") || path.endsWith("/")) {
				broken.push(`${page}: ${address}`);
				continue;
			}
			const target =
				path === ""
					? page
					: relative(site, resolve(dirname(join(site, page)), decodeURIComponent(path)))
							.split("\\")
							.join("/");
			if (target.startsWith("..") || (!ids.has(target) && !filesUnder(site).includes(target))) {
				broken.push(`${page}: ${address}`);
				continue;
			}
			if (
				section !== undefined &&
				section !== "" &&
				!ids.get(target)?.has(decodeURIComponent(section))
			) {
				broken.push(`${page}: ${address}`);
			}
		}
	}
	return broken;
}
