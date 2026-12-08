import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser } from "playwright-core";
import { describe, expect, it } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// ADR 0027, rename with link updates (SHIP-330.6): Rename in the document bar opens a dialog that plans first, showing
// every file, its revision and each changed line, and the links it can't update; renaming needs a tick for those,
// applies the plan's digest and opens the document at its new path. In light and dark, with axe over the plan.

const SPEC =
	"---\ntitle: Spec\n---\n\nRead [setup](guide/setup.md#run) first, and [[docs/guide/setup.md|the guide]].\n";
const OLD = "Old [setup](../docs/guide/setup.md).\n";

/**
 * Chrome's own console line for the 404 of the old path: the rename's change reaches the open page before its answer
 * does, so the page reads its path once more before it moves to the new one. No page code can stop the line.
 */
const oldPathRead = (text: string): boolean =>
	text.includes("the server responded with a status of 404");

describe.skipIf(browser === null)("renaming a document in the browser (SHIP-330.6)", () => {
	it("plans, shows every changed line and the links that break, then renames and opens the new path, in light and dark", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		mkdirSync(join(atlas, "docs", "guide"), { recursive: true });
		mkdirSync(join(atlas, "archive"), { recursive: true });
		writeFileSync(join(atlas, "docs", "guide", "setup.md"), "# Setup\n\nSee [spec](../spec.md).\n");
		writeFileSync(join(atlas, "docs", "spec.md"), SPEC);
		writeFileSync(join(atlas, "archive", "old.md"), OLD);
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
		expect(shipfr(["doc", "mount", "archive"], atlas, m).code).toBe(0);
		const descriptor = join(atlas, ".shipfr", "project.md");
		writeFileSync(
			descriptor,
			readFileSync(descriptor, "utf8").replace(
				"    path: archive\n",
				"    path: archive\n    editable: false\n",
			),
		);
		await startService(m);
		const open = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!open.ok) throw new Error(JSON.stringify(open.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
		});
		const page = await context.newPage();
		const errors: string[] = [];
		page.on("console", (message) => {
			if (message.type() === "error" && !oldPathRead(message.text())) errors.push(message.text());
		});
		page.on("pageerror", (error) => errors.push(error.message));
		await page.goto(open.data.url);
		await page.waitForSelector('[data-issue="ATL-42"]');
		const docUrl = (path: string): string => new URL(`/projects/ATL/docs/${path}`, page.url()).href;

		// Light: docs/guide/setup.md to docs/install.md. Dark: back again.
		const steps = [
			{ theme: "light", from: "docs/guide/setup.md", to: "docs/install.md" },
			{ theme: "dark", from: "docs/install.md", to: "docs/guide/setup.md" },
		] as const;
		for (const step of steps) {
			await page.emulateMedia({ colorScheme: step.theme });
			await page.goto(docUrl(step.from));
			await page.waitForSelector("[data-doc-body] h1");
			await page.click("[data-doc-rename]");
			await shows(page, `document.activeElement?.matches("[data-rename-to]")`);
			await page.keyboard.press("ControlOrMeta+a");
			await page.keyboard.type(step.to);
			await page.keyboard.press("Enter");
			await page.waitForSelector("[data-rename-plan-files]");
			expect(
				await js(
					page,
					`[...document.querySelectorAll("[data-rename-file]")].map((file) => file.dataset.renameFile)`,
				),
			).toStrictEqual([step.from, "docs/spec.md"]);
			const spec = await js(
				page,
				`document.querySelector('[data-rename-file="docs/spec.md"]').textContent`,
			);
			expect(spec).toContain(`- Read [setup](${step.from.slice(5)}#run) first`);
			expect(spec).toContain(`+ Read [setup](${step.to.slice(5)}#run) first`);
			// The read-only link breaks on the way out; on the way back it leads to the document again.
			const breaking = step.theme === "light";
			expect(
				await js(page, `document.querySelector("[data-rename-will-break]")?.textContent ?? null`),
			).toEqual(breaking ? expect.stringContaining("archive/old.md:1") : null);
			const found = await axeViolations(page);
			expect(
				found.map((v) => `${v.impact} ${v.rule} (${v.help}): ${v.targets.join(", ")}`),
				step.theme,
			).toStrictEqual([]);

			// A link that breaks needs a tick; then the rename lands and the page opens at the new path.
			expect(await js(page, `document.querySelector("[data-rename-apply]").disabled`)).toBe(
				breaking,
			);
			if (breaking) await page.click("[data-rename-allow-broken]");
			await page.click("[data-rename-apply]");
			await page.waitForURL(docUrl(step.to));
			await shows(
				page,
				`document.querySelector("[data-doc-page]")?.dataset.docPage === ${JSON.stringify(step.to)}`,
			);
			await page.waitForSelector("[data-doc-body] h1");
			expect(existsSync(join(atlas, step.from))).toBe(false);
			expect(readFileSync(join(atlas, "docs", "spec.md"), "utf8")).toBe(
				SPEC.replace("(guide/setup.md#run)", `(${step.to.slice(5)}#run)`).replace(
					"[[docs/guide/setup.md|",
					`[[${step.to}|`,
				),
			);
		}
		expect(readFileSync(join(atlas, "archive", "old.md"), "utf8")).toBe(OLD);
		expect(errors).toStrictEqual([]);
		await context.close();
	});
});
