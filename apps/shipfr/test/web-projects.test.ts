import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, IssueList, ProjectList, WebOpen } from "@shipfr/contracts";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { unlistableFolder } from "../../../test/read-only-folder.ts";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { shellPath } from "./tilde.ts";
import { browser, js, mcpCall, shows } from "./web-harness.ts";

// SHIP-299.3: the projects page and registering a project from the browser, in a real browser (web-harness.ts),
// against the built binary and web build. The page lists every registered project with its health, where it lives,
// its open issues and its last change, and says how to fix one that isn't ok; G then P, the sidebar and the palette
// reach it. The browser creates a project in the home through ADR 0020's `createProject`: it lands in it, the CLI and
// MCP see it at once, and each refusal leaves the registry and the home as they were. Every change here is ShipFR's own
// or made before the service starts, so no test waits for a file event.

interface Workspace {
	readonly m: Machine;
	readonly atlas: string;
	readonly home: string;
	readonly openAt: (path: string, viewport?: { width: number; height: number }) => Promise<Page>;
	readonly context: () => BrowserContext;
	readonly run: (folder: string, ...args: string[]) => string;
}

/**
 * Atlas (the fixture, with five issues, ATL-41 done), Studio made in the home with `project create`, Gone (registered,
 * then its folder deleted), Broken (its key made invalid) and, with `more`, that many projects of the home besides.
 */
async function workspace(
	options: { readonly empty?: true; readonly more?: number } = {},
): Promise<Workspace> {
	const m = machine();
	const home = join(m.home, "ShipFR");
	const run = (folder: string, ...args: string[]): string => {
		const out = shipfr(args, folder, m);
		if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
		return out.stdout;
	};
	let atlas = m.home;
	if (options.empty !== true) {
		atlas = m.project("atlas");
		run(atlas, "project", "add");
		run(m.home, "project", "create", "STU", "--name", "Studio");
		const gone = m.folder("dev/gone");
		run(gone, "project", "add", "--init", "--key", "GON", "--name", "Gone");
		rmSync(gone, { recursive: true });
		const broken = m.folder("dev/broken");
		run(broken, "project", "add", "--init", "--key", "BRK", "--name", "Broken");
		const descriptor = join(broken, ".shipfr", "project.md");
		writeFileSync(
			descriptor,
			readFileSync(descriptor, "utf8").replace('key: "BRK"', 'key: "brk!"'),
		);
		for (let n = 0; n < (options.more ?? 0); n += 1) {
			run(m.home, "project", "create", `P${String(n).padStart(2, "0")}`, "--name", `Project ${n}`);
		}
	}
	await startService(m);
	let opened: BrowserContext | null = null;
	const openAt = async (path: string, viewport = { width: 1440, height: 900 }): Promise<Page> => {
		const link = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], m.home, m).stdout,
		) as Envelope<WebOpen>;
		if (!link.ok) throw new Error(JSON.stringify(link.error));
		const context = await (browser as Browser).newContext({ viewport });
		opened = context;
		onTestFinished(() => context.close());
		const page = await context.newPage();
		await page.goto(link.data.url);
		await page.waitForSelector("[data-view-title]");
		await page.goto(`${new URL(page.url()).origin}${path}`);
		await page.waitForSelector("[data-view-title]");
		return page;
	};
	const context = (): BrowserContext => {
		if (opened === null) throw new Error("no browser open");
		return opened;
	};
	return { m, atlas, home, openAt, context, run };
}

const rows = `[...document.querySelectorAll("[data-project]")].map((row) => row.dataset.project)`;
const cell = (ref: string, name: string): string =>
	`document.querySelector('[data-project="${ref}"] [data-project-${name}]')?.textContent.trim()`;
const problem = (ref: string): string =>
	`document.querySelector('[data-project="${ref}"] [data-project-problem]')?.textContent ?? null`;
const path = (page: Page): string => new URL(page.url()).pathname;
const fieldProblem = (field: string): string =>
	`(document.querySelector('[data-new-project-dialog] [data-field="${field}"] [data-field-problem]')?.textContent ?? null)`;

/** What a refused create must leave alone: the registry's bytes and the home's folders. */
function snapshot(w: Workspace): { readonly registry: string; readonly home: readonly string[] } {
	return {
		registry: readFileSync(join(w.m.data, "config.json"), "utf8"),
		home: readdirSync(w.home).sort(),
	};
}

async function openDialog(page: Page): Promise<void> {
	await page.click("header [data-new-project-open]");
	await page.waitForSelector("[data-new-project-dialog] input[name=key]");
}

async function fill(
	page: Page,
	values: { key?: string; name?: string; folder?: string },
): Promise<void> {
	for (const [name, value] of Object.entries(values)) {
		await page.fill(`[data-new-project-dialog] input[name=${name}]`, value);
	}
}

describe.skipIf(browser === null)("the projects page (SHIP-299.3)", () => {
	it("lists every project with its key, name, health, location, open issues and last change", async () => {
		const w = await workspace();
		const page = await w.openAt("/projects");
		await shows(page, `${cell("ATL", "open")} === "4"`);
		const listed = JSON.parse(w.run(w.atlas, "project", "list", "--json")) as Envelope<ProjectList>;
		if (!listed.ok) throw new Error("no list");
		const gone = listed.data.projects.find((p) => p.state === "missing");
		expect(await js(page, rows)).toStrictEqual(["ATL", "brk!", "STU", gone?.uid]);
		expect(await js(page, `document.querySelector("[data-view-title]").textContent`)).toBe(
			"Projects 4",
		);
		expect(await js(page, cell("ATL", "key"))).toBe("ATL");
		expect(await js(page, cell("ATL", "health"))).toBe("OK");
		expect(await js(page, cell("brk!", "health"))).toBe("Invalid");
		expect(await js(page, cell(gone?.uid ?? "", "health"))).toBe("Unavailable");
		expect(await js(page, cell("ATL", "location"))).toBe(`Own folder${w.atlas}`);
		expect(await js(page, cell("STU", "location"))).toBe(`In the home${join(w.home, "studio")}`);
		// Atlas's open issues: every one but ATL-41 (Done), as the CLI counts them.
		const issues = JSON.parse(w.run(w.atlas, "issue", "list", "--json")) as Envelope<IssueList>;
		if (!issues.ok) throw new Error("no issues");
		expect(issues.data.issues.filter((i) => i.status !== "done")).toHaveLength(4);
		expect(await js(page, cell("STU", "open"))).toBe("0");
		expect(await js(page, cell("STU", "updated"))).toBe("No issues");
		expect(await js(page, cell("ATL", "updated"))).not.toBe("");
		expect(
			await js(
				page,
				`document.querySelector('[data-project="ATL"] time')?.getAttribute("datetime")`,
			),
		).toBe(
			issues.data.issues
				.map((i) => i.updated_at ?? "")
				.sort()
				.at(-1),
		);
		// A missing project reads no issues; it says what is wrong and how to fix it.
		expect(await js(page, cell(gone?.uid ?? "", "open"))).toBe("-");
		expect(await js(page, problem(gone?.uid ?? ""))).toContain("There is no .shipfr/project.md at");
		expect(await js(page, problem(gone?.uid ?? ""))).toContain("shipfr project relocate");
		expect(await js(page, problem("brk!"))).toContain("`key` must be 2 to 10 characters");
		expect(await js(page, problem("brk!"))).toContain(
			`shipfr project show ${shellPath(join(w.m.home, "dev", "broken"))}`,
		);
		expect(await js(page, problem("ATL"))).toBeNull();
	});

	it("shows a project whose issues can't be read by its health, and the rest of the page as usual", async () => {
		const w = await workspace();
		const readable = unlistableFolder(join(w.atlas, ".shipfr", "issues"));
		try {
			const page = await w.openAt("/projects");
			await shows(page, `${cell("ATL", "open")} === "Can't read"`, 10_000);
			expect(await js(page, cell("ATL", "health"))).toBe("OK");
			expect(await js(page, cell("STU", "open"))).toBe("0");
		} finally {
			// Readable again before the machine is removed.
			readable();
		}
	});

	it("is reached from the sidebar, G then P and the palette, and opens a project from the keyboard and the mouse", async () => {
		const w = await workspace();
		const page = await w.openAt("/projects/ATL");
		await page.keyboard.press("g");
		await page.keyboard.press("p");
		await page.waitForSelector("[data-projects]");
		expect(path(page)).toBe("/projects");

		await page.goto(`${new URL(page.url()).origin}/projects/ATL/docs`);
		await page.waitForSelector('[aria-current="page"][data-view="docs"]');
		await page.click("[data-projects-link]");
		await page.waitForSelector("[data-projects]");
		expect(path(page)).toBe("/projects");

		await page.goto(`${new URL(page.url()).origin}/projects/STU`);
		await page.waitForSelector("[data-view-title]");
		await page.keyboard.press("Control+k");
		await page.keyboard.type("Go to Projects");
		await page.keyboard.press("Enter");
		await page.waitForSelector("[data-projects]");
		expect(path(page)).toBe("/projects");
		// Keys reach the page once the palette has closed and given focus back.
		await shows(page, `document.querySelector("[data-palette]") === null`);

		// J moves to the second row, K back, End to the last; Enter opens the selected project.
		await page.keyboard.press("j");
		await page.keyboard.press("j");
		await page.keyboard.press("k");
		expect(
			await js(
				page,
				`document.querySelector("[data-project] [data-selected]")?.closest("[data-project]").dataset.project`,
			),
		).toBe("brk!");
		await page.keyboard.press("j");
		await page.keyboard.press("Enter");
		await page.waitForSelector("[data-issue-list], [data-view-title]");
		expect(path(page)).toBe("/projects/STU");

		await page.goto(`${new URL(page.url()).origin}/projects`);
		await page.click('[data-project="ATL"] a');
		await page.waitForSelector('[data-issue="ATL-42"]');
		expect(path(page)).toBe("/projects/ATL");
	});

	it("reads a row's issues only once it comes near the view, with the status bar showing", async () => {
		const w = await workspace({ more: 14 });
		const page = await w.openAt("/projects", { width: 1440, height: 420 });
		const listed = JSON.parse(
			w.run(w.m.home, "project", "list", "--json"),
		) as Envelope<ProjectList>;
		if (!listed.ok) throw new Error("no list");
		const p13 = listed.data.projects.find((project) => project.key === "P13")?.uid;
		expect(p13).toBeTypeOf("string");
		// Every project whose issues the page asks for, from its load on.
		const read: string[] = [];
		page.on("request", (request) => {
			if (new URL(request.url()).pathname !== "/v1/listIssues") return;
			read.push((request.postDataJSON() as { scope: { project?: string } }).scope.project ?? "");
		});
		await page.reload();
		await page.waitForSelector("[data-view-title]");
		await shows(page, `${cell("ATL", "open")} === "4"`);
		// The status bar has read what its agents count shows: before, that read every project's issues, P13's too.
		await shows(
			page,
			`!["", "Agents…"].includes(document.querySelector("footer [data-agents]")?.textContent ?? "")`,
		);
		// Far below the view: not read yet.
		expect(await js(page, cell("P13", "open"))).toBe("…Loading");
		expect(read).not.toContain(p13);
		await page.evaluate(`document.querySelector("[data-projects]").scrollTo(0, 1e6)`);
		await shows(page, `${cell("P13", "open")} === "0"`);
		expect(read).toContain(p13);
	});
});

describe.skipIf(browser === null)("registering a project from the browser (SHIP-299.3)", () => {
	it("creates a project in the home and lands in it; the CLI and MCP see it at once", async () => {
		const w = await workspace();
		const page = await w.openAt("/projects");
		await openDialog(page);
		await fill(page, { key: "ORB", name: "Orbit Launch" });
		expect(await js(page, `document.querySelector("[data-new-project-path]").textContent`)).toBe(
			join(w.home, "orbit-launch"),
		);
		await page.keyboard.press("Enter");
		await page.waitForURL(/\/projects\/ORB$/);
		await shows(page, `document.querySelector("[data-new-project-dialog]") === null`);
		await shows(
			page,
			`[...document.querySelectorAll("nav a")].some((a) => a.textContent.includes("Orbit Launch"))`,
		);
		expect(readdirSync(join(w.home, "orbit-launch")).sort()).toStrictEqual([
			".shipfr",
			"decisions",
			"docs",
		]);

		const listed = JSON.parse(
			w.run(w.m.home, "project", "list", "--json"),
		) as Envelope<ProjectList>;
		if (!listed.ok) throw new Error("no list");
		expect(listed.data.projects.find((p) => p.key === "ORB")).toMatchObject({
			name: "Orbit Launch",
			location: "home",
			path: join(w.home, "orbit-launch"),
		});
		const mcp = JSON.stringify(await mcpCall(w.m, w.m.home, "project_list", {}));
		expect(mcp).toContain("Orbit Launch");

		await page.goto(`${new URL(page.url()).origin}/projects`);
		await shows(page, `${rows}.includes("ORB")`);
	});

	it("refuses a taken key and an existing folder under their fields, writing nothing", async () => {
		const w = await workspace();
		mkdirSync(join(w.home, "taken"));
		const before = snapshot(w);
		const page = await w.openAt("/projects");
		await openDialog(page);
		await fill(page, { key: "STU" });
		await page.keyboard.press("Enter");
		await shows(page, `${fieldProblem("key")} === "A registered project already has the key STU."`);
		expect(snapshot(w)).toStrictEqual(before);

		await fill(page, { key: "TKN", folder: "taken" });
		await page.click("[data-new-project-submit]");
		await shows(page, `(${fieldProblem("folder")} ?? "").includes("already exists in the home")`);
		expect(path(page)).toBe("/projects");
		expect(snapshot(w)).toStrictEqual(before);
	});

	it("refuses a folder outside the home, in the form and at the service, writing nothing", async () => {
		const w = await workspace();
		const before = snapshot(w);
		const page = await w.openAt("/projects");
		await openDialog(page);
		for (const folder of ["../evil", "a/b", ".hidden"]) {
			await fill(page, { key: "EVL", folder });
			await page.click("[data-new-project-submit]");
			await shows(
				page,
				`(${fieldProblem("folder")} ?? "").startsWith("One folder name inside the home")`,
			);
		}
		// The same values sent straight to the service, as a page could, are refused there too.
		for (const folder of ["../evil", "a/b", ".hidden", "..", "/tmp/evil"]) {
			const answer = await js<{ status: number; code: string }>(
				page,
				`fetch("/v1/createProject", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "EVL", folder: ${JSON.stringify(folder)} }) }).then(async (r) => ({ status: r.status, code: (await r.json()).error?.code }))`,
			);
			expect(answer, folder).toStrictEqual({ status: 400, code: "invalid_input" });
		}
		expect(snapshot(w)).toStrictEqual(before);
		expect(readdirSync(w.m.home)).not.toContain("evil");
	});

	it("refuses a create from another origin or another site, or without an Origin, writing nothing", async () => {
		const w = await workspace();
		const page = await w.openAt("/projects");
		const before = snapshot(w);
		const origin = new URL(page.url()).origin;
		const body = JSON.stringify({ key: "EVL", folder: "evil" });
		const send = (headers: Record<string, string>) =>
			fetch(`${origin}/v1/createProject`, {
				method: "POST",
				headers: { "content-type": "application/json", ...headers },
				body,
			}).then((r) => r.status);
		expect(await send({ origin: "http://127.0.0.1:1" })).toBe(403);
		expect(await send({ origin, "sec-fetch-site": "cross-site" })).toBe(403);
		expect(await send({})).toBe(403);
		expect(await send({ origin, authorization: "Bearer nope" })).toBe(401);
		expect(snapshot(w)).toStrictEqual(before);
	});

	it("offers the same registration on the first-run screen", async () => {
		const w = await workspace({ empty: true });
		const page = await w.openAt("/");
		await page.waitForSelector("[data-first-run] input[name=key]");
		await page.fill("[data-first-run] input[name=key]", "ATL");
		await page.fill("[data-first-run] input[name=name]", "Atlas");
		await page.click("[data-first-run] [data-new-project-submit]");
		await page.waitForURL(/\/projects\/ATL$/);
		const listed = JSON.parse(
			w.run(w.m.home, "project", "list", "--json"),
		) as Envelope<ProjectList>;
		if (!listed.ok) throw new Error("no list");
		expect(listed.data.projects.map((p) => p.key)).toStrictEqual(["ATL"]);
	});
});
