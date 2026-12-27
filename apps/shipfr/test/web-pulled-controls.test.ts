import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { IssueClaim, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine, success } from "./harness.ts";
import { ackFile, controlFile, keyOf, MADE_UP, shareWith } from "./pulled-controls.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-708, ADR 0030's amendment: what a person sees on the issue's page when a control or an acknowledgement comes with
// a real `git pull`. It says a file asks, never that dana did; Cancel is there to ask again, and Dismiss closes it.

const row = (id: string): string => `document.querySelector('[data-control="${id}"]')`;
const stateOf = (id: string): string => `${row(id)}?.dataset.controlState`;

async function setup(colorScheme: "light" | "dark") {
	const m = machine();
	const atlas = m.project("atlas");
	const run = (...args: string[]) => {
		const ran = shipfr([...args, "--json"], atlas, m, {
			SHIPFR_ACTOR: "claude-1",
			SHIPFR_RUNNER: "herdr",
			SHIPFR_RUNNER_CONTROLS: "cancel,retry",
		});
		return { ...ran, code: ran.code ?? 1 };
	};
	expect(run("project", "add").code).toBe(0);
	const { address } = await startService(m);
	success<IssueClaim>(run("issue", "claim", "ATL-43", "--start"));
	const open = success<WebOpen>(run("open", "--no-browser")).data;
	const context = await (browser as Browser).newContext({
		viewport: { width: 1440, height: 900 },
		colorScheme,
	});
	onTestFinished(() => context.close());
	const page = await context.newPage();
	await page.goto(open.url);
	await page.goto(`${address}/projects/ATL/issues/ATL-43`);
	await shows(page, `document.querySelector('[data-control-button="cancel"]')`);
	const theirs = shareWith(m, atlas);
	const attempt = theirs.read("executions/ATL-43-e1.md");
	const of = {
		project: keyOf(attempt, "project_uid"),
		issue: keyOf(attempt, "issue_uid"),
		execution: keyOf(attempt, "uid"),
	};
	/** Pulls what was put in the clone and loads the page again: live updates have tests of their own. */
	const pull = async (): Promise<void> => {
		theirs.pull();
		await page.reload();
	};
	return { page, atlas, theirs, of, pull, run };
}

const textOf = (page: Page, id: string): Promise<string> =>
	js<string>(page, `${row(id)}.textContent`);

async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	expect(
		found.map((v) => `${v.impact} ${v.rule}: ${v.targets.join(", ")}`),
		where,
	).toStrictEqual([]);
}

describe.skipIf(browser === null)("controls that come with a pull, on the issue's page", () => {
	it.each(["light", "dark"] as const)(
		"shows a pulled cancel as a file's, to ask again or dismiss (%s)",
		async (colorScheme) => {
			const { page, theirs, of, pull } = await setup(colorScheme);
			theirs.put("controls/ATL-43-e1-c1.md", controlFile("ATL-43-e1-c1", of, "cancel", 1));
			await pull();
			await shows(page, `${stateOf("ATL-43-e1-c1")} === "unverified"`);
			const text = await textOf(page, "ATL-43-e1-c1");
			expect(text).toContain("Unverified");
			expect(text).toContain("From a file in the project. ShipFR can't tell who asked");
			expect(text).not.toMatch(/dana|Asked by/);
			const quoted = `${row("ATL-43-e1-c1")}.querySelector("[data-control-file-text] blockquote")`;
			expect(await js<string>(page, `${quoted}.textContent`)).toBe(MADE_UP);
			await accessible(page, "an unverified cancel");

			// Cancel is still there for the person's own, and Dismiss closes the file's.
			expect(await js(page, `${row("ATL-43-e1-c1")}.querySelector("button").textContent`)).toBe(
				"Dismiss",
			);
			await page.click('[data-control-button="cancel"]');
			await shows(page, `document.activeElement?.closest('[data-control-form="cancel"]')`);
			await page.click("[data-control-submit]");
			await shows(page, `${stateOf("ATL-43-e1-c2")} === "pending"`);
			expect(await textOf(page, "ATL-43-e1-c2")).toContain("Asked by");
			await page.click('[data-control="ATL-43-e1-c1"] [data-control-withdraw]');
			await shows(page, `${stateOf("ATL-43-e1-c1")} === "withdrawn"`);
			expect(await textOf(page, "ATL-43-e1-c1")).not.toContain("dana");
			expect(await js(page, stateOf("ATL-43-e1-c2"))).toBe("pending");
		},
	);

	it("raises no alarm for one that is over: nothing to dismiss, and it says so", async () => {
		const { page, theirs, of, pull, run } = await setup("light");
		theirs.put("controls/ATL-43-e1-c1.md", controlFile("ATL-43-e1-c1", of, "cancel", 1));
		await pull();
		await shows(page, `${stateOf("ATL-43-e1-c1")} === "unverified"`);
		expect(run("issue", "release", "ATL-43").code).toBe(0);
		await page.reload();
		await shows(page, `${row("ATL-43-e1-c1")}?.textContent.includes("It is over.")`);
		const text = await textOf(page, "ATL-43-e1-c1");
		expect(text).toContain("From before ShipFR sealed these, or from another tool.");
		expect(text).not.toMatch(/Unverified|Dismiss|ask again/);
		await accessible(page, "an unverified cancel that is over");
	});

	it("keeps a person's own cancel waiting when a pulled file says it was withdrawn", async () => {
		const { page, atlas, theirs, of, pull } = await setup("light");
		await page.click('[data-control-button="cancel"]');
		await page.click("[data-control-submit]");
		await shows(page, `${stateOf("ATL-43-e1-c1")} === "pending"`);
		const own = readFileSync(join(atlas, ".shipfr/controls/ATL-43-e1-c1.md"), "utf8");
		theirs.put(
			"controls/ATL-43-e1-c1-ack.md",
			ackFile("ATL-43-e1-c1", { ...of, control: keyOf(own, "uid") }, "withdrawn", 2),
		);
		await pull();
		await shows(page, `${row("ATL-43-e1-c1")}?.querySelector("[data-control-ack-unverified]")`);
		expect(await js(page, stateOf("ATL-43-e1-c1"))).toBe("pending");
		const text = await textOf(page, "ATL-43-e1-c1");
		expect(text).toContain("A file in the project says withdrawn.");
		expect(text).not.toContain("dana");
	});
});
