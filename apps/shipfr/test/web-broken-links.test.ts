import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser } from "playwright-core";
import { describe, expect, it } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { revisionNow, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows, showsLive } from "./web-harness.ts";

// SHIP-330.3, ADR 0027: the web shows a document's broken and ambiguous links among its problems, with the line, why,
// and the candidates; and the docs view lists every one of the project's, by file and line, opening each file and
// each candidate. A fix made outside ShipFR shows live. Light and dark, with axe.

const INDEX = [
	"---",
	"title: Atlas docs",
	"---",
	"",
	"# Atlas docs",
	"",
	"Read [the spec](spec.md), [the old one](gone.md) and [sessions](ADR/0001-sessions.md).",
	"See [[guide]] and [[decision-9]].",
	"",
].join("\n");

describe.skipIf(browser === null)("broken links in the browser (SHIP-330.3)", () => {
	it("are problems on the document and a project-wide list, in light and dark", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const docs = join(atlas, "docs");
		mkdirSync(join(docs, "adr"), { recursive: true });
		mkdirSync(join(docs, "old"));
		writeFileSync(join(docs, "spec.md"), "# Sign-in spec\n");
		writeFileSync(join(docs, "adr", "0001-sessions.md"), "# Sessions\n");
		writeFileSync(join(docs, "guide.md"), "# Guide\n");
		writeFileSync(join(docs, "old", "guide.md"), "# Old guide\n");
		writeFileSync(join(docs, "index.md"), INDEX);
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
		const bodyFile = join(m.home, "body.md");
		writeFileSync(bodyFile, "Follow [the plan](docs/plan.md).\n");
		const read = revisionNow("issue", "ATL-42", atlas, m);
		const edit = ["issue", "edit", "ATL-42", "--body-file", bodyFile, "--expected-revision", read];
		expect(shipfr(edit, atlas, m).code).toBe(0);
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
		page.on("console", (message) => {
			if (message.type() === "error") errors.push(message.text());
		});
		page.on("pageerror", (error) => errors.push(error.message));
		await page.goto(open.data.url);
		await page.waitForSelector('[data-issue="ATL-42"]');
		const url = (path: string): string => new URL(path, page.url()).href;
		const violations = async (theme: string): Promise<void> => {
			const found = await axeViolations(page);
			expect(
				found.map((v) => `${v.impact} ${v.rule} (${v.help}): ${v.targets.join(", ")}`),
				theme,
			).toStrictEqual([]);
		};

		for (const theme of ["light", "dark"] as const) {
			await page.emulateMedia({ colorScheme: theme });

			// The document: each link problem among its problems, at its file line.
			await page.goto(url("/projects/ATL/docs/docs/index.md"));
			await page.waitForSelector('section[aria-label="Problems"]');
			await shows(
				page,
				theme === "dark"
					? `document.documentElement.classList.contains("dark")`
					: `!document.documentElement.classList.contains("dark")`,
			);
			expect(
				await js(
					page,
					`[...document.querySelectorAll('section[aria-label="Problems"] li')].map((li) => li.textContent)`,
				),
				theme,
			).toStrictEqual([
				"The link docs/gone.md names no document: there is no docs/gone.md. (line 7)",
				"The link docs/ADR/0001-sessions.md names no document: it differs from docs/adr/0001-sessions.md only in case, and a link must match a path exactly. (line 7)",
				"The link [[guide]] names more than one document: docs/guide.md, docs/old/guide.md. Link one by its path. (line 8)",
				"The link [[decision-9]] names no document: no document has the record ID decision-9. (line 8)",
			]);
			await shows(
				page,
				`document.querySelector("[data-broken-links-entry]")?.dataset.brokenLinksEntry === "5"`,
			);
			await violations(theme);

			// The project's list: by file and line, with why, or the candidates.
			await page.click("[data-broken-links-entry]");
			await shows(page, `location.pathname === "/projects/ATL/docs/links"`);
			await page.waitForSelector("[data-broken-links-file]");
			expect(
				await js(
					page,
					`[...document.querySelectorAll("[data-broken-links-file]")].map((f) => f.dataset.brokenLinksFile + ": " + [...f.querySelectorAll("[data-broken-link]")].map((l) => l.dataset.brokenLink + " " + l.dataset.linkState).join(" | "))`,
				),
				theme,
			).toStrictEqual([
				".shipfr/issues/ATL-42-add-email-sign-in.md: docs/plan.md unresolved",
				"docs/index.md: docs/gone.md unresolved | docs/ADR/0001-sessions.md unresolved | [[guide]] ambiguous | [[decision-9]] unresolved",
			]);
			expect(
				await js(page, `document.querySelector("[data-broken-links-summary]").textContent`),
			).toBe("6 links checked in 5 documents and 5 issues: 4 broken, 1 ambiguous.");
			expect(
				await js(page, `document.querySelector('[data-broken-link="[[guide]]"]').textContent`),
			).toContain("Names more than one document: docs/guide.md, docs/old/guide.md");
			expect(await js(page, "document.title")).toBe("Broken links · ShipFR");
			await violations(theme);

			// A candidate opens its document; the issue's file opens the issue.
			await page.click('[data-broken-link="[[guide]]"] a[href$="/docs/old/guide.md"]');
			await shows(page, `location.pathname === "/projects/ATL/docs/docs/old/guide.md"`);
			await page.goBack();
			await page.waitForSelector("[data-broken-links-file]");
			await page.click('[data-broken-links-file=".shipfr/issues/ATL-42-add-email-sign-in.md"] > a');
			await shows(page, `location.pathname === "/projects/ATL/issues/ATL-42"`);
		}

		// Fixed outside ShipFR: the list follows live.
		await page.goto(url("/projects/ATL/docs/links"));
		await page.waitForSelector("[data-broken-links-file]");
		writeFileSync(join(docs, "gone.md"), "# Back\n");
		await showsLive(page, `document.querySelector('[data-broken-link="docs/gone.md"]') === null`);
		expect(
			await js(
				page,
				`document.querySelector("[data-broken-links-entry]").dataset.brokenLinksEntry`,
			),
		).toBe("4");
		expect(errors).toStrictEqual([]);
		await context.close();
	});
});
