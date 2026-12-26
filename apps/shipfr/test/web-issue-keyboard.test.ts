import type { IssueShow } from "@shipfr/contracts";
import type { Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { openAtlas, tabTo } from "./issue-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-433.2 (AC-5): every action of an issue, done with the keyboard alone in a real browser (web-harness.ts) against
// the built binary and web build, on the page and in the pane: Tab goes to it, Enter or Space does it, and what it wrote
// is read back from the project. Nothing here touches the mouse after the issue is open. The list is the one the change
// kept (the issue's notes): the title, the question, the boxes, the evidence, the plan, the Git links, the attempt's
// controls, each property, the links between issues, and the header's.

const at = (selector: string): string => `document.querySelector(${JSON.stringify(selector)})`;
const text = (selector: string): string => `(${at(selector)}?.textContent ?? "")`;

async function press(page: Page, selector: string, key = "Enter", way = "Tab"): Promise<void> {
	await tabTo(page, selector, way);
	await page.keyboard.press(key);
}

/** Waits for the menu or the picker that holds `option` to have focus: a key typed sooner goes to its button. */
async function ready(page: Page, option: string): Promise<void> {
	await page.waitForSelector(option);
	const popup = `${at(option)}?.closest('[role="menu"], [role="dialog"]')`;
	await shows(page, `${popup}?.contains(document.activeElement) === true`);
}

/** Picks the menu's or the list's `option`: by what it says, as type-ahead and the filter field both take it. */
async function pick(page: Page, option: string, typed: string): Promise<void> {
	await ready(page, option);
	await page.keyboard.type(typed);
	await page.waitForTimeout(100);
	if ((await js(page, `${at(option)} !== null`)) !== true) throw new Error(`no ${option}`);
	await page.keyboard.press("Enter");
	await shows(page, `${at(option)} === null`);
	// Focus is back on what the pick left it on.
	await shows(page, "document.activeElement !== document.body");
}

/** Some hundreds of keys, each sent once the last one is done: 15 s alone, and over a minute on a loaded machine. */
const LONG_MS = 180_000;

describe.skipIf(browser === null)(
	"an issue by keyboard alone (SHIP-433.2)",
	{ timeout: LONG_MS },
	() => {
		it.each(["page", "pane"] as const)("does everything an issue offers (%s)", async (view) => {
			const { page, address, as } = await openAtlas({ view });
			as("dana", ["epic", "create", "--title", "Sharing"]);
			const issue = (): IssueShow =>
				(
					JSON.parse(as("dana", ["issue", "show", "ATL-44", "--json"]).stdout) as {
						data: IssueShow;
					}
				).data;
			await page.goto(`${address}/projects/ATL/issues/ATL-44`);
			await page.waitForSelector("[data-comments]");
			await page.waitForSelector("[data-open-issue] [data-edit]");

			// The title: Esc puts it back, Enter saves it.
			await press(page, "[data-edit-title-text]");
			await page.keyboard.press("End");
			await page.keyboard.type(" soon");
			await page.keyboard.press("Enter");
			await shows(page, `${text("[data-edit-title-text]")} === "Expire share links soon"`);

			// The question: its menu holds Withdraw, Esc closes it; an option, then Send.
			await press(page, "[data-request-menu]");
			await page.waitForSelector("[data-request-withdraw]");
			await page.keyboard.press("Escape");
			await shows(page, `${at("[data-request-withdraw]")} === null`);
			await press(page, '[data-request-option="30d"]');
			await shows(page, `document.activeElement?.hasAttribute("data-request-send")`);
			await page.keyboard.press("Enter");
			await shows(page, `${at('[data-request-state="pending"]')} === null`);

			// A box in the description. A criterion's is the claim holder's to tick, until the claim goes.
			await press(page, '[data-issue-description] input[type="checkbox"]', "Space");

			// A criterion's evidence, from its mark, and an observation of one's own.
			await press(page, '[data-evidence-mark="failed"]');
			await shows(page, `document.activeElement?.id === "evidence-AC-3"`);
			await press(page, "[data-evidence-observe]");
			await press(page, '[data-evidence-pick="AC-2"]', "Space");
			await tabTo(page, "[data-evidence-source]");
			await page.keyboard.type("Opened an old link");
			await press(page, "[data-evidence-send]");
			await shows(page, `${at("[data-evidence-form]")} === null`);

			// The way to its sub-issues, its full record, and its attempt's controls.
			await tabTo(page, "[data-sub-issue] a");
			await tabTo(page, "[data-agent-work-record]");
			await tabTo(page, '[data-control-button="retry"]');
			await press(page, '[data-control-button="cancel"]');
			await shows(page, `document.activeElement?.closest('[data-control-form="cancel"]') !== null`);
			await page.keyboard.type("Wrong approach");
			await press(page, "[data-control-submit]");
			await shows(page, `${at("[data-control-dialog]")} === null`);
			await shows(page, `${text("[data-controls]")}.includes("Wrong approach")`);

			// The plan: Review opens it, asking for changes and approving are under its text.
			await press(page, "[data-record-review]");
			await page.waitForSelector("[data-plan-approve]", { state: "visible" });
			await press(page, "[data-plan-request-changes]");
			await tabTo(page, "[data-plan-reason]");
			await page.keyboard.type("Say how long.");
			await press(page, "[data-plan-confirm-send]");
			await shows(page, `${at("[data-plan-review]")}.dataset.planState === "changes_requested"`);
			await press(page, "[data-plan-approve]");
			await press(page, "[data-plan-confirm-send]");
			await shows(page, `${at("[data-plan-review]")}.dataset.planState === "approved"`);
			await press(page, "[data-plan-diff-toggle]");
			await page.waitForSelector("[data-plan-diff]");
			await press(page, '[data-record-toggle="plan"]');
			await shows(page, `${at('[data-record="plan"]')}.dataset.recordOpen === "false"`);
			await press(page, '[data-record-toggle="notes"]');
			await page.waitForSelector('[data-record-content="notes"]', { state: "visible" });
			await press(page, '[data-record-toggle="questions"]');
			await page.waitForSelector('[data-record-content="questions"]', { state: "visible" });

			// Git links: one more, then the first one removed.
			await press(page, '[data-record-toggle="git"]');
			await press(page, "[data-git-link-add]");
			await tabTo(page, "[data-git-link-kind-select]", "Shift+Tab");
			await page.keyboard.type("PR");
			await shows(page, `${at("[data-git-link-kind-select]")}.value === "pull_request"`);
			await tabTo(page, "[data-git-link-value]");
			await page.keyboard.type("https://github.com/acme/atlas/pull/18");
			await press(page, "[data-git-link-add-send]");
			await shows(page, `${text("[data-git-link-list]")}.includes("18")`);
			await tabTo(page, "[data-git-link-history-toggle]");
			await press(page, "[data-git-link-remove]");
			await press(page, "[data-git-link-remove-send]");
			await shows(
				page,
				`document.querySelectorAll("[data-git-link-list] [data-git-link]").length === 1`,
			);

			// Whoever holds the claim moves the issue: agent-1 lets it go.
			as("agent-1", ["issue", "release", "ATL-44"]);
			await shows(page, `!${text("[data-open-issue]")}.includes("Claimed")`);
			await press(page, '[data-criterion="AC-2"] input', "Space");
			await shows(page, `${at('[data-criterion="AC-2"]')}.dataset.checked === "true"`);
			// The properties: beside the page, or from Properties in the pane.
			if (view === "pane") {
				await press(page, "[data-properties-open]");
				await page.waitForSelector("[data-properties]");
			}
			const property = "[data-properties] [data-edit=";
			await press(page, `${property}status]`);
			await pick(page, '[data-status-option="canceled"]', "Can");
			await shows(page, `${at(`${property}status]`)}?.dataset.value === "canceled"`);
			await press(page, `${property}priority]`);
			await pick(page, '[data-priority-option="low"]', "Low");
			await press(page, `${property}assignee]`);
			await pick(page, '[data-picker="assignee"]', "sam");
			await press(page, `${property}labels]`);
			await ready(page, '[data-picker="labels"]');
			await page.keyboard.type("mobile");
			await page.keyboard.press("Enter");
			await page.keyboard.press("Escape");
			await shows(page, `${text('[data-property="Labels"]')}.includes("mobile")`);
			// Until the picker is gone, Tab goes through its choices.
			await shows(page, `${at('[data-picker="labels"]')} === null`);
			await shows(page, `document.activeElement?.matches('[data-edit="labels"]') === true`);
			const add = async (what: string, typed: string): Promise<void> => {
				await press(page, "[data-add-property]");
				await pick(page, `[data-add-property-option="${what}"]`, typed);
			};
			await add("delegate", "Del");
			await pick(page, '[data-picker="delegate"]', "agent-2");
			await add("epic", "Epi");
			await pick(page, '[data-epic-option="epic-1"]', "epic-1");
			// Its link is before the picker, and Tab past the last of the pane's properties closes them.
			await tabTo(page, '[data-epic-link="epic-1"]', "Shift+Tab");
			await add("related", "Rel");
			await shows(page, `document.activeElement?.tagName === "INPUT"`);
			await page.keyboard.type("ATL-42");
			await page.keyboard.press("Enter");
			await shows(page, `${text('[data-property="Related"]')}.includes("ATL-42")`);
			await press(page, '[data-property="Related"] [data-link-remove]', "Enter", "Shift+Tab");
			await shows(page, `!${text('[data-property="Related"]')}.includes("ATL-42")`);
			await add("duplicate", "Dup");
			await shows(page, `document.activeElement?.tagName === "INPUT"`);
			await tabTo(page, "[data-keep-status]");
			await page.keyboard.press("Space");
			await tabTo(page, '[data-property="Duplicate of"] input:not([type="checkbox"])', "Shift+Tab");
			await page.keyboard.type("ATL-43");
			await page.keyboard.press("Enter");
			await shows(page, `${text('[data-property="Duplicate of"]')}.includes("ATL-43")`);
			await press(page, '[data-property="Duplicate of"] [data-link-remove]', "Enter", "Shift+Tab");
			await shows(page, `!${text('[data-property="Duplicate of"]')}.includes("ATL-43")`);
			if (view === "pane") {
				await page.keyboard.press("Escape");
				await shows(page, `${at("[data-properties]")} === null`);
			}

			// The header: another tool, the rest of the page's actions, the list, and the next issue.
			await press(page, "[data-open-issue] [data-open-in]");
			await shows(
				page,
				`document.activeElement?.closest('[role="menu"], [role="dialog"]') !== null`,
			);
			await page.keyboard.press("Escape");
			await shows(page, `document.activeElement?.hasAttribute("data-open-in")`);
			if (view === "page") {
				await press(page, "[data-issue-menu]");
				await page.waitForSelector("[data-issue-copy]");
				await page.keyboard.press("Escape");
				await tabTo(page, 'nav[aria-label="Breadcrumb"] a');
				await press(page, '[data-toc-link="comments"]');
				await shows(page, `document.activeElement?.id === "comments"`);
			}
			await tabTo(page, '[data-issue-step="next"]');
			await tabTo(page, '[data-issue-step="previous"]', "Shift+Tab");

			// All of it is in the file.
			const { issue: now } = issue();
			expect(now).toMatchObject({
				title: "Expire share links soon",
				status: "canceled",
				priority: "low",
				assignee: "sam",
				delegate: "agent-2",
				labels: ["sharing", "mobile"],
			});
			expect(now.epic_uid).not.toBeNull();
			expect(now.body).toContain("- [x] Ask support");
			expect(now.body).toContain("- [x] AC-2");

			await page.keyboard.press("Escape");
			await shows(page, `location.pathname === "/projects/ATL"`);
		});
	},
);
