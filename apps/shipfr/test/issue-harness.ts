import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { expect, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { type Ran, shipfr, startService } from "./service-harness.ts";
import { browser, js, PANE_COOKIE } from "./web-harness.ts";

// SHIP-433.2: an issue with every section an issue can have, made through the CLI as people and agents make it, and a
// browser at its project's list. ATL-44 in the atlas fixture, which holds ATL-9, 31, 41, 42 and 43.

/** ATL-44's body: a table and a footnote in the description, both kinds of criteria, a plan and notes. */
const FULL_BODY = `Anyone with a trip's link can open it for as long as it exists.[^why]

| Case | Shows |
| --- | --- |
| Expired | "This link has expired" |

See the [spec][spec].

- [ ] Ask support what people expect

## Acceptance criteria

- [x] AC-1: A shared link opens the trip without signing in
- [ ] AC-2: A link stops working when its time is up
- [ ] AC-3: The owner can revoke a link at once

## Definition of Done

- [ ] DOD-1: The docs say how long a link lasts

## Plan

1. Add an expiry to the token.
2. Say why a link no longer opens.

### Risks

Old links have no expiry.

## Notes

2026-12-24 agent-1: Tokens are 32 bytes.

[^why]: Two customers printed theirs.
[spec]: https://example.com/spec
`;

type M = ReturnType<typeof machine>;

export interface FullIssue {
	readonly m: M;
	readonly atlas: string;
	/** The service's address. */
	readonly address: string;
	readonly context: BrowserContext;
	readonly page: Page;
	/** Runs `shipfr` in the project as `actor`, and fails the test when it fails. */
	readonly as: (actor: string, args: readonly string[]) => Ran;
}

export interface Look {
	readonly view?: "page" | "pane";
	readonly colorScheme?: "light" | "dark";
	readonly width?: number;
	readonly height?: number;
	/** Whether ATL-44 is made, with its question, execution, evidence, Git link and comment. Default true. */
	readonly full?: boolean;
}

/** The project with ATL-44, its service, and a page at the project's list. */
export async function openAtlas({
	view = "page",
	colorScheme = "light",
	width = 1440,
	height = 900,
	full = true,
}: Look = {}): Promise<FullIssue> {
	const m = machine();
	const atlas = m.project("atlas");
	const as = (actor: string, args: readonly string[]): Ran => {
		const run = shipfr(args, atlas, m, {
			SHIPFR_ACTOR: actor,
			// The agent's runner takes both controls, so Cancel and Retry are there.
			...(actor === "agent-1"
				? { SHIPFR_RUNNER: "herdr", SHIPFR_RUNNER_CONTROLS: "cancel,retry" }
				: {}),
		});
		expect(run.code, `${args.join(" ")}: ${run.stderr}`).toBe(0);
		return run;
	};
	const file = (name: string, text: string): string => {
		const path = join(m.root, name);
		writeFileSync(path, text);
		return path;
	};
	as("dana", ["project", "add"]);
	const { address } = await startService(m);
	if (full) {
		const made = JSON.parse(
			as("dana", [
				"issue",
				"create",
				"--title",
				"Expire share links",
				"--priority",
				"high",
				"--assignee",
				"dana",
				"--labels",
				"sharing",
				"--body-file",
				file("issue.md", FULL_BODY),
				"--json",
			]).stdout,
		) as { data: { issue: { id: string } } };
		expect(made.data.issue.id).toBe("ATL-44");
		as("dana", ["issue", "create", "--parent", "ATL-44", "--title", "Store the expiry"]);
		as("agent-1", ["execution", "start", "ATL-44"]);
		as("agent-1", [
			"issue",
			"ask",
			"ATL-44",
			"How long should a shared link last?",
			"--option",
			"7d=After 7 days",
			"--option",
			"30d=After 30 days",
			"--body-file",
			file("question.md", "A shorter time is safer.\n\nWhich one should be the default?\n"),
		]);
		as("agent-1", [
			"issue",
			"evidence",
			"ATL-44",
			"--ac",
			"AC-1",
			"--passed",
			"--source",
			"pnpm test",
		]);
		as("agent-1", [
			"issue",
			"evidence",
			"ATL-44",
			"--ac",
			"AC-3",
			"--failed",
			"--source",
			"pnpm test",
		]);
		as("dana", ["issue", "link", "ATL-44", "--branch", "atl-share-links"]);
		as("dana", ["issue", "comment", "ATL-44", "Can we keep old links working?"]);
	}
	const open = JSON.parse(
		as("dana", ["open", "--no-browser", "--json"]).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));
	const context = await (browser as Browser).newContext({
		viewport: { width, height },
		colorScheme,
	});
	onTestFinished(() => context.close());
	if (view === "pane") await context.addCookies([PANE_COOKIE]);
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	onTestFinished(() => expect(errors, "page errors").toStrictEqual([]));
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	return { m, atlas, address, context, page, as };
}

/** Opens one of an issue's records from its line. */
export async function openRecord(page: Page, name: string): Promise<void> {
	const record = `[data-record="${name}"]`;
	await page.waitForSelector(record);
	if (await js(page, `document.querySelector('${record}').dataset.recordOpen === "true"`)) return;
	await page.click(`${record} [data-record-toggle]`);
	await page.waitForSelector(`${record} [data-record-content]`, { state: "visible" });
}

/** axe finds nothing on the page as it is, `except` for what that selector names. */
export async function accessible(page: Page, where: string, except?: string): Promise<void> {
	const found = await axeViolations(page, except);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

/** Presses Tab (or Shift+Tab) until the element with focus matches `selector`, as a person without a mouse goes there. */
export async function tabTo(page: Page, selector: string, key = "Tab"): Promise<void> {
	const at = `document.activeElement?.matches(${JSON.stringify(selector)}) === true`;
	for (let presses = 0; presses < 250; presses += 1) {
		if (await js<boolean>(page, at)) return;
		await page.keyboard.press(key);
	}
	const found = await js<number>(
		page,
		`document.querySelectorAll(${JSON.stringify(selector)}).length`,
	);
	throw new Error(`${key} never reached ${selector} (${found} on the page)`);
}

/** Opens a property's picker on the page: from its line, or from Add property when it isn't set. */
export async function openProperty(page: Page, field: string): Promise<void> {
	const line = `[data-issue-page] [data-edit="${field}"]`;
	await page.waitForSelector(`${line}, [data-issue-page] [data-add-property]`);
	if ((await page.locator(line).count()) > 0) return await page.click(line);
	await page.click("[data-issue-page] [data-add-property]");
	await page.click(`[data-add-property-option="${field}"]`);
}

/** Goes back to the list from the page's menu. */
export async function backToList(page: Page): Promise<void> {
	await page.click("[data-issue-menu]");
	await page.click('[role="menuitem"][data-issue-back]');
}
