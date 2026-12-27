import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	ActivityList,
	CommentList,
	Envelope,
	IssueList,
	MilestoneList,
	ViewShow,
} from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { spawns } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import { openRecord } from "./issue-harness.ts";
import { here } from "./open-in-harness.ts";
import { shipfr, startService, until } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// ADR 0022: the board opened from another machine does what it does here. A page at this machine's network address, with
// the network setting on, is one from another machine to the service. It does what a person does there: approves a plan,
// records evidence, withdraws a control, ticks a criterion, links a branch, drags an issue and a milestone, filters
// Activity, searches by kind and saves a view, with none refused; and what only this machine may do stays refused there.

type M = ReturnType<typeof machine>;

const CRITERIA = [
	"",
	"## Acceptance criteria",
	"",
	"- [ ] AC-1 Dates show in the header",
	"- [ ] AC-2 Dates use the trip's time zone",
	"",
].join("\n");
const PR_URL = "https://github.com/acme/atlas/pull/812";

interface Board {
	readonly m: M;
	readonly atlas: string;
	readonly page: Page;
	readonly origin: string;
	/** What the service refused the page, and the page's own errors. */
	readonly refused: () => string[];
	readonly data: <T>(...args: string[]) => T;
	readonly issueFile: (id: string) => string;
}

function run(m: M, cwd: string, args: readonly string[], env: Record<string, string> = {}): string {
	const out = shipfr(args, cwd, m, { SHIPFR_ACTOR: "agent-1", ...env });
	expect(out.code, `${args.join(" ")}: ${out.stdout}${out.stderr}`).toBe(0);
	return out.stdout;
}

/** Atlas with ATL-43's criteria, and what the agent does through the running service, open at `path`. */
async function board(
	path: string,
	prepare: (agent: (args: string[], env?: Record<string, string>) => void, m: M) => void = () =>
		undefined,
): Promise<Board> {
	const m = machine();
	const atlas = m.project("atlas");
	const issues = join(atlas, ".shipfr", "issues");
	const issueFile = (id: string): string =>
		join(issues, readdirSync(issues).find((name) => name.startsWith(`${id}-`)) as string);
	const file = issueFile("ATL-43");
	writeFileSync(file, `${readFileSync(file, "utf8")}${CRITERIA}`);
	run(m, atlas, ["project", "add"]);
	run(m, m.home, ["service", "set", "--network"]);
	const { port } = await startService(m);
	prepare((args, env) => run(m, atlas, args, env), m);

	const context = await (browser as Browser).newContext({ viewport: { width: 1440, height: 900 } });
	onTestFinished(() => context.close());
	const page = await context.newPage();
	const refused: string[] = [];
	page.on("pageerror", (error) => refused.push(error.message));
	page.on("response", (response) => {
		if (response.status() >= 400) refused.push(`${response.status()} ${response.url()}`);
	});
	const origin = `http://${here}:${port}`;
	await page.goto(`${origin}${path}`);
	return {
		m,
		atlas,
		page,
		origin,
		refused: () => [...refused],
		issueFile,
		data: <T>(...args: string[]): T => {
			const envelope = JSON.parse(run(m, atlas, [...args, "--json"])) as Envelope<T>;
			if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
			return envelope.data;
		},
	};
}

/** Drags `from` with the mouse to `y` pixels below the top of `over`, in steps, and lets go. */
async function drag(page: Page, from: string, over: string, y: number): Promise<void> {
	const box = async (selector: string) => {
		const found = await page.locator(selector).boundingBox();
		if (found === null) throw new Error(`no ${selector}`);
		return found;
	};
	const start = await box(from);
	const target = await box(over);
	await page.mouse.move(start.x + 200, start.y + start.height / 2);
	await page.mouse.down();
	await page.mouse.move(start.x + 200, target.y + y, { steps: 8 });
	await page.mouse.up();
}

const why = here === undefined ? "no private address on this machine" : undefined;

describe.skipIf(browser === null)("the board at the machine's network address (SHIP-561)", () => {
	it.skipIf(why !== undefined)(
		skipped(
			"reviews a plan, records evidence, withdraws a control, edits criteria and links Git",
			why,
		),
		spawns,
		async () => {
			const { page, origin, refused, issueFile, atlas } = await board(
				"/projects/ATL/issues/ATL-43",
				(agent, m) => {
					const plan = join(m.root, "plan.md");
					writeFileSync(plan, "1. Send the code.\n");
					agent(["issue", "note", "ATL-43", "--section", "plan", "--body-file", plan]);
					agent(["issue", "link", "ATL-43", "--pr", PR_URL]);
					agent(["issue", "claim", "ATL-31", "--start"], {
						SHIPFR_RUNNER: "herdr",
						SHIPFR_RUNNER_CONTROLS: "cancel",
					});
					agent(["execution", "cancel", "ATL-31"]);
				},
			);
			const records = (folder: string): string[] => readdirSync(join(atlas, ".shipfr", folder));

			await openRecord(page, "plan");
			await page.click("[data-plan-approve]");
			await page.click("[data-plan-confirm-send]");
			const plan = `document.querySelector("[data-plan-review]").dataset.planState`;
			await shows(page, `${plan} === "approved"`);
			await page.click("[data-plan-request-changes]");
			await page.fill("[data-plan-reason]", "Say how long the code lasts.");
			await page.click("[data-plan-confirm-send]");
			await shows(page, `${plan} === "changes_requested"`);
			expect(records("reviews").sort()).toStrictEqual(["ATL-43-r1.md", "ATL-43-r2.md"]);

			await openRecord(page, "evidence");
			await page.click("[data-evidence-observe]");
			await page.check('[data-evidence-pick="AC-2"]');
			await page.check('[data-evidence-outcome-pick="passed"]');
			await page.fill("[data-evidence-source]", "Opened a trip in Tokyo");
			await page.click("[data-evidence-send]");
			await shows(
				page,
				`document.querySelector('[data-evidence-criterion="AC-2"]')?.dataset.evidenceCurrent === "ATL-43-ev1"`,
			);

			await openRecord(page, "git");
			await page.click("[data-git-link-add]");
			await page.fill("[data-git-link-value]", "atl-43-dates");
			await page.click("[data-git-link-add-send]");
			await shows(
				page,
				`document.querySelector('[data-git-link="ATL-43-g2"]')?.textContent.includes("branch atl-43-dates")`,
			);
			await page.click('[data-git-link="ATL-43-g1"] [data-git-link-merge]');
			await page.fill("[data-git-link-merge-commit]", "3310adc9e1f0");
			await page.click("[data-git-link-merge-send]");
			await shows(
				page,
				`document.querySelector('[data-git-link="ATL-43-g3"]')?.textContent.includes("merged")`,
			);

			await page.click('[data-issue-page] [data-criterion="AC-1"] input');
			await until(() => readFileSync(issueFile("ATL-43"), "utf8").includes("- [x] AC-1 Dates"));

			await page.goto(`${origin}/projects/ATL/issues/ATL-31`);
			const control = '[data-control="ATL-31-e1-c1"]';
			await page.click(`${control} [data-control-withdraw]`);
			await shows(
				page,
				`document.querySelector('${control}')?.dataset.controlState === "withdrawn"`,
			);
			expect(refused()).toStrictEqual([]);
		},
	);

	it.skipIf(why !== undefined)(
		skipped("puts an issue and a milestone in order by a drag, and saves and changes a view", why),
		spawns,
		async () => {
			const { page, refused, data, origin } = await board("/projects/ATL", (agent) => {
				agent(["issue", "create", "--title", "Pack the bags"]);
				for (const n of [1, 2, 3]) agent(["milestone", "create", "--title", `Stage ${n}`]);
			});
			await page.waitForSelector('[data-issue="ATL-44"]');
			await drag(page, '[data-issue="ATL-44"]', '[data-issue="ATL-42"]', 4);
			const todo = (): string =>
				data<IssueList>("issue", "list", "--status", "todo")
					.issues.map((issue) => issue.id)
					.join();
			await until(() => todo().startsWith("ATL-44,ATL-42"));

			await page.goto(`${origin}/projects/ATL?priority=high,urgent`);
			await page.click("[data-save-view]");
			await page.fill("[data-view-dialog] [data-view-name]", "Hot");
			await page.click("[data-view-submit]");
			await page.waitForURL(`${origin}/projects/ATL/views/view-1`);
			await page.click('[data-layout-switch] [data-layout="board"]');
			await page.click("[data-view-save-changes]");
			await shows(page, `document.querySelector("[data-view-save-changes]") === null`);
			expect(data<ViewShow>("view", "show", "view-1").view).toMatchObject({
				name: "Hot",
				layout: "board",
				query: { priority: ["high", "urgent"] },
			});

			await page.goto(`${origin}/projects/ATL/milestones`);
			await page.waitForSelector('[data-milestone-row="m-3"]');
			await drag(page, '[data-milestone-row="m-3"]', '[data-milestone-row="m-1"]', 4);
			await until(
				() =>
					data<MilestoneList>("milestone", "list")
						.milestones.map((milestone) => milestone.id)
						.join() === "m-3,m-1,m-2",
			);
			expect(refused()).toStrictEqual([]);
		},
	);

	it.skipIf(why !== undefined)(
		skipped("filters Activity and searches by kind", why),
		spawns,
		async () => {
			const { page, refused, origin } = await board("/projects/ATL/activity", (agent) => {
				agent(["issue", "create", "--title", "Pack the bags"]);
				agent(["issue", "edit", "ATL-42", "--status", "in_progress"]);
			});
			const kinds = `[...document.querySelectorAll("[data-activity-entry]")].map((row) => row.dataset.activityKind)`;
			await shows(page, `new Set(${kinds}).size > 1`);
			await page.selectOption("[data-activity-kind-filter]", "moved");
			await shows(page, `${kinds}.length > 0 && ${kinds}.every((k) => k === "issue.moved")`);

			await page.goto(`${origin}/search?q=dates&project=ATL`);
			await page.waitForSelector("[data-hit]");
			await page.click("[data-search-filter]");
			await page.click('[data-filter-field="kind"]');
			await page.click('[data-filter-value="kind:issue"]');
			await page.keyboard.press("Escape");
			await shows(page, `location.search.includes("kind=issue")`);
			await shows(page, `document.querySelector('[data-hit="ATL-43"]') !== null`);
			expect(refused()).toStrictEqual([]);
		},
	);

	it.skipIf(why !== undefined)(
		skipped("is still refused what only this machine may do (ADR 0034, ADR 0020)", why),
		spawns,
		async () => {
			const { page } = await board("/projects/ATL");
			await page.waitForSelector('[data-issue="ATL-42"]');
			const answer = (method: string, input: unknown): Promise<string> =>
				js(
					page,
					`fetch("/v1/${method}", { method: "POST", headers: { "content-type": "application/json" }, body: ${JSON.stringify(JSON.stringify(input))} }).then(async (r) => r.status + " " + (await r.json()).error?.details?.reason)`,
				);
			const scope = { cwd: "/", project: "ATL" };
			for (const [method, input] of [
				["addProject", { cwd: "/", path: "x", copy: "attach" }],
				["mountDocs", { scope, path: "docs" }],
				["unmountDocs", { scope, key: "docs" }],
				["checkHealth", { scope }],
				["home", {}],
				["workspace", {}],
			] as const) {
				expect(await answer(method, input), method).toBe("403 local_only");
			}
			// And what needs the token, from any page.
			for (const [method, input] of [
				["claimIssue", { scope, ref: "ATL-42" }],
				["importBacklog", { scope, folder: "x", mode: "dry_run" }],
				["upgradeProject", { scope, mode: "dry_run" }],
			] as const) {
				expect(await answer(method, input), method).toBe("401 token");
			}
		},
	);

	it.skipIf(why !== undefined)(
		skipped("edits an issue's description, and is told no folder by it (SHIP-427)", why),
		spawns,
		async () => {
			const { m, page, refused, issueFile, atlas, data } = await board(
				"/projects/ATL/issues/ATL-43",
			);
			const file = issueFile("ATL-43");
			const answers: string[] = [];
			page.on("response", async (response) => {
				if (response.url().endsWith("/v1/editIssue")) answers.push(await response.text());
			});
			await page.waitForSelector("[data-description-edit], [data-description-add]");
			await page.keyboard.press("e");
			await page.waitForSelector("[data-description-editor]");
			await page.keyboard.type("See /etc/hosts. ");
			await page.keyboard.press("ControlOrMeta+s");
			await until(() => readFileSync(file, "utf8").includes("See /etc/hosts. "));
			await until(() => answers.length === 1);
			expect(answers[0]).not.toContain(atlas);
			expect(answers[0]).not.toContain(m.home);
			const { entries } = data<ActivityList>("activity", "--kind", "issue.edited");
			expect(entries[0]).toMatchObject({ via: "web", issue: { id: "ATL-43" } });
			expect(refused()).toStrictEqual([]);
		},
	);

	it.skipIf(why !== undefined)(
		skipped("comments on an issue, and is told no folder by it (SHIP-428)", why),
		spawns,
		async () => {
			const { m, page, refused, atlas, data } = await board("/projects/ATL/issues/ATL-43");
			const answers: string[] = [];
			page.on("response", async (response) => {
				if (response.url().endsWith("/v1/addComment")) answers.push(await response.text());
			});
			await page.waitForSelector("[data-comment-field]");
			await page.keyboard.press("m");
			await page.waitForSelector("[data-comment-editor]");
			await page.keyboard.type("See /etc/hosts.");
			await page.keyboard.press("ControlOrMeta+Enter");
			await until(() => answers.length === 1);
			expect(answers[0]).not.toContain(atlas);
			expect(answers[0]).not.toContain(m.home);
			const { comments } = data<CommentList>("issue", "comments", "ATL-43");
			expect(comments).toMatchObject([{ body: "See /etc/hosts.", via: "web", agent: null }]);
			expect(refused()).toStrictEqual([]);
		},
	);
});
