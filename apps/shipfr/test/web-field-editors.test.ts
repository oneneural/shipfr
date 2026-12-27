import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright-core";
import { rolldown } from "rolldown";
import { describe, expect, it, onTestFinished } from "vitest";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-430.1: the pickers and forms of an issue's fields know no issue, so a form that makes one can hold them. Each is
// mounted here alone (apps/web/test/field-editors.tsx), with no issue, no revision and no service.

const entry = fileURLToPath(new URL("../../web/test/field-editors.tsx", import.meta.url));

async function mounted(): Promise<Page> {
	const bundle = await rolldown({
		input: entry,
		platform: "browser",
		transform: { define: { "process.env.NODE_ENV": '"production"' } },
		onLog: () => undefined,
	});
	const { output } = await bundle.generate({ format: "iife", codeSplitting: false });
	await bundle.close();
	const context = await (browser as Browser).newContext();
	onTestFinished(() => context.close());
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	onTestFinished(() => expect(errors, "page errors").toStrictEqual([]));
	// No service: every address answers with nothing, and the page is a bare one.
	await page.route("**/*", (route) =>
		route.request().resourceType() === "document"
			? route.fulfill({ contentType: "text/html", body: "<!doctype html><main></main>" })
			: route.abort(),
	);
	await page.goto("http://shipfr.test/");
	await page.addScriptTag({ content: output[0].code });
	await page.waitForSelector('[data-edit="blocked"]');
	return page;
}

describe.skipIf(browser === null)("the editors of an issue's fields without an issue", () => {
	it("each open, and give back what was picked or typed", async () => {
		const page = await mounted();
		const start = async (field: string): Promise<void> => {
			await page.focus(`[data-edit="${field}"]`);
			await page.keyboard.press("Enter");
			await shows(page, `document.activeElement?.closest('[data-picker="${field}"]') != null`);
		};
		const given = async (field: string, answer: unknown): Promise<void> => {
			await shows(page, `window.given[${JSON.stringify(field)}] !== undefined`);
			expect(await js(page, `window.given[${JSON.stringify(field)}]`), field).toStrictEqual(answer);
			await shows(page, `document.querySelector('[data-picker]') === null`);
		};
		await start("type");
		await page.keyboard.type("bug");
		await page.keyboard.press("Enter");
		await given("type", ["bug", null]);
		await start("parent");
		await page.keyboard.type("trip");
		await page.keyboard.press("Enter");
		await given("parent", ["u-1", null]);
		await start("milestone");
		await page.keyboard.type("beta");
		await page.keyboard.press("Enter");
		await given("milestone", ["u-m-1", null]);
		await start("due");
		await page.fill('[data-picker="due"] input', "2026-12-31");
		await page.keyboard.press("Enter");
		await given("due", ["2026-12-31", null]);
		await start("estimate");
		await page.keyboard.type("3");
		await page.keyboard.press("Enter");
		await given("estimate", [{ value: 3, unit: "points" }, null]);
		await start("blocked");
		await page.selectOption('[data-picker="blocked"] select', "external");
		await page.fill('[data-picker="blocked"] [data-field="reason"] input', "The API is down");
		await page.fill('[data-picker="blocked"] [data-field="next"] input', "Wait for them");
		await page.keyboard.press("Enter");
		await given("blocked", [
			{ type: "external", reason: "The API is down", next: "Wait for them", owner: null },
			null,
		]);
		// The documents aren't read yet, so it says so and offers nothing.
		await start("documents");
		await shows(
			page,
			`document.querySelector('[data-picker="documents"] [role="status"]')?.textContent.includes("documents")`,
		);
	});
});
