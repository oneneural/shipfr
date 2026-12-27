import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, IssueShow, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { openProperty } from "./issue-harness.ts";
import { type Machine, shipfr, startService, until } from "./service-harness.ts";
import { browser, forgetPlaces, js, shows } from "./web-harness.ts";

// ADR 0029, The agent delegate (call 7): in a real browser (web-harness.ts) against the built binary and web build, in
// light and dark with axe (axe.ts). The issue page's Delegate picker sets, clears and sets the delegate again byte for
// byte; the list's row and the board's card show it beside the assignee; a claim by someone else says it is not the
// delegate's. Every wait is an arrival check. SHIPFR_SHOTS, when set, names a folder for screenshots.

function run<T>(m: Machine, cwd: string, args: readonly string[]): T {
	const result = shipfr([...args, "--json"], cwd, m, { SHIPFR_ACTOR: "dana" });
	const envelope = JSON.parse(result.stdout) as Envelope<T>;
	if (!envelope.ok) throw new Error(`shipfr ${args.join(" ")}: ${JSON.stringify(envelope.error)}`);
	return envelope.data;
}

async function accessible(page: Page, where: string, except?: string): Promise<void> {
	const found = await axeViolations(page, except);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

async function shot(page: Page, name: string): Promise<void> {
	const folder = process.env.SHIPFR_SHOTS;
	if (folder === undefined || folder === "") return;
	mkdirSync(folder, { recursive: true });
	await page.screenshot({ path: join(folder, `${name}.png`) });
}

const REF = "ATL-43";
const property = `document.querySelector('[data-issue-page] [data-edit="delegate"]')`;

describe.skipIf(browser === null)("the delegate in the browser (ADR 0029)", () => {
	it.each(["light", "dark"] as const)(
		"picks, clears and picks it again byte for byte, and shows it beside the assignee (%s)",
		async (colorScheme) => {
			const m = machine();
			const atlas = m.project("atlas");
			expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
			run(m, atlas, ["agent", "add", "codex"]);
			run(m, atlas, ["issue", "edit", REF, "--assignee", "dana"]);
			const issues = join(atlas, ".shipfr", "issues");
			const name = readdirSync(issues).find((file) => file.startsWith(`${REF}-`)) ?? "";
			const file = join(issues, name);
			const shown = () => run<IssueShow>(m, atlas, ["issue", "show", REF]).issue;

			const { address } = await startService(m);
			const open = JSON.parse(
				shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
			) as Envelope<WebOpen>;
			if (!open.ok) throw new Error(JSON.stringify(open.error));
			const context = await (browser as Browser).newContext({
				viewport: { width: 1440, height: 900 },
				colorScheme,
			});
			onTestFinished(() => context.close());
			const page = await context.newPage();
			const errors: string[] = [];
			page.on("pageerror", (error) => errors.push(error.message));
			await page.goto(open.data.url);
			await page.waitForSelector(`[data-issue="${REF}"]`);
			await page.goto(`${address}/projects/ATL/issues/${REF}`);
			await page.waitForSelector("[data-issue-page] [data-add-property]");
			expect(await js(page, `${property} === null`)).toBe(true);

			// Picked from the agent profiles: the file gets the key, quoted.
			await openProperty(page, "delegate");
			await page.waitForSelector('[data-delegate-option="codex"]');
			// The open picker lies over part of the button under it, until it closes.
			await accessible(page, "the delegate picker", "[data-add-property]");
			await shot(page, `delegate-picker-${colorScheme}`);

			// A name the server would refuse is never offered, and Enter writes nothing.
			await page.fill('[data-picker="delegate"] input', "Not Valid");
			await page.waitForSelector("[data-delegate-invalid]");
			expect(
				await js<number>(
					page,
					`document.querySelectorAll('[data-delegate-option="Not Valid"]').length`,
				),
			).toBe(0);
			await page.keyboard.press("Enter");
			await page.waitForSelector("[data-delegate-invalid]");
			expect(shown().delegate).toBeNull();
			await page.fill('[data-picker="delegate"] input', "");
			await page.click('[data-delegate-option="codex"]');
			await until(() => shown().delegate === "codex");
			const delegated = readFileSync(file, "utf8");
			expect(delegated).toMatch(/^delegate: "codex"$/m);

			// No delegate clears it to null; codex again gives the same bytes.
			await openProperty(page, "delegate");
			await page.waitForSelector('[data-delegate-option=""]');
			await page.click('[data-delegate-option=""]');
			await until(() => shown().delegate === null);
			expect(readFileSync(file, "utf8")).toBe(delegated.replace('"codex"', "null"));
			await openProperty(page, "delegate");
			await page.waitForSelector('[data-delegate-option="codex"]');
			await page.click('[data-delegate-option="codex"]');
			await until(() => shown().delegate === "codex");
			expect(readFileSync(file, "utf8")).toBe(delegated);
			await shows(page, `${property}?.textContent.includes("codex")`);

			// dana claims it from a terminal, without an agent profile: not the delegate.
			run(m, atlas, ["issue", "claim", REF]);
			await page.reload();
			await shows(
				page,
				`document.querySelector("[data-claim-delegate]")?.dataset.claimDelegate === "other"`,
			);
			expect(
				await js<string>(page, `document.querySelector("[data-claim-delegate]").textContent`),
			).toBe("Not the delegate (codex)");
			await accessible(page, "the issue page with a delegate");
			await shot(page, `delegate-page-${colorScheme}`);

			// The list's row and the board's card: the assignee, then the delegate.
			await forgetPlaces(page);
			await page.goto(`${address}/projects/ATL`);
			const inRow = `document.querySelector('[data-issue="${REF}"] [data-delegate="codex"]')`;
			await shows(page, `${inRow} !== null`);
			expect(await js<string>(page, `${inRow}.parentElement.getAttribute("title")`)).toBe(
				"dana, delegated to codex",
			);
			expect(await js<string>(page, `${inRow}.parentElement.textContent`)).toBe(
				"danadelegated to codex",
			);
			await accessible(page, "the list with a delegate");
			await shot(page, `delegate-list-${colorScheme}`);
			await page.click('[data-layout="board"]');
			await shows(
				page,
				`document.querySelector('[data-issue-board] [data-issue="${REF}"] [data-delegate="codex"]') !== null`,
			);
			await accessible(page, "the board with a delegate");
			await shot(page, `delegate-board-${colorScheme}`);
			expect(errors).toStrictEqual([]);
		},
	);
});
