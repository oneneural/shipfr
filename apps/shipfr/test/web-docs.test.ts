import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page, Request } from "playwright-core";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, revisionNow, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-13.5: a project's docs in a real browser (web-harness.ts), against the built binary and web build. Docs in the
// sidebar and G then D open the mounted-files tree; a document's page shows its path, its text rendered safely, its
// frontmatter and the issues that link to it; the issue page links back. Nothing in a document runs or reaches the
// network, and a path outside the mounts reads nothing. Its live change is a ShipFR write, whose event needs no file
// event, so this file runs with the rest of the suite (web-doc-live.test.ts covers changes on disk).

/** Bytes that must never reach the browser: the content of a file outside every mount. */
const SECRET = "TOP-SECRET-7f3a";

const RECOVERY = `---
title: Import recovery
owner: platform
tags: [import, recovery]
---
# Import recovery

See [the format](../format.md#ids) and [the notes](recovery%20notes.md); a [missing one](nowhere.md).

- [x] Record the last batch
- [ ] Resume without duplicates

| Step | Owner |
| --- | --- |
| Import | ~~agent~~ person |

Read more at https://shipfr.dev/docs.

\`\`\`ts
export function resume(batch: number): string {
  return "batch"; // resumes
}
\`\`\`

![Flow](../img/flow.png)
`;

const HOSTILE = `# Hostile

<script>window.__pwned = 1</script>

<img src="https://evil.example/x.png" onerror="window.__pwned = 2">

<iframe src="https://evil.example/frame"></iframe>

<style>body { background: url(https://evil.example/bg.png) }</style>

<link rel="stylesheet" href="https://evil.example/style.css">

![remote](https://evil.example/remote.png) ![local](./img.png) ![data](data:image/png;base64,AAAA)

[js](javascript:window.__pwned=3) [data](data:text/html,x) [file](file:///etc/passwd)

<a href="javascript:window.__pwned=4">raw link</a> <video src="https://evil.example/v.mp4"></video>
`;

/** Atlas with a docs mount (drafts excluded), a symbolic link out of it, and ATL-42 linking the recovery guide. */
async function openBoard(): Promise<{ m: Machine; atlas: string; page: Page; requests: string[] }> {
	const m = machine();
	const atlas = m.project("atlas");
	const docs = join(atlas, "docs");
	mkdirSync(join(docs, "guides"), { recursive: true });
	mkdirSync(join(docs, "drafts"), { recursive: true });
	writeFileSync(join(docs, "README.md"), "# Docs\n\nStart with [recovery](guides/recovery.md).\n");
	writeFileSync(join(docs, "format.md"), "# Import format\n\nIDs are kept.\n");
	writeFileSync(join(docs, "guides", "recovery.md"), RECOVERY);
	writeFileSync(
		join(docs, "guides", "recovery notes.md"),
		"# Recovery notes\n\nBack to [the guide](recovery.md).\n",
	);
	writeFileSync(join(docs, "hostile.md"), HOSTILE);
	writeFileSync(join(docs, "drafts", "wip.md"), `# Draft\n\n${SECRET}\n`);
	writeFileSync(join(m.home, "secret.md"), `# Secret\n\n${SECRET}\n`);
	symlinkSync(join(m.home, "secret.md"), join(docs, "escape.md"));
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["doc", "mount", "docs", "--exclude", "drafts"], atlas, m).code).toBe(0);
	expect(
		shipfr(["issue", "edit", "ATL-42", "--add-doc", "docs/guides/recovery.md"], atlas, m).code,
	).toBe(0);

	await startService(m);
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));
	const context = await (browser as Browser).newContext({ viewport: { width: 1440, height: 900 } });
	const requests: string[] = [];
	context.on("request", (request: Request) => {
		requests.push(request.url());
	});
	const page = await context.newPage();
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	return { m, atlas, page, requests };
}

const at = (page: Page): string => decodeURIComponent(new URL(page.url()).pathname);

const docPath = (page: Page): Promise<string | undefined> =>
	js(page, `document.querySelector("[data-doc-page]")?.dataset.docPage`);

/** Opens a URL of the app in the same browser. */
async function visit(page: Page, path: string): Promise<void> {
	await page.goto(new URL(path, page.url()).href);
}

describe.skipIf(browser === null)("docs in a browser (SHIP-13.5)", () => {
	it("opens the tree from the sidebar and G then D, and shows a document with its path, text, frontmatter and linked issues", async () => {
		const { m, atlas, page } = await openBoard();

		// AC6: G then D opens the project's docs; with no landing page set, its README.
		await page.keyboard.press("g");
		await page.keyboard.press("d");
		await shows(page, `location.pathname === "/projects/ATL/docs/docs/README.md"`);
		expect(await docPath(page)).toBe("docs/README.md");
		expect(
			await js(page, `document.querySelector('a[data-view="docs"]').getAttribute("aria-current")`),
		).toBe("page");
		// The tree: folders first, then documents; the excluded draft and the link out of the mount are not in it.
		expect(
			await js(
				page,
				`[...document.querySelectorAll("[data-tree-row]")].map((r) => r.dataset.folder ?? r.dataset.doc)`,
			),
		).toStrictEqual([
			"docs",
			"docs/guides",
			"docs/guides/recovery notes.md",
			"docs/guides/recovery.md",
			"docs/README.md",
			"docs/format.md",
			"docs/hostile.md",
		]);
		expect(
			await js(page, `document.querySelector('[data-skipped="docs/escape.md"]') !== null`),
		).toBe(true);

		// G then I goes back to the issues; the sidebar's Docs opens the docs again.
		await page.keyboard.press("g");
		await page.keyboard.press("i");
		await shows(page, `location.pathname === "/projects/ATL"`);
		await page.click('a[data-view="docs"]');
		await shows(page, `location.pathname === "/projects/ATL/docs/docs/README.md"`);

		// AC1: the document page at its stable URL.
		await page.click('[data-doc="docs/guides/recovery.md"]');
		await shows(
			page,
			`document.querySelector("[data-doc-body] h1")?.textContent === "Import recovery"`,
		);
		expect(at(page)).toBe("/projects/ATL/docs/docs/guides/recovery.md");
		expect(await js(page, `document.querySelector("[data-doc-path]").textContent`)).toBe(
			"docs/guides/recovery.md",
		);
		expect(await js(page, "document.title")).toBe("Import recovery · ShipFR");
		expect(
			await js(
				page,
				`[...document.querySelectorAll("[data-property^='fm:']")].map((p) => p.dataset.property + "=" + p.querySelector("dd").textContent)`,
			),
		).toStrictEqual(["fm:title=Import recovery", "fm:tags=importrecovery"]);
		// SHIP-330.4: `owner` is a lifecycle key (ADR 0027), shown in its own group rather than twice.
		expect(
			await js(
				page,
				`document.querySelector('[data-property="lifecycle:owner"] [data-edit="owner"]').textContent`,
			),
		).toBe("platform");
		expect(
			await js(
				page,
				`[...document.querySelectorAll("[data-linked-issue]")].map((a) => a.dataset.linkedIssue)`,
			),
		).toStrictEqual(["ATL-42"]);
		// SHIP-330.1: the documents whose body links here come first under Linked from, each opening its page.
		expect(
			await js(
				page,
				`[...document.querySelectorAll("[data-linked-from-doc]")].map((a) => a.dataset.linkedFromDoc + "=" + a.textContent)`,
			),
		).toStrictEqual([
			"docs/README.md=Docsdocs/README.md",
			"docs/guides/recovery notes.md=Recovery notesdocs/guides/recovery notes.md",
		]);
		await page.click('[data-linked-from-doc="docs/README.md"]');
		await shows(page, `location.pathname === "/projects/ATL/docs/docs/README.md"`);
		await page.goBack();
		await shows(
			page,
			`document.querySelector("[data-doc-page]")?.dataset.docPage === "docs/guides/recovery.md"`,
		);

		// AC2: GFM tables, task lists, strikethrough and autolinks; fenced code highlighted, with classes only.
		const body = `document.querySelector("[data-doc-body]")`;
		expect(await js(page, `${body}.querySelectorAll("table td").length`)).toBe(2);
		expect(await js(page, `${body}.querySelectorAll('input[type="checkbox"]').length`)).toBe(2);
		expect(await js(page, `${body}.querySelector("del")?.textContent`)).toBe("agent");
		expect(
			await js(
				page,
				`${body}.querySelector('a[href="https://shipfr.dev/docs"]')?.getAttribute("rel")`,
			),
		).toBe("noopener noreferrer");
		expect(
			await js(page, `${body}.querySelectorAll("pre code.hljs .hljs-keyword").length`),
		).toBeGreaterThan(2);
		expect(await js(page, `${body}.querySelector("pre [style]") === null`)).toBe(true);
		// A missing image is a chip saying so, with its path (SHIP-305.3); a link to a file that isn't a document is text.
		await shows(page, `${body}.querySelector('[data-image-chip="missing"]') != null`);
		expect(await js(page, `${body}.querySelector("img") === null`)).toBe(true);
		expect(await js(page, `${body}.textContent.includes("docs/img/flow.png")`)).toBe(true);
		expect(await js(page, `${body}.querySelector('a[href*="nowhere"]') === null`)).toBe(true);

		// AC3: a relative link to another mounted document opens it in the app.
		await page.click('[data-doc-body] a:has-text("the notes")');
		await shows(
			page,
			`document.querySelector("[data-doc-page]")?.dataset.docPage === "docs/guides/recovery notes.md"`,
		);
		expect(new URL(page.url()).pathname).toBe("/projects/ATL/docs/docs/guides/recovery%20notes.md");
		await page.goBack();
		await shows(
			page,
			`document.querySelector("[data-doc-page]")?.dataset.docPage === "docs/guides/recovery.md"`,
		);

		// AC1: a linked issue opens the issue page, whose Linked docs opens the document again.
		await page.click('[data-linked-issue="ATL-42"]');
		await shows(page, `location.pathname === "/projects/ATL/issues/ATL-42"`);
		await page.waitForSelector('a[data-linked-doc="docs/guides/recovery.md"]');
		expect(
			await js(
				page,
				`document.querySelector('a[data-linked-doc="docs/guides/recovery.md"]').textContent`,
			),
		).toBe("Import recovery");
		await page.click('a[data-linked-doc="docs/guides/recovery.md"]');
		await shows(page, `location.pathname === "/projects/ATL/docs/docs/guides/recovery.md"`);

		// Live: a link made from the CLI shows in the rail without a reload.
		await page.waitForSelector('[data-linked-issue="ATL-42"]');
		expect(
			shipfr(["issue", "edit", "ATL-9", "--add-doc", "docs/guides/recovery.md"], atlas, m).code,
		).toBe(0);
		await shows(page, `document.querySelectorAll("[data-linked-issue]").length === 2`);
		expect(
			await js(
				page,
				`[...document.querySelectorAll("[data-linked-issue]")].map((a) => a.dataset.linkedIssue)`,
			),
		).toStrictEqual(["ATL-9", "ATL-42"]);

		// Live: a document updated through ShipFR to link here shows under Linked from without a reload.
		const bodyFile = join(m.home, "format-body.md");
		writeFileSync(bodyFile, "# Import format\n\nSee [recovery](guides/recovery.md).\n");
		const read = revisionNow("doc", "docs/format.md", atlas, m);
		const update = ["doc", "update", "docs/format.md", "--body-file", bodyFile];
		expect(shipfr([...update, "--expected-revision", read], atlas, m).code).toBe(0);
		await shows(page, `document.querySelector('[data-linked-from-doc="docs/format.md"]') !== null`);
	});

	it("moves through the tree with the keyboard, with a visible focus ring", async () => {
		const { page } = await openBoard();
		await visit(page, "/projects/ATL/docs/docs/format.md");
		await page.waitForSelector('[data-doc="docs/format.md"][aria-current="page"]');
		await page.focus('[data-doc="docs/format.md"]');
		const focused = (): Promise<string | undefined> =>
			js(page, `document.activeElement?.dataset.doc ?? document.activeElement?.dataset.folder`);

		await page.keyboard.press("ArrowUp");
		expect(await focused()).toBe("docs/README.md");
		// Keyboard focus shows the accent ring (design guide).
		expect(await js(page, "getComputedStyle(document.activeElement).outlineStyle")).toBe("solid");
		await page.keyboard.press("Home");
		expect(await focused()).toBe("docs");
		await page.keyboard.press("ArrowDown");
		expect(await focused()).toBe("docs/guides");
		// ← closes the folder, → opens it again, and moves into it.
		await page.keyboard.press("ArrowLeft");
		await shows(
			page,
			`document.querySelector('[data-folder="docs/guides"]').getAttribute("aria-expanded") === "false"`,
		);
		expect(
			await js(page, `document.querySelector('[data-doc="docs/guides/recovery.md"]') === null`),
		).toBe(true);
		await page.keyboard.press("ArrowRight");
		await shows(
			page,
			`document.querySelector('[data-folder="docs/guides"]').getAttribute("aria-expanded") === "true"`,
		);
		await page.keyboard.press("ArrowRight");
		expect(await focused()).toBe("docs/guides/recovery notes.md");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Enter");
		await shows(
			page,
			`document.querySelector("[data-doc-page]")?.dataset.docPage === "docs/guides/recovery.md"`,
		);
		// ← on a document goes to its folder.
		await page.keyboard.press("ArrowLeft");
		expect(await focused()).toBe("docs/guides");
		// No chord while typing: G then D in the search box types it.
		await page.keyboard.press("/");
		await shows(page, `document.activeElement?.id === "search-input"`);
		await page.keyboard.type("gd");
		expect(new URL(page.url()).pathname).toBe("/search");
	});

	it("runs nothing from a hostile document and sends no request beyond the service", async () => {
		const { page, requests } = await openBoard();
		const origin = new URL(page.url()).origin;
		await visit(page, "/projects/ATL/docs/docs/hostile.md");
		await shows(page, `document.querySelector("[data-doc-body] h1")?.textContent === "Hostile"`);
		// Give anything that could load or run the time to try.
		await page.waitForTimeout(500);

		const body = `document.querySelector("[data-doc-body]")`;
		expect(await js(page, "window.__pwned ?? null")).toBeNull();
		expect(
			await js(
				page,
				`${body}.querySelectorAll("script, img, iframe, style, link, video, object, embed").length`,
			),
		).toBe(0);
		expect(await js(page, `${body}.querySelectorAll("[style], [onerror], [onclick]").length`)).toBe(
			0,
		);
		// Raw HTML is shown as text; a remote, missing or embedded image is a chip with its address as text.
		expect(
			await js(page, `${body}.textContent.includes("<script>window.__pwned = 1</script>")`),
		).toBe(true);
		expect(await js(page, `${body}.textContent.includes("https://evil.example/remote.png")`)).toBe(
			true,
		);
		// No link but plain text for javascript:, data: and file: addresses; the only link is the heading's own anchor,
		// to its section of the page (SHIP-305.2).
		expect(
			await js(page, `[...${body}.querySelectorAll("a")].map((a) => a.getAttribute("href"))`),
		).toStrictEqual(["/projects/ATL/docs/docs/hostile.md#hostile"]);
		expect(requests.filter((url) => !url.startsWith(origin))).toStrictEqual([]);
	});

	it("says not found for a path outside a mount in the URL and reads nothing (encoded, traversal, symlink, excluded)", async () => {
		const { m, page } = await openBoard();
		const bodies: string[] = [];
		page.on("response", (response) => {
			void response.text().then(
				(text) => bodies.push(text),
				() => {},
			);
		});
		for (const [url, shown] of [
			["/projects/ATL/docs/docs/..%2F..%2Fsecret.md", "docs/../../secret.md"],
			["/projects/ATL/docs/..%2Fsecret.md", "../secret.md"],
			["/projects/ATL/docs/docs/%252e%252e/secret.md", "docs/%2e%2e/secret.md"],
			[
				`/projects/ATL/docs/${encodeURIComponent(join(m.home, "secret.md"))}`,
				join(m.home, "secret.md"),
			],
			["/projects/ATL/docs/docs/escape.md", "docs/escape.md"],
			["/projects/ATL/docs/docs/drafts/wip.md", "docs/drafts/wip.md"],
			["/projects/ATL/docs/docs%5C..%5Csecret.md", "docs\\..\\secret.md"],
		] as const) {
			await visit(page, url);
			await shows(page, `document.querySelector("[data-doc-notice]") !== null`);
			expect(
				await js(page, `document.querySelector("[data-doc-notice]").textContent`),
				url,
			).toContain(`No document at ${shown} in Atlas`);
			expect(await js(page, `document.querySelector("[data-doc-body]") === null`)).toBe(true);
		}
		// A climb the browser itself resolves never reaches the docs at all: an unknown path goes Home (SHIP-299.4).
		await visit(page, "/projects/ATL/docs/docs/%2e%2e/%2e%2e/secret.md");
		await shows(page, `location.pathname === "/"`);
		await page.waitForTimeout(200);
		expect(bodies.some((text) => text.includes(SECRET))).toBe(false);

		// The HTTP side, from the page: each of those paths is refused with not_found.document, no bytes.
		const answers = await js<{ code: string; secret: boolean }[]>(
			page,
			`Promise.all(${JSON.stringify([
				"docs/../../secret.md",
				"../secret.md",
				"docs/%2e%2e/secret.md",
				join(m.home, "secret.md"),
				"docs/escape.md",
				"docs/drafts/wip.md",
				"docs\\..\\secret.md",
			])}.map((path) => fetch("/v1/showDoc", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ scope: { cwd: "/", project: "ATL" }, path }),
			}).then((r) => r.text()).then((text) => ({ code: JSON.parse(text).error?.code, secret: text.includes(${JSON.stringify(SECRET)}) }))))`,
		);
		expect(answers).toStrictEqual(Array(7).fill({ code: "not_found.document", secret: false }));
	});
});
