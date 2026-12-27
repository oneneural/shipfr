import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import {
	ATL_43,
	addByMouse as add,
	at,
	focused,
	holds,
	open,
	UID_41,
	value,
} from "./fields-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-735: a change whose answer was lost may have been saved. The page keeps it until it knows, and sending it again
// never writes over what somebody else set meanwhile.

const line = (label: string): string => `[data-properties] [data-property="${label}"]`;
const text = (selector: string): string => `(${at(selector)}?.textContent ?? "")`;
const kept = (label: string): string => text(`${line(label)} [data-kept]`);
const LOST = "ShipFR didn't answer, so the change may have been saved.";

interface Lose {
	/** Whether ShipFR gets the edit and makes it, before its answer is lost. */
	readonly lands: boolean;
	/** What happens before the page learns that no answer comes. */
	readonly meanwhile?: () => void;
}

/** From here no edit gets its answer. Gives the idempotency keys the page sent. */
async function loseAnswers(page: Page, { lands, meanwhile }: Lose): Promise<string[]> {
	const keys: string[] = [];
	await page.route("**/v1/editIssue", async (route) => {
		keys.push((route.request().postDataJSON() as { idempotency_key: string }).idempotency_key);
		if (lands) await route.fetch();
		// Once: before the second try of the same change ends.
		if (keys.length === 2) meanwhile?.();
		await route.abort("connectionreset");
	});
	return keys;
}

async function block(page: Page): Promise<void> {
	await add(page, "blocked");
	await page.selectOption('[data-picker="blocked"] select', "external");
	await page.fill('[data-picker="blocked"] [data-field="reason"] input', "The API is down");
	await page.fill('[data-picker="blocked"] [data-field="next"] input', "Wait for them");
	await page.keyboard.press("Enter");
}

async function due(page: Page, date: string): Promise<void> {
	await add(page, "due");
	await page.fill('[data-picker="due"] input', date);
	await page.keyboard.press("Enter");
}

const again = async (page: Page, label: string): Promise<void> => {
	await page.unroute("**/v1/editIssue");
	await shows(page, `${at("footer")}.textContent.includes("Reconnecting") === false`);
	await page.focus(`${line(label)} [data-try-again]`);
	await page.keyboard.press("Enter");
};

describe.skipIf(browser === null)("an edit whose answer was lost (SHIP-735)", () => {
	for (const view of ["page", "pane"] as const) {
		it(`keeps what was typed when the file doesn't have it, and sends it again, in the ${view}`, async () => {
			const { page, atlas } = await open(view);
			const file = join(atlas, ATL_43);
			const before = readFileSync(file, "utf8");
			await loseAnswers(page, { lands: false });
			await block(page);
			await shows(page, `${text(`${line("Blocked")} [data-edit-notice]`)}.includes("${LOST}")`);
			await shows(
				page,
				`["The API is down", "Wait for them"].every((part) => ${kept("Blocked")}.includes(part))`,
			);
			await shows(page, `${at(`${line("Blocked")} [data-unblock]`)} === null`);
			expect(readFileSync(file, "utf8")).toBe(before);

			await again(page, "Blocked");
			await holds(file, 'blocked_reason: "The API is down"');
			await holds(file, 'blocked_next_action: "Wait for them"');
			await shows(page, `${at(`${line("Blocked")} [data-kept]`)} === null`);
			await shows(page, focused(`${line("Blocked")} [data-edit]`));
		});
	}

	it("asks before the page is left with it, and keeps it when the person stays", async () => {
		const { page } = await open("page");
		await loseAnswers(page, { lands: false });
		await block(page);
		await shows(page, `${kept("Blocked")}.includes("The API is down")`);
		await page.click(
			'[data-issue-page] a[href^="/projects/ATL?"], [data-issue-page] a[href="/projects/ATL"]',
		);
		await page.waitForSelector("[data-unsaved-leave]");
		await page.keyboard.press("Escape");
		await shows(page, `${at("[data-unsaved-leave]")} === null`);
		await shows(page, `${kept("Blocked")}.includes("The API is down")`);
	});

	it("offers nothing when the change was saved after all: a field, a link and the title", async () => {
		const { page, atlas } = await open("page");
		const file = join(atlas, ATL_43);
		const keys = await loseAnswers(page, { lands: true });
		await due(page, "2026-12-31");
		await holds(file, 'due: "2026-12-31"\n');
		await shows(
			page,
			`["saved", "idle"].includes(${at("footer [data-save-state]")}?.dataset.saveState)`,
		);
		// The second try went under the first one's key.
		expect(new Set(keys).size).toBe(1);
		await shows(page, `${value("Due")} === "2026-12-31"`);

		await add(page, "waits");
		await page.keyboard.type("ATL-41");
		await page.keyboard.press("Enter");
		await holds(file, UID_41);
		await shows(page, `${value("Waits on")}.includes("ATL-41")`);

		await page.click("[data-edit-title-text]");
		await page.keyboard.press("ControlOrMeta+A");
		await page.keyboard.type("Dates in the header");
		await page.keyboard.press("Enter");
		await holds(file, "Dates in the header");
		await shows(page, `${at("footer [data-save-state]")}?.dataset.saveState !== "saving"`);
		expect(
			await js(page, `document.querySelectorAll("[data-edit-notice], [data-link-notice]").length`),
		).toBe(0);
	});

	it("takes the notice away once the file has the change", async () => {
		const { page, as } = await open("page");
		await loseAnswers(page, { lands: false });
		await due(page, "2026-12-31");
		await shows(page, `${kept("Due")}.includes("2026-12-31")`);
		await shows(page, `${at("footer [data-save-state]")}?.dataset.saveState === "lost"`);
		await add(page, "waits");
		await page.keyboard.type("ATL-41");
		await page.keyboard.press("Enter");
		await shows(page, `${text(`${line("Waits on")} [data-link-notice]`)}.includes("${LOST}")`);
		// As a write that ShipFR was still at would land.
		as("agent-1", ["issue", "edit", "ATL-43", "--due", "2026-12-31"]);
		await shows(page, `${at(`${line("Due")} [data-edit-notice]`)} === null`);
		await shows(page, `${kept("Waits on")}.includes("ATL-41")`);
		as("agent-1", ["issue", "dep", "add", "ATL-43", "ATL-41"]);
		await shows(page, `${at("[data-link-notice]")} === null`);
		await shows(page, `${at("footer [data-save-state]")}?.dataset.saveState !== "lost"`);
	});

	it("says what it knows while the file can't be read either, and settles it once it can", async () => {
		const { page, atlas } = await open("page");
		let letGo = (): void => undefined;
		const held = new Promise<void>((resolve) => {
			letGo = resolve;
		});
		await page.route("**/v1/showIssue", async (route) => {
			await held;
			await route.continue();
		});
		await loseAnswers(page, { lands: true });
		await due(page, "2026-12-31");
		await shows(page, `${kept("Due")}.includes("2026-12-31")`);
		const said = await js<string>(page, text(`${line("Due")} [data-edit-notice]`));
		expect(said).toContain(LOST);
		expect(said).not.toContain("This shows the file now");
		letGo();
		await shows(page, `${at("[data-edit-notice]")} === null`);
		await shows(page, `${value("Due")} === "2026-12-31"`);
		await holds(join(atlas, ATL_43), 'due: "2026-12-31"\n');
	});

	it("goes on when the key's write stopped halfway: a field and a link not saved, and one somebody changed", async () => {
		const { page, atlas, as } = await open("page");
		const file = join(atlas, ATL_43);
		// The first answer is lost, and from then on that key is told as pending, for good.
		const stop = async (): Promise<string[]> => {
			await page.unrouteAll();
			const keys: string[] = [];
			await page.route("**/v1/editIssue", async (route) => {
				const { idempotency_key: key } = route.request().postDataJSON() as {
					idempotency_key: string;
				};
				keys.push(key);
				if (keys.length === 1) return route.abort("connectionreset");
				if (key !== keys[0]) return route.continue();
				return route.fulfill({
					status: 409,
					contentType: "application/json",
					body: JSON.stringify({
						ok: false,
						error: { code: "conflict.idempotency_pending", message: "It stopped halfway." },
					}),
				});
			});
			return keys;
		};
		const press = async (label: string): Promise<void> => {
			await page.focus(`${line(label)} [data-try-again]`);
			await page.keyboard.press("Enter");
		};

		const keys = await stop();
		await due(page, "2026-12-31");
		await shows(page, `${kept("Due")}.includes("2026-12-31")`);
		await press("Due");
		await holds(file, 'due: "2026-12-31"\n');
		await shows(page, `${at("[data-edit-notice]")} === null`);
		// Its own key first, then one new key.
		expect(keys.map((key) => key === keys[0])).toStrictEqual([true, true, true, false]);

		await stop();
		await add(page, "waits");
		await page.keyboard.type("ATL-41");
		await page.keyboard.press("Enter");
		await shows(page, `${kept("Waits on")}.includes("ATL-41")`);
		await press("Waits on");
		await holds(file, UID_41);
		await shows(page, `${at("[data-link-notice]")} === null`);

		await stop();
		await add(page, "type");
		await page.click('[data-picker="type"] [data-option="chore"]');
		await shows(page, `${kept("Type")}.includes("chore")`);
		as("agent-1", ["issue", "edit", "ATL-43", "--type", "bug"]);
		await shows(page, `${text('[data-properties] [data-edit="type"]')} === "bug"`);
		await press("Type");
		await shows(
			page,
			`${text('[data-properties] [data-conflict="type"] [data-conflict-theirs]')} === "bug"`,
		);
		expect(readFileSync(file, "utf8")).toContain("type: bug\n");
	});

	it("never writes over what somebody else set after the change had landed", async () => {
		const { page, atlas, as } = await open("page");
		const file = join(atlas, ATL_43);
		// Cleared again: the field is as the person first saw it, and still somebody's decision.
		await loseAnswers(page, {
			lands: true,
			meanwhile: () => as("agent-1", ["issue", "edit", "ATL-43", "--clear", "due"]),
		});
		await due(page, "2026-12-31");
		await shows(page, `${kept("Due")}.includes("2026-12-31")`);
		const theirs = readFileSync(file, "utf8");
		expect(theirs).not.toContain("2026-12-31");
		await again(page, "Due");
		await shows(page, `${at("[data-edit-notice], [data-conflict]")} === null`);
		await shows(page, `${at("footer [data-save-state]")}?.dataset.saveState !== "saving"`);
		await shows(page, `${at(line("Due"))} === null`);
		expect(readFileSync(file, "utf8")).toBe(theirs);
		await page.unrouteAll();

		// A link removed again stays removed.
		await loseAnswers(page, {
			lands: true,
			meanwhile: () => as("agent-1", ["issue", "dep", "remove", "ATL-43", "ATL-41"]),
		});
		await add(page, "waits");
		await page.keyboard.type("ATL-41");
		await page.keyboard.press("Enter");
		await shows(page, `${kept("Waits on")}.includes("ATL-41")`);
		const without = readFileSync(file, "utf8");
		expect(without).not.toContain(UID_41);
		await again(page, "Waits on");
		await shows(page, `${at("[data-link-notice]")} === null`);
		expect(readFileSync(file, "utf8")).toBe(without);
	});

	it("doesn't write over another issue it was marked a duplicate of meanwhile, until the person asks", async () => {
		const { page, atlas, as } = await open("page");
		const file = join(atlas, ATL_43);
		await loseAnswers(page, {
			lands: false,
			meanwhile: () =>
				as("agent-1", ["issue", "duplicate", "ATL-43", "--of", "ATL-41", "--keep-status"]),
		});
		await page.click("[data-properties] [data-add-property]");
		await page.click('[data-add-property-option="duplicate"]');
		await page.waitForSelector(`${line("Duplicate of")} input[data-link-add]`);
		await page.keyboard.type("ATL-42");
		await page.keyboard.press("Enter");
		await shows(page, `${kept("Duplicate of")}.includes("ATL-42")`);
		await again(page, "Duplicate of");
		await shows(
			page,
			`${text("[data-link-notice]")}.includes("ATL-43 was marked a duplicate of ATL-41 meanwhile")`,
		);
		await shows(page, `${value("Duplicate of")}.includes("ATL-41")`);
		expect(readFileSync(file, "utf8")).toContain(UID_41);
		// Theirs is on the page now, so sending it again is the person's choice.
		await again(page, "Duplicate of");
		await holds(file, UID_41, true);
		await holds(file, "000000000042");
		await shows(page, `${at("[data-link-notice]")} === null`);
	});

	it("is a conflict when somebody else set the field and the change never landed: a date and the status", async () => {
		const { page, atlas, as } = await open("page");
		const file = join(atlas, ATL_43);
		await loseAnswers(page, {
			lands: false,
			meanwhile: () => as("agent-1", ["issue", "edit", "ATL-43", "--due", "2027-03-01"]),
		});
		await due(page, "2026-12-31");
		await shows(page, `${kept("Due")}.includes("2026-12-31")`);
		await shows(page, `${text('[data-properties] [data-edit="due"]')} === "2027-03-01"`);
		await again(page, "Due");
		const conflict = (field: string): string => `[data-properties] [data-conflict="${field}"]`;
		await shows(page, `${text(`${conflict("due")} [data-conflict-theirs]`)} === "2027-03-01"`);
		expect(readFileSync(file, "utf8")).toContain('due: "2027-03-01"\n');
		await page.click(`${conflict("due")} [data-take-theirs]`);
		await page.unrouteAll();

		await loseAnswers(page, {
			lands: false,
			meanwhile: () => as("agent-1", ["issue", "move", "ATL-43", "--to", "canceled"]),
		});
		await page.click('[data-properties] [data-edit="status"]');
		await page.click('[data-status-option="in_progress"]');
		await shows(page, `${kept("Status")}.includes("In Progress")`);
		await again(page, "Status");
		await shows(
			page,
			`${text(`${conflict("status")} [data-conflict-theirs]`)}.includes("Canceled")`,
		);
		expect(readFileSync(file, "utf8")).toMatch(/^status: "?canceled"?$/m);
	});
});
