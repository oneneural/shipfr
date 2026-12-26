import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { createServiceClient } from "@shipfr/client";
import type { Envelope, ServiceEvent, WebOpen } from "@shipfr/contracts";
import type { Browser, ConsoleMessage, Page, Route } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { openRecord } from "./issue-harness.ts";
import { type Machine, serviceFiles, shipfr, startService, until } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-271.8: ticking task-list boxes on the issue page in a real browser (web-harness.ts), against the built binary
// and web build. A tick shows at once and writes one character under the revision the page shows; a stale page is
// refused and reads the issue again; on an issue another agent holds, its criteria are refused with who holds it
// while other task items still tick. Changes go through the service, so no file event is needed.
// No wait here is a speed budget on a busy machine (SHIP-272): "at once" is checked as an order (the page shows the
// tick while the test still holds the write), and each wait for a write or an event is an arrival check (`until`'s
// 10 s). A refusal's only console line is the browser's own for its 409, and its notice goes by itself.

/** Chrome's own console line for a refusal's HTTP 409, which no page code can stop (SHIP-272). */
const expected409 = (text: string): boolean =>
	text.includes("the server responded with a status of 409");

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

async function atlasPage(setup: (page: Page) => Promise<void> = async () => undefined): Promise<{
	m: Machine;
	atlas: string;
	page: Page;
	file: () => string;
	errors: () => string[];
}> {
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
	const logged: string[] = [];
	page.on("console", (message: ConsoleMessage) => {
		if (message.type() === "error") logged.push(message.text());
	});
	page.on("pageerror", (error) => logged.push(error.message));
	await setup(page);
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="ATL-43"]');
	await page.goto(`${address}/projects/ATL/issues/ATL-43`);
	await page.waitForSelector(`[data-issue-page] ${ac("AC-2")}`);
	return { m, atlas, page, file: () => readFileSync(path, "utf8"), errors: () => [...logged] };
}

/**
 * Holds each `editIssue` the page sends until the test lets it go, to see the page show a tick before the service
 * answers, whatever the machine's load.
 */
function holdWrites(): {
	setup: (page: Page) => Promise<void>;
	held: () => number;
	release: () => Promise<void>;
} {
	const waiting: Route[] = [];
	return {
		setup: async (page) => {
			await page.route("**/v1/editIssue", (route) => {
				waiting.push(route);
			});
		},
		held: () => waiting.length,
		release: async () => {
			await until(() => waiting.length > 0);
			await waiting.shift()?.continue();
		},
	};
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
		const writes = holdWrites();
		const { m, page, file, errors } = await atlasPage(writes.setup);
		const events = await changes(m);
		const before = file();

		// At once: the page shows the tick and the progress while the write is still held.
		await page.click(`[data-issue-page] ${ac("AC-2")} input`);
		await shows(page, checked(ac("AC-2")));
		await shows(page, `${box("[data-criteria=acceptance_criteria]")}?.textContent.includes("1/2")`);
		expect(writes.held()).toBe(1);
		expect(file()).toBe(before);
		await writes.release();
		await until(() => file() !== before);
		expect(file()).toBe(before.replace("- [ ] AC-2", "- [x] AC-2"));

		// The keyboard: the box takes focus, and Space ticks it.
		await openRecord(page, "notes");
		await page.focus(`[data-issue-page] ${dana} input`);
		expect(await js<boolean>(page, `document.activeElement === ${box(`${dana} input`)}`)).toBe(
			true,
		);
		await page.keyboard.press("Space");
		await shows(page, checked(dana));
		expect(file()).not.toContain("- [x] Ask Dana");
		await writes.release();
		await until(() => file().includes("- [x] Ask Dana"));
		// Again, back: a second write under the revision the first left.
		await page.keyboard.press("Space");
		await shows(page, `!(${checked(dana)})`);
		await writes.release();
		await until(() => file().includes("- [ ] Ask Dana"));
		expect(file()).toBe(before.replace("- [ ] AC-2", "- [x] AC-2"));
		expect(writes.held()).toBe(0);
		expect(await js<string | null>(page, notice)).toBeNull();
		expect(errors()).toStrictEqual([]);

		// Each write is the signed-in local user's.
		await until(() => events().length >= 3);
		expect(
			events().map((e) => [e.kind, e.fields, "actor" in e ? e.actor : undefined]),
		).toStrictEqual(
			Array.from({ length: 3 }, () => ["issue.edited", ["body"], userInfo().username]),
		);
	});

	it("keeps a tick on its way over a read of the issue that lands meanwhile (SHIP-272)", async () => {
		const writes = holdWrites();
		const { m, atlas, page, file } = await atlasPage(writes.setup);
		const before = file();
		await openRecord(page, "notes");
		await page.click(`[data-issue-page] ${dana} input`);
		await shows(page, checked(dana));
		// A claim changes no file, but its event makes the page read the issue again while the tick is held.
		expect(shipfr(["issue", "claim", "ATL-43"], atlas, m, { SHIPFR_ACTOR: "agent-a" }).code).toBe(
			0,
		);
		await shows(
			page,
			`document.querySelector("[data-issue-page]")?.textContent.includes("agent-a")`,
		);
		expect(await js<boolean>(page, checked(dana))).toBe(true);
		expect(file()).toBe(before);
		await writes.release();
		await until(() => file().includes("- [x] Ask Dana"));
		expect(await js<boolean>(page, checked(dana))).toBe(true);
	});

	it("refuses a tick on a page that is behind the file, writes nothing, and reads the issue again", async () => {
		// No live changes reach this page, so it keeps the revision it read.
		const { m, atlas, page, file, errors } = await atlasPage(async (page) => {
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
		// The browser logs the expected 409 and the event stream this test cut; nothing else.
		expect(
			errors().filter((text) => !text.includes("ERR_FAILED") && !expected409(text)),
		).toStrictEqual([]);
		// The notice goes by itself, after 6 s (an arrival check).
		await shows(page, `${notice} === null`, 10_000);
	});

	it("on an issue another agent holds, refuses its criteria with who holds it, and ticks other items", async () => {
		const { m, atlas, page, file, errors } = await atlasPage();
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

		expect(errors().filter((text) => !expected409(text))).toStrictEqual([]);

		await openRecord(page, "notes");
		await page.click(`[data-issue-page] ${dana} input`);
		await until(() => file().includes("- [x] Ask Dana"));
		expect(file()).toBe(before.replace("- [ ] Ask Dana", "- [x] Ask Dana"));
		await shows(page, `${notice} === null`);
	});
});
