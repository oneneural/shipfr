import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { spawns } from "../../../test/timeouts.ts";
import { machine, NO_GIT_MAINTENANCE } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, PANE_COOKIE, shows } from "./web-harness.ts";

// SHIP-418: an issue's Open in menu in a real browser (web-harness.ts), over real repositories and work trees. The
// folder it names is where the issue's code is on this machine, every tool's link holds that folder and the prompt, and
// a page on another machine gets no path. The tools themselves are tried by hand on a Mac (docs/open-in.md).

/** This machine's network address, for a page that isn't on loopback; none on a machine with loopback only. */
const here = Object.values(networkInterfaces())
	.flat()
	.find((address) => address?.family === "IPv4" && !address.internal)?.address;

type M = ReturnType<typeof machine>;

function run(m: M, cwd: string, ...args: string[]): string {
	const out = shipfr(args, cwd, m, { SHIPFR_ACTOR: "agent-1" });
	expect(out.code, `${args.join(" ")}: ${out.stdout}${out.stderr}`).toBe(0);
	return out.stdout;
}

function git(m: M, cwd: string, ...args: string[]): void {
	const config = ["-c", "user.name=t", "-c", "user.email=t@example.com", ...NO_GIT_MAINTENANCE];
	execFileSync("git", [...config, ...args], {
		cwd,
		env: { ...process.env, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
		stdio: "ignore",
	});
}

/** A repository with one commit and an `origin` on GitHub, which nothing ever asks. */
function repository(m: M, name: string, remote: string): string {
	const root = join(m.home, "dev", name);
	mkdirSync(root, { recursive: true });
	git(m, root, "init", "-q", "-b", "main");
	writeFileSync(join(root, "readme.md"), `# ${name}\n`);
	git(m, root, "add", "-A");
	git(m, root, "commit", "-qm", "start");
	git(m, root, "remote", "add", "origin", `https://github.com/${remote}.git`);
	return realpathSync(root);
}

const TITLE = `Fix "sign in" & #1 @docs`;

/** A project whose records are in the ShipFR home, with one issue. */
function inHome(m: M): string {
	run(m, m.home, "project", "create", "NAV", "--name", "Navigator");
	const records = join(m.home, "ShipFR", "navigator");
	run(m, records, "issue", "create", "--title", TITLE);
	return realpathSync(records);
}

interface Opened {
	readonly page: Page;
	readonly context: BrowserContext;
	readonly errors: string[];
}

async function open(
	path: string,
	{
		origin,
		scheme = "light",
		width = 1280,
		pane = false,
	}: { origin: string; scheme?: "light" | "dark"; width?: number; pane?: boolean },
): Promise<Opened> {
	const context = await (browser as Browser).newContext({
		viewport: { width, height: 900 },
		colorScheme: scheme,
	});
	onTestFinished(() => context.close());
	if (pane) await context.addCookies([PANE_COOKIE]);
	if (origin.startsWith("http://127.")) {
		await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
	}
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("console", (line) => {
		if (line.type() === "error") errors.push(line.text());
	});
	// What a click on a tool's link asks of the browser, kept instead of asked: no tool is here to open.
	await page.addInitScript(
		`globalThis.asked = []; document.addEventListener("click", (event) => {
			const link = event.target.closest?.("a[href]");
			if (link === null || link === undefined || /^https?:/.test(link.href)) return;
			event.preventDefault();
			globalThis.asked.push(link.getAttribute("href"));
		});`,
	);
	await page.goto(`${origin}${path}`);
	return { page, context, errors };
}

const MENU = "[data-open-in-menu]";
const text = (page: Page, selector: string): Promise<string | null> =>
	js(page, `document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
const tool = (name: string): string => `${MENU} [data-open-in-tool="${name}"]`;
const link = (page: Page, name: string): Promise<string | null> =>
	js(page, `document.querySelector(${JSON.stringify(tool(name))})?.getAttribute("href") ?? null`);

/** Opens the issue's menu from its own bar and waits until its folder is read. */
async function openMenu(page: Page): Promise<void> {
	await page.click("[data-open-issue] [data-open-in]");
	await page.waitForSelector(tool("copy"));
}

async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	expect(
		found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`),
		where,
	).toStrictEqual([]);
}

/** A link's parameters, decoded. */
function parameters(href: string | null): Record<string, string> {
	return Object.fromEntries(
		(href ?? "")
			.slice((href ?? "").indexOf("?") + 1)
			.split("&")
			.map((pair) => pair.split("=").map(decodeURIComponent) as [string, string]),
	);
}

describe.skipIf(browser === null)("Open in, on this machine (SHIP-418)", () => {
	it(
		"opens each tool in the bound checkout, from the issue page and the palette, by keyboard",
		spawns,
		async () => {
			const m = machine();
			const records = inHome(m);
			const web = repository(m, "my web", "acme/web");
			run(m, web, "project", "bind", "--project", "NAV", "--key", "web");
			const { address } = await startService(m);
			const { page, errors } = await open("/projects/NAV/issues/NAV-1", { origin: address });

			await openMenu(page);
			expect(await text(page, `${MENU} [data-open-in-where]`)).toBe(`Opens in${web}`);
			const prompt = parameters(await link(page, "vscode")).prompt ?? "";
			expect(prompt).toContain(
				`Work on the ShipFR issue NAV-1: ${address}/projects/NAV/issues/NAV-1`,
			);
			expect(prompt.endsWith(JSON.stringify(TITLE).replace("@", "\\u0040"))).toBe(true);
			expect(parameters(await link(page, "claude-code"))).toStrictEqual({ cwd: web, q: prompt });
			expect(parameters(await link(page, "claude-desktop"))).toStrictEqual({
				folder: web,
				q: prompt,
			});
			expect(parameters(await link(page, "vscode"))).toStrictEqual({
				workspace: `file://${web.replaceAll(" ", "%20")}`,
				prompt,
			});
			// A cloud tool and one whose link takes no folder have a step of their own first.
			expect(await link(page, "claude-cowork")).toBeNull();
			expect(await link(page, "cursor")).toBeNull();
			// Codex isn't documented as waiting, so it has no link until someone has seen it send nothing.
			expect(await link(page, "codex")).toBeNull();
			expect(await js<string>(page, `document.querySelector("${MENU}").outerHTML`)).not.toContain(
				"codex://",
			);
			// The records' folder is nowhere in it.
			expect(await js<string>(page, `document.querySelector("${MENU}").outerHTML`)).not.toContain(
				records,
			);

			// By keyboard: each tool is read with its folder, and focus comes back to the button.
			await page.keyboard.press("ArrowDown");
			expect(
				await js(
					page,
					`(() => { const at = document.activeElement; return [at.dataset.openInTool, document.getElementById(at.getAttribute("aria-describedby")).textContent]; })()`,
				),
			).toStrictEqual(["claude-code", `Opens in${web}`]);
			const href = await link(page, "claude-code");
			await page.keyboard.press("Enter");
			await page.waitForSelector('[data-open-in-said="opened"]');
			expect(await js(page, "globalThis.asked")).toStrictEqual([href]);
			const said = await text(page, "[data-open-in-said]");
			expect(said).toContain(`Asked your browser to open Claude Code in ${web}.`);
			expect(said).toContain("Nothing opened?");
			await shows(page, `document.querySelector("${MENU}") === null`);
			await shows(page, `document.activeElement?.matches("[data-open-issue] [data-open-in]")`);

			// The palette, on the open issue.
			await page.keyboard.press("Control+k");
			await page.keyboard.type("open in codex");
			await page.keyboard.press("Enter");
			await page.waitForSelector(tool("codex"));
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector("${MENU}") === null`);
			expect(errors).toStrictEqual([]);
		},
	);

	it("opens from a row, a card and the pane, and leaves the page where it is", spawns, async () => {
		const m = machine();
		inHome(m);
		const web = repository(m, "web", "acme/web");
		run(m, web, "project", "bind", "--project", "NAV", "--key", "web");
		const { address } = await startService(m);
		const { page, errors } = await open("/projects/NAV", { origin: address });
		await page.waitForSelector('[data-row="NAV-1"]', { state: "attached" });
		await page.hover('[data-row="NAV-1"]');
		await page.click('[data-row="NAV-1"] [data-open-in]');
		await page.waitForSelector(tool("codex"));
		expect(await text(page, `${MENU} [data-open-in-where]`)).toBe(`Opens in${web}`);
		expect(await js(page, "location.pathname")).toBe("/projects/NAV");
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector("${MENU}") === null`);
		const pane = await open("/projects/NAV/issues/NAV-1", { origin: address, pane: true });
		await openMenu(pane.page);
		expect(await text(pane.page, `${MENU} [data-open-in-where]`)).toBe(`Opens in${web}`);
		await pane.context.addCookies([
			{ name: "shipfr_issues_layout", value: "board", domain: "127.0.0.1", path: "/" },
		]);
		await pane.page.goto(`${address}/projects/NAV`);
		await pane.page.hover('[data-card="NAV-1"]');
		await pane.page.click('[data-card="NAV-1"] [data-open-in]');
		await pane.page.waitForSelector(tool("codex"));
		expect([...errors, ...pane.errors]).toStrictEqual([]);
	});

	it(
		"asks which of several repositories, and keeps the answer for the project",
		spawns,
		async () => {
			const m = machine();
			inHome(m);
			const web = repository(m, "web", "acme/web");
			const api = repository(m, "api", "acme/api");
			mkdirSync(join(api, "server"));
			run(m, web, "project", "bind", "--project", "NAV", "--key", "web");
			run(m, api, "project", "bind", "--project", "NAV", "--key", "api", "--path-base", "server");
			const { address } = await startService(m);
			const { page, context, errors } = await open("/projects/NAV/issues/NAV-1", {
				origin: address,
			});
			await openMenu(page);
			expect(
				await js(
					page,
					`[...document.querySelectorAll("${MENU} [data-open-in-folder]")].map((item) => [item.textContent, item.getAttribute("aria-checked")])`,
				),
			).toStrictEqual([
				[`web${web}`, "false"],
				[`api${join(api, "server")}`, "false"],
			]);
			expect(await link(page, "claude-code")).toBeNull();
			expect(
				await js(
					page,
					`document.querySelector('${tool("claude-code")}').getAttribute("aria-disabled")`,
				),
			).toBe("true");

			// Picking one leaves the menu open, with the tools ready in it.
			await page.click('[data-open-in-folder="repository:api"]');
			await page.waitForSelector(`${tool("claude-code")}[href]`);
			expect(parameters(await link(page, "claude-code")).cwd).toBe(join(api, "server"));
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector("${MENU}") === null`);

			await page.reload();
			await openMenu(page);
			await page.waitForSelector(`${tool("claude-code")}[href]`);
			expect(parameters(await link(page, "claude-code")).cwd).toBe(join(api, "server"));
			// The kept one gone: the one left is a choice to make, never taken for the person.
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector("${MENU}") === null`);
			rmSync(api, { recursive: true });
			await openMenu(page);
			expect(
				await js(
					page,
					`[...document.querySelectorAll("${MENU} [data-open-in-folder]")].map((item) => [item.dataset.openInFolder, item.getAttribute("aria-checked")])`,
				),
			).toStrictEqual([["repository:web", "false"]]);
			expect(await link(page, "claude-code")).toBeNull();
			expect(await text(page, `${MENU} [data-open-in-gone]`)).toBe(
				`Not found on this machine now:${api}`,
			);
			await page.click('[data-open-in-folder="repository:web"]');
			await page.waitForSelector(`${tool("claude-code")}[href]`);
			expect(parameters(await link(page, "claude-code")).cwd).toBe(web);
			// Kept sealed (ADR 0033), as the names and places are.
			const kept = (await context.cookies()).filter(({ name }) => name.includes("open_in"));
			expect(kept.map(({ name }) => name)).toStrictEqual(["shipfr_open_in_sealed"]);
			expect(errors).toStrictEqual([]);
		},
	);

	it("keeps its items, focus and folder while the project changes", spawns, async () => {
		const m = machine();
		const records = inHome(m);
		run(m, records, "issue", "create", "--title", "Another");
		const web = repository(m, "web", "acme/web");
		run(m, web, "project", "bind", "--project", "NAV", "--key", "web");
		const tree = join(m.home, "dev", "wt-1");
		git(m, web, "worktree", "add", "-q", tree, "-b", "nav-1");
		const { address } = await startService(m);
		const { page, errors } = await open("/projects/NAV/issues/NAV-1", { origin: address });
		await openMenu(page);
		await page.focus(tool("vscode"));
		await js(page, "void (globalThis.held = document.activeElement)");
		const held = `globalThis.held.isConnected && document.activeElement === globalThis.held`;
		expect(await js(page, held)).toBe(true);
		// Whether the item ever left the page, however briefly.
		await js(
			page,
			`void new MutationObserver(() => { if (!globalThis.held.isConnected) globalThis.left = true; }).observe(document.body, { childList: true, subtree: true })`,
		);

		// Another issue changes: the menu reads again.
		const again = page.waitForResponse((answer) => answer.url().endsWith("/listExecutions"));
		run(m, records, "issue", "edit", "NAV-2", "--priority", "high");
		await (await again).finished();
		// An agent starts on this one, in a worktree: the menu says so, and what the person had read stays chosen.
		run(m, realpathSync(tree), "issue", "claim", "NAV-1", "--start");
		await page.waitForSelector(`${MENU} [data-open-in-folder="attempt:NAV-1-e1"]`);
		expect(await js(page, held)).toBe(true);
		expect(await js(page, "globalThis.left === undefined")).toBe(true);
		expect(
			await js(
				page,
				`document.querySelector('[data-open-in-folder="repository:web"]').getAttribute("aria-checked")`,
			),
		).toBe("true");
		expect(parameters(await link(page, "claude-code")).cwd).toBe(web);
		expect(errors).toStrictEqual([]);
	});

	it("offers a live attempt's worktree first, and never one that is gone", spawns, async () => {
		const m = machine();
		inHome(m);
		const web = repository(m, "web", "acme/web");
		run(m, web, "project", "bind", "--project", "NAV", "--key", "web");
		const tree = join(m.home, "dev", "wt-1");
		git(m, web, "worktree", "add", "-q", tree, "-b", "nav-1");
		const worktree = realpathSync(tree);
		run(m, worktree, "issue", "claim", "NAV-1", "--start");
		const { address } = await startService(m);
		const { page, errors } = await open("/projects/NAV/issues/NAV-1", { origin: address });
		const folders = `[...document.querySelectorAll("${MENU} [data-open-in-folder]")].map((item) => [item.dataset.openInFolder, item.getAttribute("aria-checked")])`;
		await openMenu(page);
		expect(await js(page, folders)).toStrictEqual([
			["attempt:NAV-1-e1", "true"],
			["repository:web", "false"],
		]);
		expect(parameters(await link(page, "claude-code")).cwd).toBe(worktree);
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector("${MENU}") === null`);

		rmSync(worktree, { recursive: true });
		await openMenu(page);
		expect(await text(page, `${MENU} [data-open-in-where]`)).toBe(`Opens in${web}`);
		expect(await text(page, `${MENU} [data-open-in-gone]`)).toBe(
			`Not found on this machine now:${worktree}`,
		);
		expect(parameters(await link(page, "claude-code")).cwd).toBe(web);
		expect(errors).toStrictEqual([]);
	});

	it("names no folder when none is known, and its command makes one known", spawns, async () => {
		const m = machine();
		const records = inHome(m);
		const { address } = await startService(m);
		const { page, errors } = await open("/projects/NAV/issues/NAV-1", { origin: address });
		await openMenu(page);
		expect(await text(page, `${MENU} [data-open-in-where]`)).toContain(
			"ShipFR doesn't know where this project's code is on this machine.",
		);
		expect(
			await js(
				page,
				`[...document.querySelectorAll("${MENU} [data-open-in-tool]")].map((item) => item.dataset.openInTool)`,
			),
		).toStrictEqual(["bind", "copy", "copy-text"]);
		expect(await js<string>(page, `document.querySelector("${MENU}").outerHTML`)).not.toContain(
			records,
		);
		const command = await js<string>(
			page,
			`document.querySelector('${tool("bind")}').dataset.command`,
		);
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector("${MENU}") === null`);

		// The command as shown, in the code's folder.
		const web = repository(m, "web", "acme/web");
		run(m, web, ...command.split(" ").slice(1));
		await openMenu(page);
		expect(await text(page, `${MENU} [data-open-in-where]`)).toBe(`Opens in${web}`);
		expect(errors).toStrictEqual([]);
	});

	it(
		"opens a project with its records in its code repository at that repository",
		spawns,
		async () => {
			const m = machine();
			const atlas = realpathSync(m.project("atlas"));
			git(m, atlas, "init", "-q", "-b", "main");
			git(m, atlas, "add", "-A");
			git(m, atlas, "commit", "-qm", "start");
			run(m, atlas, "project", "add");
			const { address } = await startService(m);
			const { page } = await open("/projects/ATL/issues/ATL-42", { origin: address });
			await openMenu(page);
			expect(await text(page, `${MENU} [data-open-in-where]`)).toBe(`Opens in${atlas}`);
			expect(parameters(await link(page, "claude-code")).cwd).toBe(atlas);
		},
	);

	it.each(["light", "dark"] as const)(
		"says what leaves the machine before Cowork, gives Codex and Cursor their two steps, and reads well at 390 px, in %s",
		spawns,
		async (scheme) => {
			const m = machine();
			inHome(m);
			const web = repository(m, "web", "acme/web");
			const api = repository(
				m,
				"a-long-folder-name-that-has-to-wrap-in-a-narrow-window",
				"acme/api",
			);
			run(m, web, "project", "bind", "--project", "NAV", "--key", "web");
			run(m, api, "project", "bind", "--project", "NAV", "--key", "api");
			const { address } = await startService(m);
			const { page, errors } = await open("/projects/NAV/issues/NAV-1", {
				origin: address,
				scheme,
				width: 390,
			});
			const fits = async (selector: string): Promise<void> => {
				const [left, right, inner, outer] = await js<number[]>(
					page,
					`(() => { const at = document.querySelector(${JSON.stringify(selector)}); const box = at.getBoundingClientRect(); return [box.left, box.right, at.scrollWidth, at.clientWidth]; })()`,
				);
				expect([selector, (left ?? -1) >= 0, (right ?? 999) <= 390]).toStrictEqual([
					selector,
					true,
					true,
				]);
				expect(inner).toBeLessThanOrEqual(outer ?? 0);
			};
			// The bar names the whole issue beside its two buttons.
			await page.waitForSelector("[data-open-issue] [data-open-in]");
			expect(
				await js(
					page,
					`(() => { const at = document.querySelector('[data-issue-page] [aria-current="page"]'); const nav = at.closest("nav"); return [at.scrollWidth <= at.clientWidth, nav.getBoundingClientRect().right <= document.querySelector("[data-open-issue] [data-open-in]").getBoundingClientRect().left]; })()`,
				),
			).toStrictEqual([true, true]);
			await openMenu(page);
			await fits(MENU);
			await accessible(page, `the menu, before a folder is picked, ${scheme}`);
			await page.click('[data-open-in-folder="repository:web"]');
			await page.waitForSelector(`${tool("claude-code")}[href]`);
			await accessible(page, `the menu, ${scheme}`);

			await page.click(tool("claude-cowork"));
			await page.waitForSelector("[data-open-in-dialog] [data-open-in-link]");
			expect(await js(page, "globalThis.asked")).toStrictEqual([]);
			expect(await text(page, "[data-open-in-notice]")).toContain(
				"When you send it, the text leaves this machine for Claude Cowork.",
			);
			await fits("[data-open-in-dialog]");
			await accessible(page, `the Cowork dialog, ${scheme}`);
			await page.click("[data-open-in-link]");
			await page.waitForSelector('[data-open-in-said="opened"]');
			const [asked = ""] = await js<string[]>(page, "globalThis.asked");
			expect(asked.startsWith("claude://cowork/new?folder=")).toBe(true);
			expect(parameters(asked).folder).toBe(web);
			expect(parameters(asked).q).toContain("Help me with the ShipFR issue NAV-1.");
			await fits("[data-open-in-said]");
			await accessible(page, `what was asked, ${scheme}`);
			await page.click('[data-open-in-said] [aria-label="Dismiss"]');

			await openMenu(page);
			await page.click(tool("codex"));
			await page.waitForSelector("[data-open-in-dialog] [data-command]");
			expect(
				await js(
					page,
					`document.querySelector("[data-open-in-dialog] [data-command]").dataset.command`,
				),
			).toBe(`codex --cd ${web}`);
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector("[data-open-in-dialog]") === null`);
			await openMenu(page);
			await page.click(tool("cursor"));
			await page.waitForSelector("[data-open-in-dialog] [data-command]");
			expect(
				await js(
					page,
					`document.querySelector("[data-open-in-dialog] [data-command]").dataset.command`,
				),
			).toBe(`cursor ${web}`);
			await fits("[data-open-in-dialog]");
			await accessible(page, `Cursor's steps, ${scheme}`);
			await page.click("[data-open-in-dialog] [data-open-in-copy]");
			await shows(
				page,
				`document.querySelector("[data-open-in-dialog] [data-open-in-copy]").textContent === "Copied"`,
			);
			expect(await js(page, "navigator.clipboard.readText()")).toContain(
				"Work on the ShipFR issue NAV-1",
			);
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector("[data-open-in-dialog]") === null`);
			await shows(page, `document.activeElement?.matches("[data-open-issue] [data-open-in]")`);
			expect(errors).toStrictEqual([]);
		},
	);
});

describe.skipIf(browser === null || here === undefined)(
	"Open in, from another machine (SHIP-418)",
	() => {
		it("shows no path: Claude Code by repository, and the prompt to copy", spawns, async () => {
			const m = machine();
			inHome(m);
			const web = repository(m, "web", "acme/web");
			run(m, web, "project", "bind", "--project", "NAV", "--key", "web");
			const tree = join(m.home, "dev", "wt-1");
			git(m, web, "worktree", "add", "-q", tree, "-b", "nav-1");
			run(m, tree, "issue", "claim", "NAV-1", "--start");
			run(m, m.home, "service", "set", "--network");
			const { port } = await startService(m);
			const origin = `http://${here}:${port}`;
			const { page, errors } = await open("/projects/NAV/issues/NAV-1", { origin });
			await openMenu(page);
			expect(
				await js(
					page,
					`[...document.querySelectorAll("${MENU} [data-open-in-tool]")].map((item) => item.dataset.openInTool)`,
				),
			).toStrictEqual(["claude-code", "copy", "copy-text"]);
			const asked = parameters(await link(page, "claude-code"));
			expect(Object.keys(asked)).toStrictEqual(["repo", "q"]);
			expect(asked.repo).toBe("acme/web");
			const html = await js<string>(page, "document.documentElement.outerHTML");
			expect(html).not.toContain(m.root);
			expect(html).not.toContain(encodeURIComponent(m.root));
			await accessible(page, "the menu on another machine");

			// No clipboard API on a plain network address: the older way copies it.
			expect(await js(page, "navigator.clipboard === undefined")).toBe(true);
			await page.click(tool("copy"));
			await page.waitForSelector('[data-open-in-said="copied"]');
			expect(errors).toStrictEqual([]);
			expect(existsSync(tree)).toBe(true);
		});
	},
);
