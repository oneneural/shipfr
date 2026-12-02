import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser } from "playwright-core";
import { describe, expect, it, vi } from "vitest";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, PANE_COOKIE, shows } from "./web-harness.ts";

// SHIP-12.5 (AC6): a claim's owner shows live on the open issue, in the pane and on the full page, from the claim
// events the service streams, in a real browser (web-harness.ts) against the built binary and web build. SHIP-12.6:
// it goes, live, when the project's claims are reset.

vi.setConfig({ testTimeout: 30_000 });

/** The view's properties: the page's rail, or the whole pane, which has no separate rail. */
const rail = (root: string): string =>
	`((${root}?.querySelector('[aria-label="Properties"]') ?? ${root})?.textContent ?? "")`;

describe.skipIf(browser === null)("the owner of a claim in the web (SHIP-12.5)", () => {
	it.each([
		["the full page", false, "document.querySelector('[data-issue-page]')"],
		["the pane", true, `document.querySelector('aside[aria-label="Issue"]')`],
	])(
		"shows on %s within two seconds of a claim, and goes on release and on a reset",
		async (_view, pane, root) => {
			const m = machine();
			const atlas = m.project("atlas");
			expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
			const { address } = await startService(m);
			const open = JSON.parse(
				shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
			) as Envelope<WebOpen>;
			if (!open.ok) throw new Error(JSON.stringify(open.error));
			const context = await (browser as Browser).newContext({
				viewport: { width: 1440, height: 800 },
			});
			if (pane) await context.addCookies([PANE_COOKIE]);
			const page = await context.newPage();
			try {
				await page.goto(open.data.url);
				await page.waitForSelector('[data-issue="ATL-42"]');
				await page.click('[data-issue="ATL-42"]');
				await page.waitForURL(`${address}/projects/ATL/issues/ATL-42`);
				await shows(page, `${rail(root)}.includes("Assignee")`, 5_000);
				expect(await js<string>(page, rail(root))).not.toContain("Claimed by");

				const claim = shipfr(["issue", "claim", "ATL-42"], atlas, m, { SHIPFR_ACTOR: "ship-cl" });
				expect(claim.code).toBe(0);
				await shows(page, `${rail(root)}.includes("Claimed by")`);
				expect(await js<string>(page, rail(root))).toMatch(/Claimed byship-cl until /);

				const release = shipfr(["issue", "release", "ATL-42"], atlas, m, {
					SHIPFR_ACTOR: "ship-cl",
				});
				expect(release.code).toBe(0);
				await shows(page, `!${rail(root)}.includes("Claimed by")`);

				// SHIP-12.6: a reset of the project's claims ends it at once, and the page drops the owner live.
				expect(
					shipfr(["issue", "claim", "ATL-42"], atlas, m, { SHIPFR_ACTOR: "ship-cl" }).code,
				).toBe(0);
				await shows(page, `${rail(root)}.includes("Claimed by")`);
				expect(shipfr(["project", "reset-claims"], atlas, m, { SHIPFR_ACTOR: "dana" }).code).toBe(
					0,
				);
				await shows(page, `!${rail(root)}.includes("Claimed by")`);
			} finally {
				await context.close();
			}
		},
	);
});
