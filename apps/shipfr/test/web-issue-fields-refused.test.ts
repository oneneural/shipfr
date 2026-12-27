import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	ATL_43,
	addByMouse as add,
	at,
	edit,
	holds,
	open,
	properties,
	value,
} from "./fields-harness.ts";
import type { FullIssue } from "./issue-harness.ts";
import { browser, shows } from "./web-harness.ts";

// SHIP-430.1: what core refuses is said beside its field and nothing is written, and what the page can't name is
// shown as it is and kept.

const line = (label: string): string => `[data-properties] [data-property="${label}"]`;
const text = (selector: string): string => `(${at(selector)}?.textContent ?? "")`;
const ATL_31 = join(".shipfr", "issues", "ATL-31-design-the-session-flow.md");
const ATL_42 = join(".shipfr", "issues", "ATL-42-add-email-sign-in.md");

/** An issue's page that hears of no change, as one a change hasn't reached yet. */
async function deaf({ page, address }: FullIssue, issue: string): Promise<void> {
	await page.route("**/v1/events", (route) => route.abort());
	await page.goto(`${address}/projects/ATL/issues/${issue}`);
	await properties(page, "page");
	await shows(page, `${at("[data-properties-reading]")} === null`);
}

/** Two documents of the project, in a mounted folder. */
function documents({ atlas, as }: FullIssue): void {
	mkdirSync(join(atlas, "docs"), { recursive: true });
	writeFileSync(join(atlas, "docs", "trips.md"), "# How trips work\n");
	writeFileSync(join(atlas, "docs", "header.md"), "# The header\n");
	as("dana", ["doc", "mount", "docs"]);
}

describe.skipIf(browser === null)("what core refuses of an issue's fields (SHIP-430.1)", () => {
	it("says a loop and a parent's own child under the field, and writes nothing", async () => {
		const atlas = await open("page");
		const { page, address, as } = atlas;
		// ATL-42 waits on ATL-31 already.
		await page.goto(`${address}/projects/ATL/issues/ATL-31`);
		await properties(page, "page");
		const before = readFileSync(join(atlas.atlas, ATL_31), "utf8");
		await add(page, "waits");
		await page.keyboard.type("ATL-42");
		await page.keyboard.press("Enter");
		await shows(page, `${text(`${line("Waits on")} [data-link-notice]`)}.includes("cycle")`);
		expect(readFileSync(join(atlas.atlas, ATL_31), "utf8")).toBe(before);

		as("dana", ["issue", "edit", "ATL-43", "--parent", "ATL-42"]);
		await page.goto(`${address}/projects/ATL/issues/ATL-42`);
		await properties(page, "page");
		const parent = readFileSync(join(atlas.atlas, ATL_42), "utf8");
		await add(page, "parent");
		await page.keyboard.type("ATL-43");
		await page.keyboard.press("Enter");
		await shows(
			page,
			`${text(`${line("Parent")} [data-edit-notice="failed"]`)}.includes("ATL-43")`,
		);
		// The value is back to none, and the line stays to say why.
		await shows(page, `!${text(edit("parent"))}.includes("ATL-43")`);
		expect(readFileSync(join(atlas.atlas, ATL_42), "utf8")).toBe(parent);
	});

	it("says a milestone and a document that are gone under theirs, and writes nothing", async () => {
		const atlas = await open("page");
		const { page } = atlas;
		documents(atlas);
		await deaf(atlas, "ATL-43");
		const file = join(atlas.atlas, ATL_43);
		const before = readFileSync(file, "utf8");

		await add(page, "milestone");
		await page.waitForSelector('[data-picker="milestone"] [data-option="m-2"]');
		const folder = join(atlas.atlas, ".shipfr", "milestones");
		for (const name of readdirSync(folder)) {
			if (name.startsWith("m-2-")) rmSync(join(folder, name));
		}
		await page.click('[data-picker="milestone"] [data-option="m-2"]');
		await shows(page, `${text(`${line("Milestone")} [data-edit-notice="failed"]`)} !== ""`);

		await add(page, "documents");
		await page.waitForSelector('[data-picker="documents"] [role="option"]');
		rmSync(join(atlas.atlas, "docs", "trips.md"));
		await page.keyboard.type("trips");
		await page.keyboard.press("Enter");
		await shows(
			page,
			`${text(`${line("Docs")} [data-link-notice="refused"]`)}.includes("docs/trips.md")`,
		);
		expect(readFileSync(file, "utf8")).toBe(before);
	});

	it("says whose claim keeps it from being blocked, and an archived project's fields only read", async () => {
		const { page, atlas, as } = await open("page");
		const file = join(atlas, ATL_43);
		as("agent-1", ["issue", "claim", "ATL-43"]);
		const before = readFileSync(file, "utf8");
		await add(page, "blocked");
		await page.selectOption('[data-picker="blocked"] select', "external");
		await page.fill('[data-picker="blocked"] [data-field="reason"] input', "The API is down");
		await page.fill('[data-picker="blocked"] [data-field="next"] input', "Wait for them");
		await page.keyboard.press("Enter");
		await shows(
			page,
			`${text(`${line("Blocked")} [data-edit-notice="claimed"]`)}.includes("holds ATL-43's claim, so only they can block or unblock it.")`,
		);
		expect(readFileSync(file, "utf8")).toBe(before);

		as("agent-1", ["issue", "release", "ATL-43"]);
		as("dana", ["project", "archive", "ATL"]);
		await page.reload();
		await page.waitForSelector("[data-properties]");
		await shows(page, `${at("[data-properties-reading]")} === null`);
		await shows(page, `${at("[data-properties] [data-edit], [data-add-property]")} === null`);
	});
});

describe.skipIf(browser === null)("a value the page can't name (SHIP-430.1)", () => {
	it("is shown as it is, and no other edit touches it", async () => {
		const { page, atlas } = await open("page");
		const file = join(atlas, ATL_43);
		const gone = "019b3fa1-2ce8-7000-8000-0000000009ff";
		writeFileSync(
			file,
			readFileSync(file, "utf8").replace(
				/\n---\n/,
				`\ntype: moon-shot # ours\nmilestone_uid: "${gone}"\ndocuments:\n  - docs/away.md\ndue: "2026-12-01"\n---\n`,
			),
		);
		await shows(page, `${value("Type")} === "moon-shot"`);
		await shows(page, `${value("Milestone")}.includes("Not a milestone of this project")`);
		await shows(page, `${value("Docs")}.includes("docs/away.md")`);
		const before = readFileSync(file, "utf8");
		await page.click(edit("due"));
		await page.fill('[data-picker="due"] input', "2026-12-31");
		await page.keyboard.press("Enter");
		await holds(file, "2026-12-31");
		expect(readFileSync(file, "utf8")).toBe(before.replace("2026-12-01", "2026-12-31"));
	});
});
