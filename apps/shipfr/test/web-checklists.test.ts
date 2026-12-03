import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { createServiceClient } from "@shipfr/client";
import type { Envelope, ServiceEvent, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, serviceFiles, shipfr, startService, until } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-271.8: ticking task-list boxes on the issue page in a real browser (web-harness.ts), against the built binary
// and web build. A tick shows at once and writes one character under the revision the page shows; a stale page is
// refused and reads the issue again; on an issue another agent holds, its criteria are refused with who holds it
// while other task items still tick. Changes go through the service, so no file event is needed.

/** ATL-43 with two acceptance criteria and a note's task item: AC-1 is file line 13, AC-2 14, "Ask Dana" 18. */
const BODY = [
	"",
	"## Acceptance criteria",
	"",
	"- [ ] AC-1 Dates show in the header",
	"- [ ] AC-2 Dates use the trip's time zone",
	"",
	"## Notes",
	"",
	"- [ ] Ask Dana about formats",
	"",
].join("\n");

const box = (selector: string): string => `document.querySelector('[data-issue-page] ${selector}')`;
const ac = (id: string): string => `[data-criterion="${id}"]`;
const dana = "[data-task-line]";
const checked = (selector: string): string => `${box(selector)}?.dataset.checked === "true"`;
const notice = `document.querySelector('[data-issue-page] [data-tick-notice]')`;

async function atlasPage(
	setup: (page: Page) => Promise<void> = async () => undefined,
): Promise<{ m: Machine; atlas: string; page: Page; file: () => string }> {
	const m = machine();
	const atlas = m.project("atlas");
	const issues = join(atlas, ".shipfr", "issues");
	const name = readdirSync(issues).find((entry) => entry.startsWith("ATL-43-")) as string;
	const path = join(issues, name);
	writeFileSync(path, `${readFileSync(path, "utf8")}${BODY}`);
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	const { address } = await startService(m);
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));
	const context = await (browser as Browser).newContext({ viewport: { width: 1440, height: 900 } });
	onTestFinished(() => context.close());
	const page = await context.newPage();
	await setup(page);
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="ATL-43"]');
	await page.goto(`${address}/projects/ATL/issues/ATL-43`);
	await page.waitForSelector(`[data-issue-page] ${ac("AC-2")}`);
	return { m, atlas, page, file: () => readFileSync(path, "utf8") };
}

/** The running service's change events from now on, as `@shipfr/client` follows them. */
async function changes(m: Machine) {
	const record = serviceFiles(m).read();
	if (record === null) throw new Error("no service running");
	const client = createServiceClient({ address: record.address, token: record.token });
	const events: ServiceEvent[] = [];
	const controller = new AbortController();
	onTestFinished(() => controller.abort());
	void client.subscribe({ onEvent: (event) => events.push(event), signal: controller.signal });
	await until(() => events.some((event) => event.type === "ready"));
	return () =>
		events.filter((e): e is Extract<ServiceEvent, { type: "change" }> => e.type === "change");
}

describe.skipIf(browser === null)("ticking checklist boxes on the issue page (SHIP-271.8)", () => {
	it("shows a tick at once, writes only its box under the page's revision, and takes Space", async () => {
		// Hold each write a moment, to see the page show the tick before the service answers.
		let held = 0;
		const { m, page, file } = await atlasPage(async (page) => {
			await page.route("**/v1/editIssue", async (route) => {
				held += 1;
				await new Promise((resolve) => setTimeout(resolve, 600));
				await route.continue();
			});
		});
		const events = await changes(m);
		const before = file();

		await page.click(`[data-issue-page] ${ac("AC-2")} input`);
		await shows(page, checked(ac("AC-2")), 300);
		expect(file()).toBe(before);
		await until(() => file() !== before, 5_000);
		expect(file()).toBe(before.replace("- [ ] AC-2", "- [x] AC-2"));
		expect(held).toBe(1);
		await shows(page, `${box("h2")}?.textContent.includes("1/2")`);

		// The keyboard: the box takes focus, and Space ticks it.
		await page.focus(`[data-issue-page] ${dana} input`);
		expect(await js<boolean>(page, `document.activeElement === ${box(`${dana} input`)}`)).toBe(
			true,
		);
		await page.keyboard.press("Space");
		await shows(page, checked(dana), 300);
		await until(() => file().includes("- [x] Ask Dana"), 5_000);
		// Again, back: a second write under the revision the first left.
		await page.keyboard.press("Space");
		await until(() => file().includes("- [ ] Ask Dana"), 5_000);
		expect(file()).toBe(before.replace("- [ ] AC-2", "- [x] AC-2"));
		expect(await js<string | null>(page, notice)).toBeNull();

		// Each write is the signed-in local user's.
		await until(() => events().length >= 3, 5_000);
		expect(
			events().map((e) => [e.kind, e.fields, "actor" in e ? e.actor : undefined]),
		).toStrictEqual(
			Array.from({ length: 3 }, () => ["issue.edited", ["body"], userInfo().username]),
		);
	});

	it("refuses a tick on a page that is behind the file, writes nothing, and reads the issue again", async () => {
		// No live changes reach this page, so it keeps the revision it read.
		const { m, atlas, page, file } = await atlasPage(async (page) => {
			await page.route("**/v1/events", (route) => route.abort());
		});
		expect(shipfr(["issue", "ac", "check", "ATL-43", "AC-1"], atlas, m).code).toBe(0);
		const changed = file();
		expect(await js<boolean>(page, checked(ac("AC-1")))).toBe(false);

		await page.click(`[data-issue-page] ${ac("AC-2")} input`);
		await shows(page, `${notice}?.dataset.tickNotice === "stale"`);
		expect(await js<string>(page, `${notice}.textContent`)).toContain(
			"ATL-43 changed since this page read it",
		);
		// It now shows the file as it is: AC-1 checked by the CLI, AC-2 not.
		await shows(page, checked(ac("AC-1")));
		await shows(page, `!(${checked(ac("AC-2"))})`);
		expect(file()).toBe(changed);
	});

	it("on an issue another agent holds, refuses its criteria with who holds it, and ticks other items", async () => {
		const { m, atlas, page, file } = await atlasPage();
		expect(shipfr(["issue", "claim", "ATL-43"], atlas, m, { SHIPFR_ACTOR: "agent-a" }).code).toBe(
			0,
		);
		await shows(
			page,
			`document.querySelector("[data-issue-page]")?.textContent.includes("agent-a")`,
		);
		const before = file();

		await page.click(`[data-issue-page] ${ac("AC-1")} input`);
		await shows(page, `${notice}?.dataset.tickNotice === "claimed"`);
		expect(await js<string>(page, `${notice}.textContent`)).toContain(
			"agent-a (cli) holds ATL-43's claim, so only they can tick AC-1.",
		);
		// Put back, and nothing written.
		await shows(page, `!(${checked(ac("AC-1"))})`);
		expect(file()).toBe(before);

		await page.click(`[data-issue-page] ${dana} input`);
		await until(() => file().includes("- [x] Ask Dana"), 5_000);
		expect(file()).toBe(before.replace("- [ ] Ask Dana", "- [x] Ask Dana"));
		await shows(page, `${notice} === null`);
	});
});
