import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { type Envelope, MAX_IMAGE_BYTES, type WebOpen } from "@shipfr/contracts";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, PANE_COOKIE, shows } from "./web-harness.ts";

// SHIP-305.3: local images in a real browser (web-harness.ts), against the built binary and web build, on real files:
// a document's image and an issue body's show, at their size, fitting the column, in light and dark; a missing,
// excluded, climbing, linked-out, disguised, SVG, oversized or remote image is a chip saying why with its path, and
// no request leaves the service.

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";

/** A real PNG of one colour, which the browser decodes. */
function png(width: number, height: number, rgb: readonly [number, number, number]): Buffer {
	const chunk = (type: string, data: Buffer): Buffer => {
		const length = Buffer.alloc(4);
		length.writeUInt32BE(data.length);
		const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE(crc32(body));
		return Buffer.concat([length, body, crc]);
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header[8] = 8;
	header[9] = 2;
	const row = Buffer.concat([
		Buffer.from([0]),
		Buffer.from(Array.from({ length: width }, () => rgb).flat()),
	]);
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", header),
		chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

const FLOW = `# Flow

![Flow](../img/flow.png)

![Spaced](../img/my%20shot.png)

![Missing](../img/none.png) ![Draft](../drafts/wip.png) ![Logo](../../assets/logo.png) ![Fake](../img/fake.png)
![Drawing](../img/drawing.svg) ![Escape](../img/escape.png) ![Big](../img/big.png) ![Remote](https://evil.example/r.png)
`;

const ISSUE = `---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000077"
id: "ATL-77"
project_uid: "${ATLAS_UID}"
title: "Show the logo in the README"
status: todo
created_at: "2026-12-05T10:00:00Z"
---
The logo as it stands:

![Logo](assets/logo.png)

![Attached](.shipfr/a.png) ![Up](../outside.png)
`;

/** Atlas with its images, its service, and a way to sign a new browser in (each code works once). */
async function signedIn(): Promise<{ origin: string; url: string; again: () => string }> {
	const m = machine();
	const atlas = m.project("atlas");
	mkdirSync(join(atlas, "docs", "guides"), { recursive: true });
	mkdirSync(join(atlas, "docs", "img"), { recursive: true });
	mkdirSync(join(atlas, "docs", "drafts"), { recursive: true });
	mkdirSync(join(atlas, "assets"), { recursive: true });
	writeFileSync(join(atlas, "docs", "guides", "flow.md"), FLOW);
	writeFileSync(join(atlas, "docs", "img", "flow.png"), png(400, 200, [40, 120, 200]));
	writeFileSync(join(atlas, "docs", "img", "my shot.png"), png(30, 30, [200, 80, 40]));
	writeFileSync(
		join(atlas, "docs", "img", "fake.png"),
		"<html><script>window.__pwned = 1</script></html>",
	);
	writeFileSync(
		join(atlas, "docs", "img", "drawing.svg"),
		'<svg xmlns="http://www.w3.org/2000/svg"/>',
	);
	const big = Buffer.alloc(MAX_IMAGE_BYTES + 1);
	png(1, 1, [0, 0, 0]).copy(big);
	writeFileSync(join(atlas, "docs", "img", "big.png"), big);
	writeFileSync(join(atlas, "docs", "drafts", "wip.png"), png(10, 10, [0, 0, 0]));
	writeFileSync(join(atlas, "assets", "logo.png"), png(64, 32, [20, 160, 90]));
	writeFileSync(join(m.home, "secret.png"), png(10, 10, [255, 0, 0]));
	symlinkSync(join(m.home, "secret.png"), join(atlas, "docs", "img", "escape.png"));
	writeFileSync(join(atlas, ".shipfr", "a.png"), png(10, 10, [0, 0, 0]));
	writeFileSync(join(atlas, ".shipfr", "issues", "ATL-77-logo.md"), ISSUE);
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["doc", "mount", "docs", "--exclude", "drafts"], atlas, m).code).toBe(0);
	await startService(m);
	const again = (): string => {
		const open = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!open.ok) throw new Error(JSON.stringify(open.error));
		return open.data.url;
	};
	const url = again();
	return { origin: new URL(url).origin, url, again };
}

/** A new browser context signed in, recording every request and page error. */
async function context(
	url: string,
	pane = false,
): Promise<{ ctx: BrowserContext; page: Page; requests: string[] }> {
	const ctx = await (browser as Browser).newContext({ viewport: { width: 1280, height: 900 } });
	if (pane) await ctx.addCookies([PANE_COOKIE]);
	const page = await ctx.newPage();
	const requests: string[] = [];
	page.on("request", (request) => requests.push(request.url()));
	page.on("pageerror", (error) => requests.push(`pageerror: ${error.message}`));
	await page.goto(url);
	return { ctx, page, requests };
}

const image = (path: string): string => `document.querySelector('img[data-local-image="${path}"]')`;

/** Waits for a local image to be decoded, and answers its natural and laid-out sizes. */
async function loaded(page: Page, path: string) {
	await shows(page, `${image(path)}?.complete && ${image(path)}.naturalWidth > 0`);
	return js<{ natural: number; width: string | null; height: string | null; fits: boolean }>(
		page,
		`(() => { const img = ${image(path)}; const column = img.closest("[data-doc-body], article, section");
		return { natural: img.naturalWidth, width: img.getAttribute("width"), height: img.getAttribute("height"),
		fits: img.getBoundingClientRect().width <= column.getBoundingClientRect().width + 0.5 }; })()`,
	);
}

/** Each chip's reason and text, in the order the body shows them. */
const chips = (page: Page): Promise<[string, string][]> =>
	js(
		page,
		`[...document.querySelectorAll("[data-image-chip]")].map((c) => [c.dataset.imageChip, c.textContent])`,
	);

describe.skipIf(browser === null)("local images in a browser (SHIP-305.3)", () => {
	it("shows a document's image at its size, fitting the column, in light and dark, and says why for the rest", async () => {
		const { origin, url } = await signedIn();
		const { ctx, page, requests } = await context(url);
		await page.goto(new URL("/projects/ATL/docs/docs/guides/flow.md", url).href);
		await shows(page, `document.querySelector("[data-doc-body] h1")?.textContent === "Flow"`);

		for (const scheme of ["light", "dark"] as const) {
			await page.emulateMedia({ colorScheme: scheme });
			const flow = await loaded(page, "docs/img/flow.png");
			expect(flow, scheme).toStrictEqual({ natural: 400, width: "400", height: "200", fits: true });
			expect((await loaded(page, "docs/img/my shot.png")).natural, scheme).toBe(30);
			expect(await js(page, `${image("docs/img/flow.png")}.alt`)).toBe("Flow");
		}

		await shows(page, `document.querySelectorAll("[data-image-chip]").length === 8`);
		const shown = await chips(page);
		expect(shown.map(([reason]) => reason)).toStrictEqual([
			"missing",
			"excluded",
			"outside_mount",
			"not_image",
			"svg",
			"outside_mount",
			"too_large",
			"remote",
		]);
		expect(shown[0]?.[1]).toBe("MissingNot founddocs/img/none.png");
		expect(shown[2]?.[1]).toContain("assets/logo.png");
		expect(shown[7]?.[1]).toContain("https://evil.example/r.png");
		expect(await js(page, "window.__pwned ?? null")).toBeNull();
		expect(requests.filter((u) => !u.startsWith(origin))).toStrictEqual([]);
		expect(requests.some((u) => u.startsWith(`${origin}/v1/image?`))).toBe(true);
		await ctx.close();
	});

	it("shows an issue body's image on the page and in the pane, resolved against the project root", async () => {
		const { origin, again } = await signedIn();
		for (const pane of [false, true]) {
			const url = again();
			const { ctx, page, requests } = await context(url, pane);
			await page.goto(new URL("/projects/ATL/issues/ATL-77", url).href);
			const logo = await loaded(page, "assets/logo.png");
			expect(logo, pane ? "pane" : "page").toMatchObject({
				natural: 64,
				width: "64",
				height: "32",
			});
			await shows(page, `document.querySelectorAll("[data-image-chip]").length === 2`);
			expect((await chips(page)).map(([reason]) => reason)).toStrictEqual([
				"excluded",
				"outside_root",
			]);
			expect(requests.filter((u) => !u.startsWith(origin))).toStrictEqual([]);
			await ctx.close();
		}
	});
});
