import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Browser } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { bindTestPort } from "../../../test/ports.ts";
import { browser, js } from "./web-harness.ts";

// SHIP-740: a page's requests are held from its start (test/chrome.ts), so the first `page.route` on a loaded page has
// nothing to turn on, and no key pressed right after it sends a request past it. That gap opens too rarely to test for;
// what shows here is that interception is on in a page with no route: Playwright keeps the HTTP cache off with it.

describe.skipIf(browser === null)("the browser tests' Chrome (SHIP-740)", () => {
	it("holds a page's requests before the test's first route", async () => {
		let sent = 0;
		const server = createServer((request, response) => {
			if (request.url === "/kept") {
				sent += 1;
				response.setHeader("cache-control", "max-age=3600");
			}
			response.setHeader("content-type", "text/html").end("<title>kept</title>");
		});
		onTestFinished(() => void server.close());
		await bindTestPort(
			(port) =>
				new Promise<number | undefined>((resolve, reject) => {
					server.once("error", (error: NodeJS.ErrnoException) =>
						error.code === "EADDRINUSE" ? resolve(undefined) : reject(error),
					);
					server.listen(port, "127.0.0.1", () => resolve(port));
				}),
		);
		const context = await (browser as Browser).newContext();
		onTestFinished(() => context.close());
		const page = await context.newPage();
		await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
		const read = `fetch("/kept").then((answer) => answer.text())`;
		await js(page, read);
		await js(page, read);
		expect(sent).toBe(2);
	});
});
