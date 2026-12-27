import type { Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { open } from "./fields-harness.ts";
import { machine } from "./harness.ts";
import { shipfr } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-430.1: every flag of `shipfr issue edit` and `issue block` that names a field has its place on the issue's page.
// The flags are read from the commands' own help: one added to the CLI fails here until it is given a place, or is said
// to be no field.

/** Where the page edits what a flag names: a property, a part of the block's form, or a control of its own. */
type Place =
	| { readonly property: string }
	| { readonly blocked: string }
	| { readonly control: string; readonly opens: string };

const TITLE: Place = { control: "[data-edit-title-text]", opens: "[data-edit-title]" };
const BODY: Place = { control: "[data-description-edit]", opens: "[data-description-editing]" };

const EDIT_PLACES = new Map<string, Place>([
	["title", TITLE],
	["type", { property: "type" }],
	["parent", { property: "parent" }],
	["milestone", { property: "milestone" }],
	["epic", { property: "epic" }],
	["cycle", { property: "cycle" }],
	["release", { property: "release" }],
	["status", { property: "status" }],
	["priority", { property: "priority" }],
	["assignee", { property: "assignee" }],
	["delegate", { property: "delegate" }],
	["add-label", { property: "labels" }],
	["remove-label", { property: "labels" }],
	["labels", { property: "labels" }],
	["add-doc", { property: "documents" }],
	["remove-doc", { property: "documents" }],
	["estimate", { property: "estimate" }],
	["due", { property: "due" }],
	["body-file", BODY],
]);

const BLOCK_PLACES = new Map<string, Place>([
	["type", { blocked: "type" }],
	["reason", { blocked: "reason" }],
	["next", { blocked: "next" }],
	["owner", { blocked: "owner" }],
]);

/** The flags that name no field, and what they are. */
const NO_FIELD = new Map<string, string>([
	["clear", "empties fields that have their own flags here"],
	["input", "the same fields as JSON"],
	["dry-run", "how the command runs"],
	["check", "how the command runs"],
	["expected-revision", "the page sends the revision it shows"],
	["idempotency-key", "the page makes one for each change"],
	["actor", "the page acts as the person at this machine"],
	["override", "only from the CLI (ADR 0020)"],
	["reason", "why a move is overridden or reopens: the page asks for it with the move"],
	["allow-secret", "only from the CLI"],
	["help", "the help itself"],
]);

/** A command's flags, as its help lists them; `--no-type` is `type`'s own way to clear it. */
function flagsOf(command: readonly string[], m: ReturnType<typeof machine>): string[] {
	const help = shipfr([...command, "--help"], m.root, m);
	expect(help.code).toBe(0);
	const names = [...help.stdout.matchAll(/^ {2}(?:-\w, )?--([a-z][a-z-]*)/gm)].map(
		([, name]) => name as string,
	);
	return [...new Set(names.map((name) => name.replace(/^no-/, "")))];
}

/** The flags with no place and no reason to have none. */
const unplaced = (flags: readonly string[], places: ReadonlyMap<string, Place>): string[] =>
	flags.filter((flag) => !places.has(flag) && !NO_FIELD.has(flag));

describe("the flags of issue edit and issue block", () => {
	it("each have a place on the page, or a reason to have none", () => {
		const m = machine();
		const edit = flagsOf(["issue", "edit"], m);
		const block = flagsOf(["issue", "block"], m);
		// Read, not guessed: the help still lists them as this test reads them.
		expect(edit).toContain("milestone");
		expect(edit.length).toBeGreaterThan(25);
		expect(unplaced(edit, EDIT_PLACES)).toStrictEqual([]);
		expect(unplaced(block, BLOCK_PLACES)).toStrictEqual([]);
		// And no place is for a flag that is gone.
		expect([...EDIT_PLACES.keys()].filter((flag) => !edit.includes(flag))).toStrictEqual([]);
		expect([...BLOCK_PLACES.keys()].filter((flag) => !block.includes(flag))).toStrictEqual([]);
	});

	it("would name a new field without one", () => {
		expect(unplaced(["title", "severity", "dry-run"], EDIT_PLACES)).toStrictEqual(["severity"]);
	});
});

describe.skipIf(browser === null)("each flag's place", () => {
	/** Opens a property from its line, or from Add property while it isn't set. */
	const openProperty = async (page: Page, field: string): Promise<void> => {
		const line = `[data-properties] [data-edit="${field}"]`;
		if ((await page.locator(line).count()) > 0) await page.click(line);
		else {
			await page.click("[data-properties] [data-add-property]");
			await page.click(`[data-add-property-option="${field}"]`);
		}
	};

	it("opens on the page", async () => {
		const { page, as, address } = await open("page");
		as("dana", ["epic", "create", "--title", "Sharing"]);
		as("dana", ["cycle", "create", "--starts", "2026-11-30", "--ends", "2026-12-13"]);
		as("dana", ["release", "create", "1.0.0"]);
		// ATL-42 has a description, which has its own button to edit it.
		await page.goto(`${address}/projects/ATL/issues/ATL-42`);
		await page.waitForSelector("[data-properties] [data-add-property]");
		await page.waitForSelector("[data-description-edit]");
		const places = new Map(
			[...EDIT_PLACES.values(), ...BLOCK_PLACES.values()].map((place) => [
				JSON.stringify(place),
				place,
			]),
		);
		for (const place of places.values()) {
			if ("control" in place) {
				await page.click(place.control);
				await page.waitForSelector(place.opens);
				await page.keyboard.press("Escape");
				await page.waitForSelector(place.opens, { state: "detached" });
				continue;
			}
			const field = "blocked" in place ? "blocked" : place.property;
			await openProperty(page, field);
			// A menu (status, priority) or a picker or form: what opened belongs to the field, and has focus.
			await shows(
				page,
				`document.activeElement?.closest('[data-picker="${field}"], [role="menu"]') != null`,
			);
			if ("blocked" in place) {
				expect(
					await js(
						page,
						`document.querySelector('[data-picker="blocked"] [data-field="${place.blocked}"] :is(input, select)') !== null`,
					),
					place.blocked,
				).toBe(true);
			}
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector('[data-picker], [role="menu"]') === null`);
		}
	});
});
