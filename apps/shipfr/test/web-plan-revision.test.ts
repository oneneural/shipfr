import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, ConsoleMessage } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { openRecord } from "./issue-harness.ts";
import { revisionNow, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-329.1 (ADR 0026): the issue page's Plan record shows the plan's revision, and isn't there without a plan, in a real
// browser (web-harness.ts) against the built binary and web build. The plan is written through the service, so the
// page hears the change event and no file event is needed; each wait is an arrival check (`shows`).

const plan = `document.querySelector('[data-issue-page] [data-record="plan"]')`;
const revision = `document.querySelector('[data-issue-page] [data-plan-revision]')`;

describe.skipIf(browser === null)("the plan's revision on the issue page (SHIP-329.1)", () => {
	it("shows no plan line, then the first 12 hex digits of a written plan's revision, with the whole one on hover", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const { address } = await startService(m);
		const open = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!open.ok) throw new Error(JSON.stringify(open.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
		});
		onTestFinished(() => context.close());
		const page = await context.newPage();
		const errors: string[] = [];
		page.on("console", (message: ConsoleMessage) => {
			if (message.type() === "error") errors.push(message.text());
		});
		page.on("pageerror", (error) => errors.push(error.message));
		await page.goto(open.data.url);
		await page.waitForSelector('[data-issue="ATL-42"]');
		await page.goto(`${address}/projects/ATL/issues/ATL-42`);
		await page.waitForSelector("[data-issue-page] article");

		expect(await js(page, `${plan} === null`)).toBe(true);
		expect(await js(page, `${revision} === null`)).toBe(true);

		const text = "1. Send the code.\n2. Check it.";
		const file = join(m.root, "plan.md");
		writeFileSync(file, `${text}\n`);
		const set = shipfr(
			[
				"issue",
				"note",
				"ATL-42",
				"--section",
				"plan",
				"--set",
				"--body-file",
				file,
				"--expected-revision",
				revisionNow("issue", "ATL-42", atlas, m),
			],
			atlas,
			m,
		);
		expect(set.code, set.stderr).toBe(0);
		const full = `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
		await openRecord(page, "plan");
		await shows(page, `${revision}?.dataset.planRevision === ${JSON.stringify(full)}`);
		expect(await js(page, `${revision}.textContent`)).toBe(full.slice(7, 19));
		expect(await js<string>(page, `${revision}.title`)).toContain(full);
		expect(errors).toStrictEqual([]);
	});
});
