import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll } from "vitest";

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

/** Each live change must show within this, without a reload. */
const LIVE_MS = 2_000;

/** Runs a script in the page and returns its value (the tests compile without the DOM's types). */
export async function js<T>(page: Page, expression: string): Promise<T> {
	return (await page.evaluate(expression)) as T;
}

/**
 * Waits until `expression` is true in the page, within the live budget. It polls from here: the page's CSP refuses
 * `eval`, which `waitForFunction` with a string would need.
 */
export async function shows(page: Page, expression: string, ms = LIVE_MS): Promise<void> {
	const deadline = Date.now() + ms;
	while ((await js(page, `Boolean(${expression})`)) !== true) {
		if (Date.now() > deadline) throw new Error(`not shown within ${ms} ms: ${expression}`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}
