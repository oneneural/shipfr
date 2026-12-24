import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { API_ROUTES, type Envelope, type WebOpen } from "@shipfr/contracts";
import type { Browser, Page, Request } from "playwright-core";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, copiedBy, js, shows } from "./web-harness.ts";

// SHIP-273.5: the Markdown extras in a real browser (web-harness.ts), against the built binary and web build: issue
// IDs as links with their live status, GitHub's callouts, `<details>` sections, code blocks' Copy button and heading
// anchors, on an issue page and a document page. Nothing is written and nothing but the service is asked; the issue
// lists the links read are one request per project, never one per ID. The live status follows a ShipFR write, whose
// event needs no file event, so this file runs with the rest of the suite.

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const FIELDS_UID = "019b3fa1-2ce8-7000-8000-0000000000f0";

/** Far enough down that its heading starts below the window until its anchor is used. */
const FILLER = Array.from({ length: 40 }, (_, i) => `Filler paragraph ${i + 1}.`).join("\n\n");

const BODY = `## Links

Waits on ATL-43 and FLD-1, and ATL-43 again. ATL-999 is no issue, FOO-1 no project, and \`ATL-41\` is code.

\`\`\`sh
shipfr issue show ATL-41
\`\`\`

## Callouts

> [!NOTE]
> A note.

> [!TIP]
> A tip.

> [!IMPORTANT]
> Important.

> [!WARNING]
> A warning.

> [!CAUTION]
> Caution.

## Sections

<details>
<summary>How it was tested</summary>

Inside the section, with **bold** text.

<script>window.__pwned = 1</script>

<img src="https://evil.example/x.png" onerror="window.__pwned = 2">

[js](javascript:window.__pwned=3)

</details>

<details onclick="window.__pwned = 4">
<summary>Not read</summary>

x

</details>

${FILLER}

## Far below

The end.

${FILLER}
`;

/** An issue file in Atlas, To Do, with `body`. */
function issueFile(n: number, title: string, body: string): string {
	return `---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000${n}"
id: "ATL-${n}"
project_uid: "${ATLAS_UID}"
title: "${title}"
status: todo
created_at: "2026-11-29T10:05:00Z"
---
${body}
`;
}

/** Every file under `folder`, by path, as bytes: to show a visit wrote nothing. */
function snapshot(folder: string): Record<string, string> {
	const files: Record<string, string> = {};
	for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile()) continue;
		const path = join(entry.parentPath, entry.name);
		files[path] = readFileSync(path).toString("base64");
	}
	return files;
}

interface Sent {
	readonly url: string;
	readonly body: string | null;
}

/** Atlas (with ATL-130 holding every extra and a docs mount) and Fields (FLD), the service, and a signed-in page. */
async function openBoard(): Promise<{
	m: Machine;
	atlas: string;
	fields: string;
	page: Page;
	sent: Sent[];
	problems: string[];
}> {
	const m = machine();
	const atlas = m.project("atlas");
	const fields = m.project("fields");
	writeFileSync(
		join(atlas, ".shipfr/issues/ATL-130-markdown-extras.md"),
		issueFile(130, "Markdown extras", BODY),
	);
	mkdirSync(join(atlas, "docs"));
	writeFileSync(
		join(atlas, "docs/plan.md"),
		"# Plan\n\n> [!TIP]\n> Start with ATL-43, then FLD-1.\n\n## Steps\n\n```\nnpm test\n```\n",
	);
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["project", "add"], fields, m).code).toBe(0);
	expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
	await startService(m);
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));
	const context = await (browser as Browser).newContext({ viewport: { width: 1440, height: 700 } });
	await context.grantPermissions(["clipboard-read", "clipboard-write"], {
		origin: new URL(open.data.url).origin,
	});
	const page = await context.newPage();
	const sent: Sent[] = [];
	const problems: string[] = [];
	page.on("request", (request: Request) =>
		sent.push({ url: request.url(), body: request.postData() }),
	);
	page.on("console", (message) => {
		if (/Content Security Policy|Refused to/i.test(message.text())) problems.push(message.text());
	});
	page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	return { m, atlas, fields, page, sent, problems };
}

/** Opens a URL of the app in the same browser. */
async function visit(page: Page, path: string): Promise<void> {
	await page.goto(new URL(path, page.url()).href);
}

/** The issue lists the page asked for, by the project each named. */
function listsAsked(sent: readonly Sent[]): string[] {
	return sent
		.filter((request) => new URL(request.url).pathname === API_ROUTES.listIssues)
		.map(
			(request) =>
				(JSON.parse(request.body ?? "{}") as { scope?: { project?: string } }).scope?.project ?? "",
		);
}

const body$ = `document.querySelector("[data-issue-page] article")`;
const chip = (id: string): string => `${body$}?.querySelector('[data-issue-ref="${id}"]')`;

/** A chip's words as the page shows them: the icon is drawn, so its SVG title is left out. */
const words = (element: string): string =>
	`[...${element}.childNodes].filter((n) => !n.querySelector?.("svg")).map((n) => n.textContent).join(" ")`;

describe.skipIf(browser === null)("Markdown extras in a browser (SHIP-273.5)", () => {
	it("links issue IDs of registered projects with their live status, one list per project, never per ID", async () => {
		const { m, atlas, page, sent, problems } = await openBoard();
		const origin = new URL(page.url()).origin;
		await visit(page, "/projects/ATL/issues/ATL-130");
		await shows(page, `${chip("FLD-1")} != null`);

		// Each known ID is a link to its issue with its state; the same ID twice is two links.
		expect(await js(page, words(chip("ATL-43")))).toBe("ATL-43 · To Do");
		expect(await js(page, `${chip("ATL-43")}.getAttribute("href")`)).toBe(
			"/projects/ATL/issues/ATL-43",
		);
		expect(await js(page, `${chip("FLD-1")}.getAttribute("href")`)).toBe(
			"/projects/FLD/issues/FLD-1",
		);
		expect(await js(page, `${body$}.querySelectorAll('[data-issue-ref="ATL-43"]').length`)).toBe(2);
		// An unknown ID, an unregistered key and an ID in code stay text.
		expect(
			await js(
				page,
				`[...${body$}.querySelectorAll("[data-issue-ref]")].map((a) => a.dataset.issueRef).sort()`,
			),
		).toStrictEqual(["ATL-43", "ATL-43", "FLD-1"]);
		expect(
			await js(page, `${body$}.textContent.includes("ATL-999 is no issue, FOO-1 no project")`),
		).toBe(true);

		// Atlas's list was the page's already; Fields' is read once, for both of its IDs and any more.
		expect(listsAsked(sent).filter((project) => project === FIELDS_UID)).toHaveLength(1);
		expect(sent.filter((request) => !request.url.startsWith(origin))).toStrictEqual([]);

		// Live: the status follows a write from the CLI.
		expect(shipfr(["issue", "edit", "ATL-43", "--status", "in_progress"], atlas, m).code).toBe(0);
		await shows(page, `${words(chip("ATL-43"))} === "ATL-43 · In Progress"`);

		// A plain click opens the issue inside the app.
		await page.click('[data-issue-page] article [data-issue-ref="FLD-1"]');
		await page.waitForURL(`${origin}/projects/FLD/issues/FLD-1`);
		expect(problems).toStrictEqual([]);
	});

	it("draws callouts and a <details> section, and runs nothing the section holds", async () => {
		const { page, sent } = await openBoard();
		const origin = new URL(page.url()).origin;
		await visit(page, "/projects/ATL/issues/ATL-130");
		await shows(page, `${body$}?.querySelector("[data-callout]") != null`);

		expect(
			await js(
				page,
				`[...${body$}.querySelectorAll("[data-callout]")].map((c) => c.dataset.callout + ":" + c.querySelector("p").textContent)`,
			),
		).toStrictEqual([
			"note:Note",
			"tip:Tip",
			"important:Important",
			"warning:Warning",
			"caution:Caution",
		]);
		// Each label has its own colour, and none is the body's text colour.
		const colours = await js<string[]>(
			page,
			`[...${body$}.querySelectorAll("[data-callout] > p:first-child")].map((p) => getComputedStyle(p).color)`,
		);
		expect(new Set(colours).size).toBe(5);

		// One section, closed; its summary opens it.
		expect(await js(page, `${body$}.querySelectorAll("details").length`)).toBe(1);
		const section = `${body$}.querySelector("details")`;
		expect(await js(page, `${section}.open`)).toBe(false);
		expect(await js(page, `${section}.querySelector("summary").textContent`)).toBe(
			"How it was tested",
		);
		await page.click("[data-issue-page] article details summary");
		await shows(page, `${section}.open === true`);
		expect(await js(page, `${section}.querySelector("strong")?.textContent`)).toBe("bold");
		// Nothing in it, or in the section that isn't read, became an element or ran.
		await page.waitForTimeout(300);
		expect(await js(page, "window.__pwned ?? null")).toBeNull();
		expect(
			await js(
				page,
				`${body$}.querySelectorAll("script, img, iframe, [onclick], [onerror]").length`,
			),
		).toBe(0);
		expect(
			await js(page, `${body$}.textContent.includes('<details onclick="window.__pwned = 4">')`),
		).toBe(true);
		expect(sent.filter((request) => !request.url.startsWith(origin))).toStrictEqual([]);
	});

	it("copies a code block from the keyboard, scrolls to a heading by its anchor, and writes nothing", async () => {
		const { atlas, fields, page } = await openBoard();
		const before = { atlas: snapshot(atlas), fields: snapshot(fields) };
		await visit(page, "/projects/ATL/issues/ATL-130");
		await shows(page, `${body$}?.querySelector("[data-copy-code]") != null`);

		// Tab reaches the Copy button, which shows when focused; Enter copies the block's text.
		const copy = `${body$}.querySelector("[data-copy-code]")`;
		for (let i = 0; i < 80; i += 1) {
			if (await js(page, `document.activeElement === ${copy}`)) break;
			await page.keyboard.press("Tab");
		}
		expect(await js(page, `document.activeElement === ${copy}`)).toBe(true);
		await shows(page, `getComputedStyle(${copy}).opacity === "1"`);
		const copied = await copiedBy(page, async () => {
			await page.keyboard.press("Enter");
			await shows(page, `${copy}.getAttribute("aria-label") === "Copied"`);
		});
		expect(copied).toBe("shipfr issue show ATL-41\n");

		// The heading far below starts out of view; its anchor scrolls it to the top of the page's body.
		const heading = `document.getElementById("md-far-below")`;
		expect(await js<number>(page, `${heading}.getBoundingClientRect().top`)).toBeGreaterThan(700);
		await page.hover("#md-far-below");
		await page.click("#md-far-below [data-heading-anchor]");
		await shows(page, `${heading}.getBoundingClientRect().top < 200`);
		expect(new URL(page.url()).pathname).toBe("/projects/ATL/issues/ATL-130");

		// Nothing above wrote to either project's files.
		await page.waitForTimeout(300);
		expect(snapshot(atlas)).toStrictEqual(before.atlas);
		expect(snapshot(fields)).toStrictEqual(before.fields);
	});

	it("renders the extras on a document page too", async () => {
		const { page, sent } = await openBoard();
		const origin = new URL(page.url()).origin;
		await visit(page, "/projects/ATL/docs/docs/plan.md");
		const doc$ = `document.querySelector("[data-doc-body]")`;
		await shows(page, `${doc$}?.querySelector('[data-issue-ref="FLD-1"]') != null`);
		expect(
			await js(page, `[...${doc$}.querySelectorAll("[data-issue-ref]")].map((a) => ${words("a")})`),
		).toStrictEqual(["ATL-43 · To Do", "FLD-1 · To Do"]);
		expect(await js(page, `${doc$}.querySelector("[data-callout]").dataset.callout`)).toBe("tip");
		expect(await js(page, `${doc$}.querySelectorAll("[data-copy-code]").length`)).toBe(1);
		expect(await js(page, `${doc$}.querySelector("h2").id`)).toBe("md-steps");
		expect(sent.filter((request) => !request.url.startsWith(origin))).toStrictEqual([]);
	});
});
