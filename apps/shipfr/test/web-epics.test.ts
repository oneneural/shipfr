import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, EpicList, EpicShow, IssueShow, WebOpen } from "@shipfr/contracts";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { PROCESS_TIMEOUT } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import { openProperty } from "./issue-harness.ts";
import { revisionNow, shipfr, startService, until } from "./service-harness.ts";
import { browser, js, shows, showsLive } from "./web-harness.ts";

// ADR 0031: epics in a real browser (web-harness.ts) against the built binary and web build. G then E opens the Epics
// view with each epic's progress (done out of the issues not canceled); New epic creates one as the local user and
// opens it (by UID, so two epics sharing an ID both open); its page changes its title, status, due date and body,
// and a due date or body refused for a change on disk lands on the next save; an issue's Epic property puts it in an
// epic; the list filters by epic; the palette offers New epic and Set epic; an epic changed from the CLI shows live;
// and axe finds nothing in light and dark. Every wait is an arrival check (`shows`) except the CLI's change, which
// is the live budget (`showsLive`).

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

/** A project with epic-1 holding ATL-42 (to do) and ATL-41 (done), and the service with a page signed in. */
async function setup(
	colorScheme: "light" | "dark",
): Promise<{ m: M; atlas: string; address: string; context: BrowserContext; page: Page }> {
	const m = machine();
	const atlas = m.project("atlas");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["epic", "create", "--title", "Sign in"], atlas, m).code).toBe(0);
	for (const ref of ["ATL-42", "ATL-41"]) {
		const edit = shipfr(["issue", "edit", ref, "--epic", "epic-1"], atlas, m);
		expect(edit.code, edit.stderr).toBe(0);
	}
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

/**
 * Waits until a file has `value`: the page shows a status or an epic as soon as it is picked, while the save is still on
 * its way. One that never comes fails with what the file has.
 */
async function saved<T>(now: () => T, value: T): Promise<void> {
	await until(() => now() === value).catch(() => undefined);
	expect(now(), "in the file").toBe(value);
}

const row = (id: string): string => `document.querySelector('[data-epic-row="${id}"]')`;

describe.skipIf(browser === null)("epics in the browser (ADR 0031)", () => {
	it.each(["light", "dark"] as const)(
		"lists epics with progress, creates one, changes its status, puts an issue in it and filters by it (%s)",
		async (colorScheme) => {
			const { m, atlas, address, page } = await setup(colorScheme);

			// G then E opens the Epics view: epic-1 is 1 of its 2 issues done.
			await page.keyboard.press("g");
			await page.keyboard.press("e");
			await page.waitForURL(`${address}/projects/ATL/epics`);
			await shows(
				page,
				`${row("epic-1")}?.querySelector("[data-milestone-progress]")?.dataset.milestoneProgress === "1/2"`,
			);
			expect(await js<string>(page, `${row("epic-1")}.textContent`)).toContain("Sign in");
			expect(
				await js(page, `document.documentElement.classList.contains("dark")`),
				"the theme",
			).toBe(colorScheme === "dark");
			await accessible(page, "the epics list");

			// New epic, from the view's button: a title, then Create epic opens the new epic.
			await page.click("[data-new-epic]");
			await page.waitForSelector("[data-new-epic-dialog] input[name=title]");
			await accessible(page, "the new-epic dialog");
			await page.fill("[data-new-epic-dialog] input[name=title]", "Trip sharing");
			await page.click("[data-new-epic-submit]");
			await shows(page, `document.querySelector('[data-epic-page="epic-2"]') !== null`);
			const created = data<EpicShow>(m, atlas, ["epic", "show", "epic-2"]).epic;
			expect(created).toMatchObject({ title: "Trip sharing", status: "open" });
			// The app names an epic by its UID, which no two valid files share.
			expect(page.url()).toBe(`${address}/projects/ATL/epics/${created.uid}`);
			await accessible(page, "an epic's page");

			// Its status, from the menu: done, written to the file.
			await page.click('[data-edit="epic-status"]');
			await page.click('[data-epic-status-option="done"]');
			await shows(
				page,
				`document.querySelector('[data-edit="epic-status"] [data-epic-status]')?.dataset.epicStatus === "done"`,
			);
			await saved(() => data<EpicShow>(m, atlas, ["epic", "show", "epic-2"]).epic.status, "done");

			// An issue's Epic property puts it in epic-2.
			await page.goto(`${address}/projects/ATL/issues/ATL-43`);
			await openProperty(page, "epic");
			await page.click('[data-epic-option="epic-2"]');
			await shows(
				page,
				`document.querySelector('[data-issue-page] [data-edit="epic"]')?.dataset.value === "epic-2"`,
			);
			await shows(page, `document.querySelector('[data-epic-link="epic-2"]') !== null`);
			await saved(
				() => data<IssueShow>(m, atlas, ["issue", "show", "ATL-43"]).issue.epic_uid,
				created.uid,
			);

			// The palette offers Set epic for the issue, and New epic.
			await page.keyboard.press("Control+k");
			await page.type("[data-palette-input]", "set epic");
			await shows(
				page,
				`document.querySelector("[data-palette-item][data-active]")?.dataset.paletteItem === "command:issue.epic"`,
			);
			await page.keyboard.press("Enter");
			await shows(
				page,
				`document.querySelector('[data-palette-item="choice:epic:none"]') !== null`,
			);
			expect(
				await js(
					page,
					`document.querySelector("[data-palette-item][data-current]")?.dataset.paletteItem`,
				),
			).toBe("choice:epic:epic-2");
			await page.keyboard.press("Escape");
			await page.fill("[data-palette-input]", "");
			await page.type("[data-palette-input]", "new epic");
			await shows(
				page,
				`document.querySelector("[data-palette-item][data-active]")?.dataset.paletteItem === "command:create.epic"`,
			);
			await page.keyboard.press("Escape");
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector("[data-palette]") === null`);

			// The issue list filters by epic, as the URL names it.
			await page.goto(`${address}/projects/ATL?epic=epic-1`);
			await page.waitForSelector('[data-issue="ATL-42"]');
			expect(await js(page, `document.querySelector('[data-issue="ATL-41"]') !== null`)).toBe(true);
			expect(await js(page, `document.querySelector('[data-issue="ATL-43"]') === null`)).toBe(true);
			expect(await js(page, `document.querySelector('[data-issue="ATL-9"]') === null`)).toBe(true);
			await accessible(page, "the issue list filtered by epic");

			// An epic changed from the CLI shows in the list live.
			await page.goto(`${address}/projects/ATL/epics`);
			await shows(page, `${row("epic-1")}?.textContent.includes("Sign in")`);
			await page.evaluate("window.__sameDocument = true");
			const renamed = shipfr(["epic", "edit", "epic-1", "--title", "Passkey sign-in"], atlas, m);
			expect(renamed.code, renamed.stderr).toBe(0);
			await showsLive(page, `${row("epic-1")}?.textContent.includes("Passkey sign-in")`);
			expect(await js<boolean>(page, "window.__sameDocument === true")).toBe(true);
		},
		// One long walk through the views, light and dark, each with four axe runs.
		2 * PROCESS_TIMEOUT,
	);

	it(
		"edits an epic's title, due date and body, and opens each of two epics sharing an ID",
		async () => {
			const { m, atlas, address, page } = await setup("light");
			// A copy of epic-1's file under a new UID: the same ID is only a warning, so both stay valid.
			const folder = join(atlas, ".shipfr", "epics");
			const [original] = readdirSync(folder);
			if (original === undefined) throw new Error("no epic file");
			const source = readFileSync(join(folder, original), "utf8");
			const uid = /^uid: "([^"]+)"$/m.exec(source)?.[1];
			if (uid === undefined) throw new Error("no uid");
			const twinUid = `${uid.slice(0, -4)}${uid.endsWith("0000") ? "1111" : "0000"}`;
			writeFileSync(
				join(folder, "epic-1-twin.md"),
				source
					.replace(`uid: "${uid}"`, `uid: "${twinUid}"`)
					.replace('title: "Sign in"', 'title: "Twin"'),
			);
			const listed = data<EpicList>(m, atlas, ["epic", "list"]).epics;
			expect(listed.map((e) => [e.id, e.valid])).toStrictEqual([
				["epic-1", true],
				["epic-1", true],
			]);

			// The twin opens by its UID and takes a status, which the first keeps.
			await page.goto(`${address}/projects/ATL/epics`);
			await shows(page, `document.querySelectorAll('[data-epic-row="epic-1"]').length === 2`);
			await page.click(`a[href$="/epics/${twinUid}"]`);
			await shows(page, `document.querySelector("[data-epic-page] h1")?.textContent === "Twin"`);
			await page.click('[data-edit="epic-status"]');
			await page.click('[data-epic-status-option="canceled"]');
			await shows(
				page,
				`document.querySelector('[data-edit="epic-status"] [data-epic-status]')?.dataset.epicStatus === "canceled"`,
			);
			await saved(
				() => data<EpicShow>(m, atlas, ["epic", "show", twinUid]).epic.status,
				"canceled",
			);
			expect(data<EpicShow>(m, atlas, ["epic", "show", uid]).epic.status).toBe("open");

			// epic-1's page: its title in place, then a due date, then its body.
			await page.goto(`${address}/projects/ATL/epics/${uid}`);
			await page.click("[data-epic-page] [data-edit-title-text]");
			await page.fill("[data-epic-page] [data-edit-title]", "Passkey sign-in");
			await page.keyboard.press("Enter");
			await shows(
				page,
				`document.querySelector("[data-epic-page] [data-edit-title-text]")?.textContent === "Passkey sign-in"`,
			);
			await page.click('[data-edit="epic-due"]');
			await page.fill("[data-epic-due-input]", "2027-01-15");
			await page.click("[data-epic-due-save]");
			await shows(
				page,
				`document.querySelector('[data-edit="epic-due"]')?.textContent === "2027-01-15"`,
			);
			await page.click("[data-epic-edit-body]");
			await page.fill('[data-edit="epic-body"]', "Sign in with a **passkey**.");
			await page.click("[data-epic-body-save]");
			await shows(
				page,
				`document.querySelector("[data-epic-page] strong")?.textContent === "passkey"`,
			);
			await accessible(page, "an edited epic's page");
			const edited = data<EpicShow>(m, atlas, ["epic", "show", uid]).epic;
			expect(edited).toMatchObject({ title: "Passkey sign-in", due: "2027-01-15" });
			expect(edited.body).toBe("\nSign in with a **passkey**.\n");

			// A body changed from the CLI while the field is open is refused, and the text stays.
			await page.click("[data-epic-edit-body]");
			await page.fill('[data-edit="epic-body"]', "Mine");
			const theirsFile = join(atlas, "..", "theirs.md");
			writeFileSync(theirsFile, "\nTheirs\n");
			const read = revisionNow("epic", uid, atlas, m);
			const theirs = shipfr(
				["epic", "edit", uid, "--body-file", theirsFile, "--expected-revision", read],
				atlas,
				m,
			);
			expect(theirs.code, theirs.stderr).toBe(0);
			await page.click("[data-epic-body-save]");
			await shows(page, `document.querySelector("[data-epic-refusal]") !== null`);
			expect(await js(page, `document.querySelector('[data-edit="epic-body"]')?.value`)).toBe(
				"Mine",
			);
			expect(data<EpicShow>(m, atlas, ["epic", "show", uid]).epic.body).toBe("\nTheirs\n");

			// The page now shows their change, so saving again lands, with the text typed (SHIP-341).
			await page.click("[data-epic-body-save]");
			await shows(page, `document.querySelector('[data-edit="epic-body"]') === null`);
			expect(data<EpicShow>(m, atlas, ["epic", "show", uid]).epic.body).toBe("\nMine\n");
			expect(await js(page, `document.querySelector("[data-epic-refusal]") === null`)).toBe(true);

			// Likewise the due date: refused once for a change from the CLI, the date typed stays and lands next.
			await page.click('[data-edit="epic-due"]');
			await page.fill("[data-epic-due-input]", "2027-03-01");
			const due = shipfr(["epic", "edit", uid, "--due", "2027-02-01"], atlas, m);
			expect(due.code, due.stderr).toBe(0);
			await page.click("[data-epic-due-save]");
			await shows(page, `document.querySelector("[data-epic-refusal]") !== null`);
			expect(await js(page, `document.querySelector("[data-epic-due-input]")?.value`)).toBe(
				"2027-03-01",
			);
			expect(data<EpicShow>(m, atlas, ["epic", "show", uid]).epic.due).toBe("2027-02-01");
			await page.click("[data-epic-due-save]");
			await shows(
				page,
				`document.querySelector('[data-edit="epic-due"]')?.textContent === "2027-03-01"`,
			);
			expect(data<EpicShow>(m, atlas, ["epic", "show", uid]).epic.due).toBe("2027-03-01");

			// The due date clears.
			await page.click('[data-edit="epic-due"]');
			await page.click("[data-epic-due-clear]");
			await shows(
				page,
				`document.querySelector('[data-edit="epic-due"]')?.textContent === "No due date"`,
			);
			expect(data<EpicShow>(m, atlas, ["epic", "show", uid]).epic.due).toBeNull();
		},
		2 * PROCESS_TIMEOUT,
	);
});
