import type { IssueClaim, WebOpen } from "@shipfr/contracts";
import type { Browser } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine, success } from "./harness.ts";
import { shareWith } from "./pulled-controls.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-747, ADR 0014's amendment: a real `git pull` ends a running attempt in its file. Every page that shows the
// attempt shows it running, with the warning that the file says otherwise.

const FILE = "executions/ATL-43-e1.md";
const WARNING = '[data-execution-mismatch="execution.state_mismatch"]';

describe.skipIf(browser === null)("an end that comes with a pull, in the browser", () => {
	it.each(["light", "dark"] as const)(
		"leaves the attempt running, with a warning (%s)",
		async (colorScheme) => {
			const m = machine();
			const atlas = m.project("atlas");
			const run = (...args: string[]) => {
				const ran = shipfr([...args, "--json"], atlas, m, { SHIPFR_ACTOR: "agent-1" });
				return { ...ran, code: ran.code ?? 1 };
			};
			expect(run("project", "add").code).toBe(0);
			const { address } = await startService(m);
			success<IssueClaim>(run("issue", "claim", "ATL-43", "--start"));
			const theirs = shareWith(m, atlas);
			const ended = '\nended_at: "2026-12-01T08:00:00Z"\noutcome: submitted\n---\n';
			const entry = "\n## Submitted\n\n- At: 2026-12-01T08:00:00Z\n- To: review\n\nTheirs.\n";
			theirs.put(FILE, `${theirs.read(FILE).replace(/\n---\n/, ended)}${entry}`);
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
				expect(said, path).toContain("by this computer's record it is running");
				const found = await axeViolations(page);
				expect(
					found.map((v) => `${v.impact} ${v.rule}: ${v.targets.join(", ")}`),
					path,
				).toStrictEqual([]);
			}
			// The last page is the attempt's record: the entry that came with the pull is marked, and is no latest word.
			await shows(
				page,
				`document.querySelector('[data-entry="submitted"] [data-entry-unrecorded]')`,
			);
		},
	);
});
