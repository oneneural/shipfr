import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, PANE_COOKIE, shows } from "./web-harness.ts";

// SHIP-305.4: Mermaid diagrams in a real browser (web-harness.ts), against the built binary and web build, on real
// files: a flowchart and a sequence diagram draw as SVG in a document and in an issue body (page and pane), in light
// and dark, with a Source toggle; a block that doesn't parse shows its message and source; a hostile diagram runs
// nothing, loads nothing and styles nothing outside itself; and a page without a diagram never loads the renderer.

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";

const FLOWCHART = [
	"flowchart TD",
	"  A[Write the plan] --> B{Approved?}",
	"  B -->|Yes| C[Build]",
	"  B -->|No| A",
];

const SEQUENCE = [
	"sequenceDiagram",
	"  Agent->>Service: claim SHIP-1",
	"  Service-->>Agent: claimed",
];

const BROKEN = ["flowchart TD", "  A -->"];

/** Kinds whose drawing is sized by measuring its parts where they were just placed (SHIP-483). */
const MEASURED = [
	["flowchart LR", "  A[Plan] --> B[Review] --> C[Build] --> D[Check] --> E[Ship]"],
	["flowchart BT", "  A[Plan] --> B[Review] --> C[Build]"],
	["stateDiagram-v2", "  [*] --> Todo", "  Todo --> Doing : claim", "  Doing --> Done"],
	["classDiagram", "  class Issue {", "    +claim() Lease", "  }", "  Issue <|-- Bug"],
	["erDiagram", "  PROJECT ||--o{ ISSUE : holds", "  ISSUE ||--o{ COMMENT : has"],
	["mindmap", "  root((ShipFR))", "    Plan", "      Issues", "    Ship", "      Releases"],
	["timeline", "  2025 : Build", "  2026 : Ship : Grow"],
];

/**
 * Every trick a diagram's text might try: its own config (security, HTML labels, ELK, CSS), HTML in labels, links and
 * callbacks. (A remote style can't be written at all: mermaid's grammar refuses `url(` in `style` and `classDef`.)
 */
const HOSTILE = [
	"---",
	"config:",
	"  securityLevel: loose",
	"  htmlLabels: true",
	"  layout: elk",
	'  themeCSS: "body { display: none } .x { background: url(https://evil.example/css.png) }"',
	"---",
	"flowchart TD",
	'  A["<img src=x onerror=window.__pwned=1>"] --> B["<script>window.__pwned=2</script>"]',
	'  B --> C["<a href=javascript:window.__pwned=3>link</a>"]',
	'  click A href "javascript:window.__pwned=4"',
	'  click C href "https://evil.example/c"',
	"  click B call alert()",
	"  classDef far fill:#f96",
	"  class C far",
];

const fence = (lines: readonly string[]): string => ["```mermaid", ...lines, "```"].join("\n");

const ARCHITECTURE = `# Architecture

${fence(FLOWCHART)}

${fence(SEQUENCE)}

## Broken

${fence(BROKEN)}
`;

const issue = (id: number, title: string, body: string): string => `---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-0000000000${id}"
id: "ATL-${id}"
project_uid: "${ATLAS_UID}"
title: "${title}"
status: todo
created_at: "2026-12-05T10:00:00Z"
---
${body}
`;

const CLAIM = `How a claim goes:

${fence(SEQUENCE)}

${fence(FLOWCHART)}`;

/** Atlas with its diagrams, its service, and the board's address from `shipfr open`. */
async function openBoard(): Promise<{ origin: string; again: () => string }> {
	const m = machine();
	const atlas = m.project("atlas");
	mkdirSync(join(atlas, "docs"), { recursive: true });
	writeFileSync(join(atlas, "docs", "architecture.md"), ARCHITECTURE);
	writeFileSync(join(atlas, "docs", "hostile.md"), `# Hostile\n\n${fence(HOSTILE)}\n`);
	writeFileSync(
		join(atlas, "docs", "plain.md"),
		"# Plain\n\nNo diagrams here.\n\n```ts\nconst x = 1;\n```\n",
	);
	const measured = MEASURED.map(fence).join("\n\n");
	writeFileSync(join(atlas, "docs", "measured.md"), `# Measured\n\n${measured}\n`);
	const issues = join(atlas, ".shipfr", "issues");
	writeFileSync(join(issues, "ATL-78-claim-flow.md"), issue(78, "Draw the claim flow", CLAIM));
	writeFileSync(join(issues, "ATL-79-measured.md"), issue(79, "Draw every kind", measured));
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
	await startService(m);
	const again = (): string => {
		const open = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!open.ok) throw new Error(JSON.stringify(open.error));
		return open.data.url;
	};
	return { origin: new URL(again()).origin, again };
}

/** A new browser context on the board, recording every request, page error and refusal by the CSP. */
async function context(
	url: string,
	pane = false,
	reducedMotion: "reduce" | "no-preference" = "no-preference",
): Promise<{ ctx: BrowserContext; page: Page; requests: string[]; problems: string[] }> {
	const ctx = await (browser as Browser).newContext({
		viewport: { width: 1280, height: 900 },
		reducedMotion,
	});
	if (pane) await ctx.addCookies([PANE_COOKIE]);
	const page = await ctx.newPage();
	const requests: string[] = [];
	const problems: string[] = [];
	page.on("request", (request) => requests.push(request.url()));
	page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
	page.on("console", (message) => {
		if (/Content Security Policy|Refused to/i.test(message.text())) problems.push(message.text());
	});
	await page.goto(url);
	return { ctx, page, requests, problems };
}

const DRAWN = 10_000;
const blocks = (state: string): string => `document.querySelectorAll('[data-diagram="${state}"]')`;

/** The kind of diagram each drawn block shows (mermaid's `aria-roledescription`), in order. */
const kinds = (page: Page): Promise<string[]> =>
	js(
		page,
		`[...${blocks("drawn")}].map((b) => b.querySelector("svg")?.getAttribute("aria-roledescription") ?? "")`,
	);

/** Whether the first text of each drawn diagram is light, read from its computed fill (a tspan's, when it has one). */
const LIGHT_TEXT = `[...${blocks("drawn")}].map((b) => {
	const text = b.querySelector("svg text");
	const [r, g, bl] = getComputedStyle(text.querySelector("tspan") ?? text).fill.match(/[\\d.]+/g).map(Number);
	return (0.2126 * r + 0.7152 * g + 0.0722 * bl) / 255 > 0.5;
})`;

/** Each drawn diagram's `viewBox`, and by how many pixels its furthest part is outside it. */
const SIZES = `[...${blocks("drawn")}].map((b) => {
	const svg = b.querySelector("svg");
	const box = svg.getBoundingClientRect();
	const parts = [...svg.querySelectorAll("path, rect, circle, ellipse, line, polygon, text")]
		.filter((part) => part.closest("defs, marker") === null)
		.map((part) => part.getBoundingClientRect())
		.filter((part) => part.width > 0 || part.height > 0);
	const outside = parts.map((p) => Math.max(box.left - p.left, box.top - p.top, p.right - box.right, p.bottom - box.bottom));
	return { viewBox: svg.getAttribute("viewBox"), outside: Math.max(0, ...outside.map(Math.floor)) };
})`;

/** Checks both themes: every diagram drawn in the light theme's colours, then drawn again in the dark's. */
async function bothThemes(page: Page, count: number, label: string): Promise<void> {
	await page.emulateMedia({ colorScheme: "light" });
	await shows(page, `${blocks("drawn")}.length === ${count}`, DRAWN);
	await shows(page, `!document.documentElement.classList.contains("dark")`);
	expect(await js(page, LIGHT_TEXT), `${label} light`).toStrictEqual(Array(count).fill(false));
	await page.emulateMedia({ colorScheme: "dark" });
	await shows(page, `${LIGHT_TEXT}.every(Boolean)`, DRAWN);
	expect(await js(page, LIGHT_TEXT), `${label} dark`).toStrictEqual(Array(count).fill(true));
}

describe.skipIf(browser === null)("Mermaid diagrams in a browser (SHIP-305.4)", () => {
	it("draws a document's flowchart and sequence diagram in light and dark, with a Source toggle", async () => {
		const { origin, again } = await openBoard();
		const { ctx, page, requests, problems } = await context(again());
		await page.goto(new URL("/projects/ATL/docs/docs/architecture.md", origin).href);
		await shows(
			page,
			`document.querySelector("[data-doc-body] h1")?.textContent === "Architecture"`,
		);

		await bothThemes(page, 2, "document");
		expect(await kinds(page)).toStrictEqual(["flowchart-v2", "sequence"]);
		const first = `${blocks("drawn")}[0]`;
		expect(await js(page, `${first}.querySelector("svg").id`)).toMatch(/^md-diagram-\d+$/);
		expect(await js(page, `${first}.querySelector("svg").textContent`)).toContain("Write the plan");

		// Source: the text as written, with Copy; Diagram goes back.
		await page.hover(`[data-diagram="drawn"] >> nth=0`);
		await page.click(`[data-diagram="drawn"] >> nth=0 >> [data-diagram-toggle]`);
		await shows(page, `${blocks("source")}.length === 1`);
		const source = `${blocks("source")}[0]`;
		expect(await js(page, `${source}.querySelector("pre").textContent`)).toBe(
			`${FLOWCHART.join("\n")}\n`,
		);
		expect(await js(page, `${source}.querySelector("[data-copy-code]") !== null`)).toBe(true);
		expect(await js(page, `${source}.querySelector("[data-diagram-toggle]").textContent`)).toBe(
			"Diagram",
		);
		await page.click(`[data-diagram="source"] >> [data-diagram-toggle]`);
		await shows(page, `${blocks("drawn")}.length === 2 && ${first}.querySelector("svg") !== null`);

		expect(requests.filter((u) => !u.startsWith(origin))).toStrictEqual([]);
		expect(problems).toStrictEqual([]);
		await ctx.close();
	});

	it("shows a block that doesn't parse with its message and its source", async () => {
		const { origin, again } = await openBoard();
		const { ctx, page, problems } = await context(again());
		await page.goto(new URL("/projects/ATL/docs/docs/architecture.md", origin).href);
		await shows(page, `${blocks("failed")}.length === 1`, DRAWN);
		const failed = `${blocks("failed")}[0]`;
		expect(await js(page, `${failed}.textContent`)).toContain("Couldn't draw this diagram");
		expect(await js(page, `${failed}.querySelector("[data-diagram-message]").textContent`)).toMatch(
			/^Parse error on line \d+:/,
		);
		expect(await js(page, `${failed}.querySelector("pre code").textContent`)).toBe(
			`${BROKEN.join("\n")}\n`,
		);
		// Mermaid's scratch element and error drawing never stay on the page, once the page's other two diagrams, which
		// may still be drawing in theirs on a busy machine, are drawn too.
		await shows(page, `${blocks("drawn")}.length === 2`, DRAWN);
		expect(
			await js(page, `document.querySelectorAll("body > div[id^='dmd-diagram']").length`),
		).toBe(0);
		expect(problems).toStrictEqual([]);
		await ctx.close();
	});

	it("runs nothing, loads nothing and styles nothing outside a hostile diagram", async () => {
		const { origin, again } = await openBoard();
		const { ctx, page, requests, problems } = await context(again());
		await page.goto(new URL("/projects/ATL/docs/docs/hostile.md", origin).href);
		await shows(
			page,
			`document.querySelector("[data-diagram]:not([data-diagram=loading])")`,
			DRAWN,
		);
		expect(
			await js(page, `document.querySelector("[data-diagram-message]")?.textContent ?? null`),
		).toBeNull();
		const hostile = `${blocks("drawn")}[0]`;
		const found = await js<Record<string, unknown>>(
			page,
			`(() => { const svg = ${hostile}.querySelector("svg"); const all = [...svg.querySelectorAll("*")];
			return {
				pwned: window.__pwned ?? null,
				bodyShown: getComputedStyle(document.body).display !== "none",
				banned: all.filter((e) => ["script", "foreignObject", "a", "image", "img", "iframe"].includes(e.localName)).length,
				handlers: all.filter((e) => [...e.attributes].some((a) => a.name.toLowerCase().startsWith("on"))).length,
				links: all.flatMap((e) => [...e.attributes].filter((a) => /href$/i.test(a.name)).map((a) => a.value)).filter((v) => !v.startsWith("#")),
				remote: all.flatMap((e) => [...e.attributes].map((a) => a.value)).filter((v) => /evil\\.example|javascript:/.test(v)),
				styles: [...svg.querySelectorAll("style")].map((s) => s.textContent).join("\\n"),
				labels: [...svg.querySelectorAll("text")].map((t) => t.textContent).join(" "),
			}; })()`,
		);
		expect(found).toMatchObject({
			pwned: null,
			bodyShown: true,
			banned: 0,
			handlers: 0,
			links: [],
			remote: [],
		});
		expect(found.styles).not.toMatch(/evil\.example|display:\s*none|@import/);
		for (const rule of String(found.styles)
			.split("\n")
			.filter((line) => /^[^@\s}]/.test(line))) {
			expect(rule).toMatch(/^#md-diagram-\d+[\s.:[>+~{]/);
		}
		// Its frontmatter asked for ELK and HTML labels: it was drawn with dagre and plain SVG text all the same.
		expect(String(found.labels)).toContain("<img");
		await page.waitForTimeout(500);
		expect(await js(page, "window.__pwned ?? null")).toBeNull();
		expect(requests.filter((u) => !u.startsWith(origin))).toStrictEqual([]);
		// Mermaid's sanitiser parses each label in an inert document (DOMParser), where Chrome reports an `on…` attribute
		// to the CSP although nothing runs or loads (checked above): that report is the only line allowed.
		expect(
			problems.filter((line) => !/^Executing inline event handler violates/.test(line)),
		).toStrictEqual([]);
		await ctx.close();
	});

	it("draws an issue body's diagrams on the page and in the pane, in light and dark", async () => {
		const { origin, again } = await openBoard();
		for (const pane of [false, true]) {
			const label = pane ? "pane" : "page";
			const { ctx, page, requests, problems } = await context(again(), pane);
			await page.goto(new URL("/projects/ATL/issues/ATL-78", origin).href);
			await bothThemes(page, 2, label);
			expect(await kinds(page), label).toStrictEqual(["sequence", "flowchart-v2"]);
			expect(
				requests.filter((u) => !u.startsWith(origin)),
				label,
			).toStrictEqual([]);
			expect(problems, label).toStrictEqual([]);
			await ctx.close();
		}
	});

	it("draws a diagram whole, at the same size, with reduced motion on (SHIP-483)", async () => {
		const { origin, again } = await openBoard();
		const places = [
			{ label: "document", path: "/projects/ATL/docs/docs/measured.md", pane: false },
			{ label: "issue page", path: "/projects/ATL/issues/ATL-79", pane: false },
			{ label: "issue pane", path: "/projects/ATL/issues/ATL-79", pane: true },
		];
		type Sizes = { viewBox: string; outside: number }[];
		for (const { label, path, pane } of places) {
			const sizes: Record<string, { light: Sizes; dark: Sizes }> = {};
			for (const motion of ["no-preference", "reduce"] as const) {
				const { ctx, page, problems } = await context(again(), pane, motion);
				await page.emulateMedia({ colorScheme: "light" });
				await page.goto(new URL(path, origin).href);
				await shows(page, `${blocks("drawn")}.length === ${MEASURED.length}`, DRAWN);
				const light = await js<Sizes>(page, SIZES);
				// Loaded again, so what is measured is the dark theme's own first drawing.
				await page.emulateMedia({ colorScheme: "dark" });
				await page.reload();
				await shows(page, `${blocks("drawn")}.length === ${MEASURED.length}`, DRAWN);
				sizes[motion] = { light, dark: await js<Sizes>(page, SIZES) };
				expect(problems, label).toStrictEqual([]);
				await ctx.close();
			}
			for (const theme of ["light", "dark"] as const) {
				const still = sizes.reduce?.[theme];
				expect(
					still?.map((size) => size.outside),
					`${label} ${theme}`,
				).toStrictEqual(MEASURED.map(() => 0));
				expect(still, `${label} ${theme}`).toStrictEqual(sizes["no-preference"]?.[theme]);
			}
		}
	});

	it("loads the renderer only on a page with a diagram", async () => {
		const { origin, again } = await openBoard();
		const { ctx, page, requests } = await context(again());
		const scripts = (): string[] =>
			requests.filter((u) => new URL(u).pathname.startsWith("/assets/") && u.endsWith(".js"));
		// The renderer's own chunk; the screens' chunks, fetched ahead once the page is idle (SHIP-148), are not it.
		const renderer = (): string[] =>
			scripts().filter((u) => /\/assets\/(diagram-render|mermaid)[-.]/.test(new URL(u).pathname));
		requests.length = 0;
		await page.goto(new URL("/projects/ATL/docs/docs/plain.md", origin).href);
		await shows(page, `document.querySelector("[data-doc-body] h1")?.textContent === "Plain"`);
		await page.waitForTimeout(500);
		expect(scripts().length).toBeGreaterThan(0);
		expect(renderer()).toStrictEqual([]);
		expect(await js(page, `document.querySelectorAll("[data-diagram]").length`)).toBe(0);

		await page.goto(new URL("/projects/ATL/docs/docs/architecture.md", origin).href);
		await shows(page, `${blocks("drawn")}.length === 2`, DRAWN);
		expect(renderer().length).toBeGreaterThan(0);
		await ctx.close();
	});
});
