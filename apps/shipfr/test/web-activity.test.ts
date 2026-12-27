import { userInfo } from "node:os";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import { createFileActivityStore } from "@shipfr/store";
import type { Browser, ConsoleMessage, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { noon, ZONE } from "./noon-zone.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-314.3, ADR 0024: the workspace and project Activity pages in a real browser (web-harness.ts) against the built
// binary and web build: who changed what, newest first, each entry linked to its item; live as the terminal changes
// things; filtered by project, person or agent and kind in the URL; paged; in light and dark. Read-only: the page sends
// no write. Every change is ShipFR's own, whose events need no file event, so this file runs with the rest.

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const ATL_42 = { uid: "019b3fa1-2ce8-7000-8000-000000000042", id: "ATL-42" };

/** The methods the page may call here: reads only. */
const READS = new Set([
	"listProjects",
	// The sidebar's Inbox count (SHIP-333.3).
	"listRequests",
	"showProject",
	"listIssues",
	"showIssue",
	"listComments",
	"listMilestones",
	"listEpics",
	"listCycles",
	"listReleases",
	"listViews",
	"showWorkflow",
	"listAgents",
	"listLiveClaims",
	"listActivity",
	"readyIssues",
	"listExecutions",
	"showExecution",
	"indexStatus",
	"search",
	"listDocs",
	"showDoc",
]);

/** Each row as kind and who: `issue.moved ship-cl`. */
const rows = `[...document.querySelectorAll("[data-activity-entry]")].map((row) => row.dataset.activityKind + " " + row.querySelector("[data-activity-actor]").textContent)`;
const count = `document.querySelectorAll("[data-activity-entry]").length`;
const path = (page: Page): string => {
	const url = new URL(page.url());
	return `${url.pathname}${url.search}`;
};

interface Opened {
	readonly m: Machine;
	readonly address: string;
	readonly open: (path: string, scheme?: "light" | "dark") => Promise<Page>;
	readonly errors: () => string[];
	readonly writes: () => string[];
	readonly run: (args: readonly string[], actor: string) => void;
}

/**
 * 60 comments an agent made yesterday already in the log (written to it directly, as an earlier service would have),
 * from noon in the browser's zone, so to the page they are yesterday's at any time of the day; then Atlas and Studio
 * added, a move and a comment from the terminal, and the service.
 */
async function openWorkspace(): Promise<Opened> {
	const m = machine();
	const atlas = m.project("atlas");
	const studio = m.folder("dev/studio");
	const store = createFileActivityStore(m.data);
	const yesterday = noon(-1);
	for (let n = 0; n < 60; n++) {
		store.record({
			at: new Date(yesterday + n * 60_000).toISOString(),
			kind: "comment.added",
			origin: "shipfr",
			project: { uid: ATLAS_UID, key: "ATL" },
			actor: "agent-old",
			agent: null,
			via: null,
			issue: { ...ATL_42, file: ".shipfr/issues/ATL-42-add-email-sign-in.md" },
			document: null,
			comment: { id: `c${n}` },
			git_link: null,
			review: null,
			evidence: null,
			execution: null,
			fields: null,
			move: null,
			allow_secret: false,
		});
	}
	store.close();
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(
		shipfr(["project", "add", "--init", "--key", "STU", "--name", "Studio"], studio, m).code,
	).toBe(0);
	const run = (args: readonly string[], actor: string): void => {
		const out = shipfr(args, atlas, m, { SHIPFR_ACTOR: actor });
		expect(out.code, `${args.join(" ")}: ${out.stderr}`).toBe(0);
	};
	run(["issue", "move", "ATL-43", "--to", "in_progress"], "ship-cl");
	run(["issue", "comment", "ATL-42", "The emails send."], "agent-a");
	const { address } = await startService(m);
	const logged: string[] = [];
	const writes: string[] = [];
	const open = async (to: string, scheme: "light" | "dark" = "light"): Promise<Page> => {
		const launched = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!launched.ok) throw new Error(JSON.stringify(launched.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
			colorScheme: scheme,
			timezoneId: ZONE,
		});
		onTestFinished(() => context.close());
		const page = await context.newPage();
		page.on("console", (line: ConsoleMessage) => {
			if (line.type() === "error") logged.push(line.text());
		});
		page.on("pageerror", (error) => logged.push(error.message));
		page.on("request", (request) => {
			const method = /\/v1\/([A-Za-z]+)$/.exec(new URL(request.url()).pathname)?.[1];
			if (request.method() === "POST" && method !== undefined && !READS.has(method)) {
				writes.push(method);
			}
		});
		await page.goto(launched.data.url);
		await page.waitForSelector('[data-issue="ATL-43"]');
		await page.goto(`${address}${to}`);
		return page;
	};
	return { m, address, open, errors: () => [...logged], writes: () => [...writes], run };
}

describe.skipIf(browser === null)("the activity feed in the browser (SHIP-314.3)", () => {
	it("lists who changed what, newest first, linked to each item, live, paged and filtered in the URL", async () => {
		const { open, run, errors, writes } = await openWorkspace();
		const page = await open("/activity");
		await page.waitForSelector("[data-activity-entry]");

		// Newest first: the terminal's comment and move, then yesterday's comments, 50 to a page.
		expect((await js<string[]>(page, rows)).slice(0, 3)).toStrictEqual([
			"comment.added agent-a",
			"issue.moved ship-cl",
			`project.added ${userInfo().username}`,
		]);
		expect(await js<number>(page, count)).toBe(50);
		expect(
			await js<string>(page, `document.querySelector("[data-activity-entry]").textContent`),
		).toMatch(/^agent-a commented on ATL ATL-42 Add email sign-in(now|\d+ s ago)$/);
		expect(
			await js<string>(page, `document.querySelectorAll("[data-activity-entry]")[1].textContent`),
		).toContain("ship-cl moved ATL ATL-43 Show trip dates in the header from To Do to In Progress");
		expect(
			await js<string[]>(
				page,
				`[...document.querySelectorAll("[data-activity-day]")].map((d) => d.textContent)`,
			),
		).toStrictEqual(["Today", "Yesterday"]);
		expect(
			await js<string>(page, `document.querySelector("[data-activity-kept]").textContent`),
		).toBe("Changes made on this machine, kept 90 days.");

		// Live, with no reload: a change from the terminal comes in on top.
		run(["issue", "edit", "ATL-9", "--title", "Write the project README"], "ship-cl");
		await shows(
			page,
			`document.querySelector("[data-activity-entry]")?.textContent.startsWith("ship-cl edited ATL ATL-9 Write the project README title")`,
			5_000,
		);

		// Paging: the older entries, then no more.
		await page.click("[data-activity-more]");
		await shows(page, `${count} === 65`);
		await shows(page, `document.querySelector("[data-activity-more]") === null`);

		// Filters: a person or agent, then a kind; each in the URL.
		await page.fill("[data-activity-who]", "AGENT-A");
		await page.keyboard.press("Enter");
		await shows(page, `location.search === "?who=AGENT-A"`);
		await shows(page, `${count} === 1`);
		expect(await js<string[]>(page, rows)).toStrictEqual(["comment.added agent-a"]);
		await page.click("[data-activity-clear]");
		await shows(page, `location.search === ""`);
		await page.selectOption("[data-activity-kind-filter]", "moved");
		await shows(page, `location.search === "?kind=moved"`);
		await shows(page, `${count} === 1`);
		expect(await js<string[]>(page, rows)).toStrictEqual(["issue.moved ship-cl"]);

		// The project filter goes to that project's page, keeping the rest.
		await page.selectOption("[data-activity-project]", { label: "STU  Studio" });
		await shows(page, `location.pathname === "/projects/STU/activity"`);
		expect(path(page)).toBe("/projects/STU/activity?kind=moved");
		await page.waitForSelector("[data-activity-empty]");
		expect(
			await js<string>(page, `document.querySelector("[data-activity-empty] p").textContent`),
		).toBe("No activity matches these filters");
		// The empty state's own step clears them too (ADR 0034), keeping the project.
		await page.click("[data-activity-empty-clear]");
		await shows(page, `location.pathname + location.search === "/projects/STU/activity"`);
		await shows(page, `${count} === 1`);
		expect(await js<string[]>(page, rows)).toStrictEqual([`project.added ${userInfo().username}`]);

		// G then V goes to the project's own Activity; the item link opens the issue by keyboard.
		await page.goto(`${new URL(page.url()).origin}/projects/ATL`);
		await page.waitForSelector('[data-issue="ATL-43"]');
		await page.keyboard.press("g");
		await page.keyboard.press("v");
		await shows(page, `location.pathname === "/projects/ATL/activity"`);
		await page.waitForSelector("[data-activity-item]");
		await page.focus('[data-activity-entry] a[href="/projects/ATL/issues/ATL-9"]');
		await page.keyboard.press("Enter");
		await shows(page, `location.pathname === "/projects/ATL/issues/ATL-9"`);

		expect(writes()).toStrictEqual([]);
		expect(errors()).toStrictEqual([]);
	});

	it("reads in the dark theme, with the same rows", async () => {
		const { open, errors } = await openWorkspace();
		const page = await open("/projects/ATL/activity", "dark");
		await page.waitForSelector("[data-activity-entry]");
		expect(await js<boolean>(page, `document.documentElement.classList.contains("dark")`)).toBe(
			true,
		);
		expect((await js<string[]>(page, rows)).slice(0, 2)).toStrictEqual([
			"comment.added agent-a",
			"issue.moved ship-cl",
		]);
		expect(errors()).toStrictEqual([]);
	});
});
