import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser } from "playwright-core";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, showsFileChange } from "./web-harness.ts";

// SHIP-13.5 AC5: an open document follows its file on disk. The service reports a change in a mounted folder as a
// `document.changed` event (SHIP-13.12), which refreshes the project's queries, so the page and the tree change
// without a reload, and a document deleted while open says it is gone. Each change is made outside ShipFR and reaches
// the page through a file event, so this file runs in the shipfr-watch project (vitest.config.ts).

describe.skipIf(browser === null)("a document follows its file on disk (SHIP-13.5)", () => {
	it("shows an edit within two seconds, adds a new document to the tree, and says a deleted one is gone", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const guides = join(atlas, "docs", "guides");
		mkdirSync(guides, { recursive: true });
		const file = join(guides, "recovery.md");
		writeFileSync(file, "# Import recovery\n\nThe first version.\n");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
		await startService(m);
		const open = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!open.ok) throw new Error(JSON.stringify(open.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
		});
		const page = await context.newPage();
		await page.goto(open.data.url);
		await page.waitForSelector('[data-issue="ATL-42"]');
		await page.goto(new URL("/projects/ATL/docs/docs/guides/recovery.md", page.url()).href);
		await page.waitForSelector("[data-doc-body] h1");
		const body = `document.querySelector("[data-doc-body]")`;
		expect(await js(page, `${body}.textContent.includes("The first version.")`)).toBe(true);

		// An edit by any editor shows in place: the text, the title in the breadcrumb, without a reload.
		writeFileSync(file, "# Import recovery, revised\n\nThe second version.\n");
		await showsFileChange(page, `${body}?.textContent.includes("The second version.")`);
		expect(await js(page, `${body}.querySelector("h1").textContent`)).toBe(
			"Import recovery, revised",
		);

		// A new document joins the tree.
		writeFileSync(join(guides, "format.md"), "# Import format\n");
		await showsFileChange(
			page,
			`document.querySelector('[data-doc="docs/guides/format.md"]') !== null`,
		);

		// Deleted while open: the page says it is gone, and the tree drops it.
		rmSync(file);
		await showsFileChange(
			page,
			`document.querySelector("[data-doc-notice]")?.textContent.includes("docs/guides/recovery.md is no longer in Atlas")`,
		);
		expect(
			await js(page, `document.querySelector('[data-doc="docs/guides/recovery.md"]') === null`),
		).toBe(true);
		await context.close();
	});
});
