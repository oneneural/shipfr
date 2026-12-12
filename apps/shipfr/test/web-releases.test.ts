import { dirname, join } from "node:path";
import type { Envelope, IssueShow, ReleaseShow, WebOpen } from "@shipfr/contracts";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { readOnlyFolder } from "../../../test/read-only-folder.ts";
import { PROCESS_TIMEOUT } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows, showsLive } from "./web-harness.ts";

// ADR 0031: releases in a real browser (web-harness.ts) against the built binary and web build. G then R opens the
// Releases view, planned releases first with their issues' progress; a release's page ships it after a confirmation
// that names the open issue it would refuse and leaves it out, then shows the frozen shipped list and the source; Roll
// back needs a reason, records it and changes no issue; an issue's Release property plans it, the list filters by
// release, and a reopened shipped issue says "Shipped in <version>, reopened". A project without releases shows no
// Releases entry until New release, from the palette, creates one. `release=` takes a version or UID; a ship refused
// for a stale revision or a failed leave-out names why and the issue, and the next try ships. Axe finds nothing in
// light and dark. Every wait is an arrival check (`shows`) except the CLI's change, which is the live budget
// (`showsLive`).

type M = ReturnType<typeof machine>;

async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

function data<T>(m: M, cwd: string, args: readonly string[]): T {
	const run = shipfr([...args, "--json"], cwd, m);
	const envelope = JSON.parse(run.stdout) as Envelope<T>;
	if (!envelope.ok) throw new Error(run.stdout);
	return envelope.data;
}

function run(m: M, cwd: string, args: readonly string[]): void {
	const done = shipfr(args, cwd, m);
	expect(done.code, `${args.join(" ")}: ${done.stderr}`).toBe(0);
}

/** The atlas project, its releases made by `prepare`, and the service with a page signed in. */
async function setup(
	colorScheme: "light" | "dark",
	prepare: (m: M, atlas: string) => void,
): Promise<{ m: M; atlas: string; address: string; context: BrowserContext; page: Page }> {
	const m = machine();
	const atlas = m.project("atlas");
	run(m, atlas, ["project", "add"]);
	prepare(m, atlas);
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
	onTestFinished(() => expect(errors, "page errors").toStrictEqual([]));
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	return { m, atlas, address, context, page };
}

/** 0.12.0 (release-1) plans ATL-41 (done) and ATL-43 (to do); 0.13.0 (release-2) plans nothing. */
function twoReleases(m: M, atlas: string): void {
	run(m, atlas, ["release", "create", "0.12.0", "--title", "Trips"]);
	run(m, atlas, ["release", "create", "0.13.0"]);
	for (const ref of ["ATL-41", "ATL-43"])
		run(m, atlas, ["issue", "edit", ref, "--release", "0.12.0"]);
}

const row = (id: string): string => `document.querySelector('[data-release-row="${id}"]')`;

describe.skipIf(browser === null)("releases in the browser (ADR 0031)", () => {
	it.each(["light", "dark"] as const)(
		"lists releases, ships one leaving its open issue out, rolls it back with a reason, and plans and filters issues (%s)",
		async (colorScheme) => {
			const { m, atlas, address, page } = await setup(colorScheme, twoReleases);
			expect(
				await js(page, `document.documentElement.classList.contains("dark")`),
				"the theme",
			).toBe(colorScheme === "dark");

			// G then R opens the Releases view: both planned, 0.12.0 with 1 of its 2 issues done.
			await shows(page, `document.querySelector('[data-view="releases"]') !== null`);
			await page.keyboard.press("g");
			await page.keyboard.press("r");
			await page.waitForURL(`${address}/projects/ATL/releases`);
			await shows(
				page,
				`${row("release-1")}?.querySelector("[data-milestone-progress]")?.dataset.milestoneProgress === "1/2"`,
			);
			expect(
				await js(
					page,
					`[...document.querySelectorAll('[data-release-section="planned"] [data-release-row]')].map((e) => e.dataset.releaseRow)`,
				),
			).toStrictEqual(["release-1", "release-2"]);
			expect(await js<string>(page, `${row("release-1")}.textContent`)).toContain("Trips");
			await accessible(page, "the releases list");

			// 0.12.0's page: its planned issues by state.
			await page.click('[data-release-row="release-1"]');
			await shows(page, `document.querySelector('[data-release-page="release-1"]') !== null`);
			await shows(page, `document.querySelector('[data-release-issue="ATL-43"]') !== null`);
			expect(await js(page, `document.querySelector("[data-release-page] h1")?.textContent`)).toBe(
				"0.12.0",
			);
			await accessible(page, "a planned release's page");

			// Ship asks first: ATL-41 ships, ATL-43 is open and stops it; leave it out (the default), then ship.
			await page.click("[data-ship-release]");
			await page.waitForSelector("[data-ship-dialog] [data-ship-submit]");
			expect(
				await js(
					page,
					`[...document.querySelectorAll("[data-ship-shipping]")].map((e) => e.dataset.shipShipping)`,
				),
			).toStrictEqual(["ATL-41"]);
			expect(
				await js(
					page,
					`[...document.querySelectorAll("[data-ship-open-issue]")].map((e) => e.dataset.shipOpenIssue)`,
				),
			).toStrictEqual(["ATL-43"]);
			expect(
				await js(page, `document.querySelector('[data-ship-choice="leave_out"]').checked`),
			).toBe(true);
			await accessible(page, "the ship dialog");
			await page.click("[data-ship-submit]");
			await shows(page, `document.querySelector("[data-ship-result]") !== null`);
			expect(
				await js<string>(page, `document.querySelector("[data-ship-result]").textContent`),
			).toContain("ATL-43 was left out of the release");
			// The page shows the frozen shipped list and the source (none: the project has no bound repository).
			await shows(page, `document.querySelector('[data-shipped-issue="ATL-41"]') !== null`);
			expect(await js(page, `document.querySelector("[data-release-source]")?.textContent`)).toBe(
				"None recorded",
			);
			expect(
				await js(
					page,
					`document.querySelector("[data-release-page] [data-release-status]")?.dataset.releaseStatus`,
				),
			).toBe("released");
			await accessible(page, "a shipped release's page");
			const shipped = data<ReleaseShow>(m, atlas, ["release", "show", "release-1"]);
			const atl41 = data<IssueShow>(m, atlas, ["issue", "show", "ATL-41"]).issue;
			expect(shipped.release.status).toBe("released");
			expect(shipped.release.shipped).toStrictEqual([atl41.uid]);
			expect(
				data<IssueShow>(m, atlas, ["issue", "show", "ATL-43"]).issue.release_uid ?? null,
			).toBeNull();

			// ATL-41 reopened from the CLI: the release keeps it, marked, and its page says so.
			run(m, atlas, ["issue", "move", "ATL-41", "--to", "todo"]);
			await showsLive(
				page,
				`document.querySelector('[data-shipped-issue="ATL-41"] [data-reopened]') !== null`,
			);
			await page.goto(`${address}/projects/ATL/issues/ATL-41`);
			await shows(
				page,
				`document.querySelector('[data-shipped-in="release-1"]')?.textContent === "Shipped in 0.12.0, reopened"`,
			);
			await accessible(page, "a reopened shipped issue's page");

			// Roll back asks for a reason, records it, and changes no issue.
			const before = data<IssueShow>(m, atlas, ["issue", "show", "ATL-41"]).issue.revision;
			await page.goto(`${address}/projects/ATL/releases/${shipped.release.uid}`);
			await page.click("[data-rollback-release]");
			await page.waitForSelector("[data-rollback-dialog] [data-rollback-reason-input]");
			await page.click("[data-rollback-submit]");
			await shows(page, `document.querySelector("[data-rollback-problem]") !== null`);
			await accessible(page, "the roll back dialog");
			await page.fill("[data-rollback-reason-input]", "Trip dates broke on Safari");
			await page.click("[data-rollback-submit]");
			await shows(
				page,
				`document.querySelector("[data-rollback-reason]")?.textContent === "Trip dates broke on Safari"`,
			);
			const rolled = data<ReleaseShow>(m, atlas, ["release", "show", "release-1"]).release;
			expect(rolled).toMatchObject({
				status: "rolled_back",
				rollback_reason: "Trip dates broke on Safari",
				shipped: [atl41.uid],
			});
			expect(data<IssueShow>(m, atlas, ["issue", "show", "ATL-41"]).issue.revision).toBe(before);
			await accessible(page, "a rolled-back release's page");

			// An issue's Release property: released and rolled-back releases take no issue; 0.13.0 does.
			await page.goto(`${address}/projects/ATL/issues/ATL-43`);
			await page.waitForSelector('[data-issue-page] [data-edit="release"]');
			await page.click('[data-issue-page] [data-edit="release"]');
			await shows(
				page,
				`document.querySelector('[data-release-option="release-1"][data-unusable]') !== null`,
			);
			await page.click('[data-release-option="release-2"]');
			await shows(
				page,
				`document.querySelector('[data-issue-page] [data-edit="release"]')?.dataset.value === "release-2"`,
			);
			const release2 = data<ReleaseShow>(m, atlas, ["release", "show", "release-2"]).release;
			expect(data<IssueShow>(m, atlas, ["issue", "show", "ATL-43"]).issue.release_uid).toBe(
				release2.uid,
			);

			// The palette offers Set release and New release.
			await page.keyboard.press("Control+k");
			await page.type("[data-palette-input]", "set release");
			await shows(
				page,
				`document.querySelector("[data-palette-item][data-active]")?.dataset.paletteItem === "command:issue.release"`,
			);
			await page.keyboard.press("Enter");
			await shows(
				page,
				`document.querySelector('[data-palette-item="choice:release:none"]') !== null`,
			);
			expect(
				await js(
					page,
					`document.querySelector("[data-palette-item][data-current]")?.dataset.paletteItem`,
				),
			).toBe("choice:release:release-2");
			await page.keyboard.press("Escape");
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector("[data-palette]") === null`);

			// The issue list filters by release, as the URL names it.
			await page.goto(`${address}/projects/ATL?release=release-2`);
			await page.waitForSelector('[data-issue="ATL-43"]');
			expect(await js(page, `document.querySelector('[data-issue="ATL-41"]') === null`)).toBe(true);
			expect(await js(page, `document.querySelector('[data-issue="ATL-42"]') === null`)).toBe(true);
			await accessible(page, "the issue list filtered by release");

			// The list puts each release in its section.
			await page.goto(`${address}/projects/ATL/releases`);
			await shows(
				page,
				`document.querySelector('[data-release-section="rolled_back"] [data-release-row="release-1"]') !== null`,
			);
			expect(
				await js(
					page,
					`${row("release-1")}.querySelector("[data-shipped-count]")?.dataset.shippedCount`,
				),
			).toBe("1");
		},
		// One long walk through the views, light and dark, with axe on each.
		2 * PROCESS_TIMEOUT,
	);

	it(
		"filters by a release's version or UID, and ships after a stale revision and a failed leave-out, naming the issue",
		async () => {
			const { m, atlas, address, page } = await setup("light", twoReleases);
			const release1 = data<ReleaseShow>(m, atlas, ["release", "show", "release-1"]).release;

			// ADR 0031, "One issue query": `release=` takes a release's ID, UID or version alike.
			for (const named of ["0.12.0", release1.uid as string]) {
				await page.goto(`${address}/projects/ATL?release=${named}`);
				await page.waitForSelector('[data-issue="ATL-43"]');
				await page.waitForSelector('[data-issue="ATL-41"]');
				expect(
					await js(page, `document.querySelector('[data-issue="ATL-42"]') === null`),
					named,
				).toBe(true);
			}

			// The ship dialog open while the release changes on disk: the click under the old revision is refused,
			// the page shows the change, and the next click is no longer refused for it.
			await page.goto(`${address}/projects/ATL/releases/${release1.uid}`);
			await page.click("[data-ship-release]");
			await page.waitForSelector("[data-ship-dialog] [data-ship-submit]");
			run(m, atlas, ["release", "edit", "0.12.0", "--title", "Trips again"]);
			await showsLive(
				page,
				`document.querySelector("[data-release-page] [data-edit-title-text]")?.textContent === "Trips again"`,
			);
			await page.click("[data-ship-submit]");
			await shows(
				page,
				`document.querySelector("[data-ship-problem]")?.textContent.includes("changed since you opened this") === true`,
			);

			// The open ATL-43 can't be left out (its folder is read-only): the dialog names it and why, ships nothing.
			const atl43 = data<IssueShow>(m, atlas, ["issue", "show", "ATL-43"]).issue;
			const folder = dirname(join(atlas, atl43.file));
			const writable = readOnlyFolder(folder);
			try {
				await page.click("[data-ship-submit]");
				await shows(
					page,
					`document.querySelector('[data-ship-refusal-issue="ATL-43"][data-failed]') !== null`,
				);
			} finally {
				writable();
			}
			expect(
				await js<string>(page, `document.querySelector("[data-ship-problem]").textContent`),
			).toContain("could not be left out");
			expect(
				await js<string>(
					page,
					`document.querySelector('[data-ship-refusal-issue="ATL-43"]').textContent`,
				),
			).toContain("Not changed:");
			expect(data<ReleaseShow>(m, atlas, ["release", "show", "release-1"]).release.status).toBe(
				"planned",
			);
			await accessible(page, "a refused ship naming its issue");

			// Again, with the folder writable: it ships, and focus lands on the page's heading.
			await page.click("[data-ship-submit]");
			await shows(page, `document.querySelector("[data-ship-result]") !== null`);
			await shows(
				page,
				`document.activeElement === document.querySelector("[data-release-heading]")`,
			);
			expect(data<ReleaseShow>(m, atlas, ["release", "show", "release-1"]).release).toMatchObject({
				status: "released",
				title: "Trips again",
			});
		},
		2 * PROCESS_TIMEOUT,
	);

	it(
		"shows no Releases entry in a project without releases, until New release from the palette creates one",
		async () => {
			const { m, atlas, address, page } = await setup("light", () => {});
			await page.waitForSelector('[data-view="epics"]');
			expect(await js(page, `document.querySelector('[data-view="releases"]') === null`)).toBe(
				true,
			);
			// G then R goes nowhere, and the palette offers no Go to Releases.
			const here = page.url();
			await page.keyboard.press("g");
			await page.keyboard.press("r");
			expect(page.url()).toBe(here);
			await page.keyboard.press("Control+k");
			await page.type("[data-palette-input]", "releases");
			await shows(page, `document.querySelector("[data-palette-item]") !== null`);
			expect(
				await js(
					page,
					`document.querySelector('[data-palette-item="command:go.releases"]') === null`,
				),
			).toBe(true);
			await page.fill("[data-palette-input]", "");
			await page.type("[data-palette-input]", "new release");
			await shows(
				page,
				`document.querySelector("[data-palette-item][data-active]")?.dataset.paletteItem === "command:create.release"`,
			);

			// New release opens the empty Releases view with its dialog; an empty version is refused.
			await page.keyboard.press("Enter");
			await page.waitForURL(`${address}/projects/ATL/releases`);
			await page.waitForSelector("[data-new-release-dialog] input[name=version]");
			expect(await js(page, `document.querySelector("[data-no-releases]") !== null`)).toBe(true);
			await accessible(page, "the new-release dialog");
			await page.click("[data-new-release-submit]");
			await shows(page, `document.querySelector("[data-new-release-problem]") !== null`);
			await page.fill("[data-new-release-dialog] input[name=version]", "1.0.0");
			await page.fill("[data-new-release-dialog] input[name=title]", "First");
			await page.click("[data-new-release-submit]");
			await shows(page, `document.querySelector('[data-release-page="release-1"]') !== null`);
			const created = data<ReleaseShow>(m, atlas, ["release", "show", "release-1"]).release;
			expect(created).toMatchObject({ version: "1.0.0", title: "First", status: "planned" });
			expect(page.url()).toBe(`${address}/projects/ATL/releases/${created.uid}`);

			// Now the sidebar has Releases.
			await shows(page, `document.querySelector('[data-view="releases"]') !== null`);
			await accessible(page, "a new release's page");
		},
		2 * PROCESS_TIMEOUT,
	);
});
