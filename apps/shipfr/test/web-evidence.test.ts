import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, IssueCreate, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { witness } from "../../../test/file-events.ts";
import { machine } from "./harness.ts";
import { openRecord } from "./issue-harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows, showsFileChange } from "./web-harness.ts";

// SHIP-329.3 (ADR 0026): each acceptance criterion's evidence on the issue page, in a real browser (web-harness.ts)
// against the built binary and web build, in light and dark with axe (axe.ts): the current record with its outcome,
// provenance and source, a person's own observation recorded from the page, and an evidence file written by hand shown
// live. That last wait is on a file event, so the file runs after the rest of the suite, one file at a time
// (vitest.config.ts, project shipfr-watch). Every other wait is an arrival check (`shows`).

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const AC1 = "A signed-out visitor opens the link";
const AC2 = "The owner revokes the link";
const sha = (text: string): string =>
	`sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;

const criterion$ = (id: string): string =>
	`document.querySelector('[data-evidence-criterion="${id}"]')`;

async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

describe.skipIf(browser === null)("evidence on the issue page (SHIP-329.3)", () => {
	it.each(["light", "dark"] as const)(
		"shows each criterion's evidence, records a person's observation and follows a hand-written record (%s)",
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
						AC1,
						"--ac",
						AC2,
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
					"--actor",
					"ci",
				],
				atlas,
				m,
			);
			expect(ci.code, ci.stderr).toBe(0);
			const evidence = join(atlas, ".shipfr", "evidence");
			const system = witness(evidence);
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
			await page.goto(`${address}/projects/ATL/issues/${ref}`);
			await openRecord(page, "evidence");
			expect(
				await js(page, `document.documentElement.classList.contains("dark")`),
				"the theme",
			).toBe(colorScheme === "dark");

			// CI's record stands for AC-1; AC-2 has none.
			await shows(page, `${criterion$("AC-1")}?.dataset.evidenceCurrent === "${ref}-ev1"`);
			expect(
				await js(
					page,
					`${criterion$("AC-1")}.querySelector("[data-evidence-record]").dataset.evidenceProvenance`,
				),
			).toBe("observed");
			expect(await js<string>(page, `${criterion$("AC-1")}.textContent`)).toContain("ci: run 812");
			expect(await js<string>(page, `${criterion$("AC-2")}.textContent`)).toContain(
				"No current evidence",
			);
			await accessible(page, "the evidence");

			// A person's own observation: which criteria, what they saw and what they looked at.
			await page.click("[data-evidence-observe]");
			await page.waitForSelector("[data-evidence-form]");
			expect(await js(page, `document.querySelector("[data-evidence-send]").disabled`)).toBe(true);
			await page.check('[data-evidence-pick="AC-2"]');
			await page.check('[data-evidence-outcome-pick="failed"]');
			await page.fill("[data-evidence-source]", "Revoked a link on staging; it still opened");
			await page.fill("[data-evidence-notes]", "Firefox 140, signed out.");
			await accessible(page, "recording an observation");
			await page.click("[data-evidence-send]");
			await shows(page, `${criterion$("AC-2")}?.dataset.evidenceCurrent === "${ref}-ev2"`);
			expect(
				await js(
					page,
					`${criterion$("AC-2")}.querySelector("[data-evidence-record]").dataset.evidenceOutcome`,
				),
			).toBe("failed");
			const ev2 = readFileSync(join(evidence, `${ref}-ev2.md`), "utf8");
			expect(ev2).toContain("outcome: failed\nprovenance: observed\n");
			expect(ev2).toContain('\nvia: "web"\n');
			expect(ev2.endsWith("---\nFirefox 140, signed out.\n")).toBe(true);
			expect(readdirSync(evidence).sort()).toStrictEqual([`${ref}-ev1.md`, `${ref}-ev2.md`]);

			// A record written by hand: shown live, standing for AC-2 as the newest.
			const wroteAt = Date.now();
			writeFileSync(
				join(evidence, `${ref}-ev3.md`),
				`---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-00000000e003"\nid: "${ref}-ev3"\nproject_uid: "${ATLAS_UID}"\nissue_uid: "${issueUid}"\ncriteria:\n  - id: "AC-2"\n    text_sha256: "${sha(AC2)}"\nplan_revision: null\noutcome: passed\nprovenance: observed\nsource: "lee: tried again after the fix"\nactor: "lee"\nvia: cli\ncreated_at: "2099-01-01T00:00:00Z"\n---\n`,
			);
			await showsFileChange(
				page,
				m,
				{ wroteAt, name: `${ref}-ev3.md`, system },
				`${criterion$("AC-2")}?.dataset.evidenceCurrent === "${ref}-ev3"`,
			);
			expect(await js<string>(page, `${criterion$("AC-2")}.textContent`)).toContain(
				`Earlier: ${ref}-ev2 (failed)`,
			);
			await accessible(page, "current and earlier evidence");
			expect(errors).toStrictEqual([]);
		},
	);
});
