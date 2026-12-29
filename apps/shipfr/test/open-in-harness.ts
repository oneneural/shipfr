import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { expect, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { type machine, NO_GIT_MAINTENANCE } from "./harness.ts";
import { shipfr } from "./service-harness.ts";
import { browser, js, PANE_COOKIE } from "./web-harness.ts";

// The Open in menu's browser tests (web-open-in.test.ts, web-open-in-tools.test.ts): projects over real repositories, a
// page that keeps what a tool's link asks of the browser, and the menu's parts.

/** This machine's network address, for a page that isn't on loopback; none on a machine with loopback only. */
export const here = Object.values(networkInterfaces())
	.flat()
	.find((address) => address?.family === "IPv4" && !address.internal)?.address;

type M = ReturnType<typeof machine>;

export function run(m: M, cwd: string, ...args: string[]): string {
	const out = shipfr(args, cwd, m, { SHIPFR_ACTOR: "agent-1" });
	expect(out.code, `${args.join(" ")}: ${out.stdout}${out.stderr}`).toBe(0);
	return out.stdout;
}

export function git(m: M, cwd: string, ...args: string[]): void {
	const config = ["-c", "user.name=t", "-c", "user.email=t@example.com", ...NO_GIT_MAINTENANCE];
	execFileSync("git", [...config, ...args], {
		cwd,
		env: { ...process.env, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
		stdio: "ignore",
	});
}

/** A repository with one commit and an `origin` on GitHub, which nothing ever asks. */
export function repository(m: M, name: string, remote: string): string {
	const root = join(m.home, "dev", name);
	mkdirSync(root, { recursive: true });
	git(m, root, "init", "-q", "-b", "main");
	writeFileSync(join(root, "readme.md"), `# ${name}\n`);
	git(m, root, "add", "-A");
	git(m, root, "commit", "-qm", "start");
	git(m, root, "remote", "add", "origin", `https://github.com/${remote}.git`);
	return realpathSync(root);
}

export const TITLE = `Fix "sign in" & #1 @docs`;

/** A project whose records are in the ShipFR home, with one issue. */
export function inHome(m: M): string {
	run(m, m.home, "project", "create", "NAV", "--name", "Navigator");
	const records = join(m.home, "ShipFR", "navigator");
	run(m, records, "issue", "create", "--title", TITLE);
	return realpathSync(records);
}

export interface Opened {
	readonly page: Page;
	readonly context: BrowserContext;
	readonly errors: string[];
}

export async function open(
	path: string,
	{
		origin,
		scheme = "light",
		width = 1280,
		pane = false,
		real = false,
	}: {
		origin: string;
		scheme?: "light" | "dark";
		width?: number;
		pane?: boolean;
		/** Leaves a tool's link to the browser, which has no program for it here. */
		real?: boolean;
	},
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
	if (!real)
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

export const MENU = "[data-open-in-menu]";
export const text = (page: Page, selector: string): Promise<string | null> =>
	js(page, `document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
export const tool = (name: string): string => `${MENU} [data-open-in-tool="${name}"]`;
export const link = (page: Page, name: string): Promise<string | null> =>
	js(page, `document.querySelector(${JSON.stringify(tool(name))})?.getAttribute("href") ?? null`);

/** Opens the issue's menu from its own bar and waits until its folder is read. */
export async function openMenu(page: Page): Promise<void> {
	await page.click("[data-open-issue] [data-open-in]");
	await page.waitForSelector(tool("copy"));
}

/** Nothing serious on the page; with a `layer` that is open, such as MENU, the size of targets is that layer's. */
export async function accessible(page: Page, where: string, layer?: string): Promise<void> {
	const found = await axeViolations(page, undefined, layer);
	expect(
		found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`),
		where,
	).toStrictEqual([]);
}

/** A link's parameters, decoded. */
export function parameters(href: string | null): Record<string, string> {
	return Object.fromEntries(
		(href ?? "")
			.slice((href ?? "").indexOf("?") + 1)
			.split("&")
			.map((pair) => pair.split("=").map(decodeURIComponent) as [string, string]),
	);
}
