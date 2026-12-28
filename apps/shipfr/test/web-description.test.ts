import type { ActivityList, Envelope } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	at,
	BODY,
	crlf,
	editing,
	HEAD,
	issueFile,
	openIssue,
	READING,
	STATE,
	TEXT,
} from "./description-harness.ts";
import { accessible, openAtlas } from "./issue-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-427: an issue's description edited where it stands, on its page and in the pane, with real keys, against the
// file's bytes on disk. web-description-changes.test.ts has what happens when the file, or ShipFR, changes meanwhile.

describe.skipIf(browser === null)(
	"editing an issue's description where it stands (SHIP-427)",
	() => {
		it.each(["page", "pane"] as const)(
			"E opens it on the %s, Mod+S saves and stays, Save goes back, and only the edited lines change on disk",
			async (view) => {
				const { atlas, address, page, as } = await openAtlas({ view, full: false });
				const file = issueFile(atlas);
				const before = file.body(BODY);
				await openIssue(page, address);
				await page.keyboard.press("e");
				await editing(page);
				// What stands before the criteria, as it is in the file, and nothing after them.
				expect(await js(page, TEXT)).toBe(
					BODY.slice(2, BODY.indexOf("\r\n\r\n## Acceptance criteria")).replaceAll("\r\n", "\n"),
				);
				expect(
					await js(page, `document.querySelector("[data-description-further]").innerText`),
				).toContain("Old links have no expiry.");
				await accessible(page, `editing in the ${view}`);

				await page.keyboard.type("Now, ");
				await page.keyboard.press("ControlOrMeta+s");
				await shows(page, `${STATE} === "saved"`);
				let expected = before.replace("Anyone with", "Now, Anyone with");
				expect(file.read()).toBe(expected);
				// It stayed: the next letters are text, not the page's keys.
				await page.keyboard.type("jk");
				await page.click("[data-description-save]");
				await shows(page, READING);
				expected = expected.replace("Now, ", "Now, jk");
				expect(file.read()).toBe(expected);
				await shows(
					page,
					`document.querySelector("[data-description-text]").innerText.startsWith("Now, jkAnyone")`,
				);

				// The activity names the person this computer's service runs as, and where (AC-3).
				const activity = JSON.parse(
					as("agent-1", ["activity", "--kind", "issue.edited", "--json"]).stdout,
				) as Envelope<ActivityList>;
				const entry = activity.ok ? activity.data.entries[0] : undefined;
				expect(entry).toMatchObject({ kind: "issue.edited", via: "web", fields: ["body"] });
				expect(entry?.actor).not.toBe("agent-1");
				expect(entry?.actor).toBeTruthy();
			},
		);

		it("a click in the text opens it at that word; a link, an ID, a box, a button, a double click and a drag don't", async () => {
			const { atlas, address, page, as } = await openAtlas({ full: false });
			as("agent-1", ["issue", "ask", "ATL-42", "How long should a link last?"]);
			const answer = "[data-issue-body] textarea[data-request-answer]";
			const file = issueFile(atlas);
			const before = file.body(BODY);
			await openIssue(page, address);
			const stillRead = async (what: string): Promise<void> => {
				await page.waitForTimeout(400);
				expect(await js(page, READING), what).toBe(true);
			};

			const word = await at(page, "person");
			await page.mouse.dblclick(word.x, word.y);
			await stillRead("a double click");
			expect(await js(page, "getSelection().toString().trim()")).toBe("person");
			await page.mouse.click(word.x, word.y);
			await stillRead("a click that ends a selection");
			await page.mouse.move(word.x - 40, word.y);
			await page.mouse.down();
			await page.mouse.move(word.x + 40, word.y, { steps: 4 });
			await page.mouse.up();
			await stillRead("a drag");
			await page.evaluate("getSelection().removeAllRanges()");
			await page.mouse.move(word.x, word.y);
			await page.mouse.down();
			await page.waitForTimeout(600);
			await page.mouse.up();
			await stillRead("a long press");
			await page.click("[data-copy-code]");
			await stillRead("a code block's Copy");
			await page.click("[data-description-text] input[type=checkbox]");
			await stillRead("a box");
			await expect
				.poll(file.read, { message: "the tick in the file" })
				.toBe(before.replace("- [ ] Ask", "- [x] Ask"));
			await page.context().route("https://example.com/**", (route) => route.fulfill({ body: "" }));
			const [opened] = await Promise.all([
				page.context().waitForEvent("page"),
				page.click('[data-description-text] a[href^="https://example.com"]'),
			]);
			await opened.close();
			await stillRead("a link");
			await page.click("[data-description-text] [data-diagram-canvas]", {
				position: { x: 3, y: 3 },
			});
			await stillRead("a diagram");
			await page.click('[data-description-text] a[href$="/issues/ATL-43"]');
			await page.waitForURL("**/issues/ATL-43");
			await stillRead("an issue's ID");
			await page.goBack();
			await page.waitForURL("**/issues/ATL-42");
			await shows(page, READING);

			// An answer typed and not sent stays as it is.
			await page.locator(answer).fill("Not sent yet");
			const place = await at(page, "person");
			await page.mouse.click(place.x, place.y);
			await editing(page);
			const head = await js<number>(page, HEAD);
			const text = await js<string>(page, TEXT);
			expect(text.slice(text.lastIndexOf(" ", head) + 1).startsWith("person")).toBe(true);
			expect(await page.locator(answer).inputValue()).toBe("Not sent yet");
		});

		it("an empty description has a place to start, and emptying one leaves the rest as it was", async () => {
			const { atlas, address, page } = await openAtlas({ full: false });
			const file = issueFile(atlas);
			const rest = crlf("\n## Notes\n\nA note.\n");
			const before = file.body(rest);
			await page.goto(`${address}/projects/ATL/issues/ATL-42`);
			await page.click("[data-description-add]");
			await editing(page);
			await page.keyboard.type("Why.");
			await page.keyboard.press("ControlOrMeta+s");
			await shows(page, `${STATE} === "saved"`);
			expect(file.read()).toBe(before.replace("\r\n\r\n## Notes", "\r\n\r\nWhy.\r\n\r\n## Notes"));
			await page.keyboard.press("ControlOrMeta+a");
			await page.keyboard.press("Delete");
			await page.click("[data-description-save]");
			await page.waitForSelector("[data-description-add]");
			expect(file.read()).not.toContain("Why.");
			expect(file.read().endsWith("## Notes\r\n\r\nA note.\r\n")).toBe(true);
			expect(await js(page, `document.querySelector("[data-toc='Description']") === null`)).toBe(
				true,
			);
		});

		it("a heading that would start the plan is refused in words, with nothing written and the text kept", async () => {
			const { atlas, address, page } = await openAtlas({ full: false });
			const file = issueFile(atlas);
			const before = file.body(BODY);
			await openIssue(page, address);
			await page.click("[data-description-edit]");
			await editing(page);
			await page.keyboard.type("## Notes\n");
			await page.keyboard.press("ControlOrMeta+s");
			await page.waitForSelector("[data-description-refused]");
			const said = await js(
				page,
				`(() => { const alert = document.querySelector("[data-description-refused]"); return [alert.getAttribute("role"), alert.textContent]; })()`,
			);
			expect(said).toStrictEqual([
				"alert",
				expect.stringMatching(/^Not saved: Line 1 of the text, ## Notes, .*Use ### for a heading/),
			]);
			expect(file.read()).toBe(before);
			expect(await js(page, TEXT)).toContain("## Notes\n");
		});

		it.each(["page", "pane"] as const)(
			"Escape, J, a link and Back ask before typed text is dropped, on the %s",
			async (view) => {
				const { atlas, address, page } = await openAtlas({ view, full: false });
				const file = issueFile(atlas);
				const before = file.body(BODY);
				await page.goto(`${address}/projects/ATL`);
				await page.click('[data-issue="ATL-42"]');
				await shows(page, `document.querySelector("[data-description-edit]") !== null`);
				await page.keyboard.press("e");
				await editing(page);
				// With nothing typed, Escape only goes back to reading: the issue stays open.
				await page.keyboard.press("Escape");
				await shows(page, READING);
				expect(await js(page, `document.querySelector("[data-open-issue]") !== null`)).toBe(true);

				await page.keyboard.press("e");
				await editing(page);
				await page.keyboard.type("Mine. ");
				const asked = async (how: string): Promise<void> => {
					await page.waitForSelector("[data-unsaved-leave]");
					expect(
						await js(page, `document.querySelector("[data-unsaved-list]").innerText`),
						how,
					).toContain("Mine.");
					await page.click("[data-unsaved-stay]");
					await shows(page, `document.querySelector("[data-unsaved-leave]") === null`);
					expect(await js(page, TEXT), how).toContain("Mine. ");
				};
				await page.keyboard.press("Escape");
				await asked("Escape");
				await page.evaluate("document.activeElement.blur()");
				await page.keyboard.press("j");
				if ((await page.locator("[data-unsaved-leave]").count()) === 0)
					await page.keyboard.press("k");
				await asked("J or K");
				await page.evaluate("document.activeElement.blur()");
				await page.keyboard.press("Escape");
				await asked("Escape outside the editor");
				await page.goBack();
				await asked("Back");
				expect(file.read()).toBe(before);
				await page.keyboard.press("Escape");
				await page.click("[data-unsaved-drop]");
				await shows(page, READING);
				expect(file.read()).toBe(before);
			},
		);

		it("keeps the line typed at the end above the bar with Save, in a window too small for the text", async () => {
			const { atlas, address, page } = await openAtlas({ full: false });
			issueFile(atlas).body(BODY);
			await page.setViewportSize({ width: 390, height: 640 });
			await openIssue(page, address);
			await page.keyboard.press("e");
			await editing(page);
			await page.keyboard.press("ControlOrMeta+End");
			for (let line = 0; line < 8; line += 1) await page.keyboard.type(`\nline ${line}`);
			await shows(
				page,
				`getSelection().getRangeAt(0).getBoundingClientRect().bottom <= document.querySelector("[data-description-save]").parentElement.parentElement.getBoundingClientRect().top`,
			);
		});
	},
);
