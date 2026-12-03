import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { witness } from "../../../test/file-events.ts";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows, showsFileChange } from "./web-harness.ts";

// SHIP-282.11: a milestone file (`.shipfr/milestones/`, ADR 0017) edited in an editor reaches the browser live, like
// a workflow file (SHIP-272): the service watches the folder and says the project changed (`project.edited`, fields
// `milestones`), and the page reads the milestones again. A change made outside ShipFR, so the wait is the live budget
// of web-harness `showsFileChange` (2 s, or 5 s when the system was late with it), in the file-event project.

describe.skipIf(browser === null)("a milestone file edited outside ShipFR (SHIP-282.11)", () => {
	it("shows the file's new title and status in the milestones list without a reload", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		expect(shipfr(["milestone", "create", "--title", "Email sign-in"], atlas, m).code).toBe(0);
		const milestones = join(atlas, ".shipfr", "milestones");
		const [name] = readdirSync(milestones);
		if (name === undefined) throw new Error("no milestone file");
		const file = join(milestones, name);
		// Started well before the editor's change, so its stream is running by then.
		const system = witness(milestones);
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
		await page.goto(new URL("/projects/ATL/milestones", page.url()).href);
		const row = `document.querySelector('[data-milestone-row="m-1"]')`;
		await shows(page, `${row}?.textContent.includes("Email sign-in")`);
		await page.evaluate("window.__sameDocument = true");

		const wroteAt = Date.now();
		const before = readFileSync(file, "utf8");
		writeFileSync(
			file,
			before.replace("Email sign-in", "Passkey sign-in").replace("status: open", "status: done"),
		);
		expect(readFileSync(file, "utf8")).toContain("Passkey sign-in");
		await showsFileChange(
			page,
			m,
			{ wroteAt, name, system },
			`${row}?.textContent.includes("Passkey sign-in") && ${row}.querySelector("[data-milestone-status]").dataset.milestoneStatus === "done"`,
		);
		// Live, not by a reload.
		expect(await js<boolean>(page, "window.__sameDocument === true")).toBe(true);
	});
});
