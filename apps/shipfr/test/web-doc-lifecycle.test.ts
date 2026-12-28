import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { revisionNow, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-330.4: a document's lifecycle in the rail (ADR 0027). Type, status, owner and supersession are picked or typed
// and written one key at a time, a document without frontmatter gets a block with every other byte kept, a review is
// marked and shows "changed since" after a body edit from the CLI, and a read-only mount shows only what it has. In
// light and dark, with axe.

const PLAIN = "﻿# Plain\r\n\r\nNo frontmatter.\r\n";

const property = (key: string): string =>
	`document.querySelector('[data-property="lifecycle:${key}"] dd')?.textContent.trim()`;

async function pick(page: Page, field: string, typed: string): Promise<void> {
	await page.click(`[data-property="lifecycle:${field}"] [data-edit="${field}"]`);
	await page.waitForSelector(`[data-picker="${field}"]`);
	// The popover moves focus into its field as it opens; a key before that would go to the page.
	await shows(page, `document.activeElement?.matches('[data-picker="${field}"] input')`);
	await page.keyboard.type(typed);
	await page.keyboard.press("Enter");
	await shows(page, `document.querySelector('[data-picker="${field}"]') === null`);
}

describe.skipIf(browser === null)("a document's lifecycle in the browser (SHIP-330.4)", () => {
	it("sets, reviews and clears a lifecycle, adds frontmatter only when asked, and is read-only where the mount is, in light and dark", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		mkdirSync(join(atlas, "docs"), { recursive: true });
		mkdirSync(join(atlas, "archive"), { recursive: true });
		const plain = join(atlas, "docs", "plain.md");
		writeFileSync(plain, PLAIN);
		writeFileSync(join(atlas, "docs", "spec-v2.md"), "# Spec, again\n");
		writeFileSync(
			join(atlas, "archive", "old.md"),
			"---\ntype: runbook\nowner: grace\n---\n# Old\n\nKept.\n",
		);
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
		expect(shipfr(["doc", "mount", "archive"], atlas, m).code).toBe(0);
		const descriptor = join(atlas, ".shipfr", "project.md");
		writeFileSync(
			descriptor,
			readFileSync(descriptor, "utf8").replace(
				"    path: archive\n",
				"    path: archive\n    editable: false\n",
			),
		);
		await startService(m);
		const open = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!open.ok) throw new Error(JSON.stringify(open.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
		});
		const page = await context.newPage();
		const errors: string[] = [];
		page.on("pageerror", (error) => errors.push(error.message));
		await page.goto(open.data.url);
		await page.waitForSelector('[data-issue="ATL-42"]');
		const docUrl = (path: string): string => new URL(`/projects/ATL/docs/${path}`, page.url()).href;

		// Light: a document without frontmatter shows the group with nothing set; a type picked writes a new block.
		await page.emulateMedia({ colorScheme: "light" });
		await page.goto(docUrl("docs/plain.md"));
		await page.waitForSelector('[data-property="lifecycle:type"]');
		expect(await js(page, property("type"))).toBe("None");
		expect(
			await js(page, `document.querySelector("[data-review-state]").dataset.reviewState`),
		).toBe("none");
		await pick(page, "type", "guide");
		await shows(page, `${property("type")} === "guide"`);
		expect(readFileSync(plain, "utf8")).toBe(`﻿---\r\ntype: guide\r\n---\r\n${PLAIN.slice(1)}`);

		// Typed values that aren't suggested; a successor picked by path, with a link to it.
		await pick(page, "owner", "ada");
		await shows(page, `${property("owner")} === "ada"`);
		await pick(page, "status", "in review");
		await shows(page, `${property("status")} === "in review"`);
		await pick(page, "superseded_by", "docs/spec-v2.md");
		await shows(
			page,
			`document.querySelector('[data-edit="superseded_by"]')?.textContent.trim() === "docs/spec-v2.md"`,
		);
		await page.waitForSelector('[data-successor="docs/spec-v2.md"]');
		expect(readFileSync(plain, "utf8")).toBe(
			`﻿---\r\ntype: guide\r\nowner: ada\r\nstatus: in review\r\nsuperseded_by: docs/spec-v2.md\r\n---\r\n${PLAIN.slice(1)}`,
		);
		// The lifecycle keys are not listed again among the other properties.
		expect(await js(page, `document.querySelector('[data-property="fm:type"]') === null`)).toBe(
			true,
		);

		// Mark reviewed, then a body edit from the CLI makes it "changed since".
		await page.click("[data-mark-reviewed]");
		await shows(
			page,
			`document.querySelector("[data-review-state]").dataset.reviewState === "current"`,
		);
		expect(readFileSync(plain, "utf8")).toMatch(
			/reviewed_at: "\d{4}-\d{2}-\d{2}"\r\nreviewed_revision: sha256:[0-9a-f]{64}\r\n/,
		);
		const body = join(m.root, "body.md");
		writeFileSync(body, "# Plain\n\nChanged.\n");
		const read = revisionNow("doc", "docs/plain.md", atlas, m);
		const update = ["doc", "update", "docs/plain.md", "--body-file", body];
		expect(shipfr([...update, "--expected-revision", read], atlas, m).code).toBe(0);
		await shows(
			page,
			`document.querySelector("[data-review-state]").dataset.reviewState === "changed"`,
		);
		expect(await js(page, property("review"))).toContain("changed since");
		expect(await axeViolations(page)).toStrictEqual([]);

		// Dark: the picker open is scanned too; None clears a key, Clear review clears both review keys.
		await page.emulateMedia({ colorScheme: "dark" });
		await shows(page, `document.documentElement.classList.contains("dark")`);
		await page.click('[data-property="lifecycle:owner"] [data-edit="owner"]');
		await page.waitForSelector('[data-picker="owner"]');
		expect(await axeViolations(page)).toStrictEqual([]);
		await page.click('[data-picker="owner"] [data-option=""]');
		await shows(page, `${property("owner")} === "None"`);
		await page.click("[data-clear-review]");
		await shows(
			page,
			`document.querySelector("[data-review-state]").dataset.reviewState === "none"`,
		);
		const cleared = readFileSync(plain, "utf8");
		expect(cleared).toContain("owner: null\r\n");
		expect(cleared).toContain("reviewed_at: null\r\nreviewed_revision: null\r\n");
		expect(await axeViolations(page)).toStrictEqual([]);

		// A file changed since the page showed it: the write is refused with a notice, nothing overwritten.
		await page.click('[data-property="lifecycle:type"] [data-edit="type"]');
		await page.waitForSelector('[data-picker="type"]');
		await shows(page, `document.activeElement?.matches('[data-picker="type"] input')`);
		const byHand = readFileSync(plain, "utf8").replace("type: guide", "type: spec");
		writeFileSync(plain, byHand);
		await page.keyboard.type("runbook");
		await page.keyboard.press("Enter");
		await page.waitForSelector("[data-lifecycle-notice]");
		expect(readFileSync(plain, "utf8")).toBe(byHand);
		await shows(page, `${property("type")} === "spec"`);

		// A read-only mount: only the keys it has, as text, with no picker and no review buttons.
		await page.goto(docUrl("archive/old.md"));
		await page.waitForSelector('[data-property="lifecycle:type"]');
		expect(await js(page, property("type"))).toBe("runbook");
		expect(await js(page, property("owner"))).toBe("grace");
		expect(
			await js(
				page,
				`document.querySelector('[data-property="lifecycle:status"]') === null && document.querySelector("[data-edit]") === null && document.querySelector("[data-mark-reviewed]") === null`,
			),
		).toBe(true);
		expect(await axeViolations(page)).toStrictEqual([]);
		expect(errors).toStrictEqual([]);
		await context.close();
	});
});
