import { spawnSync } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser } from "playwright-core";
import { describe, expect, it, vi } from "vitest";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-12.4 (AC 2): an edit made from another Git worktree of a registered project reaches the open web app within
// two seconds, without a reload, because it lands in the registered checkout's queue (ADR 0008).

// Each test runs the built binary a dozen times or more, slower when the whole suite runs at once.
vi.setConfig({ testTimeout: 30_000 });

function git(home: string, cwd: string, ...args: string[]): void {
	const run = spawnSync(
		"git",
		[
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.invalid",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{
			cwd,
			env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
}

describe.skipIf(browser === null)(
	"an edit from another worktree in the browser (SHIP-12.4)",
	() => {
		it("shows in the open issue list within two seconds, without a reload", async () => {
			const m = machine();
			const repo = m.project("atlas");
			git(m.home, repo, "init", "-q", "-b", "main");
			git(m.home, repo, "add", "-A");
			git(m.home, repo, "commit", "-q", "-m", "atlas");
			expect(shipfr(["project", "add"], repo, m).code).toBe(0);
			const wt = join(m.home, "dev", "wt-b");
			git(m.home, repo, "worktree", "add", "-q", wt, "-b", "feat-b");

			await startService(m);
			const open = JSON.parse(
				shipfr(["open", "--no-browser", "--json"], wt, m).stdout,
			) as Envelope<WebOpen>;
			if (!open.ok) throw new Error(JSON.stringify(open.error));
			const context = await (browser as Browser).newContext({
				viewport: { width: 1440, height: 800 },
			});
			const page = await context.newPage();
			try {
				await page.goto(open.data.url);
				await page.waitForSelector('[data-issue="ATL-31"]');
				await js(page, "window.__notReloaded = true");
				const group = `document.querySelector('[data-issue="ATL-31"]')?.closest("section")?.querySelector("h2")?.textContent`;
				expect(await js<string>(page, group)).not.toMatch(/^Review/);

				expect(shipfr(["issue", "edit", "ATL-31", "--status", "review"], wt, m).code).toBe(0);
				await shows(page, `${group}?.startsWith("Review")`);
				expect(shipfr(["issue", "create", "--title", "Made in the worktree"], wt, m).code).toBe(0);
				await shows(
					page,
					`document.querySelector('[data-issue="ATL-44"]')?.textContent.includes("Made in the worktree")`,
				);
				expect(await js(page, "window.__notReloaded")).toBe(true);
			} finally {
				await context.close();
			}
		});
	},
);
