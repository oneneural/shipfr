import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { STATE } from "./description-harness.ts";
import { accessible, openRecord } from "./issue-harness.ts";
import {
	edit,
	editorOf,
	editsSent,
	hasFocus,
	openWritten,
	readingOf,
	save,
	stateOf,
	text,
	textOf,
} from "./records-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-429 AC-3 and AC-4: agents write an issue while a person writes its records. A change elsewhere is no conflict and
// is kept, one in the same section shows both texts, and an approval never stands over a plan nobody approved.

const PLAN_STATE = `document.querySelector("[data-plan-review]")?.dataset.planState`;
const LINE = `document.querySelector('[data-record-toggle="plan"]').textContent`;
const ENDS = "[data-plan-approval-ends]";

describe.skipIf(browser === null)(
	"an issue that changes while a record is written (SHIP-429)",
	() => {
		it("an agent's note, tick and field are no conflict with a plan being written", async () => {
			const { page, file, as, agent } = await openWritten();
			await edit(page, "plan");
			await page.keyboard.type("Mine. ");
			agent("Half way.\n");
			as("agent-1", ["issue", "ac", "check", "ATL-42", "AC-1"]);
			as("agent-1", ["issue", "edit", "ATL-42", "--priority", "low"]);
			await shows(
				page,
				`document.querySelector('[data-criterion="AC-1"]').dataset.checked === "true"`,
			);
			expect(await js(page, `document.querySelector("[data-text-changed-on-disk]")`)).toBeNull();
			// And one no event told the page of yet: the save itself meets it.
			writeFileSync(file.path, file.read().replace("Old links", "Older links"));
			await save(page, "plan");
			await shows(page, `${stateOf("plan")} === "saved"`);
			const now = file.read();
			for (const words of ["1. Mine. First.", ": Half way.", "- [x] AC-1", "Older links"])
				expect(now).toContain(words);
			expect(now).toMatch(/priority: "?low/);
		});

		it.each(["page", "pane"] as const)(
			"a plan an agent changed is shown beside mine on the %s, to keep one or the other",
			async (view) => {
				const { page, file, agent } = await openWritten({ view });
				await edit(page, "plan");
				await page.keyboard.type("Mine. ");
				agent("1. Theirs.\n", "plan", true);
				await page.waitForSelector("[data-text-changed-on-disk]");
				const disk = file.read();
				await save(page, "plan");
				await page.waitForSelector('[data-text-compare="conflict"]');
				expect(await text(page, "[data-text-theirs]")).toContain("1. Theirs.");
				expect(file.read()).toBe(disk);
				await accessible(page, "both plans");
				await page.click("[data-text-compare] [data-text-keep-mine]");
				await shows(page, `${stateOf("plan")} === "saved"`);
				expect(file.read()).toBe(disk.replace("1. Theirs.", "1. Mine. First."));
			},
		);

		it("two open editors keep their own text, and the keys pressed outside are the last one's", async () => {
			const { page, file, before } = await openWritten();
			await edit(page, "plan");
			await page.keyboard.type("P ");
			await page.focus('[data-record-toggle="plan"]');
			await page.keyboard.press("e");
			await hasFocus(page, "[data-description-editor]");
			await page.keyboard.type("D ");
			// From outside both, Mod+S saves the description alone.
			await page.focus('[data-record-toggle="plan"]');
			await page.keyboard.press("ControlOrMeta+s");
			await shows(page, `${STATE} === "saved"`);
			const described = before.replace("Anyone", "D Anyone");
			expect(file.read()).toBe(described);
			expect(await js(page, stateOf("plan"))).toBe("editing");
			// Escape is its too: it closes, and the plan stays with its text and is in front now.
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector("[data-description-editor]") === null`);
			expect(await js(page, textOf("plan"))).toBe("1. P First.");
			await page.focus('[data-record-toggle="plan"]');
			await page.keyboard.press("ControlOrMeta+s");
			await shows(page, `${stateOf("plan")} === "saved"`);
			expect(file.read()).toBe(described.replace("1. First.", "1. P First."));
			expect(await js(page, `document.querySelector("[data-text-changed-on-disk]")`)).toBeNull();
		});

		it("a save whose answer is lost lands once", async () => {
			const { page, file, before } = await openWritten();
			await edit(page, "notes");
			await page.keyboard.type("Mine. ");
			const keys = await editsSent(page, (n) => n === 1);
			await save(page, "notes");
			await shows(page, `${stateOf("notes")} === "saved"`);
			expect(new Set(keys).size).toBe(1);
			expect(file.read()).toBe(before.replace("A note.", "Mine. A note."));
		});

		it.each(["light", "dark"] as const)(
			"an approved plan says before Save that its approval ends, and never shows it over the new one (%s)",
			async (colorScheme) => {
				const { page, file, before } = await openWritten({ colorScheme });
				await openRecord(page, "plan");
				await page.click("[data-plan-approve]");
				await page.click("[data-plan-confirm-send]");
				await shows(page, `${PLAN_STATE} === "approved"`);

				// Opened and saved unchanged, it stays approved.
				await page.click('[data-record-edit="plan"]');
				await hasFocus(page, editorOf("plan"));
				expect(await text(page, ENDS)).toContain("Saving a change ends its approval");
				expect(
					await js(page, `document.querySelector("[data-plan-review]").checkVisibility()`),
				).toBe(false);
				await accessible(page, "an approved plan's editor");
				await page.click("[data-record-save]");
				await shows(page, readingOf("plan"));
				expect(await js(page, PLAN_STATE)).toBe("approved");
				expect(file.read()).toBe(before);

				// Every state drawn from here on: the approval never stands where the new plan does.
				await js(
					page,
					`(() => {
					window.wrong = [];
					new MutationObserver(() => {
						const plan = document.querySelector('[data-record-content="plan"]');
						const drawn = plan.querySelector("[data-record-editor]") === null && plan.textContent.includes("Second.");
						if (drawn && (${PLAN_STATE} === "approved" || / approved/.test(${LINE}) && !/since/.test(${LINE}))) window.wrong.push(${LINE});
					}).observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
				})()`,
				);
				await page.click('[data-record-edit="plan"]');
				await hasFocus(page, editorOf("plan"));
				await page.keyboard.press("ControlOrMeta+End");
				await page.keyboard.press("Enter");
				await page.keyboard.type("Second.");
				await page.click("[data-record-save]");
				await shows(page, readingOf("plan"));
				expect(await js(page, PLAN_STATE)).toBe("stale");
				expect(await js(page, LINE)).toContain("changed since it was approved");
				expect(await js(page, "window.wrong")).toEqual([]);
				expect(file.read()).toBe(before.replace("1. First.", "1. First.\r\n2. Second."));
			},
		);
	},
);
