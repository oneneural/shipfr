import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, IssueDetail, IssueShow, WebOpen } from "@shipfr/contracts";
import type { Browser, ConsoleMessage, Page, Route } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-289.7 (SHIP-135): the status bar says whether the browser's writes saved, which conflicts wait, whether the
// page is connected, how far the index has caught up and which agents hold claims in the project, in a real browser
// (web-harness.ts) against the built binary and web build. Writes go through the service, and conflicts come from
// pages that follow no events, so no file event is waited for.

/**
 * Chrome's own console lines for a refusal's HTTP 409 and for a request the test aborts (the event stream of a page
 * that follows no events), which no page code can stop.
 */
const refusedStatus = (text: string): boolean =>
	/the server responded with a status of 4(09|22)|net::ERR_FAILED/.test(text);

/** ATL-43's acceptance criteria, for the tick's conflict. */
const BODY = [
	"",
	"## Acceptance criteria",
	"",
	"- [ ] AC-1 Dates show in the header",
	"- [ ] AC-2 Dates use the trip's time zone",
	"",
].join("\n");

const bar = (selector: string): string => `document.querySelector('footer ${selector}')`;
const saveState = `${bar("[data-save-state]")}?.dataset.saveState`;
const saveText = `${bar("[data-save-state]")}?.textContent ?? ""`;
const agents = `(${bar("[data-agents]")}?.textContent ?? "")`;
const conflicts = bar("[data-conflicts]");
const inPage = (selector: string): string =>
	`document.querySelector('[data-issue-page] ${selector}')`;

interface Opened {
	readonly m: Machine;
	readonly atlas: string;
	readonly address: string;
	readonly open: (path: string, options?: { live?: boolean }) => Promise<Page>;
	readonly errors: () => string[];
	readonly show: (ref: string) => IssueDetail;
}

async function openAtlas(): Promise<Opened> {
	const m = machine();
	const atlas = m.project("atlas");
	const issues = join(atlas, ".shipfr", "issues");
	const name = readdirSync(issues).find((entry) => entry.startsWith("ATL-43-")) as string;
	writeFileSync(join(issues, name), `${readFileSync(join(issues, name), "utf8")}${BODY}`);
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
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
		// A page that follows no events keeps the revisions it read, and isn't connected.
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

/** Holds every `editIssue` the page sends until `release`, so the test sees what the page shows meanwhile. */
async function holdEdits(
	page: Page,
): Promise<{ held: () => number; release: () => Promise<void> }> {
	const waiting: Route[] = [];
	let open = true;
	await page.route("**/v1/editIssue", async (route) => {
		if (open) waiting.push(route);
		else await route.continue();
	});
	return {
		held: () => waiting.length,
		release: async () => {
			open = false;
			for (const route of waiting.splice(0)) await route.continue();
		},
	};
}

/** Holds every `showIssue` the page sends until `release`, as `holdEdits` does for its writes. */
async function holdReads(page: Page): Promise<{ release: () => Promise<void> }> {
	const waiting: Route[] = [];
	let open = true;
	await page.route("**/v1/showIssue", async (route) => {
		if (open) waiting.push(route);
		else await route.continue();
	});
	return {
		release: async () => {
			open = false;
			for (const route of waiting.splice(0)) await route.continue();
		},
	};
}

/** Opens a field's picker on the issue page and clicks one of its options (portalled to the body). */
async function pick(page: Page, field: string, option: string): Promise<void> {
	await page.click(`[data-issue-page] [data-edit="${field}"]`);
	await page.waitForSelector(option);
	await page.click(option);
}

describe.skipIf(browser === null)("the status bar (SHIP-289.7)", () => {
	it("shows saving until the service answers, then saved beside the index's own state, and not saved with the reason", async () => {
		const { m, atlas, open, errors, show } = await openAtlas();
		// A search builds the index, so a save makes it a file behind.
		expect(shipfr(["search", "trip"], atlas, m).code).toBe(0);
		const page = await open("/projects/ATL/issues/ATL-43");
		await shows(page, `${saveState} === "idle"`);
		expect(await js<string>(page, saveText)).toBe("All saved");
		await shows(page, `${bar("[data-index-state]")}?.textContent === "Index up to date"`);

		const edits = await holdEdits(page);
		await pick(page, "priority", '[data-priority-option="high"]');
		await shows(page, `${saveState} === "saving"`);
		expect(await js<string>(page, saveText)).toBe("Saving…");
		// Still saving while the service hasn't answered: never saved before it.
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(await js<string>(page, saveState)).toBe("saving");
		expect(edits.held()).toBe(1);
		expect(show("ATL-43").priority).toBeNull();

		// An issue read brings the index's rows up to date (SHIP-300.3), so the page's own read of the issue after the
		// save's event waits here until the status bar has shown the index a file behind; otherwise it could catch up
		// first on a busy machine (SHIP-325).
		const reads = await holdReads(page);
		await edits.release();
		await shows(page, `${saveState} === "saved"`);
		expect(await js<string>(page, saveText)).toBe("Saved");
		await shows(page, `${bar("[data-index-state]")}?.textContent === "Index 1 file behind"`);
		// Still saved, or rested as All saved once its 2 s passed (a busy machine can take that long to get here).
		expect(["saved", "idle"]).toContain(await js<string>(page, saveState));
		await reads.release();
		expect(show("ATL-43").priority).toBe("high");
		// The check rests as All saved.
		await shows(page, `${saveState} === "idle"`, 4_000);
		expect(await js<string>(page, saveText)).toBe("All saved");

		// Someone else's claim refuses the page's status change: not saved, with the reason, until dismissed.
		expect(shipfr(["issue", "claim", "ATL-43"], atlas, m, { SHIPFR_ACTOR: "agent-b" }).code).toBe(
			0,
		);
		await shows(page, `${agents} === "1 agent active"`);
		await pick(page, "status", '[data-status-option="in_progress"]');
		await shows(page, `${saveState} === "failed"`);
		expect(await js<string>(page, saveText)).toContain("Not saved");
		expect(await js<string>(page, `${bar("[data-save-reason]")}.textContent`)).toBe(
			"agent-b (cli) holds ATL-43's claim, so only they can change its status.",
		);
		await page.click("footer [data-save-dismiss]");
		await shows(page, `${saveState} === "idle"`);
		expect(show("ATL-43").status).toBe("todo");
		expect(errors().filter((line) => !refusedStatus(line))).toStrictEqual([]);
	});

	it("keeps a field's conflict in the bar after the issue closes, leads back to it, and goes once settled", async () => {
		const { atlas, m, open, errors, show } = await openAtlas();
		const page = await open("/projects/ATL/issues/ATL-43", { live: false });
		await page.waitForSelector('[data-issue-page] [data-edit="priority"]');
		expect(shipfr(["issue", "edit", "ATL-43", "--priority", "urgent"], atlas, m).code).toBe(0);
		await pick(page, "priority", '[data-priority-option="low"]');
		await shows(page, `${conflicts}?.textContent === "Conflict · ATL-43"`);
		await shows(page, `${inPage("[data-conflict]")}?.dataset.conflict === "priority"`);
		expect(show("ATL-43").priority).toBe("urgent");

		// Closed, the issue's conflict still waits in the bar, and leads back to it with both values.
		await page.click('button:has-text("Back to issues")');
		await shows(page, `${inPage("[data-conflict]")} === null`);
		expect(await js<string>(page, `${conflicts}.textContent`)).toBe("Conflict · ATL-43");
		await page.click("footer [data-conflicts]");
		await page.waitForSelector("[data-conflict-list] [data-conflict-item='ATL-43']");
		expect(
			await js<string>(page, `document.querySelector("[data-conflict-list]").textContent`),
		).toContain("ATL-43's priority changed since you opened it.");
		await page.click("[data-conflict-list] [data-conflict-open]");
		await shows(page, `${inPage("[data-conflict]")}?.dataset.conflict === "priority"`);
		expect(await js<boolean>(page, `${conflicts} !== null`)).toBe(true);

		// Keep mine writes the person's value, knowingly; the conflict goes from the bar.
		await page.click("[data-issue-page] [data-keep-mine]");
		await shows(page, `${conflicts} === null`);
		await shows(page, `${saveState} === "saved" || ${saveState} === "idle"`);
		expect(show("ATL-43").priority).toBe("low");
		expect(errors().filter((line) => !refusedStatus(line))).toStrictEqual([]);
	});

	it("shows a tick refused because the issue changed as a conflict, leading to the issue and dismissable", async () => {
		const { atlas, m, open, errors, show } = await openAtlas();
		const page = await open("/projects/ATL/issues/ATL-43", { live: false });
		await page.waitForSelector('[data-issue-page] [data-criterion="AC-2"]');
		expect(shipfr(["issue", "ac", "check", "ATL-43", "AC-1"], atlas, m).code).toBe(0);
		await page.click('[data-issue-page] [data-criterion="AC-2"] input');
		await shows(page, `${conflicts}?.textContent === "Conflict · ATL-43"`);
		expect(show("ATL-43").body).toContain("- [ ] AC-2");

		// Opened from the bar on the list, it leads to the issue and goes: there is nothing left to settle.
		await page.click('button:has-text("Back to issues")');
		await page.click("footer [data-conflicts]");
		await page.click("[data-conflict-list] [data-conflict-open]");
		await page.waitForSelector('[data-issue-page] [data-criterion="AC-2"]');
		await shows(page, `${conflicts} === null`);

		// Another one, dismissed from the bar.
		expect(shipfr(["issue", "ac", "check", "ATL-43", "AC-2"], atlas, m).code).toBe(0);
		await page.click('[data-issue-page] [data-criterion="AC-1"] input');
		await shows(page, `${conflicts} !== null`);
		await page.click("footer [data-conflicts]");
		await page.click("[data-conflict-list] [data-conflict-dismiss]");
		await shows(page, `${conflicts} === null`);
		expect(errors().filter((line) => !refusedStatus(line))).toStrictEqual([]);
	});

	it("counts the agents holding claims in the project, links to its agents view, and follows them live; outside one, across the projects", async () => {
		const { atlas, m, address, open, errors } = await openAtlas();
		const page = await open("/projects/ATL");
		await shows(page, `${agents} === "No agents active"`);

		expect(shipfr(["issue", "claim", "ATL-42"], atlas, m, { SHIPFR_ACTOR: "agent-a" }).code).toBe(
			0,
		);
		await shows(page, `${agents} === "1 agent active"`);
		expect(shipfr(["issue", "claim", "ATL-43"], atlas, m, { SHIPFR_ACTOR: "agent-b" }).code).toBe(
			0,
		);
		expect(shipfr(["issue", "claim", "ATL-41"], atlas, m, { SHIPFR_ACTOR: "agent-a" }).code).toBe(
			0,
		);
		await shows(page, `${agents} === "2 agents active"`);

		// The count opens the project's agents view (SHIP-314.1): who holds what, until when.
		await page.click("footer [data-agents]");
		await page.waitForURL(`${address}/projects/ATL/agents`);
		await page.waitForSelector("[data-agent-row]");
		const rows = await js<string[]>(
			page,
			`[...document.querySelectorAll("[data-agent-row]")].map((row) => row.querySelector("[data-agent-name]").textContent + " " + row.dataset.agentRow)`,
		);
		expect(rows.toSorted()).toStrictEqual(["agent-a ATL-41", "agent-a ATL-42", "agent-b ATL-43"]);
		expect(
			await js<string>(page, `document.querySelector('[data-agent-row="ATL-43"]').textContent`),
		).toMatch(/Show trip dates in the header.*Claim until /);
		await page.click('[data-agent-row="ATL-43"] [data-agent-issue]');
		await page.waitForURL(`${address}/projects/ATL/issues/ATL-43`);

		// A release goes live.
		expect(shipfr(["issue", "release", "ATL-43"], atlas, m, { SHIPFR_ACTOR: "agent-b" }).code).toBe(
			0,
		);
		await shows(page, `${agents} === "1 agent active"`);

		// Outside a project the bar counts the distinct live holders across the registered projects, from one
		// request that reads no issue file (ADR 0031), and follows them live.
		const asked: string[] = [];
		page.on("request", (request) => {
			const path = new URL(request.url()).pathname;
			if (path.startsWith("/v1/")) asked.push(path);
		});
		await page.goto(`${address}/search?q=trip`);
		await page.waitForSelector("footer [data-save-state]");
		await shows(page, `${agents} === "1 agent active"`);
		expect(asked).toContain("/v1/listLiveClaims");
		expect(shipfr(["issue", "claim", "ATL-43"], atlas, m, { SHIPFR_ACTOR: "agent-c" }).code).toBe(
			0,
		);
		await shows(page, `${agents} === "2 agents active"`);
		expect(
			await js<string>(page, `document.querySelector("footer [data-agents]").dataset.agents`),
		).toBe("2");
		// Neither the first count nor the one after the claim read a project's issues.
		expect(asked.filter((path) => path === "/v1/listIssues")).toStrictEqual([]);
		expect(asked.filter((path) => path === "/v1/listLiveClaims").length).toBeGreaterThanOrEqual(2);
		await page.click("footer [data-agents]");
		await page.waitForURL(`${address}/agents`);
		await shows(
			page,
			`document.querySelector("[data-agents-count]")?.textContent === "2 agents active"`,
		);
		expect(errors()).toStrictEqual([]);
	});

	it("says writes wait while the page isn't connected, and that one may not have been saved when no answer comes", async () => {
		const { open, errors, show } = await openAtlas();
		const page = await open("/projects/ATL/issues/ATL-43", { live: false });
		await shows(
			page,
			`document.querySelector("footer")?.textContent.includes("Reconnecting…") === true`,
		);

		// The first send waits, as one to a service that doesn't answer would; then every send fails on the way.
		let letGo: () => void = () => undefined;
		const gone = new Promise<void>((resolve) => {
			letGo = resolve;
		});
		let sends = 0;
		await page.route("**/v1/editIssue", async (route) => {
			sends += 1;
			if (sends === 1) await gone;
			await route.abort("connectionrefused");
		});
		await pick(page, "priority", '[data-priority-option="high"]');
		await shows(page, `${saveState} === "waiting"`);
		expect(await js<string>(page, saveText)).toBe("Not connected · 1 change waiting");
		letGo();
		await shows(page, `${saveState} === "lost"`);
		expect(await js<string>(page, saveText)).toContain("Save unconfirmed");
		expect(await js<string>(page, `${bar("[data-save-reason]")}.textContent`)).toContain(
			"may have been saved",
		);
		expect(sends).toBe(2);
		expect(show("ATL-43").priority).toBeNull();
		expect(errors().filter((line) => !/net::ERR_|Failed to fetch/.test(line))).toStrictEqual([]);
	});
});
