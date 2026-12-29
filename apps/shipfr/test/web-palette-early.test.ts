import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { spawns } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, sealCookie, shows } from "./web-harness.ts";

// SHIP-756: a page's keys before its projects are read, in a real browser (web-harness.ts) against the built binary and
// web build. `listProjects` is held by the test until it lets it go or refuses it, so no wait here is a length of time.

interface Early {
	readonly m: Machine;
	readonly address: string;
	/** A page loaded at `path`, its frame drawn and its projects held; `go` lets them come, `refuse` fails the read. */
	readonly load: (path: string, look?: Look) => Promise<Held>;
}

interface Look {
	readonly width?: number;
	readonly scheme?: "light" | "dark";
	readonly cookies?: readonly { name: string; value: string }[];
}

interface Held {
	readonly page: Page;
	readonly go: () => Promise<void>;
	/** Answers the read, and each retry of it, with a failure of this code. */
	readonly refuse: (code: string, details?: Readonly<Record<string, string>>) => Promise<void>;
}

/** Atlas and Studio, or no project at all. */
async function early(projects = true): Promise<Early> {
	const m = machine();
	if (projects) {
		expect(shipfr(["project", "add"], m.project("atlas"), m).code).toBe(0);
		const studio = ["project", "add", "--init", "--key", "STU", "--name", "Studio"];
		expect(shipfr(studio, m.folder("dev/studio"), m).code).toBe(0);
	}
	const { address } = await startService(m);
	return {
		m,
		address,
		load: async (path, { width = 1440, scheme = "light", cookies = [] } = {}) => {
			const context = await (browser as Browser).newContext({
				viewport: { width, height: 900 },
				colorScheme: scheme,
			});
			onTestFinished(() => context.close());
			await context.addCookies(cookies.map((cookie) => ({ ...cookie, url: address })));
			const page = await context.newPage();
			const errors: string[] = [];
			page.on("pageerror", (error) => errors.push(error.message));
			onTestFinished(() => expect(errors, "page errors").toStrictEqual([]));
			const answer = Promise.withResolvers<object | null>();
			await page.route("**/v1/listProjects", async (route) => {
				const failure = await answer.promise;
				await (failure === null ? route.continue() : route.fulfill({ status: 500, json: failure }));
			});
			await page.goto(`${address}${path}`);
			await page.waitForSelector("[data-sidebar]");
			return {
				page,
				go: async () => {
					answer.resolve(null);
					await page.waitForSelector("[data-sidebar] [data-location], [data-first-run]");
				},
				refuse: async (code, details) => {
					const error = { code, message: "The projects can't be read.", details };
					answer.resolve({ ok: false, schema_version: 1, error, warnings: [], hints: [] });
				},
			};
		},
	};
}

const UNREAD = "Reading your projects…";
const typed = (page: Page): Promise<string | undefined> =>
	js(page, `document.querySelector("[data-palette-input]")?.value`);
const inInput = (page: Page): Promise<boolean> =>
	js(page, `document.activeElement?.hasAttribute("data-palette-input") === true`);
/** The highlighted row, as the input names it to a screen reader. */
const active = (page: Page): Promise<string | null> =>
	js(
		page,
		`document.getElementById(document.querySelector("[data-palette-input]").getAttribute("aria-activedescendant"))?.dataset.paletteItem ?? null`,
	);
const note = (page: Page): Promise<string | null> =>
	js(page, `document.querySelector("[data-palette-unread]")?.textContent ?? null`);
const titles = (page: Page): Promise<string[]> =>
	js(
		page,
		`[...document.querySelectorAll("[data-palette-item]")].map((row) => row.querySelector(".flex-1").textContent)`,
	);
const path = (page: Page): string => new URL(page.url()).pathname;

const PROJECT = '[data-palette-item^="project:"]';
const ATL_TAG = "8000000000000001";

describe.skipIf(browser === null)("the palette before the projects are read (SHIP-756)", () => {
	it(
		"opens at once on any page, takes every letter, and Enter runs the row highlighted",
		spawns,
		async () => {
			const { load } = await early();
			for (const [from, to] of [
				["/my-work", "/settings"],
				["/", "/settings"],
				["/projects/ATL", "/settings/projects/ATL"],
			] as const) {
				const { page, go } = await load(from);
				await page.keyboard.press("Control+k");
				await page.keyboard.type("Open settings");
				expect([from, await inInput(page), await typed(page)]).toStrictEqual([
					from,
					true,
					"Open settings",
				]);
				expect(path(page)).toBe(from);
				expect(await active(page)).toBe("command:settings.open");
				expect(await note(page)).toBe(UNREAD);
				await page.keyboard.press("Enter");
				await page.waitForURL(`**${to}`);
				await go();
				await page.waitForSelector("[data-settings]");
				expect(path(page)).toBe(to);
			}
		},
	);

	it(
		"shows the projects as they come, and Enter opens none that wasn't there",
		spawns,
		async () => {
			const { load } = await early();
			const { page, go } = await load("/my-work");
			await page.keyboard.press("Control+k");
			await page.keyboard.type("studio");
			expect(await active(page)).toBeNull();
			await page.keyboard.press("Enter");
			expect([path(page), await typed(page)]).toStrictEqual(["/my-work", "studio"]);
			await go();
			await page.waitForSelector(PROJECT);
			expect(await note(page)).toBe("");
			expect(await active(page)).toMatch(/^project:/);
			await page.keyboard.press("Enter");
			await page.waitForURL("**/projects/STU");
		},
	);

	it(
		"keeps the row chosen, the letters and the focus when a page comes in behind it",
		spawns,
		async () => {
			const { load } = await early();
			const { page, go } = await load("/projects/ATL/issues/ATL-42");
			await page.keyboard.press("Control+k");
			await page.keyboard.type("o");
			await page.keyboard.press("ArrowDown");
			const chosen = await active(page);
			expect(chosen).not.toBeNull();
			await go();
			await page.waitForSelector("[data-open-issue]");
			await page.waitForSelector(PROJECT);
			expect(await active(page)).toBe(chosen);
			await page.keyboard.type("pen in");
			expect([await inInput(page), await typed(page)]).toStrictEqual([true, "open in"]);
			expect(path(page)).toBe("/projects/ATL/issues/ATL-42");
		},
	);

	it("opens Switch project at once, and its projects come in", spawns, async () => {
		const { load } = await early();
		const { page, go } = await load("/my-work");
		await page.keyboard.press("Control+Shift+P");
		await page.keyboard.type("stu");
		expect([await typed(page), await titles(page), await note(page)]).toStrictEqual([
			"stu",
			[],
			UNREAD,
		]);
		await go();
		await page.waitForSelector("[data-palette-item]");
		expect(await titles(page)).toStrictEqual(["Studio"]);
		await page.keyboard.press("Enter");
		await page.waitForURL("**/projects/STU");
	});

	it(
		"still goes back to where you were from a project's address, unless you went elsewhere",
		spawns,
		async () => {
			const { m, load } = await early();
			// The service makes the key the cookie is sealed with for the first page.
			await (await load("/")).go();
			const cookies = [
				{
					name: "shipfr_recent_views_sealed",
					value: sealCookie(m.data, "shipfr_recent_views", `1|${ATL_TAG}::ATL-42:::state=todo`),
				},
			];
			const back = await load("/projects/ATL", { cookies });
			expect(path(back.page)).toBe("/projects/ATL");
			await back.go();
			await back.page.waitForURL("**/projects/ATL/issues/ATL-42?state=todo");

			const away = await load("/projects/ATL", { cookies });
			await away.page.keyboard.press("Control+k");
			await away.page.keyboard.type("Go to Inbox");
			await away.page.keyboard.press("Enter");
			await away.page.waitForURL("**/inbox");
			await away.go();
			await away.page.waitForSelector("main h1, main [data-view-title]");
			expect(path(away.page)).toBe("/inbox");
		},
	);

	it("works for everything else when the projects can't be read, and says so", spawns, async () => {
		const { load } = await early();
		const { page, refuse } = await load("/projects/ATL");
		await page.keyboard.press("Control+k");
		await page.keyboard.type("studio");
		expect(await active(page)).toBeNull();
		await refuse("store.io_failed");
		await shows(page, `document.querySelector('main [role="alert"]') !== null`);
		expect(await note(page)).toBe("Your projects couldn't be read.");
		expect(await active(page)).toBe("search:all");
		await page.keyboard.press("Enter");
		await page.waitForURL("**/search?q=studio");
	});

	it(
		"ends in the whole page's notice when the service refuses the page or goes away",
		spawns,
		async () => {
			const { m, load } = await early();
			const heading = `document.querySelector("main h1")?.textContent`;
			const refused = await load("/projects/ATL");
			await refused.page.keyboard.press("Control+k");
			await refused.refuse("service.refused", { reason: "host" });
			await shows(refused.page, `${heading} === "ShipFR turned this page away"`);
			expect(await js(refused.page, `document.querySelector("[data-sidebar]")`)).toBeNull();

			const gone = await load("/projects/ATL");
			await gone.page.keyboard.press("Control+k");
			expect(shipfr(["service", "stop"], m.home, m).code).toBe(0);
			await shows(gone.page, `${heading} === "ShipFR stopped"`);
			expect(await js(gone.page, `document.querySelector("[data-sidebar]")`)).toBeNull();
		},
	);

	it(
		"opens on a page with no project yet, and says nothing more once that is known",
		spawns,
		async () => {
			const { load } = await early(false);
			const { page, go } = await load("/");
			await page.keyboard.press("Control+k");
			await page.keyboard.type("new project");
			await go();
			await shows(page, `document.querySelector("[data-palette-unread]").textContent === ""`);
			expect([await typed(page), await note(page), await active(page)]).toStrictEqual([
				"new project",
				"",
				"command:create.project",
			]);
		},
	);

	it.each([
		[1440, "light"],
		[390, "dark"],
	] as const)("reads well while they are read, at %i px in %s", spawns, async (width, scheme) => {
		const { load } = await early();
		const { page } = await load("/projects/ATL", { width, scheme });
		await page.keyboard.press("Control+k");
		await page.keyboard.type("set");
		expect(await axeViolations(page)).toStrictEqual([]);
		const described = `document.getElementById(document.querySelector("[data-palette-input]").getAttribute("aria-describedby"))`;
		expect(
			await js(page, `[${described}.textContent, ${described}.getAttribute("role")]`),
		).toStrictEqual([UNREAD, "status"]);
	});
});
