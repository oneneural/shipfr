import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// ADR 0013 and ADR 0031 in a real browser (web-harness.ts): the issue page lists what an issue waits on and blocks in
// another registered project, with the project's key, a badge per disclosure and a link into the other project; axe's
// WCAG 2.2 AA rules hold in light and dark.

const ISSUES = join(".shipfr", "issues");
const ATL_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const WEB_UID = "019b3fa1-2ce8-7000-8000-000000000200";
const LOST_UID = "019b3fa1-2ce8-7000-8000-000000000400";
const WEB_7 = "019b3fa1-2ce8-7000-8000-000000000207";

async function open(colorScheme: "light" | "dark"): Promise<{ page: Page; origin: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	// ATL-43 waits on WEB-7 and on an issue in a project not registered here.
	const atl43 = join(atlas, ISSUES, "ATL-43-show-trip-dates-in-the-header.md");
	const text = readFileSync(atl43, "utf8");
	const close = text.indexOf("\n---\n", 4) + 1;
	writeFileSync(
		atl43,
		`${text.slice(0, close)}blocked_by:\n  - project_uid: ${WEB_UID}\n    issue_uid: ${WEB_7}\n  - { project_uid: ${LOST_UID}, issue_uid: 019b3fa1-2ce8-7000-8000-000000000401 }\n${text.slice(close)}`,
	);
	const web = m.folder(join("dev", "web"));
	mkdirSync(join(web, ISSUES), { recursive: true });
	writeFileSync(
		join(web, ".shipfr", "project.md"),
		`---\nschema_version: 1\nuid: "${WEB_UID}"\nkey: "WEB"\nname: "Atlas web"\n---\n\nAtlas web overview.\n`,
	);
	writeFileSync(
		join(web, ISSUES, "WEB-7-sign-in-page.md"),
		`---\nschema_version: 1\nuid: "${WEB_7}"\nid: "WEB-7"\nproject_uid: "${WEB_UID}"\ntitle: "Sign-in page"\nstatus: in_progress\ncreated_at: "2026-11-29T10:00:00Z"\n---\n\nThe sign-in page.\n`,
	);
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["project", "add"], web, m).code).toBe(0);
	await startService(m);
	const opened = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!opened.ok) throw new Error(JSON.stringify(opened.error));
	const context = await (browser as Browser).newContext({
		viewport: { width: 1440, height: 900 },
		colorScheme,
	});
	onTestFinished(() => context.close());
	const page = await context.newPage();
	await page.goto(opened.data.url);
	await page.waitForSelector('[data-issue="ATL-43"]');
	return { page, origin: new URL(page.url()).origin };
}

const waitsOn = `document.querySelector('[data-issue-page] [data-issue-links="blocked-by"]')`;
const blocks = `document.querySelector('[data-issue-page] [data-issue-links="blocks"]')`;

describe.skipIf(browser === null)("dependencies across projects on the issue page", () => {
	it.each(["light", "dark"] as const)(
		"shows WEB-7 with its project, discloses an unregistered project, and links into the other project (%s)",
		async (scheme) => {
			const { page, origin } = await open(scheme);
			await page.goto(`${origin}/projects/ATL/issues/ATL-43`);
			await shows(page, `${waitsOn}?.querySelectorAll("li").length === 2`);
			const rows = await js<string[]>(
				page,
				`[...${waitsOn}.querySelectorAll("li")].map((li) => li.innerText.replace(/\\s+/g, " ").trim())`,
			);
			expect(rows).toStrictEqual([
				"WEB WEB-7 In Progress",
				"Other project 019b3fa1-2ce8-7000-8000-000000000401 Project not registered",
			]);
			expect(
				await js(
					page,
					`${waitsOn}.querySelector('[data-cross-project="WEB"] a').getAttribute("href")`,
				),
			).toBe(`/projects/${WEB_UID}/issues/WEB-7`);
			expect(
				await js(page, `${waitsOn}.querySelector('[data-disclosure]').dataset.disclosure`),
			).toBe("not_registered");
			const found = await axeViolations(page);
			expect(found.map((v) => `${v.impact} ${v.rule}: ${v.targets.join(", ")}`)).toStrictEqual([]);

			// The link opens WEB-7 in its own project, which lists ATL-43 under Blocks.
			await page.click(`[data-cross-project="WEB"] a`);
			await page.waitForURL(`${origin}/projects/${WEB_UID}/issues/WEB-7`);
			await shows(page, `${blocks}?.querySelector('[data-cross-project="ATL"]') != null`);
			expect(await js(page, `${blocks}.innerText.replace(/\\s+/g, " ").trim()`)).toBe(
				"ATL ATL-43 To Do",
			);
			expect(
				await js(
					page,
					`${blocks}.querySelector('[data-cross-project="ATL"] a').getAttribute("href")`,
				),
			).toBe(`/projects/${ATL_UID}/issues/ATL-43`);
		},
	);
});
