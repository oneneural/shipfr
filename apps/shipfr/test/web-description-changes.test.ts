import { rmSync, writeFileSync } from "node:fs";
import type { Envelope } from "@shipfr/contracts";
import type { Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import {
	BODY,
	crlf,
	EDITOR,
	editing,
	issueFile,
	openIssue,
	READING,
	STATE,
	TEXT,
} from "./description-harness.ts";
import { openAtlas } from "./issue-harness.ts";
import { shipfr, track } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-427 AC-2: an issue changes, or ShipFR does, while its description is edited. Nothing typed is ever lost, a change
// anywhere else in the file is no conflict, and a save lands once. Two writers: the page, and the CLI or an editor.

const CHANGED = `document.querySelector("[data-text-changed-on-disk]")`;

/** ATL-42 open in the editor with `Mine. ` typed at its start and not saved. */
async function typed(view: "page" | "pane" = "page") {
	const at = await openAtlas({ view, full: false });
	const file = issueFile(at.atlas);
	const before = file.body(BODY);
	await openIssue(at.page, at.address);
	await at.page.keyboard.press("e");
	await editing(at.page);
	await at.page.keyboard.type("Mine. ");
	const mine = before.replace("Anyone", "Mine. Anyone");
	return { ...at, file, before, mine, port: Number(new URL(at.address).port) };
}

const save = async (page: Page): Promise<void> => {
	await page.focus(EDITOR);
	await page.keyboard.press("ControlOrMeta+s");
};
const kept = async (page: Page): Promise<void> =>
	expect(await js(page, TEXT)).toMatch(/^Mine\. Anyone with/);

describe.skipIf(browser === null)("an issue that changes while its description is edited", () => {
	it("a note, a status or a line anywhere else is no conflict: both are in the file", async () => {
		const { m, as, page, file, mine } = await typed();
		const note = `${m.root}/note.md`;
		writeFileSync(note, "Half way.\n");
		as("agent-1", ["issue", "note", "ATL-42", "--body-file", note]);
		as("agent-1", ["issue", "edit", "ATL-42", "--priority", "low"]);
		await shows(page, `document.body.innerText.includes("Low")`);
		expect(await js(page, `${CHANGED} === null`)).toBe(true);
		// And one no event told the page of yet: the save itself meets it.
		writeFileSync(file.path, file.read().replace("Old links", "Older links"));
		await save(page);
		await shows(page, `${STATE} === "saved"`);
		const now = file.read();
		expect(now).toContain("Mine. Anyone with");
		expect(now).toContain("Half way.");
		expect(now).toContain("Older links");
		expect(now).toMatch(/priority: "?low/);
		expect(now.length).toBeGreaterThan(mine.length);
	});

	it.each(["page", "pane"] as const)(
		"a description changed by an agent is said and shown beside mine on the %s, to keep one or the other",
		async (view) => {
			const { m, as, page, file } = await typed(view);
			const theirs = (words: string): void => {
				const body = `${m.root}/body.md`;
				writeFileSync(body, BODY.replaceAll("\r\n", "\n").replace("Only what", words));
				const { data } = JSON.parse(
					as("agent-1", ["issue", "show", "ATL-42", "--json"]).stdout,
				) as {
					data: { issue: { revision: string } };
				};
				const { revision } = data.issue;
				as("agent-1", [
					"issue",
					"edit",
					"ATL-42",
					"--body-file",
					body,
					"--expected-revision",
					revision,
				]);
			};
			theirs("Theirs: what");
			await shows(page, `${CHANGED} !== null`);
			await kept(page);
			const disk = file.read();
			await save(page);
			await page.waitForSelector('[data-text-compare="conflict"]');
			expect(file.read()).toBe(disk);
			expect(await js(page, `document.querySelector("[data-text-theirs]").textContent`)).toContain(
				"Theirs: what",
			);
			await page.click("[data-text-compare] [data-text-keep-mine]");
			await shows(page, `${STATE} === "saved"`);
			expect(file.read()).toBe(
				disk.replace("Anyone", "Mine. Anyone").replace("Theirs: what", "Only what"),
			);

			await page.keyboard.type("Again. ");
			theirs("Later: what");
			await shows(page, `${CHANGED} !== null`);
			await page.click("[data-text-changed-on-disk] [data-text-take-theirs]");
			await shows(page, `${TEXT}.includes("Later: what") && !${TEXT}.includes("Again. ")`);
		},
	);

	it("a save whose answer is lost lands once, and one with no answer at all says so", async () => {
		const { as, page, file, mine } = await typed();
		const keys: string[] = [];
		await page.route("**/v1/editIssue", async (route) => {
			keys.push((route.request().postDataJSON() as { idempotency_key: string }).idempotency_key);
			if (keys.length > 1) return route.continue();
			await route.fetch();
			return route.abort("connectionreset");
		});
		await save(page);
		await shows(page, `${STATE} === "saved"`);
		expect(file.read()).toBe(mine);
		expect(keys).toHaveLength(2);
		expect(new Set(keys).size).toBe(1);
		const { data } = JSON.parse(
			as("dana", ["activity", "--kind", "issue.edited", "--json"]).stdout,
		) as { data: { entries: readonly { via: string | null }[] } };
		// The other entry is the test's own write of the file, by no one ShipFR knows.
		expect(data.entries.map((entry) => entry.via)).toStrictEqual(["web", null]);

		await page.unroute("**/v1/editIssue");
		await page.route("**/v1/editIssue", (route) => route.abort("connectionreset"));
		await page.keyboard.type("More. ");
		await save(page);
		await shows(page, `${STATE} === "failed"`);
		expect(
			await js(page, `document.querySelector("[data-description-refused]").textContent`),
		).toContain("may not have been saved");
		expect(file.read()).toBe(mine);
		expect(await js(page, TEXT)).toContain("Mine. More. ");
	});

	it("keeps the text while the service is stopped, and saves it once it runs again", async () => {
		const { m, page, file, before, mine, port } = await typed();
		expect(shipfr(["service", "stop"], m.home, m).code).toBe(0);
		await page.waitForSelector("[data-service-notice]");
		await kept(page);
		await save(page);
		await shows(page, `${STATE} === "failed"`);
		expect(file.read()).toBe(before);
		await kept(page);
		const again = JSON.parse(
			shipfr(["service", "start", "--port", String(port), "--json"], m.home, m).stdout,
		) as Envelope<{ status: { pid: number } }>;
		if (!again.ok) throw new Error(again.error.message);
		track(again.data.status.pid, m);
		await shows(page, `document.querySelector("[data-service-notice]") === null`);
		await kept(page);
		await save(page);
		await shows(page, `${STATE} === "saved"`);
		expect(file.read()).toBe(mine);
	});

	it.each(["page", "pane"] as const)(
		"an issue removed meanwhile keeps the text on the %s, says so and offers a copy",
		async (view) => {
			const { page, file } = await typed(view);
			rmSync(file.path);
			await save(page);
			await page.waitForSelector("[data-text-gone]");
			await kept(page);
			expect(await js(page, `document.querySelector("[data-text-gone]").innerText`)).toContain(
				"ATL-42 was removed or moved while you edited it.",
			);
			expect(await js(page, `document.querySelector("[data-text-copy]") !== null`)).toBe(true);
			expect(() => file.read()).toThrow();
			// The list's read says it is gone too, and the text still stands until it is dropped.
			await page.waitForTimeout(500);
			await kept(page);
			await page.focus(EDITOR);
			await page.keyboard.press("Escape");
			await page.click("[data-unsaved-drop]");
			await shows(page, READING);
			await shows(page, `document.body.innerText.includes("is no longer in")`);
		},
	);

	it("a project archived meanwhile keeps the text and says it isn't written any more", async () => {
		const { as, page, file, before } = await typed();
		as("dana", ["project", "archive", "ATL"]);
		await save(page);
		await page.waitForSelector("[data-text-now-read-only]");
		await kept(page);
		expect(file.read()).toBe(before);
	});

	it("choosing another way to show issues waits while text is unsaved", async () => {
		const { page } = await typed("pane");
		await page.click("[data-display-menu], button:has-text('Display')");
		await page.click('[data-issue-view="page"]');
		await page.waitForTimeout(300);
		await page.keyboard.press("Escape");
		await kept(page);
		await save(page);
		await page.waitForSelector("[data-issue-page]");
		await shows(
			page,
			`document.querySelector("[data-description-text]")?.innerText.startsWith("Mine.")`,
		);
	});

	it("a box ticked while a save moves the lines is never set on another line", async () => {
		const { page, file, mine } = await typed();
		let release = (): void => undefined;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let sent = 0;
		await page.route("**/v1/editIssue", async (route) => {
			sent += 1;
			if (sent === 1) await held;
			await route.continue();
		});
		// Two lines more, the first of them a box.
		await page.keyboard.press("ControlOrMeta+Home");
		await page.keyboard.type("- [ ] New\n\n");
		await save(page);
		await shows(page, `${STATE} === "saving"`);
		await page.click('[data-criterion="AC-1"] input[type=checkbox]');
		release();
		await shows(page, `${STATE} === "saved"`);
		await page.waitForTimeout(500);
		expect(sent).toBe(1);
		expect(file.read()).not.toContain("[x]");
		expect(file.read()).toContain("- [ ] New");
		expect(file.read().endsWith(mine.slice(mine.indexOf(crlf("## Acceptance"))))).toBe(true);
	});

	it("blank lines typed at the end stay under the cursor when it saves, and are no conflict later", async () => {
		const { m, as, page, file } = await typed();
		await page.keyboard.press("ControlOrMeta+End");
		await page.keyboard.press("Enter");
		await page.keyboard.press("Enter");
		const ended = await js<string>(page, TEXT);
		await save(page);
		await shows(page, `${STATE} === "saved"`);
		const note = `${m.root}/note.md`;
		writeFileSync(note, "Half way.\n");
		as("agent-1", ["issue", "note", "ATL-42", "--body-file", note]);
		await page.waitForTimeout(500);
		expect(await js(page, TEXT)).toBe(ended);
		await page.keyboard.type("The end.");
		await save(page);
		await shows(page, `${STATE} === "saved"`);
		expect(await js(page, `${CHANGED} === null`)).toBe(true);
		expect(file.read()).toContain("The end.\r\n\r\n## Acceptance criteria");
		expect(file.read()).toContain("Half way.");
	});
});
