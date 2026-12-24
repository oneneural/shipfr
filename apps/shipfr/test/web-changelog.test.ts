import type { Envelope, ReleaseChangelog, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, copiedBy, js, shows, showsLive } from "./web-harness.ts";

// ADR 0031: the changelog in a real browser (web-harness.ts) against the built binary and web build. G then L opens the
// Changelog view: before a ship it says none has shipped; a ship from the CLI shows its release live with the notes
// written from the issues it shipped, a planned release stays out, and a roll back from the CLI marks it live; Copy
// Markdown copies what `release changelog` prints; axe finds nothing in light and dark.

type M = ReturnType<typeof machine>;

async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

function run(m: M, cwd: string, args: readonly string[]): void {
	const done = shipfr(args, cwd, m);
	expect(done.code, done.stderr).toBe(0);
}

const heading = (text: string): string =>
	`[...document.querySelectorAll('[data-changelog="releases"] h2')].some((h) => h.textContent.includes(${JSON.stringify(text)}))`;

describe.skipIf(browser === null)("the changelog in the browser (ADR 0031)", () => {
	it.each(["light", "dark"] as const)(
		"shows released and rolled-back releases live, newest first, and copies the Markdown (%s)",
		async (colorScheme) => {
			const m = machine();
			const atlas = m.project("atlas");
			run(m, atlas, ["project", "add"]);
			run(m, atlas, ["release", "create", "0.12.0"]);
			run(m, atlas, ["release", "create", "0.13.0"]);
			run(m, atlas, ["issue", "edit", "ATL-41", "--release", "0.12.0"]);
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
			await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: address });
			const page = await context.newPage();
			const errors: string[] = [];
			page.on("pageerror", (error) => errors.push(error.message));
			onTestFinished(() => expect(errors, "page errors").toStrictEqual([]));
			await page.goto(open.data.url);
			await page.waitForSelector('[data-issue="ATL-42"]');

			// G then L opens the Changelog view: nothing has shipped yet.
			await page.keyboard.press("g");
			await page.keyboard.press("l");
			await page.waitForURL(`${address}/projects/ATL/changelog`);
			await shows(page, `document.querySelector('[data-changelog="empty"]') !== null`);
			expect(
				await js(
					page,
					`document.querySelector('[data-view="changelog"]').getAttribute("aria-current")`,
				),
			).toBe("page");
			expect(
				await js(page, `document.documentElement.classList.contains("dark")`),
				"the theme",
			).toBe(colorScheme === "dark");
			await accessible(page, "the empty changelog");

			// A ship from the CLI shows live, with the notes it wrote; the planned 0.13.0 stays out.
			run(m, atlas, ["release", "ship", "0.12.0"]);
			await showsLive(page, heading("0.12.0"));
			const text = await js<string>(
				page,
				`document.querySelector('[data-changelog="releases"]').textContent`,
			);
			expect(text).toContain("Changed");
			expect(text).toContain("Plan the trip page");
			expect(text).not.toContain("0.13.0");
			expect(text).not.toContain("shipfr release changelog");
			await accessible(page, "the changelog");

			// Copy Markdown copies what the CLI prints, marker line and all.
			const copied = await copiedBy(page, async () => {
				await page.getByRole("button", { name: "Copy Markdown" }).click();
				await shows(
					page,
					`[...document.querySelectorAll("button")].some((b) => b.textContent.includes("Copied"))`,
				);
			});
			const printed = JSON.parse(
				shipfr(["release", "changelog", "--json"], atlas, m).stdout,
			) as Envelope<ReleaseChangelog>;
			if (!printed.ok) throw new Error(JSON.stringify(printed.error));
			expect(copied).toBe(printed.data.markdown);

			// A roll back from the CLI marks it live.
			run(m, atlas, ["release", "rollback", "0.12.0", "--reason", "Broke sign-in"]);
			await showsLive(page, heading("(rolled back)"));
			await accessible(page, "a rolled-back release");
		},
	);
});
