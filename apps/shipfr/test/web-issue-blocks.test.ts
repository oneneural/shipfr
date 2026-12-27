import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	ATL_43,
	add,
	at,
	change,
	edit,
	focused,
	holds,
	open,
	properties,
	value,
} from "./fields-harness.ts";
import { tabTo } from "./issue-harness.ts";
import { shipfr } from "./service-harness.ts";
import { browser, shows } from "./web-harness.ts";

// SHIP-430.1: blocking an issue, what it waits on and its documents, from the page and the pane, in a real browser with
// real keys, against the issue's file on disk.

const WEB_UID = "019b3fa1-2ce8-7000-8000-000000000200";
const WEB_7 = "019b3fa1-2ce8-7000-8000-000000000207";

describe.skipIf(browser === null)(
	"an issue's block, prerequisites and documents, by keyboard alone (SHIP-430.1)",
	() => {
		it.each(["page", "pane"] as const)(
			"blocks it, changes each part, and unblocks it, with its status as it was (%s)",
			async (view) => {
				const { page, atlas } = await open(view);
				const file = join(atlas, ATL_43);

				await add(page, "Blo", "blocked");
				// What `issue block` asks for is asked for here, and nothing is written without it.
				await page.keyboard.press("Tab");
				await page.keyboard.type("No answer");
				await page.keyboard.press("Enter");
				await shows(
					page,
					`document.querySelectorAll('[data-picker="blocked"] [data-field-problem]').length === 2`,
				);
				expect(readFileSync(file, "utf8")).not.toContain("blocked");
				await page.keyboard.press("Shift+Tab");
				await page.keyboard.type("De");
				await page.keyboard.press("Tab");
				await page.keyboard.press("Tab");
				await page.keyboard.type("Ask legal again");
				await page.keyboard.press("Tab");
				await page.keyboard.type("dana");
				await page.keyboard.press("Enter");
				const blocked = await holds(file, "blocked: true\n");
				expect(blocked).toContain("blocked_type: decision\n");
				expect(blocked).toMatch(/blocked_reason: "?No answer"?\n/);
				expect(blocked).toMatch(/blocked_next_action: "?Ask legal again"?\n/);
				expect(blocked).toMatch(/blocked_owner: "?dana"?\n/);
				expect(blocked).toContain("status: todo\n");
				await shows(page, `${value("Blocked")}.startsWith("Decision")`);

				// Each part from its own line: only its bytes change.
				await page.focus(`[data-properties] [data-property="Next by"] [data-edit]`);
				await page.keyboard.press("Enter");
				await shows(page, `document.activeElement?.value === "dana"`);
				await page.keyboard.press("Control+a");
				await page.keyboard.type("sam");
				await page.keyboard.press("Enter");
				expect(await holds(file, /blocked_owner: "?sam"?\n/)).toBe(
					blocked.replace(/(blocked_owner: "?)dana/, "$1sam"),
				);
				await page.focus(`[data-properties] [data-property="Next action"] [data-edit]`);
				await page.keyboard.press("Enter");
				await page.keyboard.press("Control+a");
				await page.keyboard.type("Call them");
				await page.keyboard.press("Enter");
				await holds(file, /blocked_next_action: "?Call them"?\n/);
				await page.focus(`[data-properties] [data-property="Blocked"] [data-edit]`);
				await page.keyboard.press("Enter");
				await page.keyboard.type("Ext");
				await page.keyboard.press("Tab");
				await page.keyboard.press("Control+a");
				await page.keyboard.type("Still no answer");
				await page.keyboard.press("Enter");
				await holds(file, /blocked_reason: "?Still no answer"?\n/);
				await holds(file, "blocked_type: external\n");

				await tabTo(page, "[data-properties] [data-unblock]");
				await page.keyboard.press("Enter");
				const free = await holds(file, "blocked: false\n");
				for (const part of ["type", "reason", "owner", "next_action"]) {
					expect(free).toContain(`blocked_${part}: null\n`);
				}
				expect(free).toContain("status: todo\n");
				await shows(page, `${at('[data-properties] [data-property="Blocked"]')} === null`);
				await shows(page, focused("[data-add-property]"));
			},
		);

		it.each(["page", "pane"] as const)(
			"adds and removes what it waits on, another project's too, and its documents (%s)",
			async (view) => {
				const { page, atlas, m, address } = await open(view);
				const file = join(atlas, ATL_43);
				const web = m.folder(join("dev", "web"));
				mkdirSync(join(web, ".shipfr", "issues"), { recursive: true });
				writeFileSync(
					join(web, ".shipfr", "project.md"),
					`---\nschema_version: 1\nuid: "${WEB_UID}"\nkey: "WEB"\nname: "Atlas web"\n---\n`,
				);
				writeFileSync(
					join(web, ".shipfr", "issues", "WEB-7-sign-in-page.md"),
					`---\nschema_version: 1\nuid: "${WEB_7}"\nid: "WEB-7"\nproject_uid: "${WEB_UID}"\ntitle: "Sign-in page"\nstatus: in_progress\ncreated_at: "2026-11-29T10:00:00Z"\n---\n`,
				);
				expect(shipfr(["project", "add"], web, m).code).toBe(0);
				mkdirSync(join(atlas, "docs"), { recursive: true });
				writeFileSync(join(atlas, "docs", "trips.md"), "# How trips work\n");
				writeFileSync(join(atlas, "docs", "header.md"), "# The header\n");
				expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
				await page.goto(`${address}/projects/ATL/issues/ATL-43`);
				await properties(page, view);

				await add(page, "Wai", "waits");
				await page.keyboard.type("email sign");
				await page.keyboard.press("Enter");
				await holds(file, "000000000042");
				await shows(page, `${value("Waits on")}.includes("ATL-42")`);
				await change(page, "waits");
				// Another project's by its key, with its title.
				await page.keyboard.type("web-");
				await shows(
					page,
					`${at('[data-picker="waits"] [data-option="WEB-7"]')}?.innerText.includes("Sign-in page")`,
				);
				await page.keyboard.press("Enter");
				await holds(file, WEB_7);
				await shows(page, `${value("Waits on")}.includes("WEB-7")`);
				await tabTo(page, '[data-properties] [data-link-remove="Remove ATL-42"]', "Shift+Tab");
				await page.keyboard.press("Enter");
				await holds(file, "000000000042", true);
				// Focus stays on the line while it has another.
				await shows(page, focused(edit("waits")));
				await tabTo(page, '[data-properties] [data-link-remove="Remove WEB-7"]', "Shift+Tab");
				await page.keyboard.press("Enter");
				await holds(file, WEB_7, true);
				await shows(page, `${at('[data-properties] [data-property="Waits on"]')} === null`);
				await shows(page, focused("[data-add-property]"));

				await add(page, "Doc", "documents");
				await page.keyboard.type("trips");
				await shows(page, `${at('[data-picker="documents"] [aria-selected="true"]')} !== null`);
				await page.keyboard.press("Enter");
				await holds(file, "docs/trips.md");
				await shows(page, `${value("Docs")}.includes("How trips work")`);
				await change(page, "documents");
				await page.keyboard.type("header.md");
				await shows(page, `${at('[data-picker="documents"] [aria-selected="true"]')} !== null`);
				await page.keyboard.press("Enter");
				await holds(file, "docs/header.md");
				await tabTo(
					page,
					'[data-properties] [data-link-remove="Remove docs/trips.md"]',
					"Shift+Tab",
				);
				await page.keyboard.press("Enter");
				await holds(file, "docs/trips.md", true);
				await shows(page, `!${value("Docs")}.includes("How trips work")`);
			},
		);
	},
);
