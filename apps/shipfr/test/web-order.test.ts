import { readdirSync, rmSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { createServiceClient } from "@shipfr/client";
import type { Envelope, IssueList, IssueShow, ServiceEvent, WebOpen } from "@shipfr/contracts";
import type { Browser, ConsoleMessage, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, serviceFiles, shipfr, startService, until } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-289.3, ADR 0018 and ADR 0020: putting issues in order in a real browser (web-harness.ts), against the built
// binary and web build. A drag within a state's group and the keyboard's moves send what `issue rank` sends, the CLI
// lists the same order, and another browser shows it live; a move that fails says why and the list goes back to the
// stored order. Writes go through the service and the stale pages follow no events, so no file event is waited for.

/** Chrome's own console line for a refusal's HTTP status, which no page code can stop. */
const refusedStatus = (text: string): boolean =>
	/the server responded with a status of 4\d\d/.test(text) || text.includes("ERR_");

interface Opened {
	readonly m: Machine;
	readonly atlas: string;
	readonly open: (options?: { live?: boolean }) => Promise<Page>;
	readonly errors: () => string[];
	/** The To Do issues as `shipfr issue list` orders them. */
	readonly cliTodo: () => string[];
}

/** Atlas with four To Do issues, ATL-42 to ATL-45, and a service; pages open on its list. */
async function openAtlas(): Promise<Opened> {
	const m = machine();
	const atlas = m.project("atlas");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	for (const title of ["Pack the bags", "Book the train"]) {
		expect(shipfr(["issue", "create", "--title", title], atlas, m).code).toBe(0);
	}
	await startService(m);
	const logged: string[] = [];
	const open = async (options: { live?: boolean } = {}): Promise<Page> => {
		const launched = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!launched.ok) throw new Error(JSON.stringify(launched.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
		});
		onTestFinished(() => context.close());
		const page = await context.newPage();
		page.on("console", (message: ConsoleMessage) => {
			if (message.type() === "error") logged.push(message.text());
		});
		page.on("pageerror", (error) => logged.push(error.message));
		// A page that follows no events keeps the order and revisions it read, as one would that a change hasn't reached.
		if (options.live === false) await page.route("**/v1/events", (route) => route.abort());
		await page.goto(launched.data.url);
		await page.waitForSelector('[data-issue="ATL-45"]');
		return page;
	};
	const cliTodo = (): string[] => {
		const out = JSON.parse(
			shipfr(["issue", "list", "--status", "todo", "--json"], atlas, m).stdout,
		) as Envelope<IssueList>;
		if (!out.ok) throw new Error(JSON.stringify(out.error));
		return out.data.issues.map((issue) => issue.id ?? "");
	};
	return { m, atlas, open, errors: () => [...logged], cliTodo };
}

/** The To Do group's rows as the page shows them. */
const todo = (page: Page): Promise<string[]> =>
	js<string[]>(
		page,
		`[...document.querySelectorAll('section[aria-labelledby="group-todo"] [data-issue]')].map((row) => row.dataset.issue)`,
	);

/** Waits until the To Do group shows `order`. */
async function showsTodo(page: Page, order: readonly string[]): Promise<void> {
	const rows = `[...document.querySelectorAll('section[aria-labelledby="group-todo"] [data-issue]')].map((row) => row.dataset.issue).join()`;
	await shows(page, `${rows} === ${JSON.stringify(order.join())}`);
}

/** Drags the row `from` with the mouse to `y` pixels below the top of the row `over`, in steps, and lets go. */
async function drag(page: Page, from: string, over: string, y: number): Promise<void> {
	const box = async (ref: string) => {
		const found = await page.locator(`[data-issue="${ref}"]`).boundingBox();
		if (found === null) throw new Error(`no row ${ref}`);
		return found;
	};
	const start = await box(from);
	const target = await box(over);
	await page.mouse.move(start.x + 200, start.y + start.height / 2);
	await page.mouse.down();
	await page.mouse.move(start.x + 200, target.y + y, { steps: 8 });
	await page.mouse.up();
}

/** The service's change events from now on, as `@shipfr/client` follows them. */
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

const notice = `(document.querySelector("[data-order-notice]")?.textContent ?? "")`;
const announced = `document.querySelector("[data-order-announce]").textContent`;

describe.skipIf(browser === null)("putting issues in order in the browser (SHIP-289.3)", () => {
	it("drags an issue within its group, as issue rank does, and another browser shows the order live", async () => {
		const { m, open, errors, cliTodo } = await openAtlas();
		const events = await changes(m);
		const first = await open();
		const second = await open();
		expect(await todo(first)).toStrictEqual(["ATL-42", "ATL-43", "ATL-44", "ATL-45"]);

		// ATL-45 dropped between ATL-42 and ATL-43: before ATL-43, the row it passed.
		await drag(first, "ATL-45", "ATL-43", 4);
		await showsTodo(first, ["ATL-42", "ATL-45", "ATL-43", "ATL-44"]);
		expect(first.url()).toMatch(/\/projects\/ATL$/);
		expect(
			await js<string>(first, `document.querySelector("[data-order-announce]").textContent`),
		).toBe("ATL-45 moved to 2 of 4 in To Do.");
		await until(() => cliTodo().join() === "ATL-42,ATL-45,ATL-43,ATL-44");
		await showsTodo(second, ["ATL-42", "ATL-45", "ATL-43", "ATL-44"]);

		// ATL-42 dropped below the last row: the bottom.
		await drag(first, "ATL-42", "ATL-44", 30);
		await showsTodo(first, ["ATL-45", "ATL-43", "ATL-44", "ATL-42"]);
		await until(() => cliTodo().join() === "ATL-45,ATL-43,ATL-44,ATL-42");
		await showsTodo(second, ["ATL-45", "ATL-43", "ATL-44", "ATL-42"]);

		// Dragged out of its group, onto the Done group below, it stays in its own: at its bottom.
		await drag(first, "ATL-44", "ATL-41", 18);
		await showsTodo(first, ["ATL-45", "ATL-43", "ATL-42", "ATL-44"]);
		await until(() => cliTodo().join() === "ATL-45,ATL-43,ATL-42,ATL-44");
		expect(
			await js<string>(
				first,
				`document.querySelector('[data-issue="ATL-44"]').closest("section").getAttribute("aria-labelledby")`,
			),
		).toBe("group-todo");

		// Esc during a drag cancels it: nothing is sent, and letting go doesn't open the issue.
		const sent: string[] = [];
		first.on("request", (request) => {
			if (request.url().endsWith("/v1/rankIssue")) sent.push(request.url());
		});
		const row = await first.locator('[data-issue="ATL-42"]').boundingBox();
		if (row === null) throw new Error("no row");
		await first.mouse.move(row.x + 200, row.y + 10);
		await first.mouse.down();
		await first.mouse.move(row.x + 200, row.y - 60, { steps: 6 });
		await shows(first, `document.querySelector("[data-drop]") !== null`);
		await first.keyboard.press("Escape");
		await shows(first, `document.querySelector("[data-drop]") === null`);
		await first.mouse.up();
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(sent).toStrictEqual([]);
		expect(first.url()).toMatch(/\/projects\/ATL$/);
		await showsTodo(first, ["ATL-45", "ATL-43", "ATL-42", "ATL-44"]);

		// A click without a drag still opens the issue.
		await first.click('[data-issue="ATL-43"]');
		await shows(first, `location.pathname.endsWith("/issues/ATL-43")`);

		// Each move wrote the moved issue's rank alone, as the local user (ADR 0020).
		const me = userInfo().username;
		await until(() => events().length >= 3);
		expect(
			events().map((e) => [e.kind, e.issue?.id, e.fields, "actor" in e ? e.actor : undefined]),
		).toStrictEqual([
			["issue.edited", "ATL-45", ["rank"], me],
			["issue.edited", "ATL-42", ["rank"], me],
			["issue.edited", "ATL-44", ["rank"], me],
		]);
		expect(errors()).toStrictEqual([]);
	});

	it("moves the focused issue from the keyboard: one place, and to the top or bottom of its group", async () => {
		const { open, errors, cliTodo } = await openAtlas();
		const page = await open();
		const focused = `document.activeElement?.dataset.issue`;

		await page.focus('[data-issue="ATL-44"]');
		await page.keyboard.press("Alt+ArrowUp");
		await showsTodo(page, ["ATL-42", "ATL-44", "ATL-43", "ATL-45"]);
		expect(await js<string>(page, focused)).toBe("ATL-44");
		await page.keyboard.press("Alt+Shift+ArrowDown");
		await showsTodo(page, ["ATL-42", "ATL-43", "ATL-45", "ATL-44"]);
		expect(await js<string>(page, focused)).toBe("ATL-44");
		// At the bottom already: nothing to send.
		await page.keyboard.press("Alt+ArrowDown");
		await page.keyboard.press("Alt+Shift+ArrowUp");
		await showsTodo(page, ["ATL-44", "ATL-42", "ATL-43", "ATL-45"]);
		expect(
			await js<string>(page, `document.querySelector("[data-order-announce]").textContent`),
		).toBe("ATL-44 moved to 1 of 4 in To Do.");
		// ↓ alone still moves the selection, not the issue.
		await page.keyboard.press("ArrowDown");
		expect(await js<string>(page, focused)).toBe("ATL-42");
		await page.keyboard.press("Alt+ArrowDown");
		await showsTodo(page, ["ATL-44", "ATL-43", "ATL-42", "ATL-45"]);

		// Sent one after another, in the order pressed: the CLI agrees, and the page stays where it was.
		await until(() => cliTodo().join() === "ATL-44,ATL-43,ATL-42,ATL-45");
		expect(page.url()).toMatch(/\/projects\/ATL$/);
		expect(await js<string>(page, `document.querySelector("[data-order-notice]") === null`)).toBe(
			true,
		);
		expect(errors()).toStrictEqual([]);
	});

	it("keeps focus on the moved row once each move's write and the re-read after its event land", async () => {
		const { m, open, errors, cliTodo } = await openAtlas();
		const events = await changes(m);
		const page = await open();
		const focused = `document.activeElement?.dataset.issue`;
		// The page's reads of the list, counted as each answer arrives.
		let reads = 0;
		page.on("response", (response) => {
			if (response.url().endsWith("/v1/listIssues")) reads += 1;
		});
		/** Presses `key` on the focused row, then waits for its write, its event and the list read again after it. */
		const press = async (key: string, order: readonly string[]): Promise<void> => {
			const seen = events().length;
			const before = reads;
			await page.keyboard.press(key);
			await showsTodo(page, order);
			await until(() => cliTodo().join() === order.join());
			await until(() => events().length > seen);
			await until(() => reads > before);
			// Long enough for the read to render and any effect after it to run.
			await new Promise((resolve) => setTimeout(resolve, 300));
			await showsTodo(page, order);
			expect(await js<string>(page, focused), key).toBe("ATL-43");
		};
		await page.focus('[data-issue="ATL-43"]');
		await press("Alt+Shift+ArrowDown", ["ATL-42", "ATL-44", "ATL-45", "ATL-43"]);
		await press("Alt+ArrowUp", ["ATL-42", "ATL-44", "ATL-43", "ATL-45"]);
		await press("Alt+Shift+ArrowUp", ["ATL-43", "ATL-42", "ATL-44", "ATL-45"]);
		await press("Alt+ArrowDown", ["ATL-42", "ATL-43", "ATL-44", "ATL-45"]);
		await press("Alt+Shift+ArrowDown", ["ATL-42", "ATL-44", "ATL-45", "ATL-43"]);
		await press("Alt+ArrowUp", ["ATL-42", "ATL-44", "ATL-43", "ATL-45"]);
		await press("Alt+ArrowUp", ["ATL-42", "ATL-43", "ATL-44", "ATL-45"]);
		await press("Alt+Shift+ArrowDown", ["ATL-42", "ATL-44", "ATL-45", "ATL-43"]);
		expect(errors()).toStrictEqual([]);
	});

	it("moves again after a change that left the rank as the page showed it", async () => {
		const { m, atlas, open, errors, cliTodo } = await openAtlas();
		const page = await open({ live: false });
		// Another field changes under the page: its revision is stale, its rank isn't.
		expect(shipfr(["issue", "edit", "ATL-43", "--priority", "high"], atlas, m).code).toBe(0);
		await page.focus('[data-issue="ATL-43"]');
		await page.keyboard.press("Alt+ArrowDown");
		await showsTodo(page, ["ATL-42", "ATL-44", "ATL-43", "ATL-45"]);
		await until(() => cliTodo().join() === "ATL-42,ATL-44,ATL-43,ATL-45");
		const shown = JSON.parse(
			shipfr(["issue", "show", "ATL-43", "--json"], atlas, m).stdout,
		) as Envelope<IssueShow>;
		expect(shown.ok && shown.data.issue.priority).toBe("high");
		expect(await js<boolean>(page, `document.querySelector("[data-order-notice]") === null`)).toBe(
			true,
		);
		expect(errors().filter((line) => !refusedStatus(line))).toStrictEqual([]);
	});

	it("says why a move failed and shows the stored order: moved elsewhere, refused, or no answer", async () => {
		const { m, atlas, open, errors, cliTodo } = await openAtlas();
		const page = await open({ live: false });

		// Moved by the CLI since the page read it: the page's move is not sent over it.
		expect(shipfr(["issue", "rank", "ATL-43", "--top"], atlas, m).code).toBe(0);
		await page.focus('[data-issue="ATL-43"]');
		await page.keyboard.press("Alt+ArrowDown");
		await shows(page, `${notice}.includes("ATL-43 was moved elsewhere since this page showed it")`);
		await showsTodo(page, ["ATL-43", "ATL-42", "ATL-44", "ATL-45"]);
		// The polite region no longer says it moved: only the notice speaks.
		expect(await js<string>(page, announced)).toBe("");
		expect(cliTodo()).toStrictEqual(["ATL-43", "ATL-42", "ATL-44", "ATL-45"]);
		await page.click('[data-order-notice] button[aria-label="Dismiss"]');
		await shows(page, `document.querySelector("[data-order-notice]") === null`);

		// Refused by the service: the issue it would go after is gone.
		const issues = join(atlas, ".shipfr", "issues");
		const gone = readdirSync(issues).find((name) => name.startsWith("ATL-44-"));
		if (gone === undefined) throw new Error("no ATL-44 file");
		rmSync(join(issues, gone));
		await page.focus('[data-issue="ATL-42"]');
		await page.keyboard.press("Alt+ArrowDown");
		await shows(page, `${notice}.includes("ATL-42 wasn't moved:")`);
		expect(await js<string>(page, announced)).toBe("");
		await showsTodo(page, ["ATL-43", "ATL-42", "ATL-45"]);
		expect(cliTodo()).toStrictEqual(["ATL-43", "ATL-42", "ATL-45"]);

		// The connection drops twice: sent again once with the same key, then the page says it may have been saved.
		const keys: string[] = [];
		await page.route("**/v1/rankIssue", async (route) => {
			keys.push((route.request().postDataJSON() as { idempotency_key: string }).idempotency_key);
			await route.abort("connectionreset");
		});
		await page.focus('[data-issue="ATL-45"]');
		await page.keyboard.press("Alt+Shift+ArrowUp");
		await shows(
			page,
			`${notice}.includes("ShipFR didn't answer, so ATL-45's move may have been saved")`,
		);
		expect(await js<string>(page, announced)).toBe("");
		await showsTodo(page, ["ATL-43", "ATL-42", "ATL-45"]);
		expect(keys).toHaveLength(2);
		expect(new Set(keys).size).toBe(1);
		expect(cliTodo()).toStrictEqual(["ATL-43", "ATL-42", "ATL-45"]);
		expect(errors().filter((line) => !refusedStatus(line))).toStrictEqual([]);
	});
});
