import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { afterAll, expect } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { ARRIVAL_MS, diagnosed, type Witness } from "../../../test/file-events.ts";
import { bin, droppedMs, liveChange, liveMs, type Machine } from "./service-harness.ts";

// The browser tests (`*web*.test.ts`) drive the installed Google Chrome with playwright-core (no browser download)
// against the built binary and web build; a Chrome elsewhere can be named with SHIPFR_TEST_CHROME. In CI (`CI` set)
// a missing Chrome fails the run; on a machine without Chrome the suites are skipped with the reason.

async function launch(args: string[] = []): Promise<Browser | string> {
	const path = process.env.SHIPFR_TEST_CHROME;
	try {
		return await chromium.launch(
			path === undefined
				? { channel: "chrome", headless: true, args }
				: { executablePath: path, headless: true, args },
		);
	} catch (error) {
		const reason = `Chrome could not start: ${(error as Error).message.split("\n")[0]}`;
		if (process.env.CI !== undefined) throw new Error(`${reason} (CI needs the browser tests)`);
		return reason;
	}
}

const chrome = await launch();
if (typeof chrome === "string") process.stderr.write(`Skipping the browser tests. ${chrome}\n`);

/** The test file's Chrome, or null when there is none here (the suite is then skipped). */
export const browser: Browser | null = typeof chrome === "string" ? null : chrome;

afterAll(async () => {
	await browser?.close();
});

/**
 * A Chrome of its own with its accessibility on in full, as it is while a screen reader runs; the caller closes it. The
 * lighter tree the DevTools protocol turns on leaves out what `content-visibility` skips, which a screen reader gets.
 */
export async function screenReaderBrowser(): Promise<Browser> {
	const started = await launch(["--force-renderer-accessibility"]);
	if (typeof started === "string") throw new Error(started);
	return started;
}

/**
 * Opens issues in the pane beside the list rather than as a full page (the `shipfr_issue_view` switch, SHIP-11.8),
 * for the suites that cover the pane. Cookies belong to the host, so this holds for every service port.
 */
export const PANE_COOKIE = {
	name: "shipfr_issue_view",
	value: "pane",
	domain: "127.0.0.1",
	path: "/",
} as const;

/**
 * Forgets where this browser was in each project (the sealed `shipfr_recent_views_sealed` cookie, SHIP-337.12, ADR
 * 0033), so a project's plain address loaded next shows its issues afresh rather than going back to where the test
 * left it. The page is left first (as a person leaving it would keep a scroll it still holds back), so no write it was
 * sealing can land after the clear; the caller loads the next address.
 */
export async function forgetPlaces(page: Page): Promise<void> {
	await page.goto("about:blank");
	await page.context().clearCookies({ name: "shipfr_recent_views_sealed" });
}

/** The web app's private cookies, by their plain names (ADR 0033): each is kept sealed under `<name>_sealed`. */
export type PrivateCookie = "shipfr_me" | "shipfr_recent_views";

/** The browser key in a data folder, as `GET /v1/web/key` gives it to the page. */
function browserKey(data: string): Buffer {
	return readFileSync(join(data, "browser.key"));
}

/** A private cookie's value sealed as the page seals it: `v1.<iv>.<ciphertext and tag>`, AES-256-GCM, the name as AAD. */
export function sealCookie(
	data: string,
	name: PrivateCookie,
	text: string,
	key = browserKey(data),
): string {
	const iv = randomBytes(12);
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	cipher.setAAD(Buffer.from(`${name}_sealed`));
	const sealed = Buffer.concat([cipher.update(text, "utf8"), cipher.final(), cipher.getAuthTag()]);
	return `v1.${iv.toString("base64url")}.${sealed.toString("base64url")}`;
}

/** The text a private cookie holds, opened with the data folder's key; undefined when there is none. */
export async function privateCookie(
	context: BrowserContext,
	data: string,
	name: PrivateCookie,
): Promise<string | undefined> {
	const value = (await context.cookies()).find((cookie) => cookie.name === `${name}_sealed`)?.value;
	if (value === undefined) return undefined;
	const [version, iv = "", sealed = ""] = value.split(".");
	if (version !== "v1") throw new Error(`${name}_sealed isn't sealed: ${value}`);
	const bytes = Buffer.from(sealed, "base64url");
	const decipher = createDecipheriv("aes-256-gcm", browserKey(data), Buffer.from(iv, "base64url"));
	decipher.setAAD(Buffer.from(`${name}_sealed`));
	decipher.setAuthTag(bytes.subarray(bytes.length - 16));
	return Buffer.concat([
		decipher.update(bytes.subarray(0, bytes.length - 16)),
		decipher.final(),
	]).toString("utf8");
}

/** Runs a script in the page and returns its value (the tests compile without the DOM's types). */
export async function js<T>(page: Page, expression: string): Promise<T> {
	return (await page.evaluate(expression)) as T;
}

/**
 * Waits until `expression` is true in the page: an arrival check, within ARRIVAL_MS (10 s), or `ms`. It polls from
 * here: the page's CSP refuses `eval`, which `waitForFunction` with a string would need. A wait that is a speed
 * budget is `showsLive`; until SHIP-325 every wait here was one, and failed on a busy machine.
 */
export async function shows(page: Page, expression: string, ms = ARRIVAL_MS): Promise<void> {
	const deadline = Date.now() + ms;
	while ((await js(page, `Boolean(${expression})`)) !== true) {
		if (Date.now() > deadline) throw new Error(`not shown within ${ms} ms: ${expression}`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

/**
 * Lets a test hold back the page's animation frames, as a busy page does: `holdFrames()` in the page keeps each one asked
 * for from then on, and `letFramesGo()` runs them.
 */
export async function holdableFrames(page: Page): Promise<void> {
	await js(
		page,
		`(() => {
			const real = window.requestAnimationFrame.bind(window), cancel = window.cancelAnimationFrame.bind(window);
			let held = null, last = 1e6;
			window.requestAnimationFrame = (frame) => held === null ? real(frame) : (held.set(++last, frame), last);
			window.cancelAnimationFrame = (id) => { if (held?.delete(id) !== true) cancel(id); };
			window.holdFrames = () => { held = new Map(); };
			window.letFramesGo = () => { const frames = [...held.values()]; held = null; frames.forEach(real); };
		})()`,
	);
}

/**
 * What the page copied: does `copy` (a press, and a wait until the page says "Copied"), checks that the clipboard holds
 * the text the page gave it, and answers that text. On Windows, Chrome writes the clipboard's lines with CRLF,
 * whatever the page gave, so the text read back there can't tell which line ends the page copied (SHIP-364.25).
 */
export async function copiedBy(page: Page, copy: () => Promise<void>): Promise<string> {
	await js(
		page,
		`(() => {
			const { clipboard } = navigator;
			clipboard.writeText = (text) => {
				globalThis.givenToClipboard = text;
				delete clipboard.writeText;
				return clipboard.writeText(text);
			};
		})()`,
	);
	await copy();
	const given = await js<string>(page, "globalThis.givenToClipboard");
	const held = await js<string>(page, "navigator.clipboard.readText()");
	expect(held).toBe(process.platform === "win32" ? given.replaceAll(/\r?\n/g, "\r\n") : given);
	return given;
}

/**
 * `shows` within the live budget: a ShipFR write reaches the page within 2 s (SHIP-11), stretched on a busy machine
 * (service-harness `liveMs`, test/budgets.ts).
 */
export function showsLive(page: Page, expression: string): Promise<void> {
	return shows(page, expression, liveMs());
}

/** A change made outside ShipFR: when it was written, the file's name, and the test's own witness of the system. */
export interface FileChange {
	readonly wroteAt: number;
	readonly name: string;
	readonly system: Witness;
}

/**
 * `shows` for a change made outside ShipFR, which reaches the page through a file event or the service's stat check:
 * a speed budget (test/file-events.ts), 2 s, or 5 s when the system was late with it, both stretched on a busy
 * machine (service-harness `liveChange`).
 * When it fails, the error also says what the file-event canary saw.
 */
export function showsFileChange(
	page: Page,
	m: Machine,
	change: FileChange,
	expression: string,
): Promise<void> {
	const { wroteAt, name, system } = change;
	return diagnosed(async () => {
		const deadline = wroteAt + droppedMs();
		while ((await js(page, `Boolean(${expression})`)) !== true) {
			if (Date.now() > deadline) {
				liveChange(m, wroteAt, Number.POSITIVE_INFINITY, system.announced(name, wroteAt));
			}
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		liveChange(m, wroteAt, Date.now(), system.announced(name, wroteAt));
	});
}

/** `shipfr mcp start` in `cwd`, one `tools/call`, then closed: as an agent's client would. */
export async function mcpCall(
	m: Machine,
	cwd: string,
	name: string,
	args: unknown,
): Promise<unknown> {
	const child = spawn(process.execPath, [bin, "mcp", "start"], {
		cwd,
		env: childEnv({ PATH: process.env.PATH, HOME: m.home, SHIPFR_HOME: m.data }),
		stdio: ["pipe", "pipe", "inherit"],
	});
	const lines: string[] = [];
	let buffer = "";
	const answer = new Promise<unknown>((resolve, reject) => {
		child.stdout.on("data", (chunk: Buffer) => {
			buffer += chunk.toString("utf8");
			for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
				lines.push(buffer.slice(0, at));
				buffer = buffer.slice(at + 1);
				const message = JSON.parse(lines.at(-1) as string) as { id?: number; result?: unknown };
				if (message.id === 2) resolve(message.result);
			}
		});
		child.on("exit", () => reject(new Error(`mcp start exited: ${lines.join("\n")}`)));
	});
	const send = (message: unknown): void => {
		child.stdin.write(`${JSON.stringify(message)}\n`);
	};
	send({
		jsonrpc: "2.0",
		id: 1,
		method: "initialize",
		params: {
			protocolVersion: "2025-11-25",
			capabilities: {},
			clientInfo: { name: "test", version: "0" },
		},
	});
	send({ jsonrpc: "2.0", method: "notifications/initialized" });
	send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } });
	try {
		return await answer;
	} finally {
		child.stdin.end();
		child.kill();
	}
}
