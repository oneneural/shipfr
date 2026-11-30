import { spawn } from "node:child_process";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, IssueShow, WebOpen } from "@shipfr/contracts";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { bin, type Machine, shipfr, startService } from "./service-harness.ts";

// SHIP-11.5: the issue list and detail in a real browser, against the built binary and web build, following changes
// made by the CLI, MCP and an editor. playwright-core drives the installed Google Chrome (no browser download); a
// Chrome elsewhere can be named with SHIPFR_TEST_CHROME. In CI (`CI` set) a missing Chrome fails the run; on a
// machine without Chrome the suite is skipped with the reason.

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
if (typeof chrome === "string") process.stderr.write(`Skipping the browser tests. ${chrome}\n`);
const browser = typeof chrome === "string" ? null : chrome;

afterAll(async () => {
	await browser?.close();
});

/** Each live change must show within this, without a reload (AC3). */
const LIVE_MS = 2_000;

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";

const INVALID =
	'---\nschema_version: 1\nid: "ATL-50"\ntitle: [unclosed\n---\nBroken frontmatter.\n';

/** A body that would run script, load images or open a `javascript:` link if rendered unsafely. */
const UNSAFE = `---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000051"
id: "ATL-51"
project_uid: "${ATLAS_UID}"
title: "Render untrusted Markdown safely"
status: review
created_at: "2026-11-29T10:05:00Z"
priority: urgent
labels:
  - security
  - web
  - markdown
---
Raw HTML: <script>window.ran = 1</script> <img src="x" onerror="window.ran = 2">

![tracker](https://example.com/pixel.png) ![local](pixel.png)

[docs](https://shipfr.sh/docs) [bad](javascript:window.ran=3) [encoded](jav&#x61;script:window.ran=4)
`;

/** Runs a script in the page and returns its value (the tests compile without the DOM's types). */
async function js<T>(page: Page, expression: string): Promise<T> {
	return (await page.evaluate(expression)) as T;
}

/**
 * Waits until `expression` is true in the page, within the live budget. It polls from here: the page's CSP refuses
 * `eval`, which `waitForFunction` with a string would need.
 */
async function shows(page: Page, expression: string, ms = LIVE_MS): Promise<void> {
	const deadline = Date.now() + ms;
	while ((await js(page, `Boolean(${expression})`)) !== true) {
		if (Date.now() > deadline) throw new Error(`not shown within ${ms} ms: ${expression}`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

const rowKeys = (page: Page): Promise<string[]> =>
	js(page, `[...document.querySelectorAll("[data-issue]")].map((r) => r.dataset.issue)`);

const groupOf = (key: string): string =>
	`document.querySelector('[data-issue="${key}"]')?.closest("section")?.querySelector("h2")?.textContent`;

const rowText = (key: string): string =>
	`document.querySelector('[data-issue="${key}"]')?.textContent ?? ""`;

/** A machine with Atlas (plus an invalid file and an unsafe body) and Studio, its service, and a signed-in page. */
async function signedIn(): Promise<{
	m: Machine;
	atlas: string;
	studio: string;
	address: string;
	page: Page;
	requests: string[];
}> {
	const m = machine();
	const atlas = m.project("atlas");
	writeFileSync(join(atlas, ".shipfr/issues/ATL-50-broken.md"), INVALID);
	writeFileSync(join(atlas, ".shipfr/issues/ATL-51-unsafe-body.md"), UNSAFE);
	const studio = m.folder("dev/studio");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(
		shipfr(["project", "add", "--init", "--key", "STU", "--name", "Studio"], studio, m).code,
	).toBe(0);
	expect(shipfr(["issue", "create", "--title", "Sketch the landing page"], studio, m).code).toBe(0);

	const { address } = await startService(m);
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));

	const context = await (browser as Browser).newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	const requests: string[] = [];
	page.on("request", (request) => requests.push(request.url()));
	page.on("pageerror", (error) => requests.push(`pageerror: ${error.message}`));
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	return { m, atlas, studio, address, page, requests };
}

/** Sets a value on `window` that a reload would clear. */
async function mark(page: Page): Promise<void> {
	await js(page, "window.__notReloaded = true");
}

async function stillSamePage(page: Page): Promise<void> {
	expect(await js(page, "window.__notReloaded === true")).toBe(true);
}

/** `shipfr mcp start` in `cwd`, one `tools/call`, then closed: as an agent's client would. */
async function mcpCall(m: Machine, cwd: string, name: string, args: unknown): Promise<unknown> {
	const child = spawn(process.execPath, [bin, "mcp", "start"], {
		cwd,
		env: { PATH: process.env.PATH, HOME: m.home, SHIPFR_HOME: m.data },
		stdio: ["pipe", "pipe", "inherit"],
	});
	const lines: string[] = [];
	let buffer = "";
	const answer = new Promise<unknown>((resolve, reject) => {
		child.stdout.on("data", (chunk: Buffer) => {
			buffer += chunk.toString("utf8");
			for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
				lines.push(buffer.slice(0, at));
				buffer = buffer.slice(at + 1);
				const message = JSON.parse(lines.at(-1) as string) as { id?: number; result?: unknown };
				if (message.id === 2) resolve(message.result);
			}
		});
		child.on("exit", () => reject(new Error(`mcp start exited: ${lines.join("\n")}`)));
	});
	const send = (message: unknown): void => {
		child.stdin.write(`${JSON.stringify(message)}\n`);
	};
	send({
		jsonrpc: "2.0",
		id: 1,
		method: "initialize",
		params: {
			protocolVersion: "2025-11-25",
			capabilities: {},
			clientInfo: { name: "test", version: "0" },
		},
	});
	send({ jsonrpc: "2.0", method: "notifications/initialized" });
	send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } });
	try {
		return await answer;
	} finally {
		child.stdin.end();
		child.kill();
	}
}

describe.skipIf(browser === null)("the issue list and detail in a browser (SHIP-11.5)", () => {
	it("lists each project's issues by status, opens one by URL, renders its body safely, and moves by keyboard", async () => {
		const { address, page, requests } = await signedIn();

		// AC1: groups in workflow order, then files whose status can't be read; rows in the CLI's order.
		expect(
			await js(page, `[...document.querySelectorAll("section h2")].map((h) => h.textContent)`),
		).toStrictEqual([
			"To DoTo Do2",
			"In ProgressIn Progress1",
			"ReviewReview2",
			"DoneDone1",
			"No statusNo status1",
		]);
		expect(await rowKeys(page)).toStrictEqual([
			"ATL-42",
			"ATL-43",
			"ATL-31",
			"ATL-9",
			"ATL-51",
			"ATL-41",
			"file:ATL-50-broken.md",
		]);
		// Each row's ID, title, priority, labels (two, then how many more), assignee and updated.
		const row42 = await js<string>(page, rowText("ATL-42"));
		for (const part of [
			"ATL-42",
			"Add email sign-in",
			"Priority: High",
			"backend",
			"security",
			"ship-cl",
		])
			expect(row42).toContain(part);
		expect(await js(page, rowText("ATL-51"))).toMatch(/securityweb\+1Unassigned/);
		expect(
			await js(page, `document.querySelector('[data-issue="ATL-42"] time')?.dateTime`),
		).toMatch(/^\d{4}-\d\d-\d\dT/);
		// The invalid file is shown, by its file name, and labelled.
		expect(await js(page, rowText("file:ATL-50-broken.md"))).toContain("ATL-50-broken.mdInvalid");

		// AC2: a click opens the detail beside the list, and the URL names the issue.
		await page.click('[data-issue="ATL-51"]');
		await page.waitForURL(`${address}/projects/ATL/issues/ATL-51`);
		await page.waitForSelector('aside[aria-label="Issue"] h2');
		expect(await js(page, `document.querySelector("aside h2").textContent`)).toBe(
			"Render untrusted Markdown safely",
		);
		// A reload (or a shared link) opens the same view.
		await page.reload();
		await page.waitForSelector('aside[aria-label="Issue"] article');
		expect(await js(page, `document.querySelector("aside h2").textContent`)).toBe(
			"Render untrusted Markdown safely",
		);
		// The body ran nothing, loaded no image, and only the https link is a link.
		expect(await js(page, "window.ran ?? null")).toBeNull();
		expect(await js(page, "document.images.length")).toBe(0);
		expect(await js(page, `document.querySelector("aside article").textContent`)).toContain(
			"<script>window.ran = 1</script>",
		);
		expect(
			await js(
				page,
				`[...document.querySelectorAll("aside article a")].map((a) => [a.href, a.target, a.rel])`,
			),
		).toStrictEqual([["https://shipfr.sh/docs", "_blank", "noopener noreferrer"]]);
		// Every request stayed on this machine's service, and nothing threw.
		expect(requests.filter((url) => !url.startsWith(`${address}/`))).toStrictEqual([]);

		// Esc closes it, and focus goes back to its row.
		await page.keyboard.press("Escape");
		await page.waitForURL(`${address}/projects/ATL`);
		expect(await js(page, `document.querySelector('aside[aria-label="Issue"]')`)).toBeNull();
		expect(await js(page, "document.activeElement.dataset.issue")).toBe("ATL-51");

		// AC4: arrows move the selection with a visible focus ring; Enter opens; with the detail open, arrows follow.
		await page.keyboard.press("ArrowDown");
		expect(await js(page, "document.activeElement.dataset.issue")).toBe("ATL-41");
		const ring = await js<string>(
			page,
			`(() => { const s = getComputedStyle(document.activeElement); return s.outlineStyle + " " + s.outlineWidth; })()`,
		);
		expect(ring).toBe("solid 2px");
		await page.keyboard.press("ArrowUp");
		await page.keyboard.press("ArrowUp");
		expect(await js(page, "document.activeElement.dataset.issue")).toBe("ATL-9");
		await page.keyboard.press("Enter");
		await page.waitForURL(`${address}/projects/ATL/issues/ATL-9`);
		await page.keyboard.press("ArrowUp");
		await page.waitForURL(`${address}/projects/ATL/issues/ATL-31`);
		await shows(
			page,
			`document.querySelector("aside h2")?.textContent === "Design the session flow"`,
		);
		await page.keyboard.press("Escape");
		await page.waitForURL(`${address}/projects/ATL`);
		expect(await js(page, "document.activeElement.dataset.issue")).toBe("ATL-31");

		// The file with no ID opens by its file name, from the list's row.
		await page.goto(`${address}/projects/ATL/issues/file:ATL-50-broken.md`);
		await shows(
			page,
			`document.querySelector("aside")?.textContent.includes("Frontmatter YAML")`,
			10_000,
		);

		// Each project shows its own issues.
		await page.goto(`${address}/projects/STU`);
		await page.waitForSelector('[data-issue="STU-1"]');
		expect(await rowKeys(page)).toStrictEqual(["STU-1"]);
		expect(requests.filter((url) => url.startsWith("pageerror"))).toStrictEqual([]);
	}, 60_000);

	it("follows changes from the CLI, MCP and an editor within two seconds, without a reload", async () => {
		const { m, atlas, page } = await signedIn();
		const issues = join(atlas, ".shipfr/issues");
		await page.click('[data-issue="ATL-31"]');
		await page.waitForSelector('aside[aria-label="Issue"] article');
		await mark(page);

		// CLI edit with the detail open: the row moves group, and the detail follows.
		expect(shipfr(["issue", "edit", "ATL-31", "--status", "review"], atlas, m).code).toBe(0);
		await shows(page, `${groupOf("ATL-31")}?.startsWith("Review")`);
		await shows(
			page,
			`[...document.querySelectorAll("aside dd")][0]?.textContent.includes("Review")`,
		);

		// CLI create: a new row.
		expect(
			shipfr(["issue", "create", "--title", "Add a map to the trip page"], atlas, m).code,
		).toBe(0);
		await shows(page, `${rowText("ATL-52")}.includes("Add a map to the trip page")`);

		// MCP edit.
		const shown = JSON.parse(
			shipfr(["issue", "show", "ATL-9", "--json"], atlas, m).stdout,
		) as Envelope<IssueShow>;
		if (!shown.ok) throw new Error(JSON.stringify(shown.error));
		const result = (await mcpCall(m, atlas, "issue_edit", {
			ref: "ATL-9",
			expected_revision: shown.data.issue.revision,
			title: "Write the README and the quick start",
		})) as { isError?: boolean };
		expect(result.isError).toBeUndefined();
		await shows(page, `${rowText("ATL-9")}.includes("Write the README and the quick start")`);

		// An editor's save, then a rename that keeps the ID.
		const file43 = join(issues, "ATL-43-show-trip-dates-in-the-header.md");
		writeFileSync(
			file43,
			readFileSync(file43, "utf8").replace(
				"Show trip dates in the header",
				"Show trip dates and times",
			),
		);
		await shows(page, `${rowText("ATL-43")}.includes("Show trip dates and times")`);
		renameSync(file43, join(issues, "ATL-43-trip-dates.md"));
		// The row stays under its ID once the rename is picked up (the old name is gone, the new one read).
		await new Promise((resolve) => setTimeout(resolve, 500));
		await shows(page, `${rowText("ATL-43")}.includes("Show trip dates and times")`);

		// A delete with its detail open: the row goes, and the detail says so. The file is one ShipFR didn't create: on
		// macOS a file made by `createFile`'s hard link and unchanged since gets no watch event when deleted (FSEvents),
		// so that case shows at the next change or sweep (a known limit, recorded on SHIP-11.5).
		await page.click('[data-issue="ATL-41"]');
		await page.waitForSelector('aside[aria-label="Issue"] article');
		rmSync(join(issues, "ATL-41-plan-the-trip-page.md"));
		await shows(page, `!document.querySelector('[data-issue="ATL-41"]')`);
		await shows(
			page,
			`document.querySelector("aside")?.textContent.includes("ATL-41 is no longer in Atlas")`,
		);

		await stillSamePage(page);
	}, 60_000);
});
