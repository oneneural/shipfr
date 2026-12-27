import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { PROCESS_TIMEOUT } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows, showsLive } from "./web-harness.ts";

// SHIP-433.3: a row and a card say which issue theirs waits on, in a real browser (web-harness.ts) against the built
// binary and web build: one is named, more are counted, one of another project is named by its own ID, and the mark goes
// live as the work it waits on is done, in either project.

const mark = (id: string): string =>
	`(document.querySelector('[data-issue="${id}"] [data-waits-badge]')?.textContent ?? null)`;

describe.skipIf(browser === null)(
	"what an issue waits on, on its row and card (SHIP-433.3)",
	() => {
		it(
			"names the one, counts more, follows another project, and goes when they are done",
			async () => {
				const m = machine();
				const atlas = m.project("atlas");
				const run = (folder: string, args: readonly string[]): string => {
					const out = shipfr(args, folder, m);
					if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
					return out.stdout;
				};
				run(atlas, ["project", "add"]);
				run(m.home, ["project", "create", "STU", "--name", "Studio"]);
				const studio = join(m.home, "ShipFR", "studio");
				run(studio, ["issue", "create", "--title", "Pick the fonts"]);
				run(atlas, ["issue", "dep", "add", "ATL-43", "STU-1"]);
				await startService(m);
				const link = JSON.parse(
					run(atlas, ["open", "--no-browser", "--json"]),
				) as Envelope<WebOpen>;
				if (!link.ok) throw new Error(JSON.stringify(link.error));
				const context = await (browser as Browser).newContext({
					viewport: { width: 1440, height: 900 },
				});
				onTestFinished(() => context.close());
				const page: Page = await context.newPage();
				await page.goto(link.data.url);
				await page.waitForSelector('[data-issue="ATL-42"]');

				// The fixture's ATL-42 waits on ATL-31, in progress; ATL-41 is done and waits on nothing.
				await shows(page, `${mark("ATL-42")} === "Waits on ATL-31"`);
				await shows(page, `${mark("ATL-43")} === "Waits on STU-1"`);
				expect(await js(page, mark("ATL-41"))).toBeNull();
				run(atlas, ["issue", "dep", "add", "ATL-42", "ATL-9"]);
				await showsLive(page, `${mark("ATL-42")} === "Waits on 2 issues"`);

				// The same on the board's cards.
				await page.click('[data-layout="board"]');
				await page.waitForSelector('[data-issue-board] [data-issue="ATL-42"]');
				await shows(page, `${mark("ATL-42")} === "Waits on 2 issues"`);
				await shows(page, `${mark("ATL-43")} === "Waits on STU-1"`);

				// One done leaves the other named; the last one done, in the other project, takes the mark away.
				run(atlas, ["issue", "move", "ATL-9", "--to", "done"]);
				await showsLive(page, `${mark("ATL-42")} === "Waits on ATL-31"`);
				run(studio, ["issue", "move", "STU-1", "--to", "done"]);
				await showsLive(page, `${mark("ATL-43")} === null`);
			},
			PROCESS_TIMEOUT,
		);
	},
);
