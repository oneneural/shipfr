import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, IssueCreate, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { openRecord } from "./issue-harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-331.5 (ADR 0028, call E): on the issue page, a criterion's current evidence names the commit it was made at
// when the head the issue's branch was linked at differs, in a real browser (web-harness.ts) against the built binary and web
// build, in light and dark with axe (axe.ts). Informational: the record still stands.

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const HEAD = "9d81b07c3e5f60c1d2e3f4a5b6c7d8e9f0012345";

const criterion$ = (id: string): string =>
	`document.querySelector('[data-evidence-criterion="${id}"]')`;

async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

describe.skipIf(browser === null)("evidence beside the linked branch head (SHIP-331.5)", () => {
	it.each(["light", "dark"] as const)(
		"says the record was made at another commit than the branch was linked at, and keeps it current (%s)",
		async (colorScheme) => {
			const m = machine();
			const atlas = m.project("atlas");
			expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
			const created = JSON.parse(
				shipfr(
					[
						"issue",
						"create",
						"--title",
						"Share a trip by link",
						"--ac",
						"A signed-out visitor opens the link",
						"--ac",
						"The owner revokes the link",
						"--json",
					],
					atlas,
					m,
				).stdout,
			) as Envelope<IssueCreate>;
			if (!created.ok) throw new Error(JSON.stringify(created.error));
			const ref = created.data.issue.id ?? "";
			const issueUid = created.data.issue.uid ?? "";
			const ci = shipfr(
				[
					"issue",
					"evidence",
					ref,
					"--ac",
					"AC-1",
					"--passed",
					"--source",
					"ci: run 812",
					"--commit",
					"4f1e2ab",
					"--actor",
					"ci",
				],
				atlas,
				m,
			);
			expect(ci.code, ci.stderr).toBe(0);
			// A branch link with its head, as a checkout capture writes it.
			const links = join(atlas, ".shipfr", "git-links");
			mkdirSync(links, { recursive: true });
			writeFileSync(
				join(links, `${ref}-g1.md`),
				`---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-00000000d001"\nid: "${ref}-g1"\nproject_uid: "${ATLAS_UID}"\nissue_uid: "${issueUid}"\nkind: branch\nremote: "github.com/acme/atlas"\nbranch: "atl-share"\nhead: "${HEAD}"\nsource: checkout\nactor: "dana"\nvia: "cli"\ncreated_at: "2026-12-06T10:00:00Z"\n---\n`,
			);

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
			await page.goto(`${address}/projects/ATL/issues/${ref}`);
			await openRecord(page, "evidence");
			expect(
				await js(page, `document.documentElement.classList.contains("dark")`),
				"the theme",
			).toBe(colorScheme === "dark");

			await shows(page, `${criterion$("AC-1")}?.dataset.evidenceCurrent === "${ref}-ev1"`);
			expect(
				await js(
					page,
					`${criterion$("AC-1")}.querySelector("[data-evidence-commit]")?.dataset.evidenceCommit`,
				),
			).toBe(`${ref}-g1`);
			expect(
				await js<string>(
					page,
					`${criterion$("AC-1")}.querySelector("[data-evidence-commit]").textContent`,
				),
			).toBe("Made at 4f1e2ab; branch atl-share was linked at 9d81b07");
			// Informational only: nothing goes stale, and a criterion without a commit says nothing of it.
			expect(await js(page, `${criterion$("AC-1")}.querySelector("[data-evidence-stale]")`)).toBe(
				null,
			);
			expect(await js(page, `${criterion$("AC-2")}.querySelector("[data-evidence-commit]")`)).toBe(
				null,
			);
			await accessible(page, "the commit note");
			expect(errors).toStrictEqual([]);
		},
		90_000,
	);
});
