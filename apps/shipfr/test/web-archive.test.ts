import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-300.7: archived and unavailable projects in a real browser (web-harness.ts), against the built binary and web
// build (ADR 0013). An archived project is left out of the sidebar (a link says how many), listed on the projects page
// as Archived, read with a notice and no writes; an unavailable one says so in place of its issues; search of every
// project names what it left out and searches archived projects on asking. Every change is made before the service
// starts, so no test waits for a file event.

interface Workspace {
	readonly m: Machine;
	readonly studio: string;
	readonly goneUid: string;
	readonly openAt: (path: string) => Promise<Page>;
}

/** Atlas (the fixture, archived), Studio (in the home) and Gone (registered, then its folder deleted). */
async function workspace(): Promise<Workspace> {
	const m = machine();
	const run = (folder: string, ...args: string[]): string => {
		const out = shipfr(args, folder, m);
		if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
		return out.stdout;
	};
	const atlas = m.project("atlas");
	run(atlas, "project", "add");
	run(m.home, "project", "create", "STU", "--name", "Studio");
	const studio = (
		JSON.parse(run(m.home, "project", "show", "STU", "--json")) as { data: { path: string } }
	).data.path;
	const gone = m.folder("dev/gone");
	run(gone, "project", "add", "--init", "--key", "GON", "--name", "Gone");
	const goneUid = (JSON.parse(run(gone, "project", "show", "--json")) as { data: { uid: string } })
		.data.uid;
	rmSync(gone, { recursive: true });
	run(atlas, "project", "archive", "ATL");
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
		await page.goto(`${new URL(page.url()).origin}${path}`);
		await page.waitForSelector('nav[aria-label="Workspace"]');
		return page;
	};
	return { m, studio, goneUid, openAt };
}

const health = (key: string): string =>
	`document.querySelector('[data-project="${key}"] [data-project-health]').textContent.trim()`;

const sidebarProjects = `[...document.querySelectorAll('nav[aria-label="Workspace"] a[href^="/projects/"]')].map((a) => a.getAttribute("href"))`;

describe.skipIf(browser === null)(
	"archived and unavailable projects in the browser (SHIP-300.7)",
	() => {
		it("leaves an archived project out of the sidebar, with a link to the projects page, which lists it as Archived", async () => {
			const w = await workspace();
			const page = await w.openAt("/projects");
			await shows(page, `document.querySelector("[data-archived-link]") !== null`);
			expect(
				await js(page, `document.querySelector("[data-archived-link]").textContent.trim()`),
			).toBe("1 archived project");
			const listed = await js<string[]>(page, sidebarProjects);
			expect(listed).not.toContain("/projects/ATL");
			expect(listed).toContain("/projects/STU");
			expect(
				await js(
					page,
					`document.querySelector('[data-project="ATL"] [data-project-health]').textContent.trim()`,
				),
			).toBe("Archived");
			expect(
				await js(
					page,
					`document.querySelector('[data-project="ATL"]').hasAttribute("data-archived")`,
				),
			).toBe(true);
		});

		it("shows an archived project's issues under a notice, with no way to write", async () => {
			const w = await workspace();
			const page = await w.openAt("/projects/ATL");
			await shows(page, `document.querySelector('[data-issue="ATL-42"]') !== null`);
			expect(
				await js(page, `document.querySelector("[data-archived-undo] code").textContent`),
			).toContain("shipfr project unarchive ATL");
			expect(await js(page, `document.querySelector("[data-new-issue]")`)).toBeNull();
			// While it is in view, the sidebar keeps it.
			expect(await js<string[]>(page, sidebarProjects)).toContain("/projects/ATL");
			await page.keyboard.press("c");
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(
				await js(page, `document.querySelector("[data-quick-create], form input[name=title]")`),
			).toBeNull();
		});

		it("shows an unavailable project as unavailable, never as a project with no issues", async () => {
			const w = await workspace();
			const page = await w.openAt(`/projects/${w.goneUid}`);
			await shows(page, `document.querySelector("[data-unavailable]") !== null`);
			const text = await js<string>(
				page,
				`document.querySelector("[data-unavailable]").textContent`,
			);
			// Its descriptor can't be read, so it goes by its folder's name.
			expect(text).toContain("gone is unavailable");
			expect(text).toContain(`shipfr project unregister ${w.goneUid}`);
			expect(await js(page, `document.body.textContent.includes("No issues yet")`)).toBe(false);
			expect(await js(page, `document.querySelector("[data-new-issue]")`)).toBeNull();
		});

		it("archives a project from its row by keyboard and unarchives one by mouse, the list and sidebar following (SHIP-301)", async () => {
			const w = await workspace();
			const page = await w.openAt("/projects");
			await shows(page, `document.querySelector('[data-project="STU"]') !== null`);
			// Select Studio's row, then Tab to its actions button and open the menu with Enter.
			await page.focus('[data-project="STU"] a');
			await page.keyboard.press("Tab");
			expect(
				await js(
					page,
					`document.activeElement.closest('[data-project="STU"]') !== null && document.activeElement.hasAttribute("data-project-actions")`,
				),
			).toBe(true);
			expect(await js(page, `document.activeElement.getAttribute("aria-label")`)).toBe(
				"Actions for Studio",
			);
			await page.keyboard.press("Enter");
			await shows(page, `document.querySelector('[data-project-archive="archive"]') !== null`);
			// Enter opened the menu and left the page where it was.
			expect(new URL(page.url()).pathname).toBe("/projects");
			await page.keyboard.press("ArrowDown");
			await page.keyboard.press("Enter");
			await shows(page, `${health("STU")} === "Archived"`);
			await shows(page, `!${sidebarProjects}.includes("/projects/STU")`);
			expect(await js(page, `document.querySelector("[data-project-refusal]")`)).toBeNull();
			const list = JSON.parse(shipfr(["project", "list", "--json"], w.m.home, w.m).stdout) as {
				data: { projects: { key: string; archived_at: string | null }[] };
			};
			expect(list.data.projects.find((p) => p.key === "STU")?.archived_at).not.toBeNull();

			// Atlas was archived from the CLI: Unarchive with the mouse.
			await page.click('[data-project="ATL"] [data-project-actions]');
			await page.click('[data-project-archive="unarchive"]');
			await shows(page, `${health("ATL")} === "OK"`);
			await shows(page, `${sidebarProjects}.includes("/projects/ATL")`);
		});

		it("shows a refused archive beside its project, and follows an archive made in the terminal (SHIP-301)", async () => {
			const w = await workspace();
			const made = shipfr(["issue", "create", "--title", "Draft", "--json"], w.studio, w.m);
			expect(made.code, made.stdout + made.stderr).toBe(0);
			const claim = shipfr(["issue", "claim", "STU-1"], w.studio, w.m, { SHIPFR_ACTOR: "ship-cl" });
			expect(claim.code, claim.stdout + claim.stderr).toBe(0);
			const page = await w.openAt("/projects");
			await shows(page, `document.querySelector('[data-project="STU"]') !== null`);
			await page.click('[data-project="STU"] [data-project-actions]');
			await page.click('[data-project-archive="archive"]');
			await shows(
				page,
				`document.querySelector('[data-project="STU"] [data-project-refusal="refused"]') !== null`,
			);
			const refusal = await js<string>(
				page,
				`document.querySelector('[data-project="STU"] [data-project-refusal]').textContent`,
			);
			expect(refusal).toContain("live claim");
			expect(refusal).toContain("reset-claims");
			expect(await js(page, health("STU"))).toBe("OK");
			await page.click('[data-project="STU"] [data-project-refusal-dismiss]');
			await shows(page, `document.querySelector("[data-project-refusal]") === null`);

			// Archived in a terminal while the page is open: the row follows without a reload.
			const archived = shipfr(["project", "archive", "GON"], w.m.home, w.m);
			expect(archived.code).not.toBe(0);
			const byUid = shipfr(["project", "archive", w.goneUid], w.m.home, w.m);
			expect(byUid.code, byUid.stdout + byUid.stderr).toBe(0);
			await shows(
				page,
				`document.querySelector('[data-project="${w.goneUid}"]').hasAttribute("data-archived")`,
			);
		});

		it("reads an unavailable project once: its panel shows on the first answer, never retried (SHIP-301)", async () => {
			const w = await workspace();
			const page = await w.openAt("/projects");
			const unavailable: string[] = [];
			page.on("response", (response) => {
				if (response.status() === 503) {
					unavailable.push(`${new URL(response.url()).pathname} ${response.request().postData()}`);
				}
			});
			await page.click(`[data-project="${w.goneUid}"] a`);
			await shows(page, `document.querySelector("[data-unavailable]") !== null`);
			// Long enough for TanStack Query's first retry (1 s) had it been asked.
			await new Promise((resolve) => setTimeout(resolve, 1500));
			expect(unavailable.length).toBeGreaterThan(0);
			expect(new Set(unavailable).size).toBe(unavailable.length);
		});

		it("search of every project names the unavailable project and searches archived ones on asking", async () => {
			const w = await workspace();
			const page = await w.openAt("/search?q=email");
			await shows(page, `document.querySelector("[data-search-archived]") !== null`);
			expect(await js(page, `document.querySelectorAll("[data-hit]").length`)).toBe(0);
			expect(
				await js(page, `document.querySelector("[data-search-unavailable]").textContent`),
			).toContain(join("dev", "gone"));
			await page.click("[data-search-archived]");
			await shows(page, `document.querySelectorAll("[data-hit]").length > 0`);
			expect(
				await js(page, `document.querySelector("[data-search-archived]").textContent.trim()`),
			).toBe("Leave them out");
		});
	},
);
