import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, ConsoleMessage, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js } from "./web-harness.ts";

// SHIP-335.2, ADR 0030: two live attempts in linked worktrees of one bound repository share a changed path; the
// issue's Agent work panel and the agents view warn of it, in a real browser (web-harness.ts), light and dark, axe clean.

const texts = (selector: string): string =>
	`[...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => el.textContent)`;

async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

describe.skipIf(browser === null)("overlap warnings in the browser (SHIP-335.2)", () => {
	it("shows the overlap on Agent work and the agents view, light and dark", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const git = (cwd: string, ...args: string[]): void => {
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
					env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
					encoding: "utf8",
				},
			);
			expect(run.status, `git ${args.join(" ")}: ${run.stderr}`).toBe(0);
		};
		const code = join(m.root, "code");
		mkdirSync(code);
		git(code, "init", "-q", "-b", "main");
		writeFileSync(join(code, "README.md"), "x");
		git(code, "add", "-A");
		git(code, "commit", "-q", "-m", "start");
		git(code, "remote", "add", "origin", "git@github.com:acme/atlas.git");
		git(code, "update-ref", "refs/remotes/origin/main", "main");
		git(code, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
		expect(shipfr(["project", "bind", "--project", "ATL"], code, m).code).toBe(0);
		const tree = (name: string): string => {
			const path = join(m.root, name);
			git(code, "worktree", "add", "-q", "-b", `b-${name}`, path);
			mkdirSync(join(path, "src"));
			writeFileSync(join(path, "src", "shared.ts"), name);
			git(path, "add", "-A");
			git(path, "commit", "-q", "-m", name);
			return path;
		};
		for (const [actor, ref, name] of [
			["dana", "ATL-42", "wt17"],
			["eli", "ATL-43", "wt18"],
		] as const) {
			const out = shipfr(["execution", "start", ref, "--project", "ATL"], tree(name), m, {
				SHIPFR_ACTOR: actor,
			});
			expect(out.code, out.stderr).toBe(0);
		}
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
		for (const scheme of ["light", "dark"] as const) {
			const page = await open("/projects/ATL/issues/ATL-42", scheme);
			await page.waitForSelector("[data-agent-work] [data-execution-overlap]");
			expect(
				await js<string[]>(page, texts("[data-agent-work] [data-execution-overlap]")),
			).toStrictEqual(["Warning: Overlap: shares src/shared.ts with ATL-43-e1 (ATL-43)"]);
			await accessible(page, `Agent work, ${scheme}`);

			await page.goto(`${address}/agents`);
			await page.waitForSelector('[data-agent-row="ATL-43"] [data-execution-overlap]');
			expect(
				await js<string[]>(page, texts('[data-agent-row="ATL-43"] [data-execution-overlap]')),
			).toStrictEqual(["Warning: Overlap: shares src/shared.ts with ATL-42-e1 (ATL-42)"]);
			await accessible(page, `agents view, ${scheme}`);
		}
		expect(logged).toStrictEqual([]);
	});
});
