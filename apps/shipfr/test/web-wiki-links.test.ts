import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser } from "playwright-core";
import { describe, expect, it } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { revisionNow, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// ADR 0027, wiki links (SHIP-330.2): a document's and an issue's wiki links render as links to the document they name,
// opened in the app at the section's heading; one that names no document, or several, is marked text that says why;
// one in code stays as written. The target document lists the linking one under Linked from. Light and dark, with axe.

const INDEX =
	"# Atlas docs\r\n\r\nPer [[decision-3]], tag as [[Releasing#Tags|the tags say]].\r\n\r\nSee [[nothing here]] and `[[releasing]]`.\r\n";

describe.skipIf(browser === null)("wiki links in the browser (SHIP-330.2)", () => {
	it("open the document they name, mark a broken one, and count as Linked from, in light and dark", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const docs = join(atlas, "docs");
		mkdirSync(join(docs, "decisions"), { recursive: true });
		writeFileSync(
			join(docs, "decisions", "decision-3-sessions.md"),
			"---\nid: decision-3\ntitle: Sessions\nstatus: accepted\n---\n\n# Sessions\n",
		);
		writeFileSync(
			join(docs, "releasing.md"),
			`# Releasing\n\n${"Steps.\n\n".repeat(40)}## Tags\n\nAnnotated.\n`,
		);
		writeFileSync(join(docs, "index.md"), INDEX);
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
		const bodyFile = join(m.home, "body.md");
		writeFileSync(bodyFile, "Ship it by [[docs/releasing.md|the release steps]].\n");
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
		const wikis = `[...document.querySelectorAll("[data-doc-body] [data-wiki-link]")].map((a) => a.getAttribute("href") + " " + a.textContent)`;

		for (const theme of ["light", "dark"] as const) {
			await page.emulateMedia({ colorScheme: theme });
			await page.goto(url("/projects/ATL/docs/docs/index.md"));
			await page.waitForSelector("[data-doc-body] [data-wiki-link]");
			await shows(
				page,
				theme === "dark"
					? `document.documentElement.classList.contains("dark")`
					: `!document.documentElement.classList.contains("dark")`,
			);
			await shows(page, `document.querySelector("[data-wiki-broken]") !== null`);
			expect(await js(page, wikis), theme).toStrictEqual([
				"/projects/ATL/docs/docs/decisions/decision-3-sessions.md decision-3",
				"/projects/ATL/docs/docs/releasing.md#tags the tags say",
			]);
			expect(
				await js(
					page,
					`[...document.querySelectorAll("[data-wiki-broken]")].map((s) => s.dataset.wikiBroken + " " + s.title)`,
				),
			).toStrictEqual(["missing No document of this project is “nothing here”."]);
			expect(await js(page, `document.querySelector("[data-doc-body] code").textContent`)).toBe(
				"[[releasing]]",
			);
			const found = await axeViolations(page);
			expect(
				found.map((v) => `${v.impact} ${v.rule} (${v.help}): ${v.targets.join(", ")}`),
				theme,
			).toStrictEqual([]);

			// The link opens the document in the app, at the section's heading, and that document lists this one.
			await page.click('[data-wiki-link="Releasing"]');
			await shows(page, `location.pathname === "/projects/ATL/docs/docs/releasing.md"`);
			expect(await js(page, "location.hash")).toBe("#tags");
			await shows(
				page,
				`(() => { const r = document.getElementById("md-tags")?.getBoundingClientRect(); return r !== undefined && r.top >= 0 && r.top < innerHeight; })()`,
			);
			await page.waitForSelector('[data-linked-from-doc="docs/index.md"]');
			expect(
				await js(
					page,
					`[...document.querySelectorAll("[data-linked-issue]")].map((a) => a.dataset.linkedIssue)`,
				),
			).toStrictEqual(["ATL-42"]);
		}

		// An issue body's wiki link opens the document too.
		await page.goto(url("/projects/ATL/issues/ATL-42"));
		await page.waitForSelector("[data-wiki-link]");
		expect(
			await js(
				page,
				`[...document.querySelectorAll("[data-wiki-link]")].map((a) => a.getAttribute("href") + " " + a.textContent)`,
			),
		).toStrictEqual(["/projects/ATL/docs/docs/releasing.md the release steps"]);
		await page.click('[data-wiki-link="docs/releasing.md"]');
		await shows(page, `location.pathname === "/projects/ATL/docs/docs/releasing.md"`);
		expect(errors).toStrictEqual([]);
		await context.close();
	});
});
