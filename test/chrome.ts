import { type Browser, chromium } from "playwright-core";

// The browser tests' Chrome (apps/shipfr/test/web-harness.ts, apps/site/test/harness.ts): the installed Google Chrome,
// or the one SHIPFR_TEST_CHROME names, with its requests held from a page's start.
//
// A page's first `page.route` turns interception on in Chrome (`Fetch.enable`), and Chrome answers as soon as it has
// sent the page its new loader, not when the page has taken it. A key pressed right after could still send its request
// past the route: a "lost" answer arrived and a "slow" read was quick, on a busy runner only (SHIP-740). So interception
// is on before a context's first page, and a later `page.route` only adds a rule to it.
// While it is on, Playwright keeps Chrome's HTTP cache off, and every request passes through the test's own process, so a
// command the test waits for (`spawnSync`) holds the page's requests too. A test that can't have that and routes nothing
// calls `context.unrouteAll()` before its first page.

/** Matches no address a page asks for. */
const NO_ADDRESS = "http://no-address.invalid/";

/** Chrome, each of its contexts with interception on from the start; or, outside CI, why it could not start. */
export async function launchChrome(args: string[] = []): Promise<Browser | string> {
	const path = process.env.SHIPFR_TEST_CHROME;
	let chrome: Browser;
	try {
		chrome = await chromium.launch({
			...(path === undefined ? { channel: "chrome" } : { executablePath: path }),
			headless: true,
			args,
		});
	} catch (error) {
		const reason = `Chrome could not start: ${(error as Error).message.split("\n")[0]}`;
		if (process.env.CI !== undefined) throw new Error(`${reason} (CI needs the browser tests)`);
		return reason;
	}
	const newContext = chrome.newContext.bind(chrome);
	chrome.newContext = async (options) => {
		const context = await newContext(options);
		await context.route(NO_ADDRESS, (route) => route.abort());
		return context;
	};
	return chrome;
}
