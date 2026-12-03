import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { witness } from "../../../test/file-events.ts";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows, showsFileChange } from "./web-harness.ts";

// SHIP-272: the project's own workflow file (`.shipfr/workflows/`, ADR 0012) edited in an editor reaches the browser
// live, like an issue file: the service watches the folder and says the project changed (`project.edited`, fields
// `workflow`), and the page reads its states again. A change made outside ShipFR, so the wait is the live budget of
// web-harness `showsFileChange` (2 s, or 5 s when the system was late with it), in the file-event project.

/** The simple preset's states as a file, with To Do labeled `todo`. */
const flow = (todo: string): string =>
	[
		"---",
		"schema_version: 1",
		'name: "Atlas flow"',
		"states:",
		...[
			["todo", todo, "unstarted"],
			["in_progress", "In Progress", "started"],
			["review", "Review", "review"],
			["done", "Done", "done"],
			["canceled", "Canceled", "canceled"],
		].flatMap(([slug, label, category]) => [
			`  - slug: ${slug}`,
			`    label: "${label}"`,
			`    category: ${category}`,
			"    next: any",
		]),
		"---",
		"",
	].join("\n");

const groupLabels = `[...document.querySelectorAll("[data-issue-list] section h2")].map((h) => h.childNodes[1]?.textContent)`;

describe.skipIf(browser === null)("a workflow file edited outside ShipFR (SHIP-272)", () => {
	it("shows the file's new labels in the list without a reload", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const workflows = join(atlas, ".shipfr", "workflows");
		mkdirSync(workflows, { recursive: true });
		const file = join(workflows, "flow.md");
		writeFileSync(file, flow("To Do"));
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		expect(shipfr(["workflow", "use", "flow.md"], atlas, m).code).toBe(0);
		// Started well before the editor's change, so its stream is running by then.
		const system = witness(workflows);
		onTestFinished(() => system.close());
		await startService(m);
		const open = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!open.ok) throw new Error(JSON.stringify(open.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
		});
		onTestFinished(() => context.close());
		const page = await context.newPage();
		await page.goto(open.data.url);
		await page.waitForSelector('[data-issue="ATL-42"]');
		await shows(page, `${groupLabels}.includes("To Do")`);
		await page.evaluate("window.__sameDocument = true");

		const wroteAt = Date.now();
		writeFileSync(file, flow("Up next"));
		expect(readFileSync(file, "utf8")).toContain('label: "Up next"');
		await showsFileChange(
			page,
			m,
			{ wroteAt, name: "flow.md", system },
			`${groupLabels}.includes("Up next") && !${groupLabels}.includes("To Do")`,
		);
		// Live, not by a reload.
		expect(await js<boolean>(page, "window.__sameDocument === true")).toBe(true);
	});
});
