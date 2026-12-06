import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { witness } from "../../../test/file-events.ts";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import {
	browser,
	js,
	mcpCall,
	PANE_COOKIE,
	shows,
	showsFileChange,
	showsLive,
} from "./web-harness.ts";

// SHIP-300.5: an issue's comments (ADR 0021) in a real browser (web-harness.ts), against the built binary and web
// build: read-only, in order with author, via and time, the Markdown rendered as the body is, safely; following
// comments added from the CLI and MCP (`comment.added`) and comment files edited or removed by hand (the service
// watches `.shipfr/comments/` and says `comment.changed`). Its live tests wait for file events, so the file runs after
// the rest of the suite, one file at a time (vitest.config.ts, project shipfr-watch). A ShipFR write is the 2 s budget;
// an editor's change may take the documented 5 s when the system was late with it (web-harness `showsFileChange`). A
// wait after the page's own click or load is an arrival check (`shows`).

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const ATL_42_UID = "019b3fa1-2ce8-7000-8000-000000000042";

/** A comment file on ATL-42 as a person or an earlier ShipFR wrote it. */
function commentFile(n: number, body: string, actor = "lee", day = "2026-12-05"): string {
	return `---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-00000000c${String(n).padStart(3, "0")}"
id: "ATL-42-c${n}"
project_uid: "${ATLAS_UID}"
issue_uid: "${ATL_42_UID}"
actor: "${actor}"
via: "cli"
created_at: "${day}T09:${String(n).padStart(2, "0")}:00Z"
---
${body}
`;
}

const UNSAFE = `Raw HTML: <script>window.ran = 1</script> <img src="x" onerror="window.ran = 2">

![tracker](https://example.com/pixel.png) [bad](javascript:window.ran=3)`;

const ids$ = `[...document.querySelectorAll("[data-comment]")].map((c) => c.dataset.comment).join(" ")`;
const comment$ = (id: string): string => `document.querySelector('[data-comment="${id}"]')`;

async function opened(m: Machine, atlas: string, pane = false): Promise<Page> {
	await startService(m);
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));
	const context = await (browser as Browser).newContext({ viewport: { width: 1440, height: 900 } });
	onTestFinished(() => context.close());
	if (pane) await context.addCookies([PANE_COOKIE]);
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	onTestFinished(() => expect(errors).toStrictEqual([]));
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	return page;
}

function comment(m: Machine, cwd: string, args: readonly string[], actor = "dana"): void {
	const run = shipfr(["issue", "comment", ...args], cwd, m, { SHIPFR_ACTOR: actor });
	expect(run.code, run.stderr).toBe(0);
}

describe.skipIf(browser === null)("an issue's comments in the browser (SHIP-300.5)", () => {
	it("shows them on the page in order, safely, and follows the CLI and the files live", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		comment(m, atlas, [
			"ATL-42",
			"**Looks good**, see ATL-43.\n\n- [ ] a box\n\n```ts\nconst a = 1;\n```",
		]);
		comment(m, atlas, ["ATL-42", UNSAFE], "lee");
		const comments = join(atlas, ".shipfr", "comments");
		// A comment file whose frontmatter can't be read: a notice in its place, never a broken page.
		writeFileSync(join(comments, "ATL-42-c3.md"), "---\nid: [unclosed\n---\nBroken.\n");
		const system = witness(comments);
		onTestFinished(() => system.close());

		const page = await opened(m, atlas);
		await page.goto(new URL("/projects/ATL/issues/ATL-42", page.url()).href);
		await shows(page, `${ids$} === "ATL-42-c1 ATL-42-c2 ATL-42-c3"`);
		await page.evaluate("window.__sameDocument = true");
		expect(
			await js<string>(page, `document.querySelector("[data-comments-count]").textContent`),
		).toBe("3");
		const c1 = comment$("ATL-42-c1");
		expect(await js<string>(page, `${c1}.querySelector("[data-comment-author]").textContent`)).toBe(
			"dana",
		);
		expect(await js<string>(page, `${c1}.querySelector("[data-comment-via]").textContent`)).toBe(
			" · cli",
		);
		expect(
			await js<boolean>(
				page,
				`!Number.isNaN(Date.parse(${c1}.querySelector("time[data-comment-time]").getAttribute("datetime")))`,
			),
		).toBe(true);
		// The Markdown rendered as the body's: bold, an issue link, a read-only box, highlighted code.
		expect(
			await js<string>(page, `${c1}.querySelector("[data-comment-body] strong").textContent`),
		).toBe("Looks good");
		expect(
			await js<boolean>(
				page,
				`Boolean(${c1}.querySelector('a[href="/projects/ATL/issues/ATL-43"]'))`,
			),
		).toBe(true);
		expect(await js<boolean>(page, `${c1}.querySelector('input[type="checkbox"]').disabled`)).toBe(
			true,
		);
		expect(await js<boolean>(page, `Boolean(${c1}.querySelector("pre code"))`)).toBe(true);
		// The hostile one is inert: raw HTML as text, no image, no script link.
		const c2 = comment$("ATL-42-c2");
		expect(await js<boolean>(page, `${c2}.textContent.includes("<script>")`)).toBe(true);
		expect(await js<number>(page, `${c2}.querySelectorAll("img, script").length`)).toBe(0);
		expect(await js<boolean>(page, `Boolean(${c2}.querySelector('a[href^="javascript"]'))`)).toBe(
			false,
		);
		expect(await js<unknown>(page, "window.ran")).toBeUndefined();
		// The broken one says why, naming its file.
		expect(
			await js<string>(
				page,
				`${comment$("ATL-42-c3")}.querySelector("[data-comments-notice]").textContent`,
			),
		).toContain(".shipfr/comments/ATL-42-c3.md");

		// From the CLI, through the service: within the live budget, without a reload.
		comment(m, atlas, ["ATL-42", "Added from the CLI."]);
		await showsLive(page, `${comment$("ATL-42-c4")}?.textContent.includes("Added from the CLI.")`);

		// Edited by hand.
		const c1File = join(comments, "ATL-42-c1.md");
		let wroteAt = Date.now();
		writeFileSync(c1File, readFileSync(c1File, "utf8").replace("Looks good", "Edited by hand"));
		await showsFileChange(
			page,
			m,
			{ wroteAt, name: "ATL-42-c1.md", system },
			`${c1}?.querySelector("[data-comment-body] strong")?.textContent === "Edited by hand"`,
		);
		// Removed by hand.
		wroteAt = Date.now();
		rmSync(join(comments, "ATL-42-c2.md"));
		await showsFileChange(
			page,
			m,
			{ wroteAt, name: "ATL-42-c2.md", system },
			// A comment without a valid time goes after those with one (ADR 0021).
			`${ids$} === "ATL-42-c1 ATL-42-c4 ATL-42-c3"`,
		);
		// Added by hand (a copy from another branch, say), written long before the others: first.
		wroteAt = Date.now();
		writeFileSync(
			join(comments, "ATL-42-c9.md"),
			commentFile(9, "Copied in.", "kim", "2026-01-01"),
		);
		await showsFileChange(
			page,
			m,
			{ wroteAt, name: "ATL-42-c9.md", system },
			`${ids$} === "ATL-42-c9 ATL-42-c1 ATL-42-c4 ATL-42-c3"`,
		);
		expect(await js<boolean>(page, "window.__sameDocument === true")).toBe(true);
	});

	it("says quietly when there are none, in the pane, and shows one from MCP live", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const page = await opened(m, atlas, true);
		await page.click('[data-issue="ATL-42"]');
		await shows(page, `document.querySelector("[data-open-issue] [data-comments-empty]")`);
		expect(
			await js<string>(page, `document.querySelector("[data-comments-empty]").textContent`),
		).toBe('No comments yet. Add one with shipfr issue comment ATL-42 "…"');
		await page.evaluate("window.__sameDocument = true");

		await mcpCall(m, atlas, "issue_comment", { ref: "ATL-42", body: "From an agent." });
		await showsLive(
			page,
			`document.querySelector('[data-open-issue] [data-comment="ATL-42-c1"]')?.textContent.includes("From an agent.")`,
		);
		expect(await js<boolean>(page, "window.__sameDocument === true")).toBe(true);
	});

	it("reads the earlier comments when asked, and opens a comment found by search", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const comments = join(atlas, ".shipfr", "comments");
		mkdirSync(comments, { recursive: true });
		for (let n = 1; n <= 22; n += 1) {
			const body = n === 1 ? "The first one mentions zeppelins." : `Comment ${n}.`;
			writeFileSync(join(comments, `ATL-42-c${n}.md`), commentFile(n, body));
		}
		const page = await opened(m, atlas);
		await page.goto(new URL("/projects/ATL/issues/ATL-42", page.url()).href);
		await shows(page, `document.querySelectorAll("[data-comment]").length === 20`);
		expect(await js<string>(page, `${ids$}.split(" ")[0]`)).toBe("ATL-42-c3");
		await page.click("[data-comments-earlier]");
		await shows(page, `document.querySelectorAll("[data-comment]").length === 22`);
		expect(await js<string>(page, `${ids$}.split(" ").slice(0, 2).join(" ")`)).toBe(
			"ATL-42-c1 ATL-42-c2",
		);

		// Search finds the comment and opens its issue at it, reading the earlier ones to show it.
		await page.goto(new URL("/search?q=zeppelins", page.url()).href);
		await shows(page, `document.querySelector('[data-group="comment"] [data-hit="ATL-42-c1"]')`);
		await page.click('[data-hit="ATL-42-c1"]');
		await shows(page, `${comment$("ATL-42-c1")}?.textContent.includes("zeppelins")`);
		expect(new URL(page.url()).hash).toBe("#comment-ATL-42-c1");
		// Scrolled to it.
		expect(
			await js<boolean>(
				page,
				`(() => { const r = ${comment$("ATL-42-c1")}.getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight; })()`,
			),
		).toBe(true);
	});
});
