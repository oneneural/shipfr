import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, ConsoleMessage, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, forgetPlaces, js, shows } from "./web-harness.ts";

// SHIP-314.1: the agents view, an issue's agent work and an execution's record, in a real browser (web-harness.ts)
// against the built binary and web build, with real executions made through the CLI: one running, one waiting on a
// person, one handed off and released, one submitted, and the running one gone quiet once the browser's clock moves
// on. Read-only: the page sends no write. Executions and claims change through ShipFR, so no file event is waited for.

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
	"readyIssues",
	"listExecutions",
	"showExecution",
	"indexStatus",
	"search",
	"listDocs",
	"showDoc",
]);

const row = (id: string): string => `document.querySelector('[data-agent-row="${id}"]')`;
const rowIds = `[...document.querySelectorAll("[data-agent-row]")].map((row) => row.dataset.agentRow)`;
const agents = `(document.querySelector("footer [data-agents]")?.textContent ?? "")`;
const focused = (attribute: string): string =>
	`document.activeElement?.hasAttribute("${attribute}") === true`;

interface Opened {
	readonly m: Machine;
	readonly atlas: string;
	readonly address: string;
	readonly open: (path: string, scheme?: "light" | "dark") => Promise<Page>;
	readonly errors: () => string[];
	readonly writes: () => string[];
	readonly run: (args: readonly string[], actor: string) => void;
}

async function openAtlas(): Promise<Opened> {
	const m = machine();
	const atlas = m.project("atlas");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	const { address } = await startService(m);
	const logged: string[] = [];
	const writes: string[] = [];
	const open = async (path: string, scheme: "light" | "dark" = "light"): Promise<Page> => {
		const launched = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!launched.ok) throw new Error(JSON.stringify(launched.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
			colorScheme: scheme,
		});
		onTestFinished(() => context.close());
		const page = await context.newPage();
		// The page's own clock runs as ever until a test moves it on (a quiet agent).
		await page.clock.install();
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
		await page.goto(`${address}${path}`);
		return page;
	};
	const run = (args: readonly string[], actor: string): void => {
		const out = shipfr(args, atlas, m, { SHIPFR_ACTOR: actor });
		expect(out.code, `${args.join(" ")}: ${out.stderr}`).toBe(0);
	};
	return { m, atlas, address, open, errors: () => [...logged], writes: () => [...writes], run };
}

/** One running, one waiting, one handed off and released, one submitted. */
function work({ run, m }: Opened): void {
	run(["issue", "claim", "ATL-42", "--start"], "agent-a");
	run(
		[
			"execution",
			"progress",
			"ATL-42",
			"--phase",
			"build",
			"--summary",
			"Sign-in **emails** send.",
		],
		"agent-a",
	);
	run(["issue", "claim", "ATL-43", "--start"], "agent-b");
	run(
		[
			"execution",
			"progress",
			"ATL-43",
			"--phase",
			"plan",
			"--summary",
			"Read the header.",
			"--blocker",
			"Should the dates show the year?",
		],
		"agent-b",
	);
	run(["issue", "claim", "ATL-41", "--start"], "agent-c");
	const handoff = join(m.home, "handoff.md");
	writeFileSync(
		handoff,
		[
			"The context is full, so a fresh session takes over.",
			"",
			"### Done",
			"",
			"- The page's layout.",
			"",
			"### Remaining",
			"",
			"- The map.",
			"",
			"### Next step",
			"",
			"Draw the map on the trip page.",
			"",
		].join("\n"),
	);
	run(["execution", "handoff", "ATL-41", "--body-file", handoff], "agent-c");
	run(["issue", "release", "ATL-41"], "agent-c");
	run(["issue", "claim", "ATL-31", "--start"], "agent-d");
	run(["issue", "submit", "ATL-31", "--summary", "The session flow is designed."], "agent-d");
}

describe.skipIf(browser === null)("agents in the browser (SHIP-314.1)", () => {
	it("lists each agent's work, heartbeat and waits, live, with what ended lately, and opens the full record", async () => {
		const opened = await openAtlas();
		const { open, run, address, errors, writes } = opened;
		work(opened);
		const page = await open("/agents");
		await page.waitForSelector("[data-agent-row]");

		// The one waiting on a person first, then the running one; the released and submitted ones are no one's work.
		expect(await js<string[]>(page, rowIds)).toStrictEqual(["ATL-43", "ATL-42"]);
		expect(
			await js<string>(page, `document.querySelector("[data-agents-count]").textContent`),
		).toBe("2 agents active");
		// Outside a project the status bar counts the distinct holders of every project's live claims (ADR 0031).
		await shows(page, `${agents} === "2 agents active"`);
		expect(await js<string>(page, `${row("ATL-43")}.dataset.agentState`)).toBe("waiting");
		expect(
			await js<boolean>(page, `${row("ATL-43")}.querySelector("[data-waiting-badge]") !== null`),
		).toBe(true);
		expect(
			await js<string>(page, `${row("ATL-43")}.querySelector("[data-agent-question]").textContent`),
		).toBe("Should the dates show the year?");
		expect(
			await js<string>(page, `${row("ATL-43")}.querySelector("[data-agent-phase]").textContent`),
		).toBe("Phase: plan");
		expect(await js<string>(page, `${row("ATL-42")}.dataset.agentState`)).toBe("running");
		expect(
			await js<string>(page, `${row("ATL-42")}.querySelector("[data-agent-latest]").textContent`),
		).toBe("Sign-in emails send.");
		expect(
			await js<string>(page, `${row("ATL-42")}.querySelector("[data-agent-name]").textContent`),
		).toBe("agent-a");
		expect(
			await js<string>(page, `${row("ATL-42")}.querySelector("[data-claim-expires]").textContent`),
		).toMatch(/^Claim until .+ · ATL-42-e1$/);
		// The heartbeat's age moves on by itself.
		const age = `${row("ATL-42")}.querySelector("[data-heartbeat]").textContent`;
		const before = await js<string>(page, age);
		expect(before).toMatch(/^\d+ s ago$/);
		await shows(page, `${age} !== ${JSON.stringify(before)}`, 3_000);

		// Ended lately: the submit and the handoff, newest first.
		expect(
			await js<string[]>(
				page,
				`[...document.querySelectorAll("[data-recent]")].map((row) => row.dataset.recent + " " + row.dataset.recentKind)`,
			),
		).toStrictEqual(["ATL-31-e1 submitted", "ATL-41-e1 handoff"]);

		// Live, with no reload: a new progress report, a new claim, and a release.
		run(
			["execution", "progress", "ATL-42", "--phase", "test", "--summary", "Tests pass."],
			"agent-a",
		);
		await shows(
			page,
			`${row("ATL-42")}.querySelector("[data-agent-latest]")?.textContent === "Tests pass."`,
		);
		await shows(
			page,
			`${row("ATL-42")}.querySelector("[data-agent-phase]")?.textContent === "Phase: test"`,
		);
		run(["issue", "claim", "ATL-9"], "agent-e");
		await shows(page, `${row("ATL-9")}?.dataset.agentState === "claimed"`);
		await shows(
			page,
			`document.querySelector("[data-agents-count]").textContent === "3 agents active"`,
		);
		run(["issue", "release", "ATL-9"], "agent-e");
		await shows(page, `${row("ATL-9")} === null`);

		// Quiet: no word for ten minutes is said as such, never as working; a waiting agent still waits.
		await page.clock.fastForward("11:00");
		await shows(page, `${row("ATL-42")}.dataset.agentState === "quiet"`, 7_000);
		expect(await js<string>(page, `${row("ATL-42")}.textContent`)).toContain("No word for 11 m");
		expect(await js<string>(page, `${row("ATL-43")}.dataset.agentState`)).toBe("waiting");

		// Keyboard: Tab reaches each row's issue and record; Enter opens the record.
		await page.focus("[data-agents-view]");
		for (let i = 0; i < 40 && !(await js<boolean>(page, focused("data-agent-record"))); i++) {
			await page.keyboard.press("Tab");
		}
		expect(await js<boolean>(page, focused("data-agent-record"))).toBe(true);
		const record = await js<string>(page, "document.activeElement.textContent");
		await page.keyboard.press("Enter");
		await page.waitForURL(`${address}/projects/ATL/executions/${record}`);
		await page.waitForSelector("[data-execution-page]");
		expect(record).toBe("ATL-43-e1");
		expect(
			await js<string>(
				page,
				`document.querySelector("[data-execution-state]").dataset.executionState`,
			),
		).toBe("waiting");
		expect(
			await js<string>(page, `document.querySelector("[data-execution-blocker]").textContent`),
		).toContain("Should the dates show the year?");
		expect(
			await js<string[]>(
				page,
				`[...document.querySelectorAll("[data-entry]")].map((e) => e.dataset.entry)`,
			),
		).toStrictEqual(["progress1"]);
		expect(errors()).toStrictEqual([]);
		expect(writes()).toStrictEqual([]);
	});

	it("shows an issue's live work and its last handoff, linked to the record, and a project's own agents", async () => {
		const opened = await openAtlas();
		const { open, address, errors, writes } = opened;
		work(opened);
		const page = await open("/projects/ATL/issues/ATL-43");
		await page.waitForSelector("[data-agent-work]");
		expect(
			await js<string>(page, `document.querySelector("[data-agent-work]").dataset.agentWork`),
		).toBe("waiting");
		expect(
			await js<string>(page, `document.querySelector("[data-agent-work-blocker]").textContent`),
		).toContain("Should the dates show the year?");
		expect(
			await js<string>(page, `document.querySelector("[data-agent-work-phase]").textContent`),
		).toBe("Phase: plan");
		expect(
			await js<string>(
				page,
				`document.querySelector("[data-agent-work] [data-heartbeat]").textContent`,
			),
		).toMatch(/ s ago$/);

		// Released after a handoff: how it ended, and the handoff's next step.
		await page.goto(`${address}/projects/ATL/issues/ATL-41`);
		await page.waitForSelector("[data-agent-work]");
		expect(
			await js<string>(page, `document.querySelector("[data-agent-work]").dataset.agentWork`),
		).toBe("released");
		expect(
			await js<string>(page, `document.querySelector("[data-agent-work-handoff]").textContent`),
		).toContain("Next step: Draw the map on the trip page.");
		await page.click("[data-agent-work-record]");
		await page.waitForURL(`${address}/projects/ATL/executions/ATL-41-e1`);
		await page.waitForSelector("[data-execution-handoff]");
		expect(
			await js<string[]>(
				page,
				`[...document.querySelectorAll("[data-handoff-field]")].map((f) => f.dataset.handoffField)`,
			),
		).toStrictEqual(["Done", "Remaining", "Next step"]);

		// An issue no agent ever worked on shows no agent work.
		await page.goto(`${address}/projects/ATL/issues/ATL-9`);
		await page.waitForSelector("[data-issue-page]");
		await page.waitForTimeout(300);
		expect(await js<boolean>(page, `document.querySelector("[data-agent-work]") === null`)).toBe(
			true,
		);

		// The project's agents, from its sidebar entry, and G then A.
		await page.click('nav [data-view="agents"]');
		await page.waitForURL(`${address}/projects/ATL/agents`);
		await page.waitForSelector("[data-agent-row]");
		expect(await js<string[]>(page, rowIds)).toStrictEqual(["ATL-43", "ATL-42"]);
		await forgetPlaces(page);
		await page.goto(`${address}/projects/ATL`);
		await page.waitForSelector('[data-issue="ATL-43"]');
		await page.keyboard.press("g");
		await page.keyboard.press("a");
		await page.waitForURL(`${address}/projects/ATL/agents`);
		expect(errors()).toStrictEqual([]);
		expect(writes()).toStrictEqual([]);
	});

	it("reads in dark as in light, and says when no agent is at work", async () => {
		const opened = await openAtlas();
		const { open, errors, writes } = opened;
		const empty = await open("/agents", "dark");
		await empty.waitForSelector("[data-agents-empty]");
		expect(await js<boolean>(empty, `document.documentElement.classList.contains("dark")`)).toBe(
			true,
		);
		expect(
			await js<string>(empty, `document.querySelector("[data-agents-count]").textContent`),
		).toBe("No agents active");
		work(opened);
		await empty.waitForSelector('[data-agent-row="ATL-43"] [data-waiting-badge]');
		// The badge's text keeps the theme's foreground, never the warning colour alone.
		const colours = await js<[string, string]>(
			empty,
			`[getComputedStyle(document.querySelector("[data-waiting-badge]")).color, getComputedStyle(document.body).color]`,
		);
		expect(colours[0]).toBe(colours[1]);
		expect(errors()).toStrictEqual([]);
		expect(writes()).toStrictEqual([]);
	});
});
