import { describe, expect, it } from "vitest";
import { add, at, change, properties, UID_41 } from "./fields-harness.ts";
import { tabTo } from "./issue-harness.ts";
import {
	addPlan,
	FORM,
	inField,
	inForm,
	linkables,
	openAdd,
	openForm,
	openList,
	plans,
	property,
	toDescription,
	WEB_7,
	WEB_UID,
} from "./new-issue-harness.ts";
import { browser, forgetPlaces, js, shows } from "./web-harness.ts";

// SHIP-430.2: every field of a new issue, filled in by keyboard alone in a real browser and written in one file; and the
// form's fields beside those the issue page offers, read from both, so a field the page gains is asked for here.

describe.skipIf(browser === null)("the full create form's fields", () => {
	it("are all filled in by keyboard, and written at once as the format has them", async () => {
		const { page, written, files } = await openList({}, (atlas) => {
			plans(atlas);
			linkables(atlas);
		});
		const before = files();
		const creates: unknown[] = [];
		page.on("request", (request) => {
			if (/\/v1\/(createIssue|editIssue)$/.test(request.url()))
				creates.push(request.postDataJSON());
		});
		const reads = (label: string, text: string): Promise<void> =>
			shows(page, `${property(label)}.includes(${JSON.stringify(text)})`);
		/** Picks what the picker marks once `option` is it. */
		const pick = async (typed: string): Promise<void> => {
			await page.keyboard.type(typed);
			await shows(page, `${at("[data-picker] [aria-selected='true']")} !== null`);
			await page.keyboard.press("Enter");
		};

		await openForm(page);
		await page.keyboard.type("Everything at once");
		// Enter goes on to the description, where the editor takes over.
		await page.keyboard.press("Enter");
		await page.waitForSelector(inForm(".cm-editor"));
		await shows(page, inField(".cm-content"));
		await page.keyboard.type("Why it matters: **trips** end.");
		await page.keyboard.press("Tab");
		await tabTo(page, "[data-new-criterion-add]");
		await page.keyboard.press("Enter");
		await page.keyboard.type("A member can leave");
		await page.keyboard.press("Enter");
		await page.keyboard.type("Never mind");
		await page.keyboard.press("Enter");
		// Backspace in an empty one removes it and goes back.
		await page.keyboard.press("Backspace");
		await shows(page, `document.activeElement?.value === "Never mind"`);
		await page.keyboard.press("ControlOrMeta+a");
		await page.keyboard.type("The owner is told");

		await tabTo(page, '[data-edit="status"]');
		await page.keyboard.press("Enter");
		await page.waitForSelector('[data-status-option="review"]');
		await page.keyboard.type("Rev");
		await page.keyboard.press("Enter");
		await reads("Status", "Review");
		await tabTo(page, '[data-edit="priority"]');
		await page.keyboard.press("Enter");
		await page.keyboard.type("High");
		await page.keyboard.press("Enter");
		await reads("Priority", "High");
		await tabTo(page, '[data-edit="assignee"]');
		await page.keyboard.press("Enter");
		await page.waitForSelector('[data-picker="assignee"]:not([inert])');
		await page.keyboard.type("sam");
		await page.keyboard.press("Enter");
		await reads("Assignee", "sam");

		await add(page, "Type", "type");
		await page.keyboard.type("Bug");
		await page.keyboard.press("Enter");
		await reads("Type", "bug");
		await add(page, "Del", "delegate");
		await page.keyboard.type("agent-1");
		await page.keyboard.press("Enter");
		await reads("Delegate", "agent-1");
		await add(page, "Lab", "labels");
		await page.keyboard.type("sharing");
		await page.keyboard.press("Enter");
		await reads("Labels", "sharing");
		await page.keyboard.press("Escape");
		await shows(page, `${at('[data-picker="labels"]')} === null`);
		await add(page, "Par", "parent");
		await pick("trip page");
		await reads("Parent", "Plan the trip page");
		await add(page, "Mile", "milestone");
		await pick("beta");
		await reads("Milestone", "Public beta");
		await addPlan(page, "Epi", "epic", "epic-1");
		await reads("Epic", "Sharing");
		await addPlan(page, "Cyc", "cycle", "cycle-1");
		await shows(page, `${at(inForm("[data-cycle-link]"))} !== null`);
		await addPlan(page, "Rel", "release", "1.0.0");
		await reads("Release", "1.0.0");
		await add(page, "Est", "estimate");
		await page.keyboard.type("2");
		await page.keyboard.press("Tab");
		await page.keyboard.type("d");
		await page.keyboard.press("Tab");
		await page.keyboard.press("Enter");
		await reads("Estimate", "2 days");
		await add(page, "Due", "due");
		await page.keyboard.type("12122026");
		await page.keyboard.press("Enter");
		await reads("Due", "2026-12-12");
		await add(page, "Blo", "blocked");
		await page.keyboard.type("De");
		await page.keyboard.press("Tab");
		await page.keyboard.type("No answer");
		await page.keyboard.press("Tab");
		await page.keyboard.type("Ask legal again");
		await page.keyboard.press("Tab");
		await page.keyboard.type("dana");
		await page.keyboard.press("Enter");
		await reads("Blocked", "Decision");
		await add(page, "Wai", "waits");
		await pick("email sign");
		await reads("Waits on", "ATL-42");
		await change(page, "waits");
		await page.keyboard.type("web-");
		await shows(page, `${at('[data-picker="waits"] [data-option="WEB-7"]')} !== null`);
		await page.keyboard.press("Enter");
		await reads("Waits on", "WEB-7");
		await add(page, "Doc", "documents");
		await pick("trips");
		await reads("Docs", "How trips work");
		for (const [name, field, ref, label] of [
			["Related", "related", "atl-43", "Related"],
			["Dup", "duplicate", "WEB-7", "Duplicate of"],
		] as const) {
			await openAdd(page, name, field);
			await shows(page, inField("[data-link-add]"));
			await page.keyboard.type(ref);
			await page.keyboard.press("Enter");
			await reads(label, ref.toUpperCase());
		}
		// Marked a duplicate, it is closed as one, as the page does it; the person can choose otherwise.
		await reads("Status", "Canceled");
		expect(files()).toStrictEqual(before);

		await page.keyboard.press("ControlOrMeta+Enter");
		// A child of ATL-41, by the parent it was given.
		const file = await written("ATL-41.1");
		const uid = (key: string): string =>
			file.match(new RegExp(`^${key}: "([^"]+)"$`, "m"))?.[1] ?? "";
		const cross = `  - project_uid: "${WEB_UID}"\n    issue_uid: "${WEB_7}"\n`;
		expect(file.slice(file.indexOf("status:")).replace(/^created_at: .*\n/m, "")).toBe(
			`status: canceled
blocked: true
blocked_type: decision
blocked_reason: "No answer"
blocked_owner: "dana"
blocked_next_action: "Ask legal again"
type: bug
parent_uid: "${UID_41}"
milestone_uid: "${uid("milestone_uid")}"
epic_uid: "${uid("epic_uid")}"
cycle_uid: "${uid("cycle_uid")}"
release_uid: "${uid("release_uid")}"
priority: high
assignee: "sam"
delegate: "agent-1"
labels:
  - sharing
estimate:
  value: 2
  unit: days
due: "2026-12-12"
blocked_by:
  - "019b3fa1-2ce8-7000-8000-000000000042"
${cross}related:
  - "019b3fa1-2ce8-7000-8000-000000000043"
duplicate_of:
  project_uid: "${WEB_UID}"
  issue_uid: "${WEB_7}"
documents:
  - docs/trips.md
---

Why it matters: **trips** end.

## Acceptance criteria

- [ ] AC-1 A member can leave
- [ ] AC-2 The owner is told
`,
		);
		for (const key of ["milestone_uid", "epic_uid", "cycle_uid", "release_uid"]) {
			expect(uid(key), key).toMatch(/^[0-9a-f-]{36}$/);
		}
		// One request, one file: nothing was edited after.
		expect(creates).toHaveLength(1);
		expect(files().filter((name) => !before.includes(name))).toHaveLength(1);
		await shows(page, `${at("[data-new-issue-dialog]")} === null`);
	});

	it("are those the issue page can set", async () => {
		const { page, address, as } = await openList({}, plans);
		as("dana", ["issue", "create", "--title", "Nothing set"]);
		const offered = async (scope: string): Promise<string[]> => {
			const lines = await js<string[]>(
				page,
				`[...document.querySelectorAll('${scope} [data-properties] [data-edit]')].map((each) => each.dataset.edit)`,
			);
			await page.click(`${scope} [data-add-property]`);
			await page.waitForSelector("[data-add-property-option]");
			const added = await js<string[]>(
				page,
				`[...document.querySelectorAll("[data-add-property-option]")].map((each) => each.dataset.addPropertyOption)`,
			);
			await page.keyboard.press("Escape");
			await shows(page, `${at("[data-add-property-option]")} === null`);
			return [...lines, ...added];
		};
		// An issue with no property set, so its page offers each of them.
		await page.goto(`${address}/projects/ATL/issues/ATL-44`);
		await properties(page, "page");
		await shows(page, `${at('[data-properties] [data-edit="status"]')} !== null`);
		const onPage = await offered("[data-issue-page]");
		expect(onPage.length).toBeGreaterThan(15);
		// Else the project opens where it was left, at this issue.
		await forgetPlaces(page);
		await page.goto(`${address}/projects/ATL`);
		await page.waitForSelector('[data-issue="ATL-44"]');
		await openForm(page);
		await page.waitForSelector(inForm("[data-add-property]"));
		await expect.poll(() => offered(FORM), { timeout: 10_000 }).toStrictEqual(onPage);
		// The page's own title and description are the form's too.
		expect(await page.locator(inForm("[data-new-title]")).count()).toBe(1);
		await toDescription(page);
	});

	it("shows a child in its parent's epic before it is created, and lets the person take it out", async () => {
		const { page, written, as } = await openList({}, ({ as: run }) => {
			run("dana", ["epic", "create", "--title", "Sharing"]);
			run("dana", ["issue", "edit", "ATL-43", "--epic", "epic-1"]);
		});
		const child = async (title: string): Promise<void> => {
			await openForm(page);
			await page.keyboard.type(title);
			await add(page, "Par", "parent");
			await page.keyboard.type("ATL-43");
			await page.keyboard.press("Enter");
			await shows(page, `${property("Epic")}.includes("Sharing")`);
		};
		await child("In the epic");
		await page.keyboard.press("ControlOrMeta+Enter");
		expect(await written("ATL-43.1")).toContain("epic_uid:");
		await shows(page, `${at("[data-new-issue-dialog]")} === null`);
		await child("Out of it");
		await tabTo(page, '[data-edit="epic"]', "Shift+Tab");
		await page.keyboard.press("Enter");
		await page.waitForSelector('[data-epic-option="none"]');
		await page.keyboard.type("No epic");
		await page.keyboard.press("Enter");
		await shows(page, `${at(inForm('[data-property="Epic"]'))} === null`);
		await page.keyboard.press("ControlOrMeta+Enter");
		expect(await written("ATL-43.2")).not.toContain("epic_uid:");
		as("dana", ["project", "check"]);
	});
});
