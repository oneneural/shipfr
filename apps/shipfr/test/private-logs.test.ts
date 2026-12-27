import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import type { ShipfrApi } from "@shipfr/contracts";
import { runService, type WatchFolders } from "@shipfr/service";
import {
	createServiceFiles,
	createServiceSettings,
	nodeFolderGuard,
	watchProjectFolders,
} from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { bindTestPort, portRefused, portUnavailable, testPorts } from "../../../test/ports.ts";
import { expectPrivate } from "../../../test/private.ts";
import { createLogFunnel, createServing, main } from "../src/compose.ts";
import { createServiceControl } from "../src/service-control.ts";
import { machine, VERSION } from "./harness.ts";
import { GITHUB_TOKEN, PRIVATE_KEY_BLOCK } from "./secret-values.ts";
import {
	alive,
	bin,
	serveOnTestPort,
	serviceFiles,
	shipfr,
	startLogged,
	startService,
	until,
} from "./service-harness.ts";

// SHIP-346.5, ADR 0033 (private logs): every line ShipFR logs goes through one funnel. Each logging path is driven with
// a planted body, a code block, a GitHub token, a private key block and the live service token (joined from parts at
// run time, secret-values.ts), and none of them reaches service.log or MCP's stderr (AC-1). An uncaught exception and
// an unhandled rejection reach the log as one bounded, redacted line each (AC-2).

type M = ReturnType<typeof machine>;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
});

const join_ = (...parts: string[]): string => parts.join("");
/** A line of a body a person wrote, and a code block: neither is ever logged. */
const BODY_MARK = join_("planted-", "body-", "7f3a9c");
const CODE_MARK = join_("PLANTED_", "CODE_", "42");
const CODE_BLOCK = ["```sh", `export ${CODE_MARK}=$(cat ~/.ssh/id_ed25519)`, "```"].join("\n");
/** Lines of the private key block's body, which a header-only mask would leave. */
const KEY_BODY = PRIVATE_KEY_BLOCK.split("\n").slice(1, 3);

function planted(token: string): string {
	return [
		`${BODY_MARK}: the body of an issue.`,
		CODE_BLOCK,
		GITHUB_TOKEN,
		PRIVATE_KEY_BLOCK,
		token,
	].join("\n");
}

/**
 * The planted secrets and the token, as ShipFR's own messages could carry them (a path, an OS error): the funnel
 * masks them. A body or a code block never reaches a message: callers pass none, and a parser's error loses its own.
 */
function secrets(token: string): string {
	return [`a failure with ${GITHUB_TOKEN}`, PRIVATE_KEY_BLOCK, `and ${token}`].join("\n");
}

/** Which planted values `text` shows, by name: none, for a private log. */
function leaks(text: string, token: string): string[] {
	const values: Record<string, string> = {
		body: BODY_MARK,
		code: CODE_MARK,
		github_token: GITHUB_TOKEN,
		private_key_line_1: KEY_BODY[0] ?? "",
		private_key_line_2: KEY_BODY[1] ?? "",
		service_token: token,
	};
	return Object.entries(values)
		.filter(([, value]) => value !== "" && text.includes(value))
		.map(([name]) => name);
}

/** A timestamp, the code and at most 500 characters of message and an ellipsis: no line is longer. */
const LINE_MAX = "2026-12-08T00:00:00.000Z ".length + "activity: ".length + 501;

/** How long a service may take to stop or exit on a loaded machine. */
const EXIT_MS = 30_000;

function longLines(text: string): string[] {
	return text.split("\n").filter((line) => Array.from(line).length > LINE_MAX);
}

describe("service.log (AC-1)", () => {
	it("keeps out a planted body, code block, secret and the live token, whatever the requests carry", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const service = await startService(m);
		await startLogged(m, service);
		const token = serviceFiles(m).read()?.token ?? "";
		// The read token (ADR 0035) is held like the token: planted and sent, it never reaches the log either.
		const readToken = serviceFiles(m).read()?.read_token ?? "";
		expect(readToken).not.toBe("");
		const text = `${planted(token)}\n${readToken}`;
		const post = (method: string, body: string, headers: Record<string, string> = {}) =>
			fetch(`${service.address}/v1/${method}`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
					...headers,
				},
				body,
			}).then((response) => response.text());

		const create = { scope: { cwd: atlas }, title: `Planted ${GITHUB_TOKEN}`, body: text };
		// Refused for its secret, then written with allow_secret, then edited and searched for.
		expect(await post("createIssue", JSON.stringify(create))).toContain("content.secret");
		expect(await post("createIssue", JSON.stringify({ ...create, allow_secret: true }))).toContain(
			'"ok":true',
		);
		await post("search", JSON.stringify({ scope: { cwd: atlas }, query: text }));
		// A body that isn't JSON, an input of the wrong shape, an unknown route and a token in a URL.
		await post("createIssue", `{"title": ${JSON.stringify(text)}, `);
		await post("createIssue", JSON.stringify({ scope: { cwd: atlas }, title: { text } }));
		await post(`nope?token=${encodeURIComponent(token)}`, JSON.stringify({ text }));
		await post(`nope?read_token=${encodeURIComponent(readToken)}`, JSON.stringify({ text }));
		await post("createIssue", JSON.stringify(create), { authorization: `Bearer ${readToken}` });
		// A browser request with no token, a planted Origin and body.
		await fetch(`${service.address}/v1/listIssues`, {
			method: "POST",
			headers: { origin: `http://${GITHUB_TOKEN}.example`, "content-type": "application/json" },
			body: JSON.stringify({ scope: { cwd: atlas }, text }),
		});
		// A malformed issue file holding all of it, read through the service.
		writeFileSync(
			join(atlas, ".shipfr", "issues", "ATL-99-planted.md"),
			`---\ntitle: [${GITHUB_TOKEN}\nkey: ${token}\n  bad: indent\n---\n${text}\n`,
		);
		expect(shipfr(["issue", "list", "--json"], atlas, m).code).toBe(0);
		expect(shipfr(["service", "stop"], atlas, m).code).toBe(0);
		await until(() => !alive(service.pid), EXIT_MS);

		const { log } = serviceFiles(m);
		const written = readFileSync(log, "utf8");
		expect(written).toContain("service: started at");
		expect(written).toMatch(/service: stopped: asked to stop\n$/);
		expect(leaks(written, token)).toStrictEqual([]);
		expect(written).not.toContain(readToken);
		expect(longLines(written)).toStrictEqual([]);
		await expectPrivate(log, 0o600, nodeFolderGuard.read);
	});

	it("masks what each logging path is handed: the run, the owner check and the watcher", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const lines: string[] = [];
		const logs = createLogFunnel((text) => lines.push(text));
		const files = createServiceFiles(m.data);
		let live = "";

		// runService: settling and watching that fail with the planted text, and an owner check that fails with it once
		// the live token is known.
		const run = await bindTestPort(async (port) => {
			const result = await runService({
				api: {} as ShipfrApi,
				files,
				port,
				idleMs: 60_000,
				version: VERSION,
				pid: process.pid,
				log: logs.service,
				hold: (credential) => {
					live = credential;
					logs.hold(credential);
				},
				// A parser's error quotes what it read (the body, a code block): its message is left out.
				recover: () => Promise.reject(new SyntaxError(`Unexpected token in ${planted(live)}`)),
				watching: {
					start: () => Promise.reject(new Error(`watch: ${secrets(live)}`)),
					settled: () => Promise.resolve(),
					close: () => Promise.resolve(),
				},
				ownerCheck: () => Promise.resolve({ kind: "failed", cause: secrets(live) }),
			});
			return result.kind === "failed" &&
				(portUnavailable(result.error.details?.reason) || portRefused(result.error.message))
				? undefined
				: result;
		});
		if (run.kind !== "started") throw new Error(run.kind);
		cleanups.push(async () => {
			run.stop("asked");
			await run.stopped;
		});
		expect(live).toHaveLength(43);
		const refused = await fetch(`${run.status.address}/v1/workspace`, {
			method: "POST",
			headers: { authorization: `Bearer ${live}` },
		});
		expect(refused.status).toBe(403);
		run.stop("asked");
		await run.stopped;

		// The watcher: a folder watcher that fails with the planted text, through the service the app composes.
		const sends: ((hint: Parameters<Parameters<WatchFolders>[1]>[0]) => void)[] = [];
		const folders: WatchFolders = (root, onHint) => {
			sends.push(onHint);
			return watchProjectFolders(root, () => undefined);
		};
		const env = { HOME: m.home, SHIPFR_HOME: m.data };
		const control = createServiceControl({
			files,
			settings: createServiceSettings(m.data),
			version: VERSION,
			env,
			pid: process.pid,
			serving: createServing(
				{ env, platform: process.platform, home: m.home, watch: { folders } },
				logs.service,
			),
			log: logs.service,
			hold: logs.hold,
			alive: () => false,
		});
		await serveOnTestPort(control);
		cleanups.push(async () => {
			await control.stop();
		});
		await until(() => sends.length > 0);
		const token = serviceFiles(m).read()?.token ?? "";
		sends.at(-1)?.({ kind: "failed", message: secrets(token) });
		await until(() => lines.some((line) => line.includes("watching again")));
		await control.stop();

		const written = lines.join("");
		expect(written).toContain("service: could not settle interrupted writes: (SyntaxError)");
		expect(written).toContain(
			"service: could not watch the projects: watch: a failure with [redacted:github_token]",
		);
		expect(written).toMatch(/owner: check failed after \d+ ms: /);
		expect(written).toContain("[redacted:github_token]");
		expect(written).toContain("[redacted:private_key]");
		expect(written).toContain("[redacted:shipfr_credential]");
		expect(written).toContain(`watch: ${atlas}: `);
		expect(leaks(written, live)).toStrictEqual([]);
		expect(leaks(written, token)).toStrictEqual([]);
		expect(longLines(written)).toStrictEqual([]);
		// One line per call: what was handed in several lines stays one.
		expect(lines.every((line) => line.indexOf("\n") === line.length - 1)).toBe(true);
	});
});

/**
 * `shipfr mcp start` in `cwd`, fed every line of `input`; once each request (`id`) of `answered` has its answer, its
 * stdin is closed and it exits. Its stdout and stderr.
 */
function mcpSession(
	m: M,
	cwd: string,
	input: readonly string[],
	answered: readonly number[],
): Promise<{ stdout: string; stderr: string; code: number | null }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [bin, "mcp", "start", "--actor", "dana"], {
			cwd,
			env: childEnv({ PATH: process.env.PATH, HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1" }),
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
			const ids = new Set(
				stdout
					.split("\n")
					.filter((line) => line.startsWith("{"))
					.map((line) => (JSON.parse(line) as { id?: unknown }).id),
			);
			if (answered.every((id) => ids.has(id))) child.stdin.end();
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.on("error", reject);
		child.on("close", (code) => resolve({ stdout, stderr, code }));
		cleanups.push(() => {
			if (child.exitCode === null) child.kill("SIGKILL");
		});
		child.stdin.write(input.map((line) => `${line}\n`).join(""));
	});
}

describe("MCP's stderr (AC-1)", () => {
	it("keeps out a planted body, code block, secret and the live token, from bad lines and bad calls", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const service = await startService(m);
		const token = serviceFiles(m).read()?.token ?? "";
		const readToken = serviceFiles(m).read()?.read_token ?? "";
		expect(readToken).not.toBe("");
		const text = `${planted(token)}\n${readToken}`;
		const call = (id: number, name: string, args: Record<string, unknown>): string =>
			JSON.stringify({
				jsonrpc: "2.0",
				id,
				method: "tools/call",
				params: { name, arguments: args },
			});
		const session = await mcpSession(
			m,
			atlas,
			[
				JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "initialize",
					params: {
						protocolVersion: "2025-06-18",
						capabilities: {},
						clientInfo: { name: "test", version: "0" },
					},
				}),
				JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
				// A line that isn't JSON, and JSON that isn't a message: the transport's errors quote them.
				`{"not json": ${JSON.stringify(text)}`,
				JSON.stringify({ text }),
				call(2, "issue_create", { title: "Planted", body: text, project: "NOPE" }),
				call(3, "issue_create", { title: "Planted", body: text }),
				call(4, "search", { query: text }),
				call(5, "issue_show", { ref: text }),
			],
			[1, 2, 3, 4, 5],
		);
		expect(session.stdout).toContain('"id":5');
		expect(session.stderr).toContain("shipfr mcp: session ");
		expect(session.stderr).toContain("shipfr mcp: (ZodError)\n");
		expect(leaks(session.stderr, token)).toStrictEqual([]);
		expect(session.stderr).not.toContain(readToken);
		expect(longLines(session.stderr)).toStrictEqual([]);
		expect(shipfr(["service", "stop"], atlas, m).code).toBe(0);
		await until(() => !alive(service.pid), EXIT_MS);
		const logged = readFileSync(serviceFiles(m).log, "utf8");
		expect(leaks(logged, token)).toStrictEqual([]);
		expect(logged).not.toContain(readToken);
	});
});

/** The preload, as a file URL: Node on Windows takes no `D:\` path for `--import`. */
const preload = new URL("./crash-log-preload.ts", import.meta.url).href;

describe("an uncaught error (AC-2)", () => {
	for (const kind of ["exception", "rejection"] as const) {
		it(`reaches service.log as one bounded, redacted line: an unhandled ${kind}`, async () => {
			const m = machine();
			const service = await startService(m, {
				NODE_OPTIONS: `--import=${preload}`,
				SHIPFR_TEST_THROW: kind,
			});
			const token = serviceFiles(m).read()?.token ?? "";
			writeFileSync(join(m.data, "throw-now"), "");
			// The preload polls for the file, then the process logs and exits: slower on a loaded machine.
			await until(() => !alive(service.pid), EXIT_MS);

			const written = readFileSync(serviceFiles(m).log, "utf8");
			const crashes = written.split("\n").filter((line) => line.includes(" crash: "));
			expect(crashes).toHaveLength(1);
			const [line = ""] = crashes;
			expect(line).toMatch(
				kind === "exception"
					? /^\S+Z crash: uncaught exception at crash-log-preload\.ts:\d+.*: a crash\\n\[redacted:github_token\]\\n\[redacted:private_key\]\\ntoken \[redacted:shipfr_credential\] \(TypeError\)$/
					: /^\S+Z crash: unhandled rejection at crash-log-preload\.ts:\d+.*: a crash\\n\[redacted:github_token\]\\n\[redacted:private_key\]\\ntoken \[redacted:shipfr_credential\] \(RangeError\)$/,
			);
			expect(leaks(written, token)).toStrictEqual([]);
			expect(longLines(written)).toStrictEqual([]);
			// Node printed nothing of its own: no stack, no source line.
			expect(written).not.toMatch(/^\s+at /m);
			expect(written).not.toContain("throw new TypeError");
		});
	}
});

/**
 * Starts a service with the preload in console mode on the first of `ports` that it can bind, has it write as a
 * library would, and checks every line it logged is masked, bounded and one line.
 */
async function consoleThroughFunnel(m: M, ports?: readonly number[]): Promise<void> {
	const service = await startService(
		m,
		{ NODE_OPTIONS: `--import=${preload}`, SHIPFR_TEST_THROW: "console" },
		bin,
		ports,
	);
	const token = serviceFiles(m).read()?.token ?? "";
	const { log } = serviceFiles(m);
	writeFileSync(join(m.data, "throw-now"), "");
	await until(() => readFileSync(log, "utf8").includes(" warning: "), EXIT_MS);
	expect(shipfr(["service", "stop"], m.home, m).code).toBe(0);
	await until(() => !alive(service.pid), EXIT_MS);

	const written = readFileSync(log, "utf8");
	const masked =
		"a crash\\n[redacted:github_token]\\n[redacted:private_key]\\ntoken [redacted:shipfr_credential]";
	expect(written).toContain(` console: library: ${masked} (Error)\n`);
	expect(written).toContain(
		" console: {\\n  key: '[redacted:github_token]',\\n  token: '[redacted:shipfr_credential]'\\n}\n",
	);
	expect(written).toContain(` warning: ${masked} (PlantedWarning)\n`);
	expect(leaks(written, token)).toStrictEqual([]);
	expect(longLines(written)).toStrictEqual([]);
	// Neither the console's nor Node's own printing: no stack line, no `(node:<pid>)` warning.
	expect(written).not.toMatch(/^\s+at /m);
	expect(written).not.toContain("(node:");
	// One service wrote it: each line once.
	expect(written.split(" console: library: ")).toHaveLength(2);
}

describe("output that would bypass the funnel (review r1)", () => {
	it("routes a library's console output and Node's warnings in the service through the funnel", async () => {
		await consoleThroughFunnel(machine());
	});

	it("sends the CLI's error line in the service through the funnel, masked", async () => {
		const m = machine();
		// A data folder whose path holds a secret, with a file where the service's folder goes: the serve fails and
		// its error names the path.
		const data = join(m.home, GITHUB_TOKEN, "data");
		mkdirSync(data, { recursive: true });
		writeFileSync(join(data, "service"), "not a folder\n");
		const lines: string[] = [];
		const raw: string[] = [];
		const output = { write: (text: string) => raw.push(text) > 0 };
		const code = await main({
			argv: ["service", "start", "--foreground"],
			cwd: m.home,
			env: { HOME: m.home, SHIPFR_HOME: data, NO_COLOR: "1" },
			platform: process.platform,
			home: m.home,
			stdout: output,
			stderr: output,
			logs: createLogFunnel((text) => lines.push(text), { mode: "service" }),
		});
		expect(code).not.toBe(0);
		expect(raw).toStrictEqual([]);
		const written = lines.join("");
		expect(written).toMatch(/^\S+Z service: error: .*\[redacted:github_token\]/m);
		expect(written).not.toContain(GITHUB_TOKEN);
		expect(lines.every((line) => line.indexOf("\n") === line.length - 1)).toBe(true);
	});

	it("describes a failed serve through errorText: a malformed registry's words never reach the log", async () => {
		const m = machine();
		mkdirSync(m.data, { recursive: true });
		// JSON that isn't, whose parser message would quote the words around the bad token (review r2).
		writeFileSync(join(m.data, "config.json"), `{"home": "/h", "note": ${BODY_MARK} my words}\n`);
		const lines: string[] = [];
		const raw: string[] = [];
		const output = { write: (text: string) => raw.push(text) > 0 };
		const code = await main({
			argv: ["service", "start", "--foreground"],
			cwd: m.home,
			env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1" },
			platform: process.platform,
			home: m.home,
			stdout: output,
			stderr: output,
			logs: createLogFunnel((text) => lines.push(text), { mode: "service" }),
		});
		expect(code).not.toBe(0);
		expect(raw).toStrictEqual([]);
		const written = lines.join("");
		expect(written).toMatch(
			/ service: error: \(PortFailure, store\.registry_invalid; SyntaxError\) in \S*config\.json/,
		);
		expect(written).not.toContain(BODY_MARK);
		expect(written).not.toContain("my words");
	});

	it("writes MCP's crash line in its own form and exits 1", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		// A running service, so the MCP server doesn't start one as it begins (the harness stops this one).
		await startService(m);
		const exited = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
			const child = spawn(process.execPath, [bin, "mcp", "start", "--actor", "dana"], {
				cwd: atlas,
				env: childEnv({
					PATH: process.env.PATH,
					HOME: m.home,
					SHIPFR_HOME: m.data,
					NO_COLOR: "1",
					NODE_OPTIONS: `--import=${preload}`,
					SHIPFR_TEST_THROW: "exception",
				}),
			});
			let stderr = "";
			child.stderr.on("data", (chunk: Buffer) => {
				stderr += chunk.toString("utf8");
			});
			child.on("error", reject);
			child.on("close", (code) => resolve({ code, stderr }));
			cleanups.push(() => {
				if (child.exitCode === null) child.kill("SIGKILL");
			});
		});
		expect(exited.code).toBe(1);
		const crashes = exited.stderr.split("\n").filter((line) => line.includes("crash:"));
		expect(crashes).toHaveLength(1);
		expect(crashes[0]).toMatch(
			/^shipfr crash: uncaught exception at crash-log-preload\.ts:\d+.*: a crash\\n\[redacted:github_token\]\\n\[redacted:private_key\]\\ntoken none \(TypeError\)$/,
		);
		expect(leaks(exited.stderr, "")).toStrictEqual([]);
		expect(exited.stderr).not.toMatch(/^\s+at /m);
	});
});

describe("a start that moves past a taken port (review r2)", () => {
	it("leaves throw-now to the service that holds the token: a child that lost its port never acts", async () => {
		const held = await bindTestPort(
			(port) =>
				new Promise<{ server: Server; port: number } | undefined>((resolve, reject) => {
					const server = createServer();
					server.once("error", (error: NodeJS.ErrnoException) =>
						error.code === "EADDRINUSE" ? resolve(undefined) : reject(error),
					);
					server.listen(port, "127.0.0.1", () => resolve({ server, port }));
				}),
		);
		cleanups.push(() => new Promise<void>((resolve) => held.server.close(() => resolve())));
		// The held port first: the first child fails to listen, and the harness starts another on the next port.
		await consoleThroughFunnel(machine(), [
			held.port,
			...testPorts().filter((port) => port !== held.port),
		]);
	});
});
