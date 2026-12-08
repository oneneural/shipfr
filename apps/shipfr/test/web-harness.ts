import { spawn } from "node:child_process";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll } from "vitest";
import { ARRIVAL_MS, diagnosed, type Witness } from "../../../test/file-events.ts";
import { bin, droppedMs, liveChange, liveMs, type Machine } from "./service-harness.ts";

// The browser tests (`*web*.test.ts`) drive the installed Google Chrome with playwright-core (no browser download)
// against the built binary and web build; a Chrome elsewhere can be named with SHIPFR_TEST_CHROME. In CI (`CI` set)
// a missing Chrome fails the run; on a machine without Chrome the suites are skipped with the reason.

async function launch(): Promise<Browser | string> {
	const path = process.env.SHIPFR_TEST_CHROME;
	try {
		return await chromium.launch(
			path === undefined
				? { channel: "chrome", headless: true }
				: { executablePath: path, headless: true },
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
 * Forgets where this browser was in each project (the `shipfr_recent_views` cookie, SHIP-337.12), so a project's plain
 * address loaded next shows its issues afresh rather than going back to where the test left it. A scroll the page
 * still holds back (300 ms) is kept first, as leaving the page would keep it, so it can't come back after the clear.
 */
export async function forgetPlaces(page: Page): Promise<void> {
	await js(page, `window.dispatchEvent(new Event("pagehide"))`);
	await page.context().clearCookies({ name: "shipfr_recent_views" });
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
		env: { PATH: process.env.PATH, HOME: m.home, SHIPFR_HOME: m.data },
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
