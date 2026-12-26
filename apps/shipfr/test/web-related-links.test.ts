import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { openProperty } from "./issue-harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// ADR 0031 in a real browser (web-harness.ts): related issues and a duplicate are added and removed from the issue
// page and from the command palette, across projects too; each link shows on both issues, and axe's WCAG 2.2 AA rules
// hold in light and dark.

const ISSUES = join(".shipfr", "issues");
const WEB_UID = "019b3fa1-2ce8-7000-8000-000000000200";
const WEB_7 = "019b3fa1-2ce8-7000-8000-000000000207";
const ATL_43 = join(ISSUES, "ATL-43-show-trip-dates-in-the-header.md");

async function open(
	colorScheme: "light" | "dark",
): Promise<{ page: Page; origin: string; atlas: string }> {
	const m = machine();
	const atlas = m.project("atlas");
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
	return { page, origin: new URL(page.url()).origin, atlas };
}

const list = (kind: string) =>
	`document.querySelector('[data-issue-page] [data-issue-links="${kind}"]')`;
const rows = (page: Page, kind: string): Promise<string[]> =>
	js<string[]>(
		page,
		`[...(${list(kind)}?.querySelectorAll("li") ?? [])].map((li) => li.innerText.replace(/\\s+/g, " ").trim())`,
	);

const FIELD = { related: "Relate to an issue", duplicate: "Mark a duplicate of" } as const;

/** Opens the field from Add property, then names the issue in it. */
async function add(page: Page, field: keyof typeof FIELD, ref: string): Promise<void> {
	const label = FIELD[field];
	await openProperty(page, field);
	await page.fill(`[data-issue-page] [data-link-add="${label}"]`, ref);
	await page.press(`[data-issue-page] [data-link-add="${label}"]`, "Enter");
}

describe.skipIf(browser === null)("related issues and duplicates on the issue page", () => {
	it.each(["light", "dark"] as const)(
		"relates ATL-43 to WEB-7, removes it from WEB-7's side, and closes it as a duplicate (%s)",
		async (scheme) => {
			const { page, origin, atlas } = await open(scheme);
			await page.goto(`${origin}/projects/ATL/issues/ATL-43`);
			await shows(page, `document.querySelector("[data-issue-page] [data-add-property]") !== null`);
			const found = await axeViolations(page);
			expect(found.map((v) => `${v.impact} ${v.rule}: ${v.targets.join(", ")}`)).toStrictEqual([]);

			await add(page, "related", "WEB-7");
			await shows(page, `${list("related")}?.querySelectorAll("li").length === 1`);
			expect(await rows(page, "related")).toStrictEqual(["WEB WEB-7 In Progress"]);
			expect(readFileSync(join(atlas, ATL_43), "utf8")).toContain(
				`related:\n  - project_uid: ${WEB_UID}\n    issue_uid: ${WEB_7}\n`,
			);

			// WEB-7 lists ATL-43, and removing it there writes ATL-43, which holds the link.
			await page.click(
				`[data-issue-page] [data-issue-links="related"] [data-cross-project="WEB"] a`,
			);
			await page.waitForURL(`${origin}/projects/${WEB_UID}/issues/WEB-7`);
			await shows(page, `${list("related")}?.querySelector('[data-cross-project="ATL"]') != null`);
			expect(await rows(page, "related")).toStrictEqual(["ATL ATL-43 To Do"]);
			await page.click('[data-issue-page] [data-link-remove="Remove ATL-43"]');
			await shows(page, `${list("related")} === null`);
			expect(readFileSync(join(atlas, ATL_43), "utf8")).toContain("related: null\n");

			// Marking it a duplicate moves it to Canceled in the same write.
			await page.goto(`${origin}/projects/ATL/issues/ATL-43`);
			await shows(page, `document.querySelector("[data-issue-page] [data-add-property]") !== null`);
			await add(page, "duplicate", "WEB-7");
			await shows(page, `${list("duplicate-of")}?.querySelectorAll("li").length === 1`);
			expect(await rows(page, "duplicate-of")).toStrictEqual(["WEB WEB-7 In Progress"]);
			const text = readFileSync(join(atlas, ATL_43), "utf8");
			expect(text).toContain("status: canceled\n");
			expect(text).toContain(`duplicate_of: { project_uid: ${WEB_UID}, issue_uid: ${WEB_7} }\n`);
			// Clearing it keeps the status.
			await page.click('[data-issue-page] [data-link-remove="Remove WEB-7"]');
			await shows(page, `${list("duplicate-of")} === null`);
			expect(readFileSync(join(atlas, ATL_43), "utf8")).toContain("duplicate_of: null\n");
			expect(readFileSync(join(atlas, ATL_43), "utf8")).toContain("status: canceled\n");
		},
	);

	it("relates, unrelates, marks and clears a duplicate from the command palette", async () => {
		const { page, origin, atlas } = await open("light");
		await page.goto(`${origin}/projects/ATL/issues/ATL-42`);
		await shows(page, `document.querySelector("[data-issue-page] [data-add-property]") !== null`);
		const INPUT = "[data-palette-input]";
		const command = async (words: string, id: string): Promise<void> => {
			await page.keyboard.press("Control+k");
			await shows(page, `document.activeElement?.hasAttribute("data-palette-input")`);
			await page.type(INPUT, words);
			await shows(
				page,
				`document.querySelector("[data-palette-item][data-active]")?.dataset.paletteItem === "command:${id}"`,
			);
			await page.keyboard.press("Enter");
		};
		await command("relate to issue", "issue.relate");
		await shows(page, `document.querySelector('[data-palette-item^="choice:relate:"]') !== null`);
		await page.type(INPUT, "WEB-7");
		await shows(
			page,
			`document.querySelector('[data-palette-item="choice:relate:WEB-7"]') !== null`,
		);
		await page.keyboard.press("Enter");
		await shows(page, `${list("related")}?.querySelectorAll("li").length === 1`);
		expect(await rows(page, "related")).toStrictEqual(["WEB WEB-7 In Progress"]);
		const file = join(atlas, ISSUES, "ATL-42-add-email-sign-in.md");
		expect(readFileSync(file, "utf8")).toContain(`issue_uid: ${WEB_7}`);

		await command("remove related", "issue.unrelate");
		await shows(page, `document.querySelector('[data-palette-item^="choice:unrelate:"]') !== null`);
		await page.keyboard.press("Enter");
		await shows(page, `${list("related")} === null`);
		expect(readFileSync(file, "utf8")).not.toContain(WEB_7);

		// Mark as duplicate, keeping its status: To Do stays.
		const mapping = `duplicate_of: { project_uid: ${WEB_UID}, issue_uid: ${WEB_7} }\n`;
		await command("duplicate keep status", "issue.duplicate.keep");
		await shows(
			page,
			`document.querySelector('[data-palette-item^="choice:duplicate-keep:"]') !== null`,
		);
		await page.type(INPUT, "WEB-7");
		await shows(
			page,
			`document.querySelector('[data-palette-item="choice:duplicate-keep:WEB-7"]') !== null`,
		);
		await page.keyboard.press("Enter");
		await shows(page, `${list("duplicate-of")}?.querySelectorAll("li").length === 1`);
		expect(await rows(page, "duplicate-of")).toStrictEqual(["WEB WEB-7 In Progress"]);
		expect(readFileSync(file, "utf8")).toContain(mapping);
		expect(readFileSync(file, "utf8")).toContain("status: todo\n");

		// Not a duplicate clears it, and the status stays.
		await command("not a duplicate", "issue.duplicate.clear");
		await shows(page, `${list("duplicate-of")} === null`);
		expect(readFileSync(file, "utf8")).toContain("duplicate_of: null\n");
		expect(readFileSync(file, "utf8")).toContain("status: todo\n");

		// Mark as duplicate of moves it to Canceled in the same write.
		await command("mark as duplicate of", "issue.duplicate");
		await shows(
			page,
			`document.querySelector('[data-palette-item^="choice:duplicate:"]') !== null`,
		);
		await page.type(INPUT, "WEB-7");
		await shows(
			page,
			`document.querySelector('[data-palette-item="choice:duplicate:WEB-7"]') !== null`,
		);
		await page.keyboard.press("Enter");
		await shows(page, `${list("duplicate-of")}?.querySelectorAll("li").length === 1`);
		expect(readFileSync(file, "utf8")).toContain(mapping);
		expect(readFileSync(file, "utf8")).toContain("status: canceled\n");
	});
});
