import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { ARRIVAL_MS } from "../../../test/file-events.ts";
import { bindTestPort } from "../../../test/ports.ts";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, privateCookie, sealCookie, shows } from "./web-harness.ts";

// ADR 0033, SHIP-346.3: the names you go by and where you were in each project are sealed with browser.key before
// they go in a cookie, which the browser sends to every server on 127.0.0.1. In a real Chrome against the built
// binary: the old plain cookies are sealed once and cleared, nothing private shows in any cookie, a sealed value that
// doesn't open reads as absent, and a second user's server on 127.0.0.1 receives nothing it can read.

type M = ReturnType<typeof machine>;

/** Atlas as the places keep it: the last 16 letters and digits of its UID. */
const TAG = "8000000000000001";
/** What no cookie may show in the clear: the project's tag, an issue ref, the names, the project's name. */
const PRIVATE = [TAG, "ATL-", "dana", "Dana", "Atlas"];

async function setup(colorScheme: "light" | "dark"): Promise<{
	m: M;
	origin: string;
	context: BrowserContext;
	page: Page;
}> {
	const m = machine();
	const atlas = m.project("atlas");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	const { address } = await startService(m);
	const context = await (browser as Browser).newContext({
		viewport: { width: 1440, height: 700 },
		colorScheme,
	});
	onTestFinished(() => context.close());
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	onTestFinished(() => expect(errors, "page errors").toStrictEqual([]));
	return { m, origin: address, context, page };
}

/** Every cookie this browser keeps for 127.0.0.1, as `name=value`. */
async function allCookies(context: BrowserContext): Promise<string> {
	return (await context.cookies()).map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
}

describe.skipIf(browser === null)("the web app's private cookies (ADR 0033)", () => {
	it.each(["light", "dark"] as const)(
		"seals the old plain cookies once, keeps every change sealed, and still goes back to where you were (%s)",
		async (scheme) => {
			const { m, origin, context, page } = await setup(scheme);
			// As a build before ADR 0033 left them.
			await context.addCookies([
				{ name: "shipfr_me", value: "dana", url: origin },
				{ name: "shipfr_recent_views", value: `1|${TAG}:::::state=todo`, url: origin },
			]);
			await page.goto(`${origin}/projects/ATL`);
			// The place opens from the plain cookie, which is then sealed under its new name and cleared.
			await page.waitForURL(`${origin}/projects/ATL?state=todo`);
			await page.waitForSelector('[data-issue="ATL-42"]');
			await expect
				.poll(async () => (await context.cookies()).map((cookie) => cookie.name).sort(), {
					timeout: ARRIVAL_MS,
				})
				.toStrictEqual(["shipfr_me_sealed", "shipfr_recent_views_sealed"]);
			expect(await privateCookie(context, m.data, "shipfr_me")).toBe("dana");

			// Using the board: an issue opened over the list, then another filter.
			await page.click('[data-issue="ATL-42"]');
			await page.waitForURL(`${origin}/projects/ATL/issues/ATL-42?state=todo`);
			await expect
				.poll(async () => (await privateCookie(context, m.data, "shipfr_recent_views")) ?? "", {
					timeout: ARRIVAL_MS,
				})
				.toContain(`${TAG}::ATL-42:`);
			await page.goto(`${origin}/projects/ATL?state=in_progress`);
			await page.waitForSelector('[data-issue="ATL-31"]');
			await expect
				.poll(async () => (await privateCookie(context, m.data, "shipfr_recent_views")) ?? "", {
					timeout: ARRIVAL_MS,
				})
				.toMatch(/state=in_progress$/);
			const cookies = await allCookies(context);
			for (const text of PRIVATE) expect(cookies).not.toContain(text);
			for (const cookie of await context.cookies()) {
				if (cookie.name.endsWith("_sealed")) {
					expect(cookie.value).toMatch(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
					expect(cookie).toMatchObject({ path: "/", sameSite: "Strict", httpOnly: false });
				}
			}
			expect(await js(page, `document.querySelector("[data-private-memory]") === null`)).toBe(true);

			// The next page goes back to the list as left.
			await page.goto(`${origin}/projects/ATL`);
			await page.waitForURL(`${origin}/projects/ATL?state=in_progress`);
			await page.waitForSelector('[data-issue="ATL-31"]');
			const found = await axeViolations(page);
			expect(found.map((violation) => violation.rule)).toStrictEqual([]);
		},
	);

	it("reads a cookie sealed with another key, or damaged, as absent, and clears it (AC-3)", async () => {
		const { m, origin, context, page } = await setup("light");
		// The key the page gets: made now, so the test seals with another one.
		await page.goto(`${origin}/projects/ATL`);
		await page.waitForSelector('[data-issue="ATL-42"]');
		await page.goto("about:blank");
		await context.clearCookies();
		await context.addCookies([
			{
				name: "shipfr_recent_views_sealed",
				value: sealCookie(
					m.data,
					"shipfr_recent_views",
					`1|${TAG}::ATL-999:::state=todo`,
					randomBytes(32),
				),
				url: origin,
			},
			{
				name: "shipfr_me_sealed",
				value: "v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
				url: origin,
			},
		]);
		await page.goto(`${origin}/projects/ATL`);
		await page.waitForSelector('[data-issue="ATL-42"]');
		// Nothing to go back to: the plain address shows the list.
		expect(new URL(page.url()).pathname).toBe("/projects/ATL");
		expect(new URL(page.url()).search).toBe("");
		await expect
			.poll(async () => (await context.cookies()).map((cookie) => cookie.name), {
				timeout: ARRIVAL_MS,
			})
			.not.toContain("shipfr_me_sealed");
		// The list's place is kept afresh, sealed with the right key.
		await expect
			.poll(async () => (await privateCookie(context, m.data, "shipfr_recent_views")) ?? "", {
				timeout: ARRIVAL_MS,
			})
			.toMatch(new RegExp(`^1\\|${TAG}:`));
		expect(await privateCookie(context, m.data, "shipfr_recent_views")).not.toContain("ATL-999");
	});

	it("keeps the preferences for the page only when browser.key can't be used, and says so", async () => {
		const { m, origin, context, page } = await setup("dark");
		// A folder where the key would be: never used or replaced.
		mkdirSync(join(m.data, "browser.key"));
		await context.addCookies([
			{ name: "shipfr_recent_views", value: `1|${TAG}:::::state=todo`, url: origin },
		]);
		await page.goto(`${origin}/projects/ATL`);
		await page.waitForURL(`${origin}/projects/ATL?state=todo`);
		await shows(page, `document.querySelector("[data-private-memory]") !== null`);
		expect(
			await js<string>(page, `document.querySelector("[data-private-memory]").title`),
		).toContain("browser.key is not a regular file");
		// The old plain cookie was read (the page went back to the list as left) and cleared, so no server on the host
		// receives it; no sealed cookie is written.
		await expect
			.poll(async () => (await context.cookies()).map((cookie) => cookie.name), {
				timeout: ARRIVAL_MS,
			})
			.toStrictEqual([]);
	});

	const secondUser = noSecondUser();
	it.skipIf(secondUser !== undefined)(
		`gives a second user's server on 127.0.0.1 no project tag, issue ref or name in any cookie (AC-2)${secondUser ? `: ${secondUser}` : ""}`,
		async () => {
			const { m, origin, context, page } = await setup("light");
			await context.addCookies([{ name: "shipfr_me", value: "dana", url: origin }]);
			await page.goto(`${origin}/projects/ATL?state=todo`);
			await page.waitForSelector('[data-issue="ATL-42"]');
			await page.click('[data-issue="ATL-42"]');
			await page.waitForURL(`${origin}/projects/ATL/issues/ATL-42?state=todo`);
			await expect
				.poll(async () => (await privateCookie(context, m.data, "shipfr_recent_views")) ?? "", {
					timeout: ARRIVAL_MS,
				})
				.toContain("ATL-42");
			expect(await privateCookie(context, m.data, "shipfr_me")).toBe("dana");

			// Another user's server on this machine, which the owner's browser visits.
			const { port, requests } = await secondUserServer();
			await page.goto(`http://127.0.0.1:${port}/`);
			await expect.poll(() => requests.length, { timeout: ARRIVAL_MS }).toBeGreaterThan(0);
			const cookie = /^cookie: (.*)$/im.exec(requests.join("\n"))?.[1] ?? "";
			expect(cookie).toContain("shipfr_me_sealed=v1.");
			expect(cookie).toContain("shipfr_recent_views_sealed=v1.");
			for (const text of PRIVATE) expect(cookie).not.toContain(text);

			// Nor can that user ask the owner's service for the key.
			const key = spawnSync(
				"unshare",
				[...AS_SECOND_USER, "curl", "-s", "-w", "\n%{http_code}", `${origin}/v1/web/key`],
				{ encoding: "utf8", cwd: "/" },
			);
			expect(key.stdout).toMatch(/"reason":"owner".*\n403$/s);
		},
	);
});

const AS_SECOND_USER = [
	"--user",
	"--map-users=auto",
	"--map-groups=auto",
	"--setuid",
	"1000",
	"--setgid",
	"1000",
	"--",
];

/** Why there is no second user to run a server as here; undefined when there is (PR 241's way). */
function noSecondUser(): string | undefined {
	if (process.platform !== "linux") return "the second user is made with Linux's unshare";
	for (const tool of ["python3", "curl"]) {
		if (spawnSync(tool, ["--version"]).status !== 0) return `${tool} is not installed`;
	}
	const id = spawnSync("unshare", [...AS_SECOND_USER, "id", "-u"], { encoding: "utf8", cwd: "/" });
	if (id.status !== 0 || id.stdout.trim() !== "1000") {
		return `unshare --map-users=auto can't make a second user: ${(id.stderr || String(id.error)).trim()}`;
	}
	return undefined;
}

/** A plain HTTP server the second user runs on a test port, printing each request's head. */
const SERVER = `
import socket, sys
server = socket.socket()
server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
try:
    server.bind(("127.0.0.1", int(sys.argv[1])))
except OSError:
    print("taken", flush=True)
    sys.exit(3)
server.listen(8)
print("listening", flush=True)
while True:
    client, _ = server.accept()
    head = b""
    while b"\\r\\n\\r\\n" not in head:
        chunk = client.recv(65536)
        if not chunk:
            break
        head += chunk
    print("REQUEST " + head.decode("latin-1").replace("\\r\\n", "\\n").replace("\\n", " | "), flush=True)
    client.sendall(b"HTTP/1.1 200 OK\\r\\nContent-Type: text/plain\\r\\nContent-Length: 5\\r\\nConnection: close\\r\\n\\r\\nhello")
    client.close()
`;

async function secondUserServer(): Promise<{ port: number; requests: string[] }> {
	return bindTestPort(
		(port) =>
			new Promise<{ port: number; requests: string[] } | undefined>((resolve, reject) => {
				const child: ChildProcess = spawn(
					"unshare",
					[...AS_SECOND_USER, "python3", "-I", "-c", SERVER, String(port)],
					{ cwd: "/", stdio: ["ignore", "pipe", "pipe"] },
				);
				const requests: string[] = [];
				let out = "";
				child.stdout?.setEncoding("utf8");
				child.stdout?.on("data", (chunk: string) => {
					out += chunk;
					let at = out.indexOf("\n");
					while (at !== -1) {
						const line = out.slice(0, at);
						out = out.slice(at + 1);
						if (line === "listening") {
							onTestFinished(() => {
								child.kill("SIGKILL");
							});
							resolve({ port, requests });
						} else if (line === "taken") resolve(undefined);
						else if (line.startsWith("REQUEST "))
							requests.push(line.slice(8).replaceAll(" | ", "\n"));
						at = out.indexOf("\n");
					}
				});
				child.once("error", reject);
				child.once("exit", (code) => {
					if (code !== 3 && code !== null)
						reject(new Error(`the second user's server ended (${code})`));
				});
			}),
	);
}
