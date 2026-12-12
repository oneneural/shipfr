import { mkdirSync, writeFileSync } from "node:fs";
import type { Server } from "node:net";
import { createServer } from "node:net";
import { join } from "node:path";
import type { Envelope, ViewSave, WebOpen } from "@shipfr/contracts";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { ARRIVAL_MS } from "../../../test/file-events.ts";
import { machine } from "./harness.ts";
import { revisionNow, shipfr, startService } from "./service-harness.ts";
import { browser, js, privateCookie, sealCookie, shows, showsLive } from "./web-harness.ts";

// SHIP-337.12 (ADR 0031, call 12): going back to a project puts back where you were in it, from this browser's
// `shipfr_recent_views` cookie (sealed since ADR 0033), in a real browser (web-harness.ts) against the built binary and web build. Atlas,
// filtered to its to-do issues, scrolled, with ATL-125 open, comes back by the sidebar, the switcher and the palette;
// an issue's URL and a filtered URL win over it; Clear filters and Esc are kept as they are; it survives a service
// restart on a new port through `shipfr open`; the cookie stays within its budget with 20 projects; two browsers keep their
// own; and axe finds nothing in light, dark and at 820 px. Every wait is an arrival check (`shows`).

type M = ReturnType<typeof machine>;

const ISSUES = join(".shipfr", "issues");
const ATL_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const WEB_UID = "019b3fa1-2ce8-7000-8000-000000000200";
/** Atlas as the cookie keeps it: the last 16 letters and digits of its UID. */
const TAG = "8000000000000001";

/** Atlas with 40 more to-do issues (ATL-100 to ATL-139), so its list scrolls, and Atlas web with WEB-7. */
function projects(m: M): { atlas: string; web: string } {
	const atlas = m.project("atlas");
	for (let n = 100; n < 140; n++) {
		writeFileSync(
			join(atlas, ISSUES, `ATL-${n}-task-${n}.md`),
			`---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-000000001${n}"\nid: "ATL-${n}"\nproject_uid: "${ATL_UID}"\ntitle: "Task ${n}"\nstatus: todo\ncreated_at: "2026-11-29T10:00:00Z"\n---\n\nTask ${n}.\n`,
		);
	}
	const web = m.folder(join("dev", "web"));
	mkdirSync(join(web, ISSUES), { recursive: true });
	writeFileSync(
		join(web, ".shipfr", "project.md"),
		`---\nschema_version: 1\nuid: "${WEB_UID}"\nkey: "WEB"\nname: "Atlas web"\n---\n\nAtlas web overview.\n`,
	);
	writeFileSync(
		join(web, ISSUES, "WEB-7-sign-in-page.md"),
		`---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-000000000207"\nid: "WEB-7"\nproject_uid: "${WEB_UID}"\ntitle: "Sign-in page"\nstatus: in_progress\ncreated_at: "2026-11-29T10:00:00Z"\n---\n\nThe sign-in page.\n`,
	);
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["project", "add"], web, m).code).toBe(0);
	return { atlas, web };
}

/** What `shipfr open` opens from Atlas's folder: its plain address on the service's port. */
function openLink(m: M, cwd: string): string {
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], cwd, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));
	return open.data.url;
}

async function newPage(context: BrowserContext): Promise<{ page: Page; errors: string[] }> {
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	return { page, errors };
}

async function setup(
	colorScheme: "light" | "dark",
	width = 1440,
): Promise<{ m: M; atlas: string; port: number; context: BrowserContext; page: Page }> {
	const m = machine();
	const { atlas } = projects(m);
	const { port } = await startService(m);
	const context = await (browser as Browser).newContext({
		viewport: { width, height: 600 },
		colorScheme,
	});
	onTestFinished(() => context.close());
	const { page, errors } = await newPage(context);
	onTestFinished(() => expect(errors, "page errors").toStrictEqual([]));
	await page.goto(openLink(m, atlas));
	await page.waitForSelector('[data-issue="ATL-42"]');
	return { m, atlas, port, context, page };
}

async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

const LIST = `document.querySelector("[data-issue-list]")`;
const scrollTop = (page: Page): Promise<number> => js<number>(page, `${LIST}.scrollTop`);
const path = (page: Page): string => {
	const url = new URL(page.url());
	return `${url.pathname}${url.search}`;
};
/** The selected row's issue. */
const selectedRow = (page: Page): Promise<string | null> =>
	js<string | null>(
		page,
		`document.querySelector("[data-issue][data-selected]")?.dataset.issue ?? null`,
	);
const sidebarProject = (key: string): string =>
	`nav[aria-label="Workspace"] a[href="/projects/${key}"][data-location]`;
/** The places the browser keeps, opened with the data folder's key (the cookie is sealed, ADR 0033). */
const recentCookie = async (context: BrowserContext, m: M): Promise<string> =>
	(await privateCookie(context, m.data, "shipfr_recent_views")) ?? "";
/** Waits until the sealed places say what `holds` wants: the page seals each change a moment after it. */
async function recentShows(
	context: BrowserContext,
	m: M,
	holds: (places: string) => boolean,
): Promise<string> {
	let places = "";
	await expect
		.poll(
			async () => {
				places = await recentCookie(context, m);
				return holds(places);
			},
			{ timeout: ARRIVAL_MS },
		)
		.toBe(true);
	return places;
}

/** The row across the middle of the list as it is scrolled. */
const MIDDLE_ROW = `(() => {
	const list = ${LIST};
	const box = list.getBoundingClientRect();
	const y = box.top + box.height / 2;
	return [...list.querySelectorAll("[data-issue]")].find((row) => {
		const at = row.getBoundingClientRect();
		return at.top <= y && at.bottom >= y;
	})?.dataset.issue;
})()`;

/** Where Atlas was left: its list's scroll, and the issue open over it. */
interface Left {
	readonly scrolled: number;
	readonly issue: string;
}

/** Leaves Atlas filtered to its to-do issues, scrolled down, with the row in the middle open as a full page. */
async function leaveAtlas(page: Page, origin: string): Promise<Left> {
	await page.goto(`${origin}/projects/ATL?state=todo`);
	await page.waitForSelector('[data-issue="ATL-125"]');
	await js(page, `${LIST}.scrollTop = 600`);
	const scrolled = await scrollTop(page);
	expect(scrolled).toBeGreaterThan(200);
	const issue = await js<string>(page, MIDDLE_ROW);
	expect(issue).toMatch(/^ATL-1\d\d$/);
	await page.click(`[data-issue="${issue}"]`);
	await page.waitForURL(`${origin}/projects/ATL/issues/${issue}?state=todo`);
	await page.waitForSelector("[data-issue-page]");
	expect(await scrollTop(page)).toBe(scrolled);
	return { scrolled, issue };
}

/** Opens the issue Atlas was left with again, from its row. */
async function reopen(page: Page, origin: string, left: Left): Promise<void> {
	await page.click(`[data-issue="${left.issue}"]`);
	await page.waitForURL(`${origin}/projects/ATL/issues/${left.issue}?state=todo`);
}

/** Atlas is back as it was left: the filter, the issue open, and under it the list's scroll; Esc shows them. */
async function backAsLeft(page: Page, origin: string, left: Left): Promise<void> {
	await page.waitForURL(`${origin}/projects/ATL/issues/${left.issue}?state=todo`);
	await page.waitForSelector("[data-issue-page]");
	await shows(page, `${LIST}?.scrollTop === ${left.scrolled}`);
	await page.keyboard.press("Escape");
	await page.waitForURL(`${origin}/projects/ATL?state=todo`);
	await shows(
		page,
		`document.querySelector('[data-issue="${left.issue}"][data-selected]') !== null`,
	);
	expect(await scrollTop(page)).toBe(left.scrolled);
	expect(await js(page, `document.querySelector('[data-issue="ATL-31"]') === null`)).toBe(true);
}

/** Goes to Atlas web by its sidebar row. */
async function toWeb(page: Page, origin: string): Promise<void> {
	await page.click(sidebarProject("WEB"));
	await page.waitForURL(`${origin}/projects/WEB`);
	await page.waitForSelector('[data-issue="WEB-7"]');
}

describe.skipIf(browser === null)(
	"returning to a project restores where you were (SHIP-337.12)",
	() => {
		it.each([
			["light", 1440],
			["dark", 1440],
			["dark", 820],
		] as const)(
			"by the sidebar, the switcher and the palette, an explicit link winning (%s, %d px)",
			async (colorScheme, width) => {
				const { page } = await setup(colorScheme, width);
				const origin = new URL(page.url()).origin;

				// AC-1: filtered, scrolled, with an issue open; away to Atlas web and back by its sidebar row.
				const left = await leaveAtlas(page, origin);
				await toWeb(page, origin);
				await page.click(sidebarProject("ATL"));
				await backAsLeft(page, origin, left);
				await accessible(page, "Atlas as it was left");

				// The issue open again, then back by the switcher.
				await reopen(page, origin, left);
				await toWeb(page, origin);
				await page.click('nav[aria-label="Workspace"] button:has-text("Atlas web")');
				await page.click('[role="menuitem"]:has(span:text-is("Atlas"))');
				await backAsLeft(page, origin, left);

				// And by the palette, typing the project's name.
				await reopen(page, origin, left);
				await toWeb(page, origin);
				await page.keyboard.press("Control+k");
				await page.waitForSelector("[data-palette-input]");
				await page.keyboard.type("Atlas");
				await page.click(`[data-palette-item="project:${ATL_UID}"]`);
				await backAsLeft(page, origin, left);

				// The sidebar's Issues of the project in view keeps its filter, selection and scroll, without reopening an issue.
				await page.click('nav[aria-label="Workspace"] a[href="/projects/ATL/blocked"]');
				await page.waitForURL(`${origin}/projects/ATL/blocked`);
				await page.click(
					'nav[aria-label="Workspace"] a[href="/projects/ATL"]:not([data-location])',
				);
				await page.waitForURL(`${origin}/projects/ATL?state=todo`);
				await shows(page, `${LIST}?.scrollTop === ${left.scrolled}`);
				expect(await selectedRow(page)).toBe(left.issue);

				// AC-2: an issue's URL wins over what was recovered, and so does a filtered URL.
				await page.goto(`${origin}/projects/ATL/issues/ATL-9`);
				await page.waitForSelector("[data-issue-page]");
				expect(path(page)).toBe("/projects/ATL/issues/ATL-9");
				await page.goto(`${origin}/projects/ATL?state=in_progress`);
				await page.waitForSelector('[data-issue="ATL-31"]');
				expect(path(page)).toBe("/projects/ATL?state=in_progress");
				expect(
					await js(page, `document.querySelector('[data-issue="${left.issue}"]') === null`),
				).toBe(true);
				// What the link showed is now where you were.
				await toWeb(page, origin);
				await page.click(sidebarProject("ATL"));
				await page.waitForURL(`${origin}/projects/ATL?state=in_progress`);

				// Clear filters is kept as it is: back with no filter, at the top.
				await page.click("[data-filter-clear]");
				await page.waitForURL(`${origin}/projects/ATL`);
				await toWeb(page, origin);
				await page.click(sidebarProject("ATL"));
				await page.waitForSelector('[data-issue="ATL-42"]');
				expect(path(page)).toBe("/projects/ATL");
				expect(await scrollTop(page)).toBe(0);
				await accessible(page, "Atlas after Clear filters");
			},
		);

		it("survives a restart on a new port, stays within its budget with 20 projects, and is kept per browser", async () => {
			const { m, atlas, port, context, page } = await setup("light");
			const origin = new URL(page.url()).origin;

			// Nineteen other projects' places, as old as can be, ahead of Atlas's: in the plain cookie of a build before ADR
			// 0033, which the next page seals and clears.
			const others = Array.from(
				{ length: 19 },
				(_, n) =>
					`${n.toString(16).padStart(16, "0")}:b:PRJ${n}-128:PRJ${n}-131:12480:${encodeURIComponent("state=todo,in_progress&label=web,api&priority=urgent,high&sort=updated")}`,
			);
			// A browser from before then has no sealed cookie yet: this page's is cleared, with no page open to write it again.
			await page.goto("about:blank");
			await context.clearCookies({ name: "shipfr_recent_views_sealed" });
			await context.addCookies([
				{
					name: "shipfr_recent_views",
					value: `1|${others.join("|")}`,
					url: origin,
				},
			]);
			const left = await leaveAtlas(page, origin);
			await toWeb(page, origin);
			// AC-4: twenty projects' places (Atlas web's, Atlas's and eighteen of the others), all within the budget
			// before sealing (2,800 bytes), and the sealed cookie under 4,000.
			const value = await recentShows(context, m, (places) => places.split("|").length === 21);
			expect(`shipfr_recent_views=${value}`.length).toBeLessThanOrEqual(2800);
			expect(value).not.toContain("0000000000000012:");
			const cookies = await context.cookies();
			expect(cookies.map((cookie) => cookie.name)).not.toContain("shipfr_recent_views");
			const sealed = cookies.find((cookie) => cookie.name === "shipfr_recent_views_sealed");
			expect(`${sealed?.name}=${sealed?.value}`.length).toBeLessThan(4000);
			// No place shows in the clear: each kept place's open issue, as the plain places write it, holds `:`, which a
			// sealed value (`v1.` and base64url) never does, so this can't fail by chance.
			for (let n = 0; n < 18; n++) {
				expect(value).toContain(`:PRJ${n}-128:`);
				expect(sealed?.value).not.toContain(`:PRJ${n}-128:`);
			}

			// AC-3: the service restarts on another port (the old one held), and `shipfr open` opens Atlas's plain address
			// in the same browser: a new origin, the same place.
			expect(shipfr(["service", "stop"], atlas, m).code).toBe(0);
			const holder = await hold(port);
			const restarted = await startService(m);
			holder?.close();
			expect(restarted.port).not.toBe(port);
			const link = openLink(m, atlas);
			expect(new URL(link).pathname).toBe("/projects/ATL");
			await page.goto(link);
			const moved = new URL(page.url()).origin;
			expect(moved).not.toBe(origin);
			await backAsLeft(page, moved, left);

			// Another browser has its own: Atlas opens there as its link says, and leaving it in progress there changes
			// nothing here.
			const other = await (browser as Browser).newContext({
				viewport: { width: 1440, height: 600 },
			});
			onTestFinished(() => other.close());
			const second = (await newPage(other)).page;
			await second.goto(link);
			await second.waitForSelector('[data-issue="ATL-42"]');
			expect(path(second)).toBe("/projects/ATL");
			await second.goto(`${moved}/projects/ATL?state=in_progress`);
			await second.waitForSelector('[data-issue="ATL-31"]');
			await toWeb(second, moved);
			await second.click(sidebarProject("ATL"));
			await second.waitForURL(`${moved}/projects/ATL?state=in_progress`);
			await toWeb(page, moved);
			await page.click(sidebarProject("ATL"));
			await page.waitForURL(`${moved}/projects/ATL?state=todo`);
			expect(await selectedRow(page)).toBe(left.issue);
		});

		it("forgets an open issue and a saved view that are gone, so the plain address shows a list again", async () => {
			const { m, atlas, context, page } = await setup("light");
			const origin = new URL(page.url()).origin;
			const run = (args: string[]): void => {
				const done = shipfr(args, atlas, m);
				expect(done.code, done.stderr).toBe(0);
			};

			// An issue no longer in the project, left open over the to-do list: the plain address lands on it once, and
			// the list is kept without it; the next plain load shows the list.
			await page.goto("about:blank");
			await context.addCookies([
				{
					name: "shipfr_recent_views_sealed",
					value: sealCookie(m.data, "shipfr_recent_views", `1|${TAG}::ATL-999:::state=todo`),
					url: origin,
				},
			]);
			await page.goto(`${origin}/projects/ATL`);
			await page.waitForURL(`${origin}/projects/ATL/issues/ATL-999?state=todo`);
			const places = await recentShows(context, m, (text) => !text.includes("ATL-999"));
			expect(places).toContain(`${TAG}::::`);
			await page.goto(`${origin}/projects/ATL`);
			await page.waitForURL(`${origin}/projects/ATL?state=todo`);
			await page.waitForSelector('[data-issue="ATL-125"]');

			// A saved view removed elsewhere while this browser was away: the plain address lands on it once, it says so
			// and is forgotten, and the next plain load goes to the list before it.
			run(["view", "save", "--name", "In progress", "--status", "in_progress"]);
			await page.goto(`${origin}/projects/ATL/views/view-1`);
			await page.waitForSelector('[data-issue="ATL-31"]');
			await page.goto(`${origin}/projects/WEB`);
			await page.waitForSelector('[data-issue="WEB-7"]');
			run([
				"view",
				"remove",
				"view-1",
				"--expected-revision",
				revisionNow("view", "view-1", atlas, m),
			]);
			await page.goto(`${origin}/projects/ATL`);
			await page.waitForURL(`${origin}/projects/ATL/views/view-1`);
			await page.waitForSelector("[data-no-such-view]");
			await recentShows(context, m, (text) => text !== "" && !text.includes(":vview-1:"));
			await page.goto(`${origin}/projects/ATL`);
			await page.waitForURL(`${origin}/projects/ATL?state=todo`);

			// One removed while it is open: forgotten as the page learns it, so the plain address never lands on it.
			const saved = shipfr(
				["view", "save", "--name", "Later", "--status", "in_progress", "--json"],
				atlas,
				m,
			);
			const envelope = JSON.parse(saved.stdout) as Envelope<ViewSave>;
			const later = envelope.ok ? (envelope.data.view.id ?? "") : "";
			expect(later, saved.stdout).toMatch(/^view-\d+$/);
			await page.goto(`${origin}/projects/ATL/views/${later}`);
			await page.waitForSelector('[data-issue="ATL-31"]');
			run(["view", "remove", later, "--expected-revision", revisionNow("view", later, atlas, m)]);
			await showsLive(page, `document.querySelector("[data-no-such-view]") !== null`);
			await recentShows(context, m, (text) => text !== "" && !text.includes(`:v${later}:`));
			await page.goto(`${origin}/projects/ATL`);
			await page.waitForURL(`${origin}/projects/ATL?state=todo`);
			await accessible(page, "Atlas after its saved view went");
		});
	},
);

/** Holds a port, so a restarted service can't come back on it. */
function hold(port: number): Promise<Server | undefined> {
	return new Promise((resolve) => {
		const server = createServer();
		server.once("error", () => resolve(undefined));
		server.listen(port, "127.0.0.1", () => resolve(server));
	});
}
