import { rmSync } from "node:fs";
import { join } from "node:path";
import type { IssueClaim, WebOpen } from "@shipfr/contracts";
import type { Browser } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine, success } from "./harness.ts";
import { shareWith } from "./pulled-controls.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-751, ADR 0014's amendment: a real `git pull` takes away the file of an attempt that runs here. Every page that
// shows the attempt still shows it running, with the warning that says so and what ends it.

const FILE = "executions/ATL-43-e1.md";
const WARNING = '[data-execution-mismatch="execution.missing"]';

describe.skipIf(browser === null)("an attempt whose file a pull took, in the browser", () => {
	it.each(["light", "dark"] as const)(
		"is shown running, with a warning (%s)",
		async (colorScheme) => {
			const m = machine();
			const atlas = m.project("atlas");
			const run = (...args: string[]) => {
				const ran = shipfr([...args, "--json"], atlas, m, { SHIPFR_ACTOR: "agent-1" });
				return { ...ran, code: ran.code ?? 1 };
			};
			expect(run("project", "add").code).toBe(0);
			const { address } = await startService(m);
			success<IssueClaim>(run("issue", "claim", "ATL-43", "--start", "--runner", "herdr"));
			const theirs = shareWith(m, atlas);
			rmSync(join(theirs.folder, ".shipfr", FILE));
			theirs.pull();

			const open = success<WebOpen>(run("open", "--no-browser")).data;
			const context = await (browser as Browser).newContext({
				viewport: { width: 1440, height: 900 },
				colorScheme,
			});
			onTestFinished(() => context.close());
			const page = await context.newPage();
			await page.goto(open.url);
			for (const [path, within] of [
				["issues/ATL-43", '[data-agent-work="running"]'],
				["agents", '[data-agent-row="ATL-43"][data-agent-state="running"]'],
				["executions/ATL-43-e1", "[data-execution-page]"],
			] as const) {
				await page.goto(`${address}/projects/ATL/${path}`);
				await shows(page, `document.querySelector('${within} ${WARNING}')`);
				const said = await js<string>(
					page,
					`document.querySelector('${within} ${WARNING}').textContent`,
				);
				expect(said, path).toContain("is missing here");
				expect(said, path).toContain("shipfr issue revoke ATL-43");
				const found = await axeViolations(page);
				expect(
					found.map((v) => `${v.impact} ${v.rule}: ${v.targets.join(", ")}`),
					path,
				).toStrictEqual([]);
			}
		},
	);
});
