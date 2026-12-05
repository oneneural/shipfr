import { userInfo } from "node:os";
import { createServiceClient } from "@shipfr/client";
import type {
	Envelope,
	IssueDetail,
	IssueList,
	IssueShow,
	ServiceEvent,
	WebOpen,
} from "@shipfr/contracts";
import type { Browser, ConsoleMessage, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, serviceFiles, shipfr, startService, until } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-289.4, ADR 0020: the board in a real browser (web-harness.ts), against the built binary and web build. A card
// dragged to another column is the status edit the status menu makes, and only the columns the workflow allows take
// it; a refused move puts it back and says why; a drag within a column is the list's `rankIssue`; the keyboard does
// both; the CLI and another browser see each change. Writes go through the service and the stale pages follow no
// events, so no file event is waited for.

/** Chrome's own console line for a refusal's HTTP status, which no page code can stop. */
const refusedStatus = (text: string): boolean =>
	/the server responded with a status of 4\d\d/.test(text) || text.includes("ERR_");

interface Opened {
	readonly m: Machine;
	readonly atlas: string;
	/** A signed-in page on Atlas's issues, switched to the board unless `list` is asked for. */
	readonly open: (options?: { live?: boolean; list?: boolean }) => Promise<Page>;
	readonly errors: () => string[];
	readonly show: (ref: string) => IssueDetail;
	/** A status's issues as `shipfr issue list` orders them. */
	readonly cli: (status: string) => string[];
}

/**
 * Atlas (ATL-9 in Review, ATL-31 In Progress, ATL-41 Done, ATL-42 and ATL-43 To Do) with ATL-44 and ATL-45 added in
 * To Do, and a service.
 */
async function openAtlas(
	setup: (m: Machine, atlas: string) => void = () => undefined,
): Promise<Opened> {
	const m = machine();
	const atlas = m.project("atlas");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	for (const title of ["Pack the bags", "Book the train"]) {
		expect(shipfr(["issue", "create", "--title", title], atlas, m).code).toBe(0);
	}
	setup(m, atlas);
	await startService(m);
	const logged: string[] = [];
	const open = async (options: { live?: boolean; list?: boolean } = {}): Promise<Page> => {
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
		// A page that follows no events keeps the statuses and revisions it read, as one would that a change hasn't reached.
		if (options.live === false) await page.route("**/v1/events", (route) => route.abort());
		await page.goto(launched.data.url);
		await page.waitForSelector('[data-issue="ATL-45"]');
		if (options.list !== true) {
			await page.click('[data-layout="board"]');
			await page.waitForSelector('[data-issue-board] [data-issue="ATL-45"]');
		}
		return page;
	};
	const show = (ref: string): IssueDetail => {
		const out = JSON.parse(
			shipfr(["issue", "show", ref, "--json"], atlas, m).stdout,
		) as Envelope<IssueShow>;
		if (!out.ok) throw new Error(JSON.stringify(out.error));
		return out.data.issue;
	};
	const cli = (status: string): string[] => {
		const out = JSON.parse(
			shipfr(["issue", "list", "--status", status, "--json"], atlas, m).stdout,
		) as Envelope<IssueList>;
		if (!out.ok) throw new Error(JSON.stringify(out.error));
		return out.data.issues.map((issue) => issue.id ?? "");
	};
	return { m, atlas, open, errors: () => [...logged], show, cli };
}

/** A column's cards as the page shows them, by the column's status. */
const cardsIn = (page: Page, status: string): Promise<string[]> =>
	js<string[]>(
		page,
		`[...document.querySelectorAll('[data-column="${status}"] [data-issue]')].map((card) => card.dataset.issue)`,
	);

/** Waits until the column of `status` shows `cards`, in order. */
async function showsColumn(page: Page, status: string, cards: readonly string[]): Promise<void> {
	const shown = `[...document.querySelectorAll('[data-column="${status}"] [data-issue]')].map((card) => card.dataset.issue).join()`;
	await shows(page, `${shown} === ${JSON.stringify(cards.join())}`);
}

async function boxOf(page: Page, selector: string) {
	const found = await page.locator(selector).first().boundingBox();
	if (found === null) throw new Error(`nothing at ${selector}`);
	return found;
}

/** Holds the card `from` with the mouse and moves it, in steps, to the point `to` gives; then lets go unless `hold`. */
async function drag(
	page: Page,
	from: string,
	to: { x: number; y: number },
	hold = false,
): Promise<void> {
	const start = await boxOf(page, `[data-issue="${from}"]`);
	await page.mouse.move(start.x + start.width / 2, start.y + 12);
	await page.mouse.down();
	await page.mouse.move(to.x, to.y, { steps: 10 });
	if (!hold) await page.mouse.up();
}

/** A point inside the column of `status`, below its header. */
async function inColumn(page: Page, status: string): Promise<{ x: number; y: number }> {
	const column = await boxOf(page, `[data-column="${status}"]`);
	return { x: column.x + column.width / 2, y: column.y + 300 };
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

const announced = `document.querySelector("[data-order-announce]").textContent`;
const noticeOf = (ref: string): string => `document.querySelector('[data-move-notice="${ref}"]')`;

describe.skipIf(browser === null)("the board in the browser (SHIP-289.4)", () => {
	it("shows a column per workflow state, switches back to the list, and remembers the choice", async () => {
		const { open, errors } = await openAtlas();
		const page = await open({ list: true });
		expect(await js<string | null>(page, `document.querySelector("[data-issue-board]")`)).toBe(
			null,
		);
		await page.click('[data-layout="board"]');
		await page.waitForSelector("[data-issue-board]");
		expect(
			await js<string[]>(
				page,
				`[...document.querySelectorAll("[data-column]")].map((column) => column.dataset.column)`,
			),
		).toStrictEqual(["todo", "in_progress", "review", "done", "canceled"]);
		// Every column in workflow order, the empty one too, each in the manual order.
		expect(await cardsIn(page, "todo")).toStrictEqual(["ATL-42", "ATL-43", "ATL-44", "ATL-45"]);
		expect(await cardsIn(page, "in_progress")).toStrictEqual(["ATL-31"]);
		expect(await cardsIn(page, "canceled")).toStrictEqual([]);
		expect(
			await js<string>(page, `document.querySelector('[data-layout="board"]').ariaPressed`),
		).toBe("true");

		// Kept across a reload, and across a service restart's new port, as a cookie of the host.
		await page.reload();
		await page.waitForSelector('[data-issue-board] [data-issue="ATL-45"]');
		await page.click('[data-layout="list"]');
		await page.waitForSelector('section[aria-labelledby="group-todo"] [data-issue="ATL-45"]');
		await page.reload();
		await page.waitForSelector('section[aria-labelledby="group-todo"] [data-issue="ATL-45"]');
		expect(await js<string | null>(page, `document.querySelector("[data-issue-board]")`)).toBe(
			null,
		);

		// A card is a link: a click opens its issue.
		await page.click('[data-layout="board"]');
		await page.click('[data-issue-board] [data-issue="ATL-43"]');
		await shows(page, `location.pathname.endsWith("/issues/ATL-43")`);
		expect(errors()).toStrictEqual([]);
	});

	it("drags a card to another column to change its status, and within its column to put it in order", async () => {
		const { m, open, errors, show, cli } = await openAtlas();
		const events = await changes(m);
		const first = await open();
		const second = await open();

		// To Review: the status edit, which the CLI and the other browser see.
		await drag(first, "ATL-44", await inColumn(first, "review"));
		await showsColumn(first, "review", ["ATL-9", "ATL-44"]);
		expect(await js<string>(first, announced)).toBe("ATL-44 moved to Review.");
		await until(() => show("ATL-44").status === "review");
		await showsColumn(second, "review", ["ATL-9", "ATL-44"]);
		await showsColumn(second, "todo", ["ATL-42", "ATL-43", "ATL-45"]);
		expect(first.url()).toMatch(/\/projects\/ATL$/);

		// Within To Do: ATL-45 dropped above ATL-42 goes to the top, as issue rank --top.
		const top = await boxOf(first, '[data-issue="ATL-42"]');
		await drag(first, "ATL-45", { x: top.x + top.width / 2, y: top.y + 4 });
		await showsColumn(first, "todo", ["ATL-45", "ATL-42", "ATL-43"]);
		expect(await js<string>(first, announced)).toBe("ATL-45 moved to 1 of 3 in To Do.");
		await until(() => cli("todo").join() === "ATL-45,ATL-42,ATL-43");
		await showsColumn(second, "todo", ["ATL-45", "ATL-42", "ATL-43"]);

		// Dropped between the columns, nothing happens; Esc cancels a drag.
		const sent: string[] = [];
		first.on("request", (request) => {
			if (/\/v1\/(editIssue|rankIssue)$/.test(request.url())) sent.push(request.url());
		});
		const gap = await boxOf(first, '[data-column="todo"]');
		await drag(first, "ATL-43", { x: gap.x + gap.width + 6, y: gap.y + 200 });
		await drag(first, "ATL-43", await inColumn(first, "done"), true);
		await shows(first, `document.querySelector('[data-column="done"][data-over]') !== null`);
		await first.keyboard.press("Escape");
		await shows(first, `document.querySelector("[data-card-ghost]") === null`);
		await first.mouse.up();
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(sent).toStrictEqual([]);
		expect(first.url()).toMatch(/\/projects\/ATL$/);
		expect(show("ATL-43").status).toBe("todo");

		// Each move wrote one field, as the local user (ADR 0020).
		const me = userInfo().username;
		await until(() => events().length >= 2);
		expect(
			events().map((e) => [e.kind, e.issue?.id, e.fields, "actor" in e ? e.actor : undefined]),
		).toStrictEqual([
			["issue.edited", "ATL-44", ["status"], me],
			["issue.edited", "ATL-45", ["rank"], me],
		]);
		expect(errors()).toStrictEqual([]);
	});

	it("takes a card only into the columns its workflow allows, and puts back a refused move with why", async () => {
		const { m, atlas, open, errors, show } = await openAtlas((m, atlas) => {
			expect(shipfr(["workflow", "use", "software", "--map", "todo=ready"], atlas, m).code).toBe(0);
		});
		const page = await open();
		const revision = show("ATL-43").revision;

		// From Ready the workflow allows Specification, In Progress and Canceled; a drag shows which columns take it.
		await drag(page, "ATL-43", await inColumn(page, "triage"), true);
		const accepts = await js<Record<string, string>>(
			page,
			`Object.fromEntries([...document.querySelectorAll("[data-column][data-accepts]")].map((c) => [c.dataset.column, c.dataset.accepts]))`,
		);
		expect(accepts).toMatchObject({
			triage: "no",
			specification: "yes",
			in_progress: "yes",
			review: "no",
			done: "no",
			canceled: "yes",
		});
		expect(accepts.ready).toBeUndefined();
		// Let go over Triage: refused here, nothing sent.
		await page.mouse.up();
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(await cardsIn(page, "ready")).toContain("ATL-43");
		expect(show("ATL-43").revision).toBe(revision);

		// Into In Progress: the claim gate refuses it (the browser claims nothing), and it goes back with the reason.
		await drag(page, "ATL-43", await inColumn(page, "in_progress"));
		await shows(page, `${noticeOf("ATL-43")} !== null`);
		const notice = await js<string>(page, `${noticeOf("ATL-43")}.textContent`);
		expect(notice).toContain("ATL-43 can't move from Ready to In Progress");
		expect(notice).toMatch(/claim/i);
		expect(notice).toContain("--override");
		await showsColumn(page, "ready", ["ATL-42", "ATL-43", "ATL-44", "ATL-45"]);
		expect(await js<string>(page, announced)).toBe("");
		expect(show("ATL-43").revision).toBe(revision);

		// An agent holds ATL-43's claim: only they can move it.
		expect(shipfr(["issue", "claim", "ATL-43"], atlas, m, { SHIPFR_ACTOR: "agent-a" }).code).toBe(
			0,
		);
		await page.click(`[data-move-notice="ATL-43"] button[aria-label="Dismiss"]`);
		await drag(page, "ATL-43", await inColumn(page, "specification"));
		await shows(
			page,
			`${noticeOf("ATL-43")}?.textContent.includes("agent-a (cli) holds ATL-43's claim, so only they can change its status.")`,
		);
		await showsColumn(page, "ready", ["ATL-42", "ATL-43", "ATL-44", "ATL-45"]);
		expect(show("ATL-43").status).toBe("ready");
		expect(errors().filter((line) => !refusedStatus(line))).toStrictEqual([]);
	});

	it("never writes over a status that changed since the page read it, and moves again when only another field did", async () => {
		const { m, atlas, open, errors, show } = await openAtlas();
		const page = await open({ live: false });

		// Another field changed: the revision is stale, the status isn't, so the move goes again.
		expect(shipfr(["issue", "edit", "ATL-42", "--priority", "high"], atlas, m).code).toBe(0);
		await drag(page, "ATL-42", await inColumn(page, "review"));
		await until(() => show("ATL-42").status === "review");
		expect(show("ATL-42").priority).toBe("high");
		expect(await js<boolean>(page, `${noticeOf("ATL-42")} === null`)).toBe(true);

		// The CLI moved ATL-43 to Done since: the page's move isn't written, and the card goes where the file says.
		expect(shipfr(["issue", "move", "ATL-43", "--to", "done"], atlas, m).code).toBe(0);
		await drag(page, "ATL-43", await inColumn(page, "in_progress"));
		await shows(
			page,
			`${noticeOf("ATL-43")}?.textContent.includes("ATL-43 was moved to Done since this page showed it, so it wasn't moved.")`,
		);
		await showsColumn(page, "done", ["ATL-41", "ATL-43"]);
		expect(show("ATL-43").status).toBe("done");

		// No answer twice: sent again once with the same key, then the page says it may have been saved.
		const keys: string[] = [];
		await page.route("**/v1/editIssue", async (route) => {
			keys.push((route.request().postDataJSON() as { idempotency_key: string }).idempotency_key);
			await route.abort("connectionreset");
		});
		await drag(page, "ATL-44", await inColumn(page, "canceled"));
		await shows(
			page,
			`${noticeOf("ATL-44")}?.textContent.includes("ShipFR didn't answer, so ATL-44's move to Canceled may have been saved.")`,
		);
		await shows(
			page,
			`document.querySelector('[data-column="todo"] [data-issue="ATL-44"]') !== null`,
		);
		expect(keys).toHaveLength(2);
		expect(new Set(keys).size).toBe(1);
		expect(show("ATL-44").status).toBe("todo");
		expect(errors().filter((line) => !refusedStatus(line))).toStrictEqual([]);
	});

	it("moves cards from the keyboard alone, announcing each place and keeping focus on the card", async () => {
		const { m, open, errors, show, cli } = await openAtlas();
		const events = await changes(m);
		const page = await open();
		const focused = `document.activeElement?.dataset.issue`;
		let reads = 0;
		page.on("response", (response) => {
			if (response.url().endsWith("/v1/listIssues")) reads += 1;
		});
		/** Waits for a write's event and the list read again after it, then for any effect after that read. */
		const settled = async (seen: number, before: number): Promise<void> => {
			await until(() => events().length > seen);
			await until(() => reads > before);
			await new Promise((resolve) => setTimeout(resolve, 300));
		};

		// Arrows move focus: ↓ in a column, → to the next column with cards, ← back.
		await page.focus('[data-issue="ATL-43"]');
		await page.keyboard.press("ArrowDown");
		expect(await js<string>(page, focused)).toBe("ATL-44");
		await page.keyboard.press("ArrowRight");
		expect(await js<string>(page, focused)).toBe("ATL-31");
		await page.keyboard.press("ArrowLeft");
		expect(await js<string>(page, focused)).toBe("ATL-42");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		expect(await js<string>(page, focused)).toBe("ATL-44");

		// Alt and → to In Progress: written, announced, and focus stays on the card in its new column.
		let seen = events().length;
		let before = reads;
		await page.keyboard.press("Alt+ArrowRight");
		await shows(
			page,
			`document.querySelector('[data-column="in_progress"] [data-issue="ATL-44"]') !== null`,
		);
		expect(await js<string>(page, announced)).toBe("ATL-44 moved to In Progress.");
		await until(() => show("ATL-44").status === "in_progress");
		await settled(seen, before);
		expect(await js<string>(page, focused)).toBe("ATL-44");

		// Alt, Shift and ↑ to the top of In Progress, as in the list.
		seen = events().length;
		before = reads;
		await page.keyboard.press("Alt+Shift+ArrowUp");
		await showsColumn(page, "in_progress", ["ATL-44", "ATL-31"]);
		expect(await js<string>(page, announced)).toBe("ATL-44 moved to 1 of 2 in In Progress.");
		await until(() => cli("in_progress").join() === "ATL-44,ATL-31");
		await settled(seen, before);
		expect(await js<string>(page, focused)).toBe("ATL-44");

		// Alt and ← twice: back to To Do (in the order's place), then nowhere further left, which is said.
		seen = events().length;
		before = reads;
		await page.keyboard.press("Alt+ArrowLeft");
		await shows(
			page,
			`document.querySelector('[data-column="todo"] [data-issue="ATL-44"]') !== null`,
		);
		await until(() => show("ATL-44").status === "todo");
		await settled(seen, before);
		expect(await js<string>(page, focused)).toBe("ATL-44");
		await page.keyboard.press("Alt+ArrowLeft");
		expect(await js<string>(page, announced)).toBe(
			"ATL-44 has no column to the left that its workflow allows.",
		);
		expect(page.url()).toMatch(/\/projects\/ATL$/);
		expect(errors()).toStrictEqual([]);
	});

	it("keeps focus on the card through repeated column moves, once each write and the re-read after its event land", async () => {
		const { m, open, errors, show } = await openAtlas();
		const events = await changes(m);
		const page = await open();
		const focused = `document.activeElement?.dataset.issue ?? document.activeElement?.tagName`;
		let reads = 0;
		page.on("response", (response) => {
			if (response.url().endsWith("/v1/listIssues")) reads += 1;
		});
		await js(
			page,
			`(window.__focus = [], ["focusin", "focusout"].forEach((type) => window.addEventListener(type, (e) => window.__focus.push(type + ":" + (e.target.dataset?.issue ?? e.target.tagName) + ">" + (e.relatedTarget?.dataset?.issue ?? e.relatedTarget?.tagName ?? "null"))), true), 0)`,
		);
		/** Presses `key` on the focused card, then waits for its write, its event and the list read again after it. */
		const press = async (key: string, status: string, step: number): Promise<void> => {
			const seen = events().length;
			const before = reads;
			await page.keyboard.press(key);
			await shows(
				page,
				`document.querySelector('[data-column="${status}"] [data-issue="ATL-43"]') !== null`,
			);
			await until(() => show("ATL-43").status === status);
			await until(() => events().length > seen);
			await until(() => reads > before);
			// Long enough for the read to render and any effect after it to run.
			await new Promise((resolve) => setTimeout(resolve, 400));
			await shows(
				page,
				`document.querySelector('[data-column="${status}"] [data-issue="ATL-43"]') !== null`,
			);
			expect(
				await js<string>(page, focused),
				`${step}: ${key} to ${status}; ${await js<string>(page, "JSON.stringify(window.__focus.slice(-12))")}`,
			).toBe("ATL-43");
			expect(await js<string>(page, announced)).toBe(
				`ATL-43 moved to ${status === "todo" ? "To Do" : status === "in_progress" ? "In Progress" : "Review"}.`,
			);
		};
		await page.focus('[data-issue="ATL-43"]');
		const moves: readonly [string, string][] = [
			["Alt+ArrowRight", "in_progress"],
			["Alt+ArrowLeft", "todo"],
			["Alt+ArrowRight", "in_progress"],
			["Alt+ArrowRight", "review"],
			["Alt+ArrowLeft", "in_progress"],
			["Alt+ArrowLeft", "todo"],
			["Alt+ArrowRight", "in_progress"],
			["Alt+ArrowLeft", "todo"],
		];
		for (const [index, [key, status]] of moves.entries()) await press(key, status, index + 1);
		expect(page.url()).toMatch(/\/projects\/ATL$/);
		expect(errors()).toStrictEqual([]);
	});

	it("never lets Alt and an arrow on the page reach the browser's Back while the board shows", async () => {
		const { open, errors, show } = await openAtlas();
		const page = await open();
		// Another page first, so the board has a history entry to go back to.
		await page.click('a[href="/projects/ATL/milestones"]');
		await shows(page, `location.pathname === "/projects/ATL/milestones"`);
		await page.goBack();
		await page.waitForSelector('[data-issue-board] [data-issue="ATL-43"]');
		await page.focus('[data-issue="ATL-43"]');
		await js(page, `(document.activeElement.blur(), 0)`);
		expect(await js<string>(page, `document.activeElement.tagName`)).toBe("BODY");
		// Focus on the page: the keys move the selected card, as the arrows move the selection, and nothing navigates.
		await page.keyboard.press("Alt+ArrowLeft");
		await page.keyboard.press("Alt+ArrowRight");
		await until(() => show("ATL-43").status === "in_progress");
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(page.url()).toMatch(/\/projects\/ATL$/);
		expect(await js<string>(page, `document.activeElement?.dataset.issue`)).toBe("ATL-43");
		expect(errors()).toStrictEqual([]);
	});
});
