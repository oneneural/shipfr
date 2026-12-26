import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { witness } from "../../../test/file-events.ts";
import { machine } from "./harness.ts";
import { openRecord } from "./issue-harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows, showsFileChange } from "./web-harness.ts";

// SHIP-331.4 (ADR 0028, call F): the issue page's Git links in a real browser (web-harness.ts) against the built
// binary and web build, in light and dark with axe (axe.ts): a link added from the CLI shows live; the page adds a
// branch as the local user from the web, refuses a bad commit in place with nothing written, marks a pull request
// merged with its merge commit and removes a link; the history lists every record; and a link file written by hand
// shows live. That last wait is on a file event, so the file runs after the rest of the suite, one file at a time
// (vitest.config.ts, project shipfr-watch). Every other wait is an arrival check (`shows`).

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const ATL_42_UID = "019b3fa1-2ce8-7000-8000-000000000042";
const PR_URL = "https://github.com/acme/atlas/pull/812";

const section = "document.querySelector('[data-git-links]')";
const link$ = (id: string): string => `document.querySelector('[data-git-link="${id}"]')`;
const notice = (data: string): string =>
	`document.querySelector('[data-git-links-notice="${data}"]')`;

async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

describe.skipIf(browser === null)("Git links on the issue page (SHIP-331.4)", () => {
	it.each(["light", "dark"] as const)(
		"shows a CLI link live, adds, refuses in place, marks merged, removes, lists the history and follows a hand-written link (%s)",
		async (colorScheme) => {
			const m = machine();
			const atlas = m.project("atlas");
			expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
			const folder = join(atlas, ".shipfr", "git-links");
			mkdirSync(folder, { recursive: true });
			const system = witness(folder);
			onTestFinished(() => system.close());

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
			await page.waitForSelector('[data-issue="ATL-42"]');
			await page.goto(`${address}/projects/ATL/issues/ATL-42`);
			await page.waitForSelector("[data-git-links]");
			expect(
				await js(page, `document.documentElement.classList.contains("dark")`),
				"the theme",
			).toBe(colorScheme === "dark");
			// With none there is only the button that links one.
			expect(await js<string>(page, `${section}.textContent.trim()`)).toBe(
				"Link a branch, commit or PR",
			);
			await accessible(page, "no links");

			// A pull request linked from the CLI shows without a reload, with its proof wording.
			const linked = shipfr(
				["issue", "link", "ATL-42", "--pr", PR_URL, "--actor", "lee"],
				atlas,
				m,
			);
			expect(linked.code, linked.stderr).toBe(0);
			await openRecord(page, "git");
			await shows(page, `${link$("ATL-42-g1")}?.textContent.includes("PR #812")`);
			expect(await js<string>(page, `${link$("ATL-42-g1")}.textContent`)).toContain(
				"state not told",
			);
			expect(await js(page, `${link$("ATL-42-g1")}.querySelector("a").href`)).toBe(PR_URL);

			// The page adds a branch: as the local user, from the web.
			await page.click("[data-git-link-add]");
			await page.waitForSelector("[data-git-link-add-form]");
			expect(await js(page, `document.activeElement.hasAttribute("data-git-link-value")`)).toBe(
				true,
			);
			await page.fill("[data-git-link-value]", "atl-42-email-sign-in");
			await page.fill("[data-git-link-note]", "Where the work is.");
			await accessible(page, "adding a link");
			await page.click("[data-git-link-add-send]");
			await shows(
				page,
				`${link$("ATL-42-g2")}?.textContent.includes("branch atl-42-email-sign-in")`,
			);
			const g2 = readFileSync(join(folder, "ATL-42-g2.md"), "utf8");
			expect(g2).toContain('\nbranch: "atl-42-email-sign-in"\n');
			expect(g2).toContain(`\nactor: "${userInfo().username}"\n`);
			expect(g2).toContain('\nvia: "web"\n');
			expect(g2).toMatch(/---\nWhere the work is\.\n$/);
			expect(await js(page, `document.querySelector("[data-git-link-add-form]")`)).toBeNull();

			// A bad commit is refused in place, at its field, and nothing is written.
			await page.click("[data-git-link-add]");
			await page.selectOption("[data-git-link-kind-select]", "commit");
			await page.fill("[data-git-link-value]", "not-a-commit");
			await page.click("[data-git-link-add-send]");
			await shows(page, `${notice("problem")}?.textContent.includes("commit")`);
			expect(await js(page, `document.activeElement.hasAttribute("data-git-link-value")`)).toBe(
				true,
			);
			expect(
				await js(
					page,
					`document.querySelector("[data-git-link-value]").getAttribute("aria-invalid")`,
				),
			).toBe("true");
			expect(readdirSync(folder).sort()).toStrictEqual(["ATL-42-g1.md", "ATL-42-g2.md"]);
			await accessible(page, "a refusal");
			await page.keyboard.press("Escape");
			expect(await js(page, `document.querySelector("[data-git-link-add-form]")`)).toBeNull();

			// Mark the pull request merged, with its merge commit: told by the local user.
			await page.click(`[data-git-link="ATL-42-g1"] [data-git-link-merge]`);
			await page.waitForSelector("[data-git-link-merge-form]");
			await page.fill("[data-git-link-merge-commit]", "3310adc9e1f0");
			await accessible(page, "marking merged");
			await page.click("[data-git-link-merge-send]");
			await shows(
				page,
				`${link$("ATL-42-g3")}?.textContent.includes("merged (told by ${userInfo().username}); merge commit 3310adc9e1f0")`,
			);
			expect(await js(page, `${link$("ATL-42-g1")}`)).toBeNull();
			expect(readFileSync(join(folder, "ATL-42-g3.md"), "utf8")).toContain(
				'state: merged\nmerge_commit: "3310adc9e1f0"\n',
			);

			// Remove the branch, confirmed in place.
			await page.click(`[data-git-link="ATL-42-g2"] [data-git-link-remove]`);
			await page.waitForSelector("[data-git-link-remove-form]");
			await accessible(page, "confirming a removal");
			await page.click("[data-git-link-remove-send]");
			await shows(page, `${link$("ATL-42-g2")} === null`);
			expect(readFileSync(join(folder, "ATL-42-g4.md"), "utf8")).toContain("\nremoved: true\n");

			// The history: every record, oldest first, removals included.
			await page.click("[data-git-link-history-toggle]");
			await shows(page, `document.querySelectorAll("[data-git-link-record]").length === 4`);
			expect(
				await js<string[]>(
					page,
					`[...document.querySelectorAll("[data-git-link-record]")].map((r) => r.dataset.gitLinkRecord)`,
				),
			).toStrictEqual(["ATL-42-g1", "ATL-42-g2", "ATL-42-g3", "ATL-42-g4"]);
			expect(
				await js<string>(
					page,
					`document.querySelector('[data-git-link-record="ATL-42-g4"]').textContent`,
				),
			).toContain("removed");
			await accessible(page, "the history");

			// A link file written by hand: shown live, with the history read again.
			const wroteAt = Date.now();
			writeFileSync(
				join(folder, "ATL-42-g5.md"),
				`---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-00000000c005"\nid: "ATL-42-g5"\nproject_uid: "${ATLAS_UID}"\nissue_uid: "${ATL_42_UID}"\nkind: commit\ncommit: "4f2c9e1d0a7b"\nsource: told\nactor: "ana"\nvia: "editor"\ncreated_at: "2026-12-06T09:00:00Z"\n---\n`,
			);
			await showsFileChange(
				page,
				m,
				{ wroteAt, name: "ATL-42-g5.md", system },
				`${link$("ATL-42-g5")}?.textContent.includes("commit 4f2c9e1d0a7b")`,
			);
			await shows(page, `document.querySelectorAll("[data-git-link-record]").length === 5`);
			await accessible(page, "a hand-written link");
			expect(errors).toStrictEqual([]);
		},
	);
});
