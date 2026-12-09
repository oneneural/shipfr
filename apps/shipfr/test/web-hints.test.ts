import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Envelope, type ErrorCode, NEXT_STEPS, type WebOpen } from "@shipfr/contracts";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { spawns } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-357.12: every form and notice that shows a refused write's next step shows it through one Hint. The service's
// words mark commands with backticks; the page shows none (AC-1): each marked span is inline code, and a `shipfr`
// command has a copy button. Each form is refused once here, and checked with axe in light and dark (AC-2). A refusal
// the page can bring about is the real one; one it can't (an interrupted write, a full project, a stale token, an
// archived project) is the service's envelope through `page.route`, with the contracts' own next step.

/** Runs the CLI, failing the test on a non-zero exit. */
function run(m: Machine, cwd: string, args: readonly string[], actor?: string): string {
	const out = shipfr(args, cwd, m, actor === undefined ? {} : { SHIPFR_ACTOR: actor });
	if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
	return out.stdout;
}

/** Opens the board signed in (ADR 0023: no sign-in), at `path`, and keeps its page errors. */
async function open(
	m: Machine,
	path: string,
): Promise<{ page: Page; context: BrowserContext; origin: string }> {
	const link = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], m.home, m).stdout,
	) as Envelope<WebOpen>;
	if (!link.ok) throw new Error(JSON.stringify(link.error));
	const context = await (browser as Browser).newContext({
		viewport: { width: 1440, height: 900 },
		colorScheme: "light",
	});
	onTestFinished(() => context.close());
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	onTestFinished(() => expect(errors, "page errors").toStrictEqual([]));
	const origin = new URL(link.data.url).origin;
	await page.goto(`${origin}${path}`);
	await page.waitForSelector("[data-sidebar]");
	return { page, context, origin };
}

/** Answers every call to `method` with a refusal: `code`'s next step, as the service gives it to every client. */
async function refuse(page: Page, method: string, code: ErrorCode, message: string): Promise<void> {
	await page.route(`**/v1/${method}`, (route) =>
		route.fulfill({
			status: 409,
			contentType: "application/json",
			body: JSON.stringify({
				ok: false,
				error: { code, message, hint: NEXT_STEPS[code] },
				warnings: [],
			}),
		}),
	);
}

/**
 * The refusal in `selector` shows its hint cleanly: no backtick anywhere in it, each code span as `code`, and a copy
 * button for each of `commands` (in order), and for nothing else. Then axe finds nothing serious, in light and dark.
 */
async function readsCleanly(
	page: Page,
	selector: string,
	commands: readonly string[],
	where: string,
): Promise<void> {
	const at = `document.querySelector(${JSON.stringify(selector)})`;
	await shows(page, `${at}?.querySelector("[data-hint]") != null`);
	const seen = await js<{ text: string; hint: string; codes: string[]; copies: string[] }>(
		page,
		`(() => {
			const at = ${at};
			const hint = at.querySelector("[data-hint]");
			return {
				text: at.textContent,
				hint: hint.textContent,
				codes: [...hint.querySelectorAll("code")].map((code) => code.textContent),
				copies: [...hint.querySelectorAll("[data-copy-command]")].map((button) => button.dataset.copyCommand),
			};
		})()`,
	);
	expect(seen.text, `${where}: no backtick`).not.toContain("`");
	expect(seen.hint, `${where}: the hint`).not.toBe("");
	expect(seen.copies, `${where}: the commands to copy`).toStrictEqual(commands);
	for (const command of commands) expect(seen.codes, where).toContain(command);
	for (const colorScheme of ["light", "dark"] as const) {
		await page.emulateMedia({ colorScheme });
		await shows(
			page,
			`document.documentElement.classList.contains("dark") === ${colorScheme === "dark"}`,
		);
		const found = await axeViolations(page);
		const lines = found.map(
			(v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`,
		);
		expect(lines, `${where} in ${colorScheme}`).toStrictEqual([]);
	}
	await page.emulateMedia({ colorScheme: "light" });
}

describe.skipIf(browser === null)("error hints read cleanly in the web (SHIP-357.12)", () => {
	it(
		"on the projects page: a new project, a folder added and an archive, each refused",
		spawns,
		async () => {
			const m = machine();
			run(m, m.home, ["project", "create", "STU", "--name", "Studio"]);
			const studio = (
				JSON.parse(run(m, m.home, ["project", "show", "STU", "--json"])) as {
					data: { path: string };
				}
			).data.path;
			run(m, studio, ["issue", "create", "--title", "Draft", "--json"]);
			run(m, studio, ["issue", "claim", "STU-1"], "agent-a");
			const bare = m.folder("dev/bare");
			await startService(m);
			const { page, context, origin } = await open(m, "/projects");

			// A new project, refused under the form.
			await refuse(
				page,
				"createProject",
				"conflict.write_interrupted",
				"A write in the home was interrupted, so nothing was created.",
			);
			await page.click("header [data-new-project-open]");
			await page.waitForSelector("[data-new-project-dialog] input[name=key]");
			await page.fill("[data-new-project-dialog] input[name=key]", "ATL");
			await page.click("[data-new-project-submit]");
			await readsCleanly(
				page,
				'[data-new-project-refusal="form"]',
				["shipfr service start"],
				"new project",
			);
			await page.unroute("**/v1/createProject");

			// A folder with no project in it: the service's own refusal, under the path.
			await page.click('[data-new-project-dialog] [data-add-folder="button"]');
			await page.waitForSelector("[data-add-folder-dialog] input[name=path]");
			await page.fill("[data-add-folder-dialog] input[name=path]", bare);
			await page.click("[data-add-folder-submit]");
			await readsCleanly(
				page,
				"[data-add-folder-dialog]",
				// Its command has a placeholder, KEY, so it is code to read, with no copy button.
				[],
				"add folder",
			);
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector("[data-add-folder-dialog]") === null`);
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector("[data-new-project-dialog]") === null`);

			// An archive a live claim stops: core's own hint, with the command that ends the claims, copied.
			await page.click('[data-project="STU"] [data-project-actions]');
			await page.click('[data-project-archive="archive"]');
			const command = "shipfr project reset-claims --project STU";
			await readsCleanly(page, '[data-project="STU"] [data-project-refusal]', [command], "archive");
			await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
			await page.click(`[data-project="STU"] [data-copy-command="${command}"]`);
			await shows(
				page,
				`document.querySelector('[data-project="STU"] [data-copy-command]')?.getAttribute("aria-label") === "Copied"`,
			);
			expect(await js(page, "navigator.clipboard.readText()")).toBe(command);
		},
	);

	it("on a project's docs: a mount, an unmount and a rename, each refused", spawns, async () => {
		const m = machine();
		const atlas = m.project("atlas");
		mkdirSync(join(atlas, "docs"));
		writeFileSync(join(atlas, "docs", "README.md"), "# Docs\n\nStart here.\n");
		writeFileSync(join(atlas, "docs", "setup.md"), "# Setup\n");
		run(m, atlas, ["project", "add"]);
		run(m, atlas, ["doc", "mount", "docs"]);
		await startService(m);
		const { page, origin } = await open(m, "/projects/ATL/overview");

		// Mounting a folder already mounted under its key: core's refusal, which says the key in code too.
		await page.click('[data-mount-docs="button"]');
		await page.waitForSelector("[data-mount-docs-dialog] [data-mount-revision]");
		await page.fill("[data-mount-docs-dialog] input[name=path]", "docs");
		await page.click("[data-mount-submit]");
		await readsCleanly(page, "[data-mount-refusal]", ["shipfr doc unmount docs"], "mount");
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector("[data-mount-docs-dialog]") === null`);

		// An unmount of a mount gone since.
		await refuse(page, "unmountDocs", "not_found.mount", "ATL has no mount docs.");
		await page.click('[data-unmount="docs"]');
		await page.waitForSelector('[data-unmount-dialog="docs"]');
		await page.click("[data-unmount-confirm]");
		await readsCleanly(
			page,
			"[data-unmount-refusal]",
			// `shipfr doc mount` needs its folder, so only the list is copied.
			["shipfr doc list"],
			"unmount",
		);
		await page.unroute("**/v1/unmountDocs");
		await page.keyboard.press("Escape");

		// A rename onto a document that is there: the service's refusal of the plan.
		await page.goto(`${origin}/projects/ATL/docs/docs/README.md`);
		await page.waitForSelector("[data-doc-body] h1");
		await page.click("[data-doc-rename]");
		await shows(page, `document.activeElement?.matches("[data-rename-to]")`);
		await page.keyboard.press("ControlOrMeta+a");
		await page.keyboard.type("docs/setup.md");
		await page.keyboard.press("Enter");
		await readsCleanly(page, "[data-rename-refusal]", [], "rename");
	});

	it("on a project's issues: a saved view and a claims reset, each refused", spawns, async () => {
		const m = machine();
		const atlas = m.project("atlas");
		run(m, atlas, ["project", "add"]);
		run(m, atlas, ["issue", "claim", "ATL-42"], "agent-a");
		await startService(m);
		const { page } = await open(m, "/projects/ATL");

		await refuse(
			page,
			"saveView",
			"limit.exceeded",
			"ATL has 500 saved views, the most a project may have.",
		);
		await page.click("[data-save-view]");
		await page.fill("[data-view-dialog] [data-view-name]", "Everything");
		await page.click("[data-view-submit]");
		await readsCleanly(
			page,
			"[data-view-dialog] [data-view-refusal]",
			["shipfr settings show"],
			"save view",
		);
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector("[data-view-dialog]") === null`);

		await refuse(page, "resetClaims", "service.refused", "The service refused the reset.");
		await page.click("footer [data-agents]");
		await page.click("[data-reset-claims-open]");
		await shows(
			page,
			`document.querySelector("[data-reset-claims]")?.dataset.resetClaims === "asking"`,
		);
		await page.click("[data-reset-confirm]");
		await readsCleanly(
			page,
			"[data-reset-claims]",
			["shipfr service stop", "shipfr service start"],
			"reset claims",
		);
	});

	it("in the inbox: an answer refused", spawns, async () => {
		const m = machine();
		const atlas = m.project("atlas");
		run(m, atlas, ["project", "add"]);
		run(m, atlas, ["issue", "ask", "ATL-42", "Should the session last a week?"], "claude-1");
		await startService(m);
		const { page } = await open(m, "/inbox");

		await refuse(page, "answerRequest", "project.archived", "Atlas is archived.");
		await shows(page, `document.querySelector('[data-request="ATL-42-q1"]') !== null`);
		await page.fill('[data-request="ATL-42-q1"] [data-request-answer]', "Yes");
		await page.click('[data-request="ATL-42-q1"] [data-request-send]');
		await readsCleanly(page, "[data-request-problem]", ["shipfr project unarchive"], "answer");
	});
});
