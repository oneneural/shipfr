// The docs' images: real captures of the built web app and CLI on a demo project, framed in a window on a backdrop
// drawn from the brand, each in a light and a dark variant. Nothing is mocked: the project is made with the built
// `shipfr`, served by its own service and captured with the installed Google Chrome through playwright-core, as the
// browser tests do. The frame is a small HTML page rendered in the same Chrome, which also encodes the WebP files.
//
//   pnpm build && pnpm build:web
//   pnpm docs:images                      # node apps/shipfr/scripts/screenshots.ts [--out <folder>] [--port <port>]
//
// It runs in a new temporary HOME and SHIPFR_HOME, so it never touches your data, and needs no network. It writes
// <shot>-light.webp and <shot>-dark.webp for each shot below to --out (docs/assets by default), then stops its service
// and removes its folders. SHIPFR_SCREENSHOT_CHROME names a Chrome elsewhere. It fails, writing nothing, if a capture
// shows the list's shortcut bar wrapped or cut off. docs/assets/README.md says when to run it again.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const bin = join(repo, "apps/shipfr/dist/bin.js");
const webAssets = join(repo, "apps/shipfr/web/assets");

const { values } = parseArgs({
	options: {
		out: { type: "string", default: join(repo, "docs/assets") },
		port: { type: "string", default: "4680" },
	},
});
const out = resolve(values.out);
const port = values.port;

/**
 * The port the pictures show. The service listens on whatever port is free (--port here), so the address bar and the
 * terminal show this plain one instead of a port that looks like a test's.
 */
const SHOWN_PORT = "7300";

type Theme = "light" | "dark";
const THEMES = ["light", "dark"] as const;

/** The WebP quality Chrome encodes with (0 to 1), and the pixel density of the framed images. */
const QUALITY = 0.86;
const DENSITY = 1.5;

const home = mkdtempSync(join(tmpdir(), "shipfr-screenshots-"));
const atlas = join(home, "atlas");
const shims = join(home, ".local/bin");
// The caller's own SHIPFR_* settings (an actor, an agent profile, a home) never reach the demo.
const env = {
	...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("SHIPFR_"))),
	HOME: home,
	SHIPFR_HOME: join(home, ".shipfr-data"),
	SHIPFR_SERVICE_PORT: port,
	SHIPFR_ACTOR: "dana",
	PATH: `${shims}:${process.env.PATH ?? ""}`,
};

/** Runs the built `shipfr` in the demo project and returns its output; any failure stops the script. */
function run(args: readonly string[], options: { actor?: string; input?: string } = {}): string {
	const result = spawnSync(process.execPath, [bin, ...args], {
		cwd: atlas,
		env:
			options.actor === undefined
				? env
				: { ...env, SHIPFR_ACTOR: options.actor, SHIPFR_AGENT: options.actor },
		input: options.input,
		encoding: "utf8",
	});
	if (result.status !== 0)
		throw new Error(`shipfr ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`);
	return result.stdout;
}

function json(
	args: readonly string[],
	options: { actor?: string; input?: string } = {},
): Record<string, unknown> {
	const envelope = JSON.parse(run([...args, "--json"], options)) as {
		data?: Record<string, unknown>;
	};
	return envelope.data ?? {};
}

/** The demo project: Atlas, a trip planner, with issues in every state, milestones, criteria, a blocker, claims and docs. */
function seed(): void {
	mkdirSync(join(atlas, "docs"), { recursive: true });
	mkdirSync(shims, { recursive: true });
	writeFileSync(join(shims, "shipfr"), `#!/bin/sh\nexec "${process.execPath}" "${bin}" "$@"\n`);
	chmodSync(join(shims, "shipfr"), 0o755);

	json(["project", "add", "--init", "--key", "ATL", "--name", "Atlas"]);
	json(["milestone", "create", "--title", "Public beta", "--due", "2027-01-15"]);
	const issues: readonly (readonly string[])[] = [
		["Sign in with a magic link", "--priority", "high", "--assignee", "dana", "--labels", "auth"],
		["Share a trip by link", "--priority", "high", "--assignee", "dana", "--labels", "sharing"],
		[
			"Offline map tiles for saved trips",
			"--priority",
			"medium",
			"--assignee",
			"sam",
			"--labels",
			"maps",
		],
		["Import trips from a calendar file", "--priority", "medium", "--labels", "import"],
		["Revoke a shared link", "--priority", "high", "--labels", "sharing"],
		["Show travel time between stops", "--priority", "low", "--labels", "maps"],
		[
			"Fix timezone drift on overnight stops",
			"--priority",
			"urgent",
			"--assignee",
			"codex-1",
			"--labels",
			"bug",
		],
		["Write the public beta announcement", "--priority", "medium", "--assignee", "sam"],
		["Rate-limit the share endpoint", "--priority", "medium", "--labels", "sharing"],
		["Dark mode for the trip timeline", "--priority", "low"],
		["Export a trip as PDF", "--priority", "low"],
		["Onboarding checklist for new users", "--priority", "medium"],
	];
	for (const [title, ...flags] of issues)
		json(["issue", "create", "--title", title as string, ...flags]);
	for (const id of ["ATL-1", "ATL-2", "ATL-5", "ATL-9"])
		json(["issue", "edit", id, "--milestone", "m-1"]);
	// The order of work isn't the order of the numbers: m-3 comes before m-2.
	json(["milestone", "create", "--title", "Calendar import", "--due", "2027-04-30"]);
	json(["milestone", "create", "--title", "Offline maps", "--due", "2027-03-12"]);
	json(["milestone", "create", "--title", "First prototype", "--status", "done"]);
	json(["milestone", "rank", "m-3", "--before", "m-2"]);
	for (const [id, milestone] of [
		["ATL-3", "m-3"],
		["ATL-6", "m-3"],
		["ATL-4", "m-2"],
		["ATL-12", "m-4"],
	] as const)
		json(["issue", "edit", id, "--milestone", milestone]);

	// A whole body replaces only the text read (ADR 0035): the revision issue show gives.
	const read = (json(["issue", "show", "ATL-2"]).issue as { revision: string }).revision;
	json(["issue", "edit", "ATL-2", "--body-file", "-", "--expected-revision", read], {
		input: [
			"Anyone with the link can open a read-only view of the trip: stops, dates and the map. No account needed.",
			"",
			"## Why",
			"",
			"Most trips are planned with someone else. Today people screenshot the timeline and send it in a chat,",
			"which goes stale the moment a stop changes.",
			"",
			"## Notes",
			"",
			"- The link carries a random token, never the trip ID.",
			"- The owner can revoke it at any time (ATL-5).",
			"",
		].join("\n"),
	});
	for (const criterion of [
		"A shared link opens the trip without signing in",
		"The view is read-only: no edit controls",
		"A revoked link says so instead of showing the trip",
		"The link works on a phone",
	])
		json(["issue", "ac", "add", "ATL-2", criterion]);
	json(["issue", "ac", "check", "ATL-2", "AC-1"]);
	json(["issue", "ac", "check", "ATL-2", "AC-2"]);
	json(["issue", "dep", "add", "ATL-5", "ATL-2"]);
	json([
		"issue",
		"block",
		"ATL-4",
		"--type",
		"decision",
		"--reason",
		"Which calendar formats?",
		"--next",
		"Dana picks the formats",
		"--owner",
		"dana",
	]);

	writeFileSync(
		join(atlas, "docs/sharing.md"),
		[
			"# Sharing trips",
			"",
			"A trip's owner can share it with anyone by link. The link opens a read-only view: stops, dates and the map.",
			"",
			"## How a link works",
			"",
			"- Each link carries a random token of 128 bits. It never contains the trip's ID.",
			"- Opening a link needs no account. The view has no edit controls.",
			"- The owner sees every link they made and can revoke one at any time.",
			"",
			"## Limits",
			"",
			"| What | Limit |",
			"| --- | --- |",
			"| Links per trip | 20 |",
			"| Opens per link per minute | 60 |",
			"| A revoked link | Says it was revoked, never shows the trip |",
			"",
			"## Open questions",
			"",
			"- Should a link expire on its own after a while?",
			"",
		].join("\n"),
	);
	writeFileSync(
		join(atlas, "docs/offline-maps.md"),
		"# Offline maps\n\nSaved trips keep their map tiles on the device, so a trip opens without a connection.\n",
	);
	writeFileSync(
		join(atlas, "docs/README.md"),
		"# Atlas docs\n\nHow Atlas works: sharing, offline maps and the release plan.\n",
	);
	json(["doc", "mount", "docs"]);
	json(["issue", "edit", "ATL-2", "--add-doc", "docs/sharing.md"]);
	json(["issue", "edit", "ATL-5", "--add-doc", "docs/sharing.md"]);
	json(["issue", "edit", "ATL-9", "--add-doc", "docs/sharing.md"]);

	for (const id of ["ATL-2", "ATL-7"]) json(["issue", "move", id, "--to", "in_progress"]);
	json(["issue", "move", "ATL-1", "--to", "review"]);
	for (const id of ["ATL-9", "ATL-12"]) json(["issue", "move", id, "--to", "done"]);
	json(["agent", "add", "claude-1", "--client", "claude-code"]);
	json(["issue", "claim", "ATL-2", "--for", "2h"], { actor: "claude-1" });
	json(["issue", "claim", "ATL-7", "--for", "2h"], { actor: "codex-1" });
	json(["index", "rebuild"]);
}

/** A screen of the web app to capture, at its own window size. */
interface AppShot {
	readonly name: string;
	readonly viewport: { readonly width: number; readonly height: number };
	readonly cookies: Readonly<Record<string, string>>;
	/** Takes the open page to the screen, ready to capture. */
	readonly open: (page: Page) => Promise<void>;
	/** Whether the list's shortcut bar is in view and must fit on one line. */
	readonly bar: boolean;
}

const APP_SHOTS: readonly AppShot[] = [
	{
		// The README's hero: the issues by status with ATL-2 open beside them. At 1600 x 1000 with a 560 px pane the
		// list keeps 800 px, room for its shortcut bar on one line.
		name: "hero",
		viewport: { width: 1600, height: 1000 },
		cookies: {
			shipfr_issue_view: "pane",
			shipfr_detail_width: "560",
			shipfr_issues_layout: "list",
		},
		open: async (page) => {
			await page
				.getByRole("link", { name: /^Issues/ })
				.first()
				.click();
			await page.getByText("Share a trip by link").first().click();
			await page.getByRole("heading", { name: "Share a trip by link" }).waitFor();
		},
		bar: true,
	},
	{
		name: "board",
		viewport: { width: 1440, height: 860 },
		cookies: { shipfr_issue_view: "pane", shipfr_issues_layout: "board" },
		open: async (page) => {
			await page
				.getByRole("link", { name: /^Issues/ })
				.first()
				.click();
			await page.getByText("Share a trip by link").first().waitFor();
		},
		bar: true,
	},
	{
		name: "milestones",
		viewport: { width: 1280, height: 860 },
		cookies: {},
		open: async (page) => {
			await page
				.getByRole("link", { name: /^Milestones/ })
				.first()
				.click();
			await page.getByText("Offline maps").first().waitFor();
		},
		bar: true,
	},
	{
		name: "doc",
		viewport: { width: 1440, height: 860 },
		cookies: {},
		open: async (page) => {
			await page.getByRole("link", { name: /^Docs/ }).first().click();
			await page.getByText("sharing.md", { exact: true }).first().click();
			await page.getByRole("heading", { name: "How a link works" }).waitFor();
		},
		bar: false,
	},
];

/** Opens the board in a new context, in the given theme, and captures every app shot in it. */
async function captureApp(
	browser: Browser,
	theme: Theme,
): Promise<Map<string, { png: Buffer; url: string }>> {
	const context = await browser.newContext({
		deviceScaleFactor: 2,
		colorScheme: theme,
		reducedMotion: "reduce",
		// The same pictures on any host: US English dates, and the Mac's key labels (⌘⇧P, ⌥↑), which the web app picks
		// from navigator.platform.
		locale: "en-US",
	});
	await context.addInitScript({
		content: `Object.defineProperty(Navigator.prototype, "platform", { get: () => "MacIntel" });`,
	});
	const shots = new Map<string, { png: Buffer; url: string }>();
	try {
		const link = String(json(["open", "--no-browser"]).url ?? "");
		if (!link.startsWith("http")) throw new Error("open --no-browser gave no address");
		const page = await context.newPage();
		for (const shot of APP_SHOTS) {
			await setCookies(context, { ...shot.cookies, shipfr_theme: theme });
			await page.setViewportSize(shot.viewport);
			await page.goto(
				shots.size === 0 ? link : page.url().replace(/\/projects\/.*$/, "/projects/ATL"),
			);
			await shot.open(page);
			await settle(page, shot.viewport);
			if (shot.bar) await checkBar(page, `${shot.name}-${theme}`);
			const png = await page.screenshot({ type: "png" });
			const url = page.url().replace(/^https?:\/\/127\.0\.0\.1:\d+/, `127.0.0.1:${SHOWN_PORT}`);
			shots.set(shot.name, { png, url });
		}
	} finally {
		await context.close();
	}
	return shots;
}

async function setCookies(
	context: BrowserContext,
	cookies: Readonly<Record<string, string>>,
): Promise<void> {
	await context.addCookies(
		Object.entries(cookies).map(([name, value]) => ({
			name,
			value,
			domain: "127.0.0.1",
			path: "/",
		})),
	);
}

/** Lets fonts load and motion end, and takes the pointer out of the picture. */
async function settle(
	page: Page,
	viewport: { readonly width: number; readonly height: number },
): Promise<void> {
	await page.mouse.move(viewport.width - 2, viewport.height - 2);
	await page.evaluate("document.fonts.ready");
	await page.waitForTimeout(400);
}

/** Fails when the list's shortcut bar wraps a label or runs out of room, so no picture ships with it broken. */
async function checkBar(page: Page, name: string): Promise<void> {
	const problem = (await page.evaluate(`(() => {
		const label = [...document.querySelectorAll("span")].find((s) => s.lastChild?.textContent === "Shortcuts");
		const bar = label?.parentElement;
		if (!bar) return "no shortcut bar";
		if (bar.scrollWidth > bar.clientWidth + 1) return "the bar is cut off";
		const wrapped = [...bar.children].find((c) => c.getBoundingClientRect().height > 24);
		return wrapped ? "a label wraps: " + wrapped.textContent : "";
	})()`)) as string;
	if (problem !== "") throw new Error(`${name}: ${problem}; capture at a wider window`);
}

/** The real output of `shipfr mcp doctor`, with the temporary HOME shown as ~ and the service on the shown port. */
function doctorOutput(): string {
	json(["mcp", "setup", "claude-code", "--write"]);
	const output = run(["mcp", "doctor", "--client", "claude-code"], { actor: "claude-1" });
	const homes = [home, `/private${home}`].sort((a, b) => b.length - a.length);
	let shown = output;
	for (const path of homes) shown = shown.split(path).join("~");
	return shown.replace(/127\.0\.0\.1:\d+/g, `127.0.0.1:${SHOWN_PORT}`).trimEnd();
}

/** The frame's colours, from the brand (lime #C9F663, charcoal #141810) and DESIGN.md's theme tokens. */
const FRAME: Record<Theme, Record<string, string>> = {
	light: {
		backdrop: "#F2F8E1", // the gap between the mark's panels: lime toward white
		panel: "#E1EEBE", // the mark's panels, a step deeper
		panel2: "#D6E8A8",
		bar: "oklch(0.975 0.005 120)", // sidebar
		barBorder: "oklch(0 0 0 / 8%)", // border
		dot: "oklch(0 0 0 / 14%)",
		pill: "oklch(0 0 0 / 5%)",
		muted: "oklch(0.5 0.015 128)", // on-surface-muted
		surface: "oklch(0.99 0.003 120)", // background
		text: "oklch(0.261 0.025 131)", // on-surface
		ok: "oklch(0.52 0.13 150)", // status.done, darkened for text on light
		edge: "oklch(0 0 0 / 10%)",
		shadow: "0 48px 96px -32px rgb(32 39 26 / 40%), 0 16px 32px -16px rgb(32 39 26 / 22%)",
	},
	dark: {
		backdrop: "#141810", // charcoal
		panel: "#1E2716",
		panel2: "#253119",
		bar: "oklch(0.155 0.01 128)",
		barBorder: "oklch(1 0 0 / 8%)",
		dot: "oklch(1 0 0 / 16%)",
		pill: "oklch(1 0 0 / 6%)",
		muted: "oklch(0.7 0.015 125)",
		surface: "oklch(0.17 0.01 128)",
		text: "oklch(0.97 0.015 123)",
		ok: "oklch(0.72 0.15 150)", // status.done
		edge: "oklch(1 0 0 / 12%)",
		shadow: "0 48px 96px -24px rgb(0 0 0 / 72%), 0 16px 32px -16px rgb(0 0 0 / 50%)",
	},
};

/** The mark's two panels (docs/assets/brand/mark.svg), as the backdrop: drawn large and cropped behind the window. */
const PANELS = [
	"M12 12H40Q43 12 45 14L54.5 22.1Q56.2 23.6 55.2 24.2L21.2 32.9Q19.8 33.3 19 31.8L10.7 15.1Q9.1 12 12 12Z",
	"M9 43.1L54.6 31.3Q56.6 30.8 55.7 32.6L48.2 45.8Q47.4 47.2 45.8 47.6L8.6 56.3Q6 56.9 6.4 54.2L7.8 44.8Q8 43.4 9 43.1Z",
] as const;

function font(prefix: string): string {
	const file = readdirSync(webAssets).find((f) => f.startsWith(prefix));
	return file === undefined
		? "local(sans-serif)"
		: `url("file://${join(webAssets, file)}") format("woff2")`;
}

function escapeHtml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * The page that frames a picture: a window with a title bar on the brand backdrop. `title` is the address (the app)
 * or the folder (a terminal); `content` is the window's body. The backdrop's padding and the mark's size follow the
 * window's width.
 */
function framePage(theme: Theme, width: number, title: string, content: string): string {
	const c = FRAME[theme];
	const pad = Math.round(width / 25);
	const mark = Math.round(width * 1.3);
	return `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: Inter; src: ${font("inter-latin-wght")}; font-weight: 100 900; }
@font-face { font-family: "Geist Mono"; src: ${font("geist-mono-latin-wght")}; font-weight: 100 900; }
html, body { margin: 0; background: transparent; }
.stage { position: relative; display: inline-block; padding: ${pad}px; background: ${c.backdrop};
  border-radius: 24px; overflow: hidden; }
.motif { position: absolute; left: ${-Math.round(mark * 0.12)}px; top: ${-Math.round(mark * 0.14)}px;
  width: ${mark}px; height: ${mark}px; }
.window { position: relative; width: ${width}px; border-radius: 12px; overflow: hidden; box-shadow: ${c.shadow};
  outline: 1px solid ${c.edge}; outline-offset: -1px; background: ${c.surface}; }
.bar { height: 40px; display: grid; grid-template-columns: 120px 1fr 120px; align-items: center;
  background: ${c.bar}; border-bottom: 1px solid ${c.barBorder}; }
.dots { display: flex; gap: 8px; padding-left: 16px; }
.dots i { width: 12px; height: 12px; border-radius: 50%; background: ${c.dot}; }
.title { justify-self: center; min-width: 400px; height: 24px; border-radius: 6px; background: ${c.pill};
  color: ${c.muted}; font: 450 12px/24px Inter, sans-serif; text-align: center; padding: 0 16px; }
.app { display: block; width: 100%; }
.term { margin: 0; padding: 20px 24px 24px; color: ${c.text}; font: 400 13px/22px "Geist Mono", monospace;
  white-space: pre-wrap; font-variant-numeric: tabular-nums; }
.term .muted { color: ${c.muted}; }
.term .ok { color: ${c.ok}; }
</style></head><body>
<div class="stage">
  <svg class="motif" viewBox="0 0 64 64" aria-hidden="true"><g transform="translate(1.2 -2.3)">
    <path fill="${c.panel}" d="${PANELS[0]}"/><path fill="${c.panel2}" d="${PANELS[1]}"/></g></svg>
  <div class="window">
    <div class="bar"><div class="dots"><i></i><i></i><i></i></div><div class="title">${escapeHtml(title)}</div><div></div></div>
    ${content}
  </div>
</div></body></html>`;
}

function appContent(png: Buffer): string {
	return `<img class="app" src="data:image/png;base64,${png.toString("base64")}" alt="">`;
}

/** The command and its output, set as a terminal: the prompt and the hints muted, each passed check marked. */
function terminalContent(command: string, output: string): string {
	const lines = output.split("\n").map((line) => {
		const text = escapeHtml(line);
		if (/^ok\b/.test(line)) return `<span class="ok">ok</span>${text.slice(2)}`;
		if (/^(Check|hint|Run)\b/.test(line)) return `<span class="muted">${text}</span>`;
		return text;
	});
	return `<pre class="term"><span class="muted">$</span> ${escapeHtml(command)}\n${lines.join("\n")}</pre>`;
}

/** Renders a frame page and has Chrome encode it as WebP, keeping the transparent corners. */
async function render(browser: Browser, html: string, name: string): Promise<Buffer> {
	const page = await browser.newPage({ deviceScaleFactor: DENSITY });
	try {
		const file = join(home, `${name}.html`);
		writeFileSync(file, html);
		await page.goto(`file://${file}`);
		await page.evaluate("document.fonts.ready");
		const png = await page.locator(".stage").screenshot({ type: "png", omitBackground: true });
		const webp = (await page.evaluate(`(async () => {
			const image = new Image();
			image.src = "data:image/png;base64,${png.toString("base64")}";
			await image.decode();
			const canvas = document.createElement("canvas");
			canvas.width = image.naturalWidth;
			canvas.height = image.naturalHeight;
			canvas.getContext("2d").drawImage(image, 0, 0);
			return canvas.toDataURL("image/webp", ${QUALITY}).split(",")[1];
		})()`)) as string;
		return Buffer.from(webp, "base64");
	} finally {
		await page.close();
	}
}

async function main(): Promise<void> {
	seed();
	const doctor = doctorOutput();
	const chrome = process.env.SHIPFR_SCREENSHOT_CHROME;
	const browser = await chromium.launch(
		chrome === undefined
			? { channel: "chrome", headless: true }
			: { executablePath: chrome, headless: true },
	);
	const files = new Map<string, Buffer>();
	try {
		for (const theme of THEMES) {
			const shots = await captureApp(browser, theme);
			for (const shot of APP_SHOTS) {
				const { png, url } = shots.get(shot.name) as { png: Buffer; url: string };
				const html = framePage(theme, shot.viewport.width, url, appContent(png));
				files.set(
					`${shot.name}-${theme}.webp`,
					await render(browser, html, `${shot.name}-${theme}`),
				);
			}
			const terminal = terminalContent("shipfr mcp doctor --client claude-code", doctor);
			const html = framePage(theme, 880, "~/atlas", terminal);
			files.set(`mcp-doctor-${theme}.webp`, await render(browser, html, `mcp-doctor-${theme}`));
		}
	} finally {
		await browser.close();
	}
	mkdirSync(out, { recursive: true });
	for (const [name, bytes] of files) {
		writeFileSync(join(out, name), bytes);
		process.stdout.write(`${join(out, name)}  ${Math.round(bytes.length / 1024)} KB\n`);
	}
}

try {
	await main();
} finally {
	spawnSync(process.execPath, [bin, "service", "stop"], { cwd: home, env, encoding: "utf8" });
	rmSync(home, { recursive: true, force: true });
}
