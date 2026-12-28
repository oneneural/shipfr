import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-299.4: Home and My work across projects, in a real browser (web-harness.ts), against the built binary and web
// build. Home lists what needs attention (a project ShipFR can't read, an issue blocked on a person, one in review),
// the next ready work and the latest changes, across every project; My work lists the issues assigned to or claimed by
// the names this browser keeps. Both follow the CLI's changes live and work from the keyboard. Every change after the
// service starts is ShipFR's own, so no test waits for a file event. A claim whose lease ran out (a lease lasts at
// least a minute) is covered by the web app's unit tests (`home.test.ts`).

interface Workspace {
	readonly m: Machine;
	readonly atlas: string;
	readonly studio: string;
	readonly openAt: (path: string) => Promise<Page>;
	readonly run: (folder: string, args: readonly string[], env?: Record<string, string>) => string;
}

/**
 * Atlas (the fixture: ATL-31 in progress for dana, ATL-42 blocked with no owner, ATL-43 ready, ATL-9 in review, ATL-41
 * done), Studio in the home with STU-1 blocked on a decision Kim owns and STU-2 ready, and Broken, whose key is
 * invalid.
 */
async function workspace(): Promise<Workspace> {
	const m = machine();
	const run = (
		folder: string,
		args: readonly string[],
		env: Record<string, string> = {},
	): string => {
		const out = shipfr(args, folder, m, env);
		if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
		return out.stdout;
	};
	const atlas = m.project("atlas");
	run(atlas, ["project", "add"]);
	run(m.home, ["project", "create", "STU", "--name", "Studio"]);
	const studio = join(m.home, "ShipFR", "studio");
	run(studio, ["issue", "create", "--title", "Pick the fonts"]);
	run(studio, [
		"issue",
		"block",
		"STU-1",
		"--type",
		"decision",
		"--reason",
		"Two candidates",
		"--next",
		"Choose one",
		"--owner",
		"Kim",
	]);
	run(studio, ["issue", "create", "--title", "Draw the logo", "--priority", "urgent"]);
	const broken = m.folder("dev/broken");
	run(broken, ["project", "add", "--init", "--key", "BRK", "--name", "Broken"]);
	const descriptor = join(broken, ".shipfr", "project.md");
	writeFileSync(descriptor, readFileSync(descriptor, "utf8").replace('key: "BRK"', 'key: "brk!"'));
	await startService(m);
	const openAt = async (path: string): Promise<Page> => {
		const link = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], m.home, m).stdout,
		) as Envelope<WebOpen>;
		if (!link.ok) throw new Error(JSON.stringify(link.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
		});
		onTestFinished(() => context.close());
		const page = await context.newPage();
		await page.goto(link.data.url);
		await page.waitForSelector("[data-view-title]");
		if (path !== "/") {
			await page.goto(`${new URL(page.url()).origin}${path}`);
			await page.waitForSelector("[data-view-title]");
		}
		return page;
	};
	return { m, atlas, studio, openAt, run };
}

const rowsOf = (section: string, attribute: string): string =>
	`[...document.querySelectorAll('[data-section="${section}"] [${attribute}]')].map((row) => row.getAttribute("${attribute}"))`;
const count = (section: string): string =>
	`(document.querySelector('[data-section="${section}"] [data-section-count]')?.textContent ?? null)`;
const path = (page: Page): string => new URL(page.url()).pathname;
const focused = `(document.activeElement?.dataset?.row ?? null)`;

describe.skipIf(browser === null)("Home and My work (SHIP-299.4)", () => {
	it("opens Home at /: what needs attention, the next ready work and the latest changes across projects", async () => {
		const w = await workspace();
		const page = await w.openAt("/");
		expect(path(page)).toBe("/");
		await shows(page, `${count("attention")} === "3" && ${count("ready")} === "2"`);
		// The unreadable project first, then STU-1 (blocked on Kim's decision), then ATL-9 (in review). ATL-42 is blocked
		// with no one named, so it isn't waiting on a person.
		expect(
			await js(
				page,
				`[...document.querySelectorAll('[data-section="attention"] [data-attention]')].map((row) => [row.dataset.attention, row.dataset.row])`,
			),
		).toStrictEqual([
			["unavailable", "Broken"],
			["blocked", "STU-1"],
			["review", "ATL-9"],
		]);
		expect(
			await js(page, `document.querySelector('[data-row="STU-1"] [data-row-detail]').textContent`),
		).toBe("Waits on Kim: Choose one");
		expect(
			await js(
				page,
				`document.querySelector('[data-attention="unavailable"] [data-row-detail]').textContent`,
			),
		).toMatch(/^Unavailable: /);
		// The ready work of both projects, urgent first: STU-2, then ATL-43 (no priority).
		expect(await js(page, rowsOf("ready", "data-ready"))).toStrictEqual(["STU-2", "ATL-43"]);
		// Every issue of the readable projects, newest change first: Studio's were written last.
		const recent = await js<string[]>(page, rowsOf("recent", "data-recent"));
		expect(recent).toHaveLength(7);
		expect(recent.slice(0, 2).sort()).toStrictEqual(["STU-1", "STU-2"]);
		// A row opens its issue; an unavailable project opens the projects page.
		await page.click('[data-section="attention"] [data-row="ATL-9"]');
		await page.waitForURL(/\/projects\/ATL\/issues\/ATL-9$/);
		await page.goBack();
		await page.click('[data-attention="unavailable"]');
		await page.waitForURL(/\/projects$/);
	});

	it("follows the CLI's changes live on Home", async () => {
		const w = await workspace();
		const page = await w.openAt("/");
		await shows(page, `${count("attention")} === "3"`);
		w.run(w.atlas, ["issue", "move", "ATL-43", "--to", "review"]);
		await shows(page, `${count("attention")} === "4"`);
		// The ready section comes from another read, which a busy machine can answer after the attention count's.
		await shows(
			page,
			`JSON.stringify(${rowsOf("ready", "data-ready")}) === JSON.stringify(["STU-2"])`,
		);
		w.run(w.studio, ["issue", "unblock", "STU-1"]);
		await shows(page, `${count("attention")} === "3"`);
	});

	it("follows a claim, an execution and an issue's file from the CLI", async () => {
		const w = await workspace();
		const page = await w.openAt("/");
		await shows(page, `${count("ready")} === "2"`);
		// Claimed, it is no longer ready; let go, it is again.
		w.run(w.atlas, ["issue", "claim", "ATL-43", "--start"], { SHIPFR_ACTOR: "dana" });
		await shows(page, `${count("ready")} === "1"`);
		w.run(w.atlas, ["issue", "release", "ATL-43"], { SHIPFR_ACTOR: "dana" });
		await shows(page, `${count("ready")} === "2"`);
		// A new title shows, first among the last changes.
		w.run(w.studio, ["issue", "edit", "STU-2", "--title", "Draw the mark"]);
		await shows(
			page,
			`document.querySelector('[data-section="recent"] [data-row]')?.textContent.includes("Draw the mark") === true`,
		);
	});

	it("reads each project once, and its list only once a link to it is hovered or focused (SHIP-410.2)", async () => {
		const w = await workspace();
		const page = await w.openAt("/projects");
		const calls: string[] = [];
		page.on("request", (request) => {
			const { pathname } = new URL(request.url());
			const project = (request.postDataJSON() as { scope?: { project?: string } } | null)?.scope
				?.project;
			if (/\/v1\/(listIssues|projectHome|readyIssues|listExecutions)$/.test(pathname)) {
				calls.push(`${pathname.slice(4)} ${project?.slice(-4)}`);
			}
		});
		await page.goto(new URL("/", page.url()).href);
		await shows(page, `${count("attention")} === "3"`);
		expect(calls.map((call) => call.split(" ")[0])).toStrictEqual(["projectHome", "projectHome"]);
		calls.length = 0;
		const row = page.locator('[data-section="attention"] [data-row="ATL-9"]');
		await row.hover();
		await expect.poll(() => calls, { message: "the read ahead on hover" }).toHaveLength(1);
		expect(calls[0]).toMatch(/^listIssues /);
		// Another row of the project, by the keyboard: read already.
		await page.locator('[data-section="ready"] [data-row="ATL-43"]').focus();
		await row.click();
		await page.waitForURL(/\/projects\/ATL\/issues\/ATL-9$/);
		await shows(page, `document.querySelectorAll("[data-issue]").length > 1`);
		// The open issue reads its agent's work, before or after the list shows. The list isn't read again.
		await expect
			.poll(() => calls.map((call) => call.split(" ")[0]))
			.toStrictEqual(["listIssues", "listExecutions"]);
	});

	it("lists a project whose read fails as unavailable, never as empty", async () => {
		const w = await workspace();
		const page = await w.openAt("/projects");
		await page.route("**/v1/projectHome", async (route) => {
			const answer = await route.fetch();
			const body = (await answer.json()) as { value?: { project: { key: string } } };
			if (body.value?.project.key !== "STU") return route.fulfill({ response: answer });
			await route.fulfill({
				status: 500,
				contentType: "application/json",
				body: JSON.stringify({ ok: false, error: { code: "io.failure", message: "No access." } }),
			});
		});
		await page.goto(new URL("/", page.url()).href);
		await shows(page, `${count("attention")} === "3"`);
		expect(
			await js(
				page,
				`[...document.querySelectorAll('[data-section="attention"] [data-attention]')].map((row) => [row.dataset.attention, row.dataset.row, row.querySelector("[data-row-detail]").textContent])`,
			),
		).toStrictEqual([
			["unavailable", "Broken", expect.stringMatching(/^Unavailable: /)],
			["unavailable", "Studio", "Unavailable: Its issues can't be read: No access."],
			["review", "ATL-9", "In review"],
		]);
	});

	it("works from the keyboard: G chords, the palette, J and K, Enter, and B back to the same row", async () => {
		const w = await workspace();
		const page = await w.openAt("/projects/ATL");
		await page.keyboard.press("g");
		await page.keyboard.press("h");
		await page.waitForURL((url) => url.pathname === "/");
		await shows(page, `${count("attention")} === "3"`);
		await page.keyboard.press("j");
		await page.keyboard.press("j");
		expect(await js(page, focused)).toBe("STU-1");
		await page.keyboard.press("j");
		await page.keyboard.press("k");
		expect(await js(page, focused)).toBe("STU-1");
		await page.keyboard.press("Enter");
		await page.waitForURL(/\/projects\/STU\/issues\/STU-1$/);
		await page.keyboard.press("b");
		await page.waitForURL((url) => url.pathname === "/");
		await shows(page, `${focused} === "STU-1"`);
		await page.keyboard.press("g");
		await page.keyboard.press("w");
		await page.waitForURL(/\/my-work$/);
		// The palette goes back Home, and the sidebar names both.
		await page.keyboard.press("Control+k");
		await shows(page, `document.activeElement?.hasAttribute("data-palette-input")`);
		await page.keyboard.type("Go to Home");
		await shows(
			page,
			`document.querySelector("[data-palette-item][data-active]")?.dataset.paletteItem === "command:go.home"`,
		);
		await page.keyboard.press("Enter");
		await page.waitForURL((url) => url.pathname === "/");
		expect(
			await js(
				page,
				`[...document.querySelectorAll("[data-workspace-link]")].map((a) => [a.dataset.workspaceLink, a.getAttribute("aria-keyshortcuts")])`,
			),
		).toStrictEqual([
			["go.home", "G H"],
			["go.inbox", "G N"],
			["go.my-work", "G W"],
			["go.agents", "G A"],
			["go.activity", "G V"],
		]);
	});

	it("asks who you are on My work, then lists your work across projects by status and follows it live", async () => {
		const w = await workspace();
		const page = await w.openAt("/my-work");
		// No names yet: it says so and offers the names the projects use, instead of an empty list.
		await page.waitForSelector('[data-my-work-empty="names"] [data-suggested-name="dana"]');
		expect(await js(page, `document.querySelectorAll("[data-work]").length`)).toBe(0);
		// The project ShipFR can't read is named, never left out silently.
		expect(
			await js(
				page,
				`document.querySelector("[data-unavailable-project]")?.dataset.unavailableProject`,
			),
		).toBe("brk!");
		await page.click('[data-my-work-empty="names"] [data-suggested-name="dana"]');
		await shows(page, `document.querySelector('[data-work="ATL-31"]') !== null`);
		expect(
			await js(
				page,
				`[...document.querySelectorAll("[data-section]")].map((s) => s.dataset.section)`,
			),
		).toStrictEqual(["started"]);
		expect(
			await js(
				page,
				`document.querySelector('[data-work="ATL-31"] [data-row-project]').textContent`,
			),
		).toBe("ATL");
		// Assigned from the CLI in another project, and claimed by dana: both appear without a reload, by status.
		w.run(w.studio, ["issue", "edit", "STU-2", "--assignee", "Dana"]);
		w.run(w.atlas, ["issue", "claim", "ATL-43"], { SHIPFR_ACTOR: "dana" });
		await shows(
			page,
			`document.querySelector('[data-work="STU-2"]') !== null && document.querySelector('[data-work="ATL-43"]') !== null`,
		);
		expect(
			await js(
				page,
				`[...document.querySelectorAll("[data-section]")].map((s) => s.dataset.section)`,
			),
		).toStrictEqual(["started", "unstarted"]);
		expect(await js(page, `document.querySelector('[data-work="ATL-43"]').dataset.mine`)).toBe(
			"claimed",
		);
		expect(
			await js(
				page,
				`document.querySelector('[data-work="ATL-43"] [data-claim-badge]')?.dataset.claimBadge`,
			),
		).toBe("dana");
		expect(await js(page, `document.querySelector('[data-work="STU-2"]').dataset.mine`)).toBe(
			"assigned",
		);
		// The names stay for the next visit, in this browser.
		await page.reload();
		await shows(page, `document.querySelector('[data-work="ATL-31"]') !== null`);
		// Released, it goes; and with the name removed, the page asks again.
		w.run(w.atlas, ["issue", "release", "ATL-43"], { SHIPFR_ACTOR: "dana" });
		await shows(page, `document.querySelector('[data-work="ATL-43"]') === null`);
		await page.click("[data-names-open]");
		await page.click('[data-name="dana"] button');
		await page.waitForSelector('[data-my-work-empty="names"]');
	});
});
