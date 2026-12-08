import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, ConsoleMessage, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js } from "./web-harness.ts";

// SHIP-335.1, ADR 0030: what runs an attempt and where it works, on an issue's Agent work, the agents view and the
// execution's record, in a real browser (web-harness.ts), light and dark, with axe. The place is told here (a
// container); the app's other tests read it from real Git.

const text = (selector: string): string =>
	`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`;

async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

describe.skipIf(browser === null)("runner and workspace in the browser (SHIP-335.1)", () => {
	it("shows the runner and the place on Agent work, the agents view and the record, light and dark", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const run = (args: readonly string[]): void => {
			const out = shipfr(args, atlas, m, { SHIPFR_ACTOR: "agent-a" });
			expect(out.code, `${args.join(" ")}: ${out.stderr}`).toBe(0);
		};
		run([
			"execution",
			"start",
			"ATL-42",
			"--runner",
			"herdr",
			"--runner-instance",
			"pane-3",
			"--controls",
			"cancel,retry",
			"--isolation",
			"container",
			"--worktree-name",
			"box-1",
			"--branch",
			"atl-42-sign-in",
			"--path",
			"src/auth.ts",
			"--path",
			"src/session.ts",
		]);
		run(["execution", "progress", "ATL-42", "--phase", "build", "--summary", "Sign-in works."]);
		const { address } = await startService(m);
		const logged: string[] = [];
		const open = async (path: string, scheme: "light" | "dark"): Promise<Page> => {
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
			page.on("console", (line: ConsoleMessage) => {
				if (line.type() === "error") logged.push(line.text());
			});
			page.on("pageerror", (error) => logged.push(error.message));
			await page.goto(launched.data.url);
			await page.waitForSelector('[data-issue="ATL-42"]');
			await page.goto(`${address}${path}`);
			return page;
		};
		const where = "on atl-42-sign-in in worktree box-1 (container)";
		const by = "Run by herdr pane-3, acts on cancel and retry";
		for (const scheme of ["light", "dark"] as const) {
			const page = await open("/projects/ATL/issues/ATL-42", scheme);
			await page.waitForSelector("[data-agent-work] [data-execution-workspace]");
			expect(await js<string>(page, text("[data-agent-work] [data-execution-workspace]"))).toBe(
				where,
			);
			expect(await js<string>(page, text("[data-agent-work] [data-execution-runner]"))).toBe(by);
			await accessible(page, `Agent work, ${scheme}`);

			await page.goto(`${address}/agents`);
			await page.waitForSelector('[data-agent-row="ATL-42"] [data-execution-workspace]');
			expect(
				await js<string>(page, text('[data-agent-row="ATL-42"] [data-execution-workspace]')),
			).toBe(where);
			expect(
				await js<string>(page, text('[data-agent-row="ATL-42"] [data-execution-runner]')),
			).toBe(by);
			await accessible(page, `agents view, ${scheme}`);

			await page.goto(`${address}/projects/ATL/executions/ATL-42-e1`);
			await page.waitForSelector("[data-execution-facts] [data-execution-workspace]");
			expect(
				await js<string>(page, text("[data-execution-facts] [data-execution-workspace]")),
			).toBe(where);
			expect(await js<string>(page, text("[data-execution-facts] [data-execution-runner]"))).toBe(
				"herdr pane-3, acts on cancel and retry",
			);
			await page.click("[data-execution-paths] summary");
			expect(
				await js<string[]>(
					page,
					`[...document.querySelectorAll("[data-execution-paths] li")].map((li) => li.textContent)`,
				),
			).toStrictEqual(["src/auth.ts", "src/session.ts"]);
			await accessible(page, `record, ${scheme}`);
		}
		expect(logged).toStrictEqual([]);
	});
});
