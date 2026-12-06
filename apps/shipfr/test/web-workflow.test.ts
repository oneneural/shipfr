import type { Envelope, IssueShow, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, mcpCall, shows, showsLive } from "./web-harness.ts";

// SHIP-271.7: a project on the software preset (ADR 0012) in a real browser (web-harness.ts), against the built binary
// and web build. The list shows the workflow's labels in its order, a blocked badge with its type and criteria
// progress, and filters by state and blocked; the issue page shows each criterion with its box, ID and removed state,
// the block's note, owner and next action, and what the issue waits on and blocks. Changes from the CLI and MCP go
// through the service, which streams them, so every live wait is the 2 s budget (`showsLive`) and no file event is needed.
// A wait after the page's own click or load is an arrival check (`shows`).

/** Atlas on the software preset: its To Do issues mapped to Ready. ATL-42 is blocked (no type) and waits on ATL-31. */
async function softwareAtlas(): Promise<{ m: Machine; atlas: string; page: Page }> {
	const m = machine();
	const atlas = m.project("atlas");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["workflow", "use", "software", "--map", "todo=ready"], atlas, m).code).toBe(0);
	await startService(m);
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));
	const context = await (browser as Browser).newContext({ viewport: { width: 1440, height: 900 } });
	onTestFinished(() => context.close());
	const page = await context.newPage();
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	return { m, atlas, page };
}

/** An element's text without its icons' titles (a status icon's `<title>` names the state). */
const plain = (element: string): string =>
	`((e) => { if (!e) return ""; const c = e.cloneNode(true); c.querySelectorAll("svg").forEach((s) => s.remove()); return c.textContent; })(${element})`;
const row = (ref: string): string => `document.querySelector('[data-issue="${ref}"]')`;
const rowText = (ref: string): string => `(${row(ref)}?.textContent ?? "")`;
const groupLabels = `[...document.querySelectorAll("[data-issue-list] section h2")].map((h) => h.childNodes[1]?.textContent)`;
const rows = `[...document.querySelectorAll("[data-issue]")].map((r) => r.dataset.issue)`;
const page$ = "document.querySelector('[data-issue-page]')";
const rail = `(${page$}?.querySelector('[aria-label="Properties"]')?.textContent ?? "")`;
const criterion = (id: string): string => `${page$}?.querySelector('[data-criterion="${id}"]')`;

function revisionOf(m: Machine, atlas: string, ref: string): string {
	const shown = JSON.parse(
		shipfr(["issue", "show", ref, "--json"], atlas, m).stdout,
	) as Envelope<IssueShow>;
	if (!shown.ok) throw new Error(JSON.stringify(shown.error));
	return shown.data.issue.revision ?? "";
}

describe.skipIf(browser === null)("workflows, blocks and criteria in the web (SHIP-271.7)", () => {
	it("lists the software preset's states in order, filters by state and blocked, and follows changes live", async () => {
		const { m, atlas, page } = await softwareAtlas();

		expect(await js<string[]>(page, groupLabels)).toStrictEqual([
			"Ready",
			"In Progress",
			"Review",
			"Done",
		]);
		// A v1 block without a type, and ATL-42's two ID-less criteria, none checked.
		expect(await js<string>(page, rowText("ATL-42"))).toContain("Blocked");
		expect(await js<string>(page, rowText("ATL-42"))).not.toContain("Blocked · ");
		expect(
			await js<string | null>(
				page,
				`${row("ATL-42")}.querySelector("[title^='Acceptance']")?.title`,
			),
		).toBe("Acceptance criteria 0/2");

		// The CLI blocks it on a decision, and adds and checks a criterion: the row shows both within 2 s.
		expect(
			shipfr(
				[
					"issue",
					"block",
					"ATL-42",
					"--type",
					"decision",
					"--reason",
					"Which email provider?",
					"--next",
					"Dana picks one",
					"--owner",
					"dana",
				],
				atlas,
				m,
			).code,
		).toBe(0);
		await showsLive(page, `${rowText("ATL-42")}.includes("Blocked · Decision")`);
		expect(shipfr(["issue", "ac", "add", "ATL-42", "Codes expire"], atlas, m).code).toBe(0);
		expect(shipfr(["issue", "ac", "check", "ATL-42", "AC-1"], atlas, m).code).toBe(0);
		await showsLive(page, `${rowText("ATL-42")}.includes("1/3")`);

		// MCP adds a Definition of Done item to ATL-43: its row gets progress.
		const result = (await mcpCall(m, atlas, "issue_criteria", {
			ref: "ATL-43",
			expected_revision: revisionOf(m, atlas, "ATL-43"),
			section: "definition_of_done",
			action: "add",
			texts: ["Docs updated"],
		})) as { isError?: boolean };
		expect(result.isError).toBeUndefined();
		await showsLive(page, `${rowText("ATL-43")}.includes("0/1")`);

		// F opens the filter; its State field the states in workflow order with their counts; Review keeps only ATL-9.
		await page.keyboard.press("f");
		await page.hover('[data-filter-field="state"]');
		await page.waitForSelector("[data-filter-state]");
		expect(
			await js<string[]>(
				page,
				`[...document.querySelectorAll("[data-filter-state]")].map((i) => i.dataset.filterState + " " + ${plain("i")})`,
			),
		).toStrictEqual([
			"triage Triage0",
			"specification Specification0",
			"ready Ready2",
			"in_progress In Progress1",
			"review Review1",
			"validation Validation0",
			"done Done1",
			"canceled Canceled0",
		]);
		await page.click('[data-filter-state="review"]');
		await shows(page, `JSON.stringify(${rows}) === '["ATL-9"]'`);
		// A second state adds to it.
		await page.click('[data-filter-state="ready"]');
		await shows(page, `JSON.stringify(${rows}) === '["ATL-42","ATL-43","ATL-9"]'`);
		await page.hover('[data-filter-field="blocked"]');
		await page.click('[data-filter-blocked="blocked"]');
		await shows(page, `JSON.stringify(${rows}) === '["ATL-42"]'`);
		await page.keyboard.press("Escape");
		expect(await js<string>(page, "document.querySelector('h1').textContent")).toContain(
			"1 of 5 issues",
		);
		// Each chip takes its part away; Clear takes all.
		await page.click('[aria-label="Remove the filter Blocked"]');
		await shows(page, `JSON.stringify(${rows}) === '["ATL-42","ATL-43","ATL-9"]'`);
		await page.click("text=Clear");
		await shows(page, `${rows}.length === 5`);
	});

	it("shows an issue's criteria with checked and removed state, its block, and what it waits on and blocks", async () => {
		const { m, atlas, page } = await softwareAtlas();
		expect(
			shipfr(["issue", "ac", "add", "ATL-42", "Code arrives", "Codes expire"], atlas, m).code,
		).toBe(0);
		expect(shipfr(["issue", "ac", "check", "ATL-42", "AC-1"], atlas, m).code).toBe(0);
		expect(shipfr(["issue", "dod", "add", "ATL-42", "Tests cover it"], atlas, m).code).toBe(0);
		expect(
			shipfr(
				[
					"issue",
					"block",
					"ATL-42",
					"--type",
					"external",
					"--reason",
					"Waiting for the mail vendor",
					"--next",
					"Vendor enables the account",
					"--owner",
					"dana",
				],
				atlas,
				m,
			).code,
		).toBe(0);

		await page.click('[data-issue="ATL-42"]');
		await shows(page, `${criterion("AC-2")} !== null`);
		expect(
			await js<string[]>(
				page,
				`[...${page$}.querySelectorAll("[data-criterion]")].map((li) => [li.dataset.criterion, li.dataset.checked, li.dataset.removed].join(" "))`,
			),
		).toStrictEqual([
			// The fixture's two items without an ID, then the ones added.
			" false false",
			" false false",
			"AC-1 true false",
			"AC-2 false false",
			"DOD-1 false false",
		]);
		expect(await js<boolean>(page, `${criterion("AC-1")}.querySelector("input").checked`)).toBe(
			true,
		);
		expect(await js<string>(page, `${criterion("AC-1")}.textContent`)).toBe("AC-1Code arrives");
		const railText = await js<string>(page, rail);
		expect(railText).toContain("BlockedExternalWaiting for the mail vendor");
		expect(railText).toContain("Next actionVendor enables the account");
		expect(railText).toContain("Next bydana");
		// The CLI's word for blocked_by (SHIP-271.3): the blocked flag above is a separate fact (ADR 0012).
		expect(railText).toContain("Waits onIn ProgressATL-31");
		expect(railText).not.toContain("Blocked by");
		expect(
			await js<string>(
				page,
				`${page$}.querySelector('[data-progress="acceptance_criteria"]').title`,
			),
		).toBe("");
		expect(
			await js<string>(
				page,
				`${page$}.querySelector('[data-progress="acceptance_criteria"] [title]').title`,
			),
		).toBe("1 of 4 checked");
		expect(
			await js<string>(
				page,
				`${page$}.querySelector('[data-progress="definition_of_done"] [title]').title`,
			),
		).toBe("0 of 1 checked");
		expect(
			await js<string>(page, plain(`${page$}.querySelector('[data-issue-links="blocked-by"]')`)),
		).toBe("ATL-31In Progress");

		// The CLI checks AC-2 and MCP removes DOD-1: the page shows each within 2 s.
		expect(shipfr(["issue", "ac", "check", "ATL-42", "AC-2"], atlas, m).code).toBe(0);
		await showsLive(page, `${criterion("AC-2")}?.dataset.checked === "true"`);
		const result = (await mcpCall(m, atlas, "issue_criteria", {
			ref: "ATL-42",
			expected_revision: revisionOf(m, atlas, "ATL-42"),
			section: "definition_of_done",
			action: "remove",
			ids: ["DOD-1"],
		})) as { isError?: boolean };
		expect(result.isError).toBeUndefined();
		await showsLive(page, `${criterion("DOD-1")}?.dataset.removed === "true"`);
		expect(await js<string>(page, `${criterion("DOD-1")}.textContent`)).toContain("Removed");
		// Nothing left to check in the Definition of Done, so the rail drops it.
		await showsLive(page, `!${rail}.includes("Definition of Done")`);

		// ATL-31 blocks ATL-42.
		await page.click('[data-issue-links="blocked-by"] a');
		await shows(
			page,
			`${plain(`${page$}?.querySelector('[data-issue-links="blocks"]')`)} === "ATL-42Ready"`,
		);
	});
});
