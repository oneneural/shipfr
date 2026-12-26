import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { createServiceClient } from "@shipfr/client";
import type { Envelope, IssueDetail, IssueShow, ServiceEvent, WebOpen } from "@shipfr/contracts";
import type { Browser, ConsoleMessage, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { openProperty } from "./issue-harness.ts";
import { type Machine, serviceFiles, shipfr, startService, until } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-289.2, ADR 0020: creating and editing issues in a real browser (web-harness.ts), against the built binary and
// web build. Quick create from the list shows in another browser and the CLI; the title, status, priority, assignee
// and labels edit in place, each under the revision the page read; the status menu offers only the workflow's moves
// and a gate's refusal says why; a field changed since the page read it shows both values and writes only what the
// person chooses. Writes go through the service and the conflicts come from pages that follow no events, so no file
// event is waited for.

/** Chrome's own console line for a refusal's HTTP 409, which no page code can stop. */
const refusedStatus = (text: string): boolean =>
	/the server responded with a status of 4(09|22)/.test(text);

interface Opened {
	readonly m: Machine;
	readonly atlas: string;
	readonly address: string;
	readonly open: (path: string, options?: { live?: boolean }) => Promise<Page>;
	readonly errors: () => string[];
	readonly show: (ref: string) => IssueDetail;
}

async function openAtlas(
	setup: (m: Machine, atlas: string) => void = () => undefined,
): Promise<Opened> {
	const m = machine();
	const atlas = m.project("atlas");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	setup(m, atlas);
	const { address } = await startService(m);
	const logged: string[] = [];
	const open = async (path: string, options: { live?: boolean } = {}): Promise<Page> => {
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
		// A page that follows no events keeps the revisions it read, as one would that a change hasn't reached yet.
		if (options.live === false) await page.route("**/v1/events", (route) => route.abort());
		await page.goto(launched.data.url);
		await page.waitForSelector('[data-issue="ATL-43"]');
		if (path !== "/projects/ATL") await page.goto(`${address}${path}`);
		return page;
	};
	const show = (ref: string): IssueDetail => {
		const out = JSON.parse(
			shipfr(["issue", "show", ref, "--json"], atlas, m).stdout,
		) as Envelope<IssueShow>;
		if (!out.ok) throw new Error(JSON.stringify(out.error));
		return out.data.issue;
	};
	return { m, atlas, address, open, errors: () => [...logged], show };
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

const inPage = (selector: string): string =>
	`document.querySelector('[data-issue-page] ${selector}')`;
const text = (selector: string): string => `${inPage(selector)}?.textContent ?? ""`;
/** A picker's value as the page shows it: its slug, or `""` for none. */
const value = (field: string): string => `${inPage(`[data-edit="${field}"]`)}?.dataset.value`;
const noticeOf = (field: string): string =>
	`document.querySelector('[data-issue-page] [data-edit-notice][data-field="${field}"]')`;

/** Opens a field's picker on the issue page and clicks one of its options (portalled to the body). */
async function pick(page: Page, field: string, option: string): Promise<void> {
	await page.click(`[data-issue-page] [data-edit="${field}"]`);
	await page.waitForSelector(option);
	await page.click(option);
}

describe.skipIf(browser === null)("creating and editing issues in the browser (SHIP-289.2)", () => {
	it("creates an issue from the list with a title and a status, shown in another browser and the CLI", async () => {
		const { m, atlas, open, errors, show } = await openAtlas();
		const events = await changes(m);
		const first = await open("/projects/ATL");
		const second = await open("/projects/ATL");

		// C opens the row; its status starts at the workflow's first state and can be changed.
		await first.keyboard.press("c");
		await first.waitForSelector("[data-create-title]");
		expect(await js<string>(first, `document.activeElement?.dataset.createTitle`)).toBe("");
		await first.click("[data-create-status]");
		await first.click('[data-status-option="in_progress"]');
		await first.fill("[data-create-title]", "  Plan the   packing list ");
		await first.keyboard.press("Enter");

		// Written, selected in this list, and live in the other browser.
		await shows(first, `document.querySelector('[data-issue="ATL-44"]')`);
		await shows(first, `document.querySelector('[data-issue="ATL-44"]')?.dataset.selected === ""`);
		expect(await js<boolean>(first, `document.querySelector("[data-quick-create]") === null`)).toBe(
			true,
		);
		await shows(second, `document.querySelector('[data-issue="ATL-44"]')`);
		expect(
			await js<string>(second, `document.querySelector('[data-issue="ATL-44"]').textContent`),
		).toContain("Plan the packing list");
		const created = show("ATL-44");
		expect([created.title, created.status]).toStrictEqual(["Plan the packing list", "in_progress"]);
		expect(shipfr(["issue", "list", "--status", "in_progress"], atlas, m).stdout).toContain(
			"ATL-44",
		);

		// A group's + opens the row in its state; Esc closes it without writing.
		await first.click('[data-create-in="done"]');
		await first.waitForSelector("[data-create-title]");
		expect(
			await js<string>(first, `document.querySelector("[data-create-status]").dataset.value`),
		).toBe("done");
		await first.fill("[data-create-title]", "Not this one");
		await first.keyboard.press("Escape");
		await shows(first, `document.querySelector("[data-quick-create]") === null`);
		// The New issue button opens it too, and a refusal stays in the row with the title.
		await first.click("[data-new-issue]");
		await first.fill("[data-create-title]", "Second");
		await first.keyboard.press("Enter");
		await shows(first, `document.querySelector('[data-issue="ATL-45"]')`);
		expect(show("ATL-45").status).toBe("todo");
		// Each create names the local user the service runs as (ADR 0020), never written to the file.
		await until(() => events().length >= 2);
		const me = userInfo().username;
		expect(
			events().map((e) => [e.kind, e.issue?.id, "actor" in e ? e.actor : undefined]),
		).toStrictEqual([
			["issue.created", "ATL-44", me],
			["issue.created", "ATL-45", me],
		]);
		expect(errors()).toStrictEqual([]);
	});

	it("keeps a draft's key until it is answered, so pressing Enter again after a lost answer creates one issue", async () => {
		const { m, atlas, open, errors, show } = await openAtlas();
		const page = await open("/projects/ATL");
		// The service gets the first two sends (the press and the page's own resend) but their answers are lost.
		const keys: string[] = [];
		await page.route("**/v1/createIssue", async (route) => {
			keys.push((route.request().postDataJSON() as { idempotency_key: string }).idempotency_key);
			if (keys.length > 2) return route.continue();
			await route.fetch();
			return route.abort("connectionreset");
		});
		await page.keyboard.press("c");
		await page.fill("[data-create-title]", "Book the ferry");
		await page.keyboard.press("Enter");
		await shows(
			page,
			`document.querySelector("[data-create-error]")?.textContent.includes("may have been created")`,
		);
		expect(show("ATL-44").title).toBe("Book the ferry");
		// Enter again on the same draft: the same key, so ShipFR answers with the issue it already made.
		await page.focus("[data-create-title]");
		await page.keyboard.press("Enter");
		await shows(page, `document.querySelector('[data-issue="ATL-44"]')?.dataset.selected === ""`);
		expect(keys).toHaveLength(3);
		expect(new Set(keys).size).toBe(1);
		const listed = shipfr(["issue", "list", "--json"], atlas, m).stdout;
		expect(listed.match(/Book the ferry/g)).toHaveLength(1);
		expect(listed).not.toContain("ATL-45");
		// A changed title is a new draft, with a new key.
		await page.keyboard.press("c");
		await page.fill("[data-create-title]", "Book the bus");
		await page.keyboard.press("Enter");
		await shows(page, `document.querySelector('[data-issue="ATL-45"]')`);
		expect(keys).toHaveLength(4);
		expect(keys[3]).not.toBe(keys[0]);
		expect(errors().filter((line) => !line.includes("ERR_"))).toStrictEqual([]);
	});

	it("edits the title, status, priority, assignee and labels in place, each as the local user", async () => {
		const { m, open, errors, show } = await openAtlas();
		const events = await changes(m);
		const page = await open("/projects/ATL/issues/ATL-43");
		await page.waitForSelector('[data-issue-page] [data-edit="status"]');

		// Title: a click edits it, Enter saves; Esc puts it back.
		await page.click("[data-issue-page] [data-edit-title-text]");
		await page.fill("[data-issue-page] [data-edit-title]", "Show trip dates in the page header");
		await page.keyboard.press("Enter");
		await until(() => show("ATL-43").title === "Show trip dates in the page header");
		await page.click("[data-issue-page] [data-edit-title-text]");
		await page.fill("[data-issue-page] [data-edit-title]", "Never saved");
		await page.keyboard.press("Escape");
		expect(await js<string>(page, text("[data-edit-title-text]"))).toBe(
			"Show trip dates in the page header",
		);

		// Status: the simple preset offers every state.
		await page.click('[data-issue-page] [data-edit="status"]');
		await page.waitForSelector("[data-status-option]");
		expect(
			await js<string[]>(
				page,
				`[...document.querySelectorAll("[data-status-option]")].map((e) => e.dataset.statusOption)`,
			),
		).toStrictEqual(["todo", "in_progress", "review", "done", "canceled"]);
		await page.click('[data-status-option="review"]');
		await until(() => show("ATL-43").status === "review");
		expect(await js<string>(page, value("status"))).toBe("review");

		// Priority.
		await pick(page, "priority", '[data-priority-option="high"]');
		await until(() => show("ATL-43").priority === "high");

		// Assignee: typed, then cleared.
		await page.click('[data-issue-page] [data-edit="assignee"]');
		await page.fill('[data-picker="assignee"] input', "dana");
		await page.press('[data-picker="assignee"] input', "Enter");
		await until(() => show("ATL-43").assignee === "dana");
		await page.click('[data-issue-page] [data-edit="assignee"]');
		await page.waitForSelector('[data-assignee-option=""]');
		await page.click('[data-assignee-option=""]');
		await until(() => show("ATL-43").assignee === null);
		// A suggestion: the project's assignees (ATL-42's ship-cl).
		await page.click('[data-issue-page] [data-edit="assignee"]');
		await page.waitForSelector('[data-assignee-option="ship-cl"]');
		await page.click('[data-assignee-option="ship-cl"]');
		await until(() => show("ATL-43").assignee === "ship-cl");

		// Labels: a new one typed, one the project uses picked, then one taken off; each writes the whole list.
		await openProperty(page, "labels");
		await page.fill('[data-picker="labels"] input', "web");
		await page.press('[data-picker="labels"] input', "Enter");
		await until(() => show("ATL-43").labels.join() === "web");
		await page.click('[data-label-option="backend"]');
		await until(() => show("ATL-43").labels.join() === "web,backend");
		await page.click('[data-label-option="web"]');
		await until(() => show("ATL-43").labels.join() === "backend");
		await page.keyboard.press("Escape");

		await until(() => events().length >= 9);
		const me = userInfo().username;
		expect(
			events().map((e) => [e.kind, e.fields?.join(), "actor" in e ? e.actor : undefined]),
		).toStrictEqual(
			[
				"title",
				"status",
				"priority",
				"assignee",
				"assignee",
				"assignee",
				"labels",
				"labels",
				"labels",
			].map((field) => ["issue.edited", field, me]),
		);
		expect(errors()).toStrictEqual([]);
	});

	it("offers only the workflow's moves, and shows a gate's reasons when it refuses one", async () => {
		const {
			m,
			atlas: root,
			open,
			errors,
			show,
		} = await openAtlas((m, atlas) => {
			expect(shipfr(["workflow", "use", "software", "--map", "todo=ready"], atlas, m).code).toBe(0);
		});
		const page = await open("/projects/ATL/issues/ATL-43");
		await page.waitForSelector('[data-issue-page] [data-edit="status"]');
		const revision = show("ATL-43").revision;

		await page.click('[data-issue-page] [data-edit="status"]');
		await page.waitForSelector("[data-status-option]");
		expect(
			await js<string[]>(
				page,
				`[...document.querySelectorAll("[data-status-option]")].map((e) => e.dataset.statusOption)`,
			),
		).toStrictEqual(["specification", "ready", "in_progress", "canceled"]);
		// In Progress needs the mover's claim; the browser holds none.
		await page.click('[data-status-option="in_progress"]');
		await shows(page, `${noticeOf("status")}?.dataset.editNotice === "refused"`);
		const notice = await js<string>(page, `${noticeOf("status")}.textContent`);
		expect(notice).toMatch(/claim/i);
		expect(notice).toContain("--override");
		await shows(page, `${value("status")} === "ready"`);
		expect(show("ATL-43").revision).toBe(revision);

		// An agent's claim fences the status: the refusal names it.
		expect(shipfr(["issue", "claim", "ATL-43"], root, m, { SHIPFR_ACTOR: "agent-a" }).code).toBe(0);
		await shows(
			page,
			`document.querySelector("[data-issue-page]")?.textContent.includes("agent-a")`,
		);
		await pick(page, "status", '[data-status-option="specification"]');
		await shows(page, `${noticeOf("status")}?.dataset.editNotice === "claimed"`);
		expect(await js<string>(page, `${noticeOf("status")}.textContent`)).toContain(
			"agent-a (cli) holds ATL-43's claim, so only they can change its status.",
		);
		await shows(page, `${value("status")} === "ready"`);
		expect(show("ATL-43").status).toBe("ready");
		expect(errors().filter((line) => !refusedStatus(line))).toStrictEqual([]);
	});

	it("shows a field changed since the page read it, and writes only what the person chooses", async () => {
		const { m, atlas: root, open, errors, show } = await openAtlas();
		const page = await open("/projects/ATL/issues/ATL-43", { live: false });
		await page.waitForSelector('[data-issue-page] [data-edit="priority"]');
		const conflict = `document.querySelector('[data-issue-page] [data-conflict]')`;

		// Another client sets the priority the page still shows as none; the page's pick is a conflict.
		expect(shipfr(["issue", "edit", "ATL-43", "--priority", "low"], root, m).code).toBe(0);
		await pick(page, "priority", '[data-priority-option="high"]');
		await shows(page, `${conflict}?.dataset.conflict === "priority"`);
		expect(
			await js<string>(page, `${conflict}.querySelector("[data-conflict-theirs]").textContent`),
		).toBe("Low");
		expect(
			await js<string>(page, `${conflict}.querySelector("[data-conflict-yours]").textContent`),
		).toBe("High");
		await shows(page, `${value("priority")} === "low"`);
		expect(show("ATL-43").priority).toBe("low");
		// Take theirs: nothing is written.
		const before = show("ATL-43").revision;
		await page.click("[data-issue-page] [data-take-theirs]");
		await shows(page, `${conflict} === null`);
		expect(show("ATL-43").revision).toBe(before);

		// Another field changed: the edit goes again by itself (answer 1-A), and both changes stay.
		expect(shipfr(["issue", "edit", "ATL-43", "--assignee", "dana"], root, m).code).toBe(0);
		await pick(page, "priority", '[data-priority-option="urgent"]');
		await until(() => show("ATL-43").priority === "urgent");
		expect(show("ATL-43").assignee).toBe("dana");
		expect(await js<boolean>(page, `${conflict} === null`)).toBe(true);

		// A hand edit of the title, then the page's: Keep mine writes the page's over it, knowingly.
		const issues = join(root, ".shipfr", "issues");
		const file = join(issues, readdirSync(issues).find((n) => n.startsWith("ATL-43-")) as string);
		writeFileSync(
			file,
			readFileSync(file, "utf8").replace(
				'title: "Show trip dates in the header"',
				'title: "Dates in the header (hand edit)"',
			),
		);
		await page.click("[data-issue-page] [data-edit-title-text]");
		await page.fill("[data-issue-page] [data-edit-title]", "Trip dates in the header");
		await page.keyboard.press("Enter");
		await shows(page, `${conflict}?.dataset.conflict === "title"`);
		expect(
			await js<string>(page, `${conflict}.querySelector("[data-conflict-theirs]").textContent`),
		).toBe("Dates in the header (hand edit)");
		expect(show("ATL-43").title).toBe("Dates in the header (hand edit)");
		await page.click("[data-issue-page] [data-keep-mine]");
		await until(() => show("ATL-43").title === "Trip dates in the header");
		await shows(page, `${conflict} === null`);
		expect(show("ATL-43").priority).toBe("urgent");
		expect(
			errors().filter((line) => !refusedStatus(line) && !line.includes("ERR_FAILED")),
		).toStrictEqual([]);
	});

	it("compares with what the person saw when the editor opened, so a change that lands while it is open is a conflict", async () => {
		const { m, atlas: root, open, errors, show } = await openAtlas();
		const page = await open("/projects/ATL/issues/ATL-43");
		await page.waitForSelector('[data-issue-page] [data-edit="priority"]');
		const conflict = `document.querySelector('[data-issue-page] [data-conflict]')`;
		const agent = { SHIPFR_ACTOR: "agent-a" };

		// The title editor is open on "Show trip dates in the header" when an agent renames the issue.
		await page.click("[data-issue-page] [data-edit-title-text]");
		expect(await page.inputValue("[data-issue-page] [data-edit-title]")).toBe(
			"Show trip dates in the header",
		);
		expect(
			shipfr(["issue", "edit", "ATL-43", "--title", "Renamed by an agent"], root, m, agent).code,
		).toBe(0);
		await shows(page, `document.title.includes("Renamed by an agent")`);
		// The open field still shows what the person was editing; their save is a conflict, not an overwrite.
		expect(await page.inputValue("[data-issue-page] [data-edit-title]")).toBe(
			"Show trip dates in the header",
		);
		await page.fill("[data-issue-page] [data-edit-title]", "Renamed by the founder");
		await page.keyboard.press("Enter");
		await shows(page, `${conflict}?.dataset.conflict === "title"`);
		expect(
			await js<string>(page, `${conflict}.querySelector("[data-conflict-theirs]").textContent`),
		).toBe("Renamed by an agent");
		expect(
			await js<string>(page, `${conflict}.querySelector("[data-conflict-yours]").textContent`),
		).toBe("Renamed by the founder");
		expect(show("ATL-43").title).toBe("Renamed by an agent");
		await page.click("[data-issue-page] [data-take-theirs]");
		await shows(page, `${conflict} === null`);
		expect(show("ATL-43").title).toBe("Renamed by an agent");

		// The priority menu is open on none when the agent sets Low; the person's High is a conflict.
		await page.click('[data-issue-page] [data-edit="priority"]');
		await page.waitForSelector('[data-priority-option="high"]');
		expect(shipfr(["issue", "edit", "ATL-43", "--priority", "low"], root, m, agent).code).toBe(0);
		await shows(page, `${value("priority")} === "low"`);
		await page.click('[data-priority-option="high"]');
		await shows(page, `${conflict}?.dataset.conflict === "priority"`);
		expect(
			await js<string>(page, `${conflict}.querySelector("[data-conflict-theirs]").textContent`),
		).toBe("Low");
		expect(
			await js<string>(page, `${conflict}.querySelector("[data-conflict-yours]").textContent`),
		).toBe("High");
		expect(show("ATL-43").priority).toBe("low");
		// Keep mine writes it, knowingly.
		await page.click("[data-issue-page] [data-keep-mine]");
		await until(() => show("ATL-43").priority === "high");
		expect(show("ATL-43").title).toBe("Renamed by an agent");

		// The labels picker opened on none; an agent adds one; the person's pick is a conflict, theirs kept.
		await openProperty(page, "labels");
		await page.waitForSelector('[data-picker="labels"] input');
		expect(shipfr(["issue", "edit", "ATL-43", "--labels", "agent"], root, m, agent).code).toBe(0);
		await until(() => show("ATL-43").labels.join() === "agent");
		await shows(page, `document.querySelector('[data-label-option="agent"]')`);
		await page.fill('[data-picker="labels"] input', "web");
		await page.press('[data-picker="labels"] input', "Enter");
		await shows(page, `${conflict}?.dataset.conflict === "labels"`);
		expect(show("ATL-43").labels).toStrictEqual(["agent"]);
		await page.keyboard.press("Escape");
		expect(errors().filter((line) => !refusedStatus(line))).toStrictEqual([]);
	});

	it("never writes over a change the person didn't see, even one that came in under their own pending edit", async () => {
		const { m, atlas: root, open, errors, show } = await openAtlas();
		const page = await open("/projects/ATL/issues/ATL-43");
		await page.waitForSelector('[data-issue-page] [data-edit="priority"]');
		const conflict = `document.querySelector('[data-issue-page] [data-conflict]')`;
		// The page's writes wait until the test lets them go.
		let release = (): void => undefined;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		await page.route("**/v1/editIssue", async (route) => {
			await held;
			await route.continue();
		});

		// The person picks High; before it is written another client sets Low (and an assignee, to see the read land).
		await pick(page, "priority", '[data-priority-option="high"]');
		expect(
			shipfr(["issue", "edit", "ATL-43", "--priority", "low", "--assignee", "dana"], root, m).code,
		).toBe(0);
		await shows(page, `${inPage('[data-edit="assignee"]')}?.textContent.includes("dana")`);
		// The read came in under the pending High, so the page still shows High, and the person picks Urgent from it.
		expect(await js<string>(page, value("priority"))).toBe("high");
		await pick(page, "priority", '[data-priority-option="urgent"]');
		release();

		// Neither is written over Low: the page shows the conflict with both values, the person's last pick as yours.
		await shows(
			page,
			`${conflict}?.dataset.conflict === "priority" && ${conflict}.querySelector("[data-conflict-yours]").textContent === "Urgent"`,
		);
		await shows(page, `${value("priority")} === "low"`);
		expect(
			await js<string>(page, `${conflict}.querySelector("[data-conflict-theirs]").textContent`),
		).toBe("Low");
		expect(show("ATL-43").priority).toBe("low");
		// Keep mine writes it, knowingly.
		await page.click("[data-issue-page] [data-keep-mine]");
		await until(() => show("ATL-43").priority === "urgent");
		expect(show("ATL-43").assignee).toBe("dana");
		expect(errors().filter((line) => !refusedStatus(line))).toStrictEqual([]);
	});
});
