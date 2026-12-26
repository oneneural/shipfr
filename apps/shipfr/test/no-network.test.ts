import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope, ServiceStatus, WebOpen } from "@shipfr/contracts";
import type { Browser } from "playwright-core";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-13.7 (SHIP-59, SHIP-70): no code path of ShipFR reaches beyond this machine. Every `shipfr` process here (the
// CLI, the service it starts, the MCP server) loads network-guard.ts through NODE_OPTIONS, which records and refuses
// any connection, UDP send or DNS lookup that isn't loopback; the browser's requests are watched in Chrome. The
// fixtures carry what would tempt a renderer or a link checker: remote images, links, autolinks, raw HTML and CSS.
// release:smoke proves the other half, that the installed package works with the network denied (docs/releasing.md).

/** The guard every process loads, as a file URL: Node on Windows takes no `D:\` path for `--import`. */
const guard = new URL("./network-guard.ts", import.meta.url).href;
/** What every call of this app to its service goes through, over node:http and not `fetch` (SHIP-513). */
const ownFetch = new URL("../src/local-client.ts", import.meta.url).href;
const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";

const REMOTE = `![pixel](https://example.com/pixel.png) ![logo][logo]

<img src="https://example.com/raw.png"> <script src="https://example.com/x.js"></script>
<iframe src="https://example.com/frame"></iframe> <link rel="stylesheet" href="https://example.com/s.css">
<video src="https://example.com/v.mp4" autoplay></video> <audio src="//example.com/a.mp3" autoplay></audio>
<style>@import url("https://example.com/i.css"); body { background: url(https://example.com/bg.png) }</style>

Visit https://shipfr.dev/docs, <https://example.com/auto>, www.example.com and [a page](https://example.com/page).

[logo]: https://example.com/logo.png
`;

const DOC = `---
title: Remote content
owner: docs
---
# Remote content

How the remote content guide reads. ${REMOTE}`;

const ISSUE = `---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000101"
id: "ATL-101"
project_uid: "${ATLAS_UID}"
title: "Render remote content safely"
status: todo
documents:
  - docs/remote.md
created_at: "2026-11-29T10:05:00Z"
---
The remote content issue. ${REMOTE}`;

/** A machine with Atlas, a mounted `docs` folder holding the remote-content doc, and an issue that links it. */
function remoteAtlas(): { m: Machine; atlas: string; env: Record<string, string>; log: string } {
	const m = machine();
	const atlas = m.project("atlas");
	mkdirSync(join(atlas, "docs"));
	writeFileSync(join(atlas, "docs", "remote.md"), DOC);
	writeFileSync(join(atlas, ".shipfr", "issues", "ATL-101-render-remote-content.md"), ISSUE);
	const log = join(m.root, "network.log");
	const env = { NODE_OPTIONS: `--import ${guard}`, SHIPFR_NETWORK_LOG: log };
	return { m, atlas, env, log };
}

/** The guard's log: which processes loaded it, and every attempt it refused. */
function guardLog(log: string): { loaded: Set<number>; attempts: string[] } {
	const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n") : [];
	return {
		loaded: new Set(
			lines.filter((l) => l.startsWith("loaded ")).map((l) => Number(l.split(" ")[1])),
		),
		attempts: lines.filter((l) => l.startsWith("attempt ")),
	};
}

function ok(run: { code: number | null; stdout: string; stderr: string }, what: string): void {
	if (run.code !== 0) throw new Error(`${what}: exit ${run.code}\n${run.stdout}\n${run.stderr}`);
}

describe("no outbound requests (SHIP-13.7)", () => {
	it("the guard catches this app's own calls, fetch, http, https, net, tls, DNS and UDP, and lets loopback through", () => {
		const log = join(machine().root, "guard.log");
		const script = `
			import http from "node:http"; import https from "node:https"; import net from "node:net";
			import tls from "node:tls"; import dns from "node:dns"; import dgram from "node:dgram";
			import { localFetch } from ${JSON.stringify(ownFetch)};
			const failed = (start) => new Promise((done) => { const t = setTimeout(() => done("timeout"), 3000);
				start((code) => { clearTimeout(t); done(code); }); });
			const out = [];
			out.push(await fetch("http://192.0.2.1/").then(() => "ok", (e) => e.cause?.code));
			out.push(await failed((done) => http.get("http://192.0.2.1/x").on("error", (e) => done(e.code))));
			out.push(await failed((done) => https.get("https://example.com/").on("error", (e) => done(e.code))));
			out.push(await failed((done) => net.connect(80, "192.0.2.1").on("error", (e) => done(e.code))));
			out.push(await failed((done) => tls.connect(443, "192.0.2.2").on("error", (e) => done(e.code))));
			out.push(await failed((done) => dns.lookup("example.com", (e) => done(e?.code))));
			out.push(await dns.promises.resolve4("example.org").then(() => "ok", (e) => e.code));
			out.push(await failed((done) => { const s = dgram.createSocket("udp4");
				s.send("x", 53, "192.0.2.3", (e) => { s.close(); done(e?.code); }); }));
			out.push(await localFetch("http://192.0.2.4/").then(() => "ok", (e) => e.code));
			const server = http.createServer((_, res) => res.end("here")).listen(0, "127.0.0.1", async () => {
				out.push(await (await fetch("http://localhost:" + server.address().port + "/")).text());
				out.push(await (await localFetch("http://127.0.0.1:" + server.address().port + "/")).text());
				server.close(); console.log(JSON.stringify(out)); });`;
		const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
			env: childEnv({
				PATH: process.env.PATH,
				NODE_OPTIONS: `--import ${guard}`,
				SHIPFR_NETWORK_LOG: log,
			}),
			encoding: "utf8",
			timeout: 30_000,
		});
		expect(run.stderr).toBe("");
		// Each way out fails at once, refused or not found (https looks the name up first or not), and loopback answers.
		const out = JSON.parse(run.stdout) as string[];
		expect(out).toHaveLength(11);
		for (const code of out.slice(0, 9)) expect(["ECONNREFUSED", "ENOTFOUND"]).toContain(code);
		expect(out.slice(9)).toStrictEqual(["here", "here"]);
		const { attempts } = guardLog(log);
		for (const target of [
			"tcp 192.0.2.1:80",
			"tcp 192.0.2.2:443",
			"dns.lookup example.com",
			"dns.resolve4 example.org",
			"udp 192.0.2.3",
			"tcp 192.0.2.4:80",
		])
			expect(attempts.some((line) => line.endsWith(target))).toBe(true);
		// https.get to example.com and dns.lookup of it: two attempts at that name.
		expect(attempts.filter((line) => line.includes("example.com")).length).toBe(2);
		expect(attempts.some((line) => line.includes("localhost") || line.includes("127.0.0.1"))).toBe(
			false,
		);
	});

	it("the CLI, the service and the MCP server make none, on docs and issues with remote content", async () => {
		const { m, atlas, env, log } = remoteAtlas();
		const cli = (args: readonly string[]): string => {
			const run = shipfr(args, atlas, m, env);
			ok(run, `shipfr ${args.join(" ")}`);
			return run.stdout;
		};

		// In-process: every command group, the documents and the index included.
		cli(["project", "add"]);
		cli(["project", "list"]);
		cli(["project", "show"]);
		cli(["workspace"]);
		cli(["doc", "mount", "docs"]);
		cli(["doc", "list"]);
		expect(cli(["doc", "show", "docs/remote.md"])).toContain("https://example.com/pixel.png");
		cli(["issue", "list"]);
		expect(cli(["issue", "show", "ATL-101"])).toContain("docs/remote.md");
		cli(["issue", "edit", "ATL-42", "--add-doc", "docs/remote.md"]);
		cli(["issue", "create", "--title", "See https://example.com/new", "--idempotency-key", "nn-1"]);
		expect(cli(["search", "remote", "content"])).toContain("ATL-101");
		cli(["index", "status"]);
		cli(["index", "rebuild"]);
		// Diagnostics (ADR 0033): made here and sent nowhere.
		cli(["diagnostics", "--output", join(m.home, "in-process-diagnostics.json")]);

		// Through the service the CLI starts: the same commands, claims, and the board's address.
		const service = await startService(m, env);
		cli(["issue", "edit", "ATL-42", "--status", "in_progress"]);
		cli(["issue", "claim", "ATL-41", "--actor", "guard-cli"]);
		cli(["issue", "renew", "ATL-41", "--actor", "guard-cli"]);
		cli(["issue", "release", "ATL-41", "--actor", "guard-cli"]);
		cli(["doc", "show", "docs/remote.md"]);
		cli(["search", "example.com"]);
		cli(["open", "--no-browser"]);
		cli(["diagnostics", "--output", join(m.home, "service-diagnostics.json")]);
		const status = JSON.parse(cli(["service", "status", "--json"])) as Envelope<ServiceStatus>;
		expect(status.ok && status.data.requests).toBeGreaterThan(5);

		// MCP: every tool, through the same service.
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [fileURLToPath(new URL("../dist/bin.js", import.meta.url)), "mcp", "start"],
			cwd: atlas,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				SHIPFR_ACTOR: "guard-agent",
				...env,
			}),
			stderr: "pipe",
		});
		const client = new Client({ name: "no-network", version: "0" });
		await client.connect(transport);
		const mcpPid = transport.pid;
		try {
			const call = async (name: string, args: Record<string, unknown> = {}): Promise<unknown> => {
				const result = await client.callTool({ name, arguments: args });
				const envelope = result.structuredContent as unknown as Envelope<unknown>;
				if (!envelope.ok) throw new Error(`${name}: ${JSON.stringify(envelope.error)}`);
				return envelope.data;
			};
			const tools = (await client.listTools()).tools.map((tool) => tool.name).sort();
			expect(tools).toHaveLength(78);
			await call("project_list");
			await call("project_show");
			await call("issue_list");
			await call("issue_ready");
			await call("issue_next");
			const shown = (await call("issue_show", { ref: "ATL-101" })) as {
				issue: { revision: string };
			};
			await call("issue_edit", {
				ref: "ATL-101",
				expected_revision: shown.issue.revision,
				body: `Edited over MCP. ${REMOTE}`,
			});
			await call("issue_create", { title: "From the agent", body: REMOTE });
			await call("issue_claim", { ref: "ATL-43", start: true });
			await call("issue_renew", { ref: "ATL-43" });
			await call("execution_list");
			await call("execution_show", { ref: "ATL-43" });
			await call("execution_resume", { ref: "ATL-43-e1" });
			await call("execution_progress", {
				ref: "ATL-43",
				summary: `Read ${REMOTE}`,
				links: ["https://example.com/page"],
			});
			await call("execution_handoff", {
				ref: "ATL-43",
				done: REMOTE,
				remaining: "R",
				next_step: "N",
				files: ["docs/remote.md"],
			});
			const claimed = (await call("issue_show", { ref: "ATL-43" })) as {
				issue: { revision: string };
			};
			await call("issue_submit", {
				ref: "ATL-43",
				summary: `Done: ${REMOTE}`,
				revision: "4f2a9c1",
				keep_claim: true,
				expected_revision: claimed.issue.revision,
			});
			await call("issue_release", { ref: "ATL-43" });
			await call("doc_list");
			await call("doc_show", { path: "docs/remote.md" });
			await call("doc_links");
			await call("search", { query: "remote content" });
			await call("project_upgrade", { mode: "dry_run" });
		} finally {
			await client.close();
		}

		const { loaded, attempts } = guardLog(log);
		expect(attempts).toStrictEqual([]);
		// The guard ran in the service and the MCP server, not only in the CLI's own processes.
		expect(loaded.has(service.pid)).toBe(true);
		expect(mcpPid !== null && loaded.has(mcpPid)).toBe(true);
		expect(loaded.size).toBeGreaterThan(20);
	});
});

describe.skipIf(browser === null)(
	"the web app makes no request beyond the service (SHIP-13.7)",
	() => {
		it("every request from the issue list, an issue with remote content, the search view and a document page goes to the service", async () => {
			const { m, atlas, env, log } = remoteAtlas();
			ok(shipfr(["project", "add"], atlas, m, env), "project add");
			ok(shipfr(["doc", "mount", "docs"], atlas, m, env), "doc mount");
			const { address, pid } = await startService(m, env);
			const open = JSON.parse(
				shipfr(["open", "--no-browser", "--json"], atlas, m, env).stdout,
			) as Envelope<WebOpen>;
			if (!open.ok) throw new Error(JSON.stringify(open.error));

			const context = await (browser as Browser).newContext({
				viewport: { width: 1440, height: 900 },
			});
			// Every content security policy violation: a blocked request is still one the page tried to make.
			await context.addInitScript(`(() => {
			window.__violations = [];
			document.addEventListener("securitypolicyviolation", (e) =>
				window.__violations.push(e.violatedDirective + " " + e.blockedURI));
		})()`);
			const page = await context.newPage();
			const requests: string[] = [];
			const problems: string[] = [];
			page.on("request", (request) => requests.push(request.url()));
			page.on("console", (message) => {
				if (/Content Security Policy|Refused to/i.test(message.text()))
					problems.push(message.text());
			});
			page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
			const violations = async (): Promise<string[]> => js<string[]>(page, "window.__violations");
			const seen: string[] = [];

			await page.goto(open.data.url);
			await page.waitForSelector('[data-issue="ATL-101"]');
			seen.push(...(await violations()));

			await page.goto(`${address}/projects/ATL/issues/ATL-101`);
			// The article shows the title first and the body once it has loaded: wait for the body (an arrival, not a budget).
			await shows(
				page,
				`document.querySelector("[data-issue-page] article")?.textContent.includes("The remote content issue.")`,
				10_000,
			);
			// Nothing from the body became a fetching element.
			expect(
				await js(
					page,
					`document.querySelectorAll("[data-issue-page] article :is(img, script, iframe, link, video, audio, style, object, embed)").length`,
				),
			).toBe(0);
			seen.push(...(await violations()));

			await page.goto(`${address}/search?q=remote&project=ATL`);
			await page.waitForSelector('[data-hit="docs/remote.md"]');
			await page.waitForSelector('[data-hit="ATL-101"]');
			seen.push(...(await violations()));

			// SHIP-13.5: the document page, its text full of remote content, and the issue that links it.
			await page.goto(`${address}/projects/ATL/docs/docs/remote.md`);
			await page.waitForSelector('[data-linked-issue="ATL-101"]');
			expect(
				await js(page, `document.querySelector("[data-doc-body] article")?.textContent`),
			).toContain("How the remote content guide reads.");
			expect(
				await js(
					page,
					`document.querySelectorAll("[data-doc-page] :is(img, script, iframe, link, video, audio, style, object, embed)").length`,
				),
			).toBe(0);
			expect(
				await js(
					page,
					`[...document.querySelectorAll("[data-linked-issue]")].map((a) => a.dataset.linkedIssue)`,
				),
			).toContain("ATL-101");
			seen.push(...(await violations()));
			await context.close();

			expect(requests.length).toBeGreaterThan(5);
			expect(requests.filter((url) => !url.startsWith(`${address}/`))).toStrictEqual([]);
			expect(seen).toStrictEqual([]);
			expect(problems).toStrictEqual([]);
			const { loaded, attempts } = guardLog(log);
			expect(attempts).toStrictEqual([]);
			expect(loaded.has(pid)).toBe(true);
		});
	},
);
