import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createServiceClient, type SubscriptionEnd } from "@shipfr/client";
import { type Envelope, EVENTS_ROUTE, type ServiceEvent } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { diagnosed } from "../../../test/file-events.ts";
import { machine } from "./harness.ts";
import { alive, bin, serviceFiles, shipfr, startService, until } from "./service-harness.ts";

// SHIP-11.2: the built binary's service streams one event per write made through it, by the CLI or over MCP, and
// `@shipfr/client` follows that stream. Every service started here is stopped after the test (service-harness).
// One test waits for a file event (an arrival check, test/file-events.ts), so the file runs after the rest of the
// suite, one file at a time (vitest.config.ts, project shipfr-watch).

type M = ReturnType<typeof machine>;

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";

const watchers: AbortController[] = [];
const agents: Client[] = [];
afterEach(async () => {
	for (const watcher of watchers.splice(0)) watcher.abort();
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

/** Subscribes to the machine's running service through `@shipfr/client`, and waits until the stream is live. */
async function watch(m: M, cursor?: string) {
	const record = serviceFiles(m).read();
	if (record === null) throw new Error("no service running");
	const client = createServiceClient({ address: record.address, token: record.token });
	const events: ServiceEvent[] = [];
	const controller = new AbortController();
	watchers.push(controller);
	const done: Promise<SubscriptionEnd> = client.subscribe({
		...(cursor === undefined ? {} : { cursor }),
		onEvent: (event) => events.push(event),
		signal: controller.signal,
		retryMs: 50,
	});
	await until(() => events.some((e) => e.type !== "change"));
	const changes = (): Extract<ServiceEvent, { type: "change" }>[] =>
		events.filter((e): e is Extract<ServiceEvent, { type: "change" }> => e.type === "change");
	/** Waits for the stream to hold `count` changes in all, then a moment more to show no other comes. */
	const settle = async (count: number): Promise<void> => {
		await until(() => changes().length >= count);
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect(changes()).toHaveLength(count);
	};
	return { events, changes, settle, done, stop: () => controller.abort() };
}

function json<T>(args: readonly string[], cwd: string, m: M): Envelope<T> {
	return JSON.parse(shipfr([...args, "--json"], cwd, m).stdout) as Envelope<T>;
}

function revisionOf(envelope: Envelope<unknown>, path: readonly string[]): unknown {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return path.reduce<unknown>((v, key) => (v as Record<string, unknown>)[key], envelope.data);
}

describe("the service's event stream", () => {
	it("gets one event per write the CLI makes through the service, with its project, issue, kind and revision", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const fresh = m.folder("dev/fresh");
		await startService(m);
		const watcher = await watch(m);

		const added = json(["project", "add"], atlas, m);
		const created = json(["issue", "create", "--title", "Pack the bags"], atlas, m);
		const edited = json(
			["issue", "edit", "ATL-44", "--status", "review", "--assignee", "dana"],
			atlas,
			m,
		);
		const initialized = json(["project", "add", "--init", "--key", "FRS"], fresh, m);
		// An outside edit, waited for (arrival check). File events come in order, so the service has then had the
		// watcher's hints for its own writes above, which a busy fseventsd delivers a second or more late. Otherwise one
		// could come after the folder moved, and the service would rightly report project.md gone and back.
		appendFileSync(join(atlas, ".shipfr", "issues", "ATL-9-write-the-readme.md"), "\nOutside.\n");
		await diagnosed(() => until(() => watcher.changes().length === 5));
		const outside = json(["issue", "show", "ATL-9"], atlas, m);
		renameSync(atlas, join(m.home, "dev", "atlas-moved"));
		const relocated = json(["project", "relocate"], join(m.home, "dev", "atlas-moved"), m);
		expect(relocated.ok).toBe(true);
		const moved = join(m.home, "dev", "atlas-moved");
		// A stat check (SHIP-13.11) can run between the move and the relocate and rightly report the project gone, then
		// back at its new folder (ADR 0006): two external project.edited, apart from the six changes checked below.
		const gap = (c: { kind: string; origin: string }): boolean =>
			c.kind === "project.edited" && c.origin === "external";
		await diagnosed(() => until(() => watcher.changes().filter((c) => !gap(c)).length >= 6));
		await new Promise((resolve) => setTimeout(resolve, 400));
		const gone = watcher.changes().filter(gap);
		expect(gone.map((c) => [c.project?.path, c.revision === null])).toStrictEqual(
			gone.length === 0
				? []
				: [
						[atlas, true],
						[moved, false],
					],
		);

		const freshUid = revisionOf(initialized, ["project", "uid"]);
		expect(
			watcher
				.changes()
				.filter((c) => !gap(c))
				.map(({ cursor: _c, at: _a, ...rest }) => rest),
		).toStrictEqual([
			{
				type: "change",
				kind: "project.added",
				origin: "shipfr",
				project: { uid: ATLAS_UID, key: "ATL", path: atlas },
				issue: null,
				revision: revisionOf(added, ["project", "descriptor", "revision"]),
				fields: null,
				// The CLI names who adds it, for the activity log (SHIP-314.4).
				actor: userInfo().username,
			},
			{
				type: "change",
				kind: "issue.created",
				origin: "shipfr",
				project: { uid: ATLAS_UID, key: "ATL", path: atlas },
				issue: {
					uid: revisionOf(created, ["issue", "uid"]),
					id: "ATL-44",
					file: "ATL-44-pack-the-bags.md",
					previous_file: null,
				},
				revision: revisionOf(created, ["issue", "revision"]),
				fields: null,
				// The CLI names who creates it, for the activity log (ADR 0024).
				actor: userInfo().username,
			},
			{
				type: "change",
				kind: "issue.edited",
				origin: "shipfr",
				project: { uid: ATLAS_UID, key: "ATL", path: atlas },
				issue: {
					uid: revisionOf(created, ["issue", "uid"]),
					id: "ATL-44",
					file: "ATL-44-pack-the-bags.md",
					previous_file: null,
				},
				revision: revisionOf(edited, ["revision"]),
				fields: ["status", "assignee"],
				// A status change carries the CLI's holder: its actor, the OS user here (SHIP-271.8), and the move
				// (ADR 0024).
				actor: userInfo().username,
				move: { from: "todo", to: "review" },
			},
			{
				type: "change",
				kind: "project.added",
				origin: "shipfr",
				project: { uid: freshUid, key: "FRS", path: fresh },
				issue: null,
				revision: revisionOf(initialized, ["project", "descriptor", "revision"]),
				fields: null,
				actor: userInfo().username,
			},
			{
				type: "change",
				kind: "issue.edited",
				origin: "external",
				project: { uid: ATLAS_UID, key: "ATL", path: atlas },
				issue: {
					uid: revisionOf(outside, ["issue", "uid"]),
					id: "ATL-9",
					file: "ATL-9-write-the-readme.md",
					previous_file: null,
				},
				revision: revisionOf(outside, ["issue", "revision"]),
				fields: null,
			},
			{
				type: "change",
				kind: "project.relocated",
				origin: "shipfr",
				project: { uid: ATLAS_UID, key: "ATL", path: moved },
				issue: null,
				revision: null,
				fields: null,
				actor: userInfo().username,
			},
		]);
		const cursors = watcher.changes().map((e) => Number(e.cursor.split(".")[1]));
		expect(cursors).toStrictEqual(cursors.map((_, i) => i + 1));
		expect(cursors).toHaveLength(6 + gone.length);
		for (const event of watcher.changes())
			expect(event.at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
	});

	it("gets one project.edited per mount and unmount, and never the same change again from the watcher (SHIP-13.2)", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		mkdirSync(join(atlas, "docs"));
		writeFileSync(join(atlas, "docs", "guide.md"), "# Guide\n");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		await startService(m);
		const watcher = await watch(m);

		const mounted = json(["doc", "mount", "docs"], atlas, m);
		const unmounted = json(["doc", "unmount", "docs"], atlas, m);
		// An outside edit, waited for (arrival check): by then the watcher has had the hints for the two writes above.
		appendFileSync(join(atlas, ".shipfr", "issues", "ATL-9-write-the-readme.md"), "\nOutside.\n");
		await diagnosed(() => until(() => watcher.changes().length === 3));
		await watcher.settle(3);
		expect(watcher.changes().map((c) => [c.kind, c.origin, c.fields, c.revision])).toStrictEqual([
			["project.edited", "shipfr", ["documentation"], revisionOf(mounted, ["revision"])],
			["project.edited", "shipfr", ["documentation"], revisionOf(unmounted, ["revision"])],
			["issue.edited", "external", null, expect.stringMatching(/^sha256:/)],
		]);
	});

	it("gets settings.changed for a setting set or unset through the service, and none for one left as it was (ADR 0034)", async () => {
		const m = machine();
		await startService(m);
		const watcher = await watch(m);

		expect(shipfr(["settings", "set", "limits.document_bytes", "2MiB"], m.home, m).code).toBe(0);
		expect(shipfr(["settings", "set", "limits.document_bytes", "2MiB"], m.home, m).code).toBe(0);
		expect(shipfr(["settings", "unset", "limits.document_bytes"], m.home, m).code).toBe(0);
		await watcher.settle(2);
		expect(
			watcher.changes().map((c) =>
				c.kind === "settings.changed"
					? {
							kind: c.kind,
							origin: c.origin,
							project: c.project,
							name: c.name,
							previous: c.previous,
							value: c.value,
						}
					: c,
			),
		).toStrictEqual([
			{
				kind: "settings.changed",
				origin: "shipfr",
				project: null,
				name: "limits.document_bytes",
				previous: 1024 * 1024,
				value: 2 * 1024 * 1024,
			},
			{
				kind: "settings.changed",
				origin: "shipfr",
				project: null,
				name: "limits.document_bytes",
				previous: 2 * 1024 * 1024,
				value: 1024 * 1024,
			},
		]);
	});

	it("gets nothing for a write that failed, was refused, was locked out or changed nothing", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const edits = m.project("edits");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		expect(shipfr(["project", "add"], edits, m).code).toBe(0);
		await startService(m);
		const watcher = await watch(m);

		const codes = [
			shipfr(
				[
					"issue",
					"edit",
					"ATL-42",
					"--status",
					"done",
					"--expected-revision",
					"sha256:0123456789ab",
				],
				atlas,
				m,
			),
			shipfr(["issue", "edit", "ATL-42", "--priority", "p0"], atlas, m),
			shipfr(["issue", "create", "--title", " "], atlas, m),
			shipfr(["issue", "edit", "EDT-15", "--status", "done"], edits, m),
			shipfr(["issue", "edit", "ATL-99", "--status", "done"], atlas, m),
			shipfr(["project", "add"], atlas, m),
			shipfr(["project", "relocate"], atlas, m),
		].map((run) => run.code);
		const current = json<{ issue: { status: string } }>(["issue", "show", "ATL-42"], atlas, m);
		const status = current.ok ? current.data.issue.status : "";
		expect(shipfr(["issue", "edit", "ATL-42", "--status", status], atlas, m).code).toBe(0);
		expect(codes).toStrictEqual([4, 2, 2, 5, 3, 0, 0]);

		// The project's lock held by this test, as an in-process edit holds it while it writes.
		const lock = join(m.data, "locks", `${ATLAS_UID}.lock`);
		mkdirSync(join(m.data, "locks"), { recursive: true });
		writeFileSync(
			lock,
			`${JSON.stringify({ pid: process.pid, host: hostname(), created_at: "2026-11-30T10:00:00.000Z", token: "test" })}\n`,
		);
		expect(shipfr(["issue", "edit", "ATL-42", "--status", "review"], atlas, m).code).toBe(6);
		rmSync(lock);

		// The next write is the first event the stream gets.
		expect(shipfr(["issue", "edit", "ATL-42", "--status", "review"], atlas, m).code).toBe(0);
		await watcher.settle(1);
		expect(watcher.changes()[0]).toMatchObject({
			kind: "issue.edited",
			issue: { id: "ATL-42" },
			fields: ["status"],
		});
	});

	it("gets one event per write an agent makes over MCP, and none for its stale edit", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		await startService(m);
		const watcher = await watch(m);
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start"],
			cwd: atlas,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
			}),
			stderr: "pipe",
		});
		const agent = new Client({ name: "shipfr-test", version: "0" });
		await agent.connect(transport);
		agents.push(agent);
		const call = async (name: string, args: Record<string, unknown>) =>
			(await agent.callTool({ name, arguments: args })).structuredContent as unknown as Envelope<
				Record<string, unknown>
			>;

		const created = await call("issue_create", { title: "Book the train" });
		const revision = revisionOf(created, ["issue", "revision"]);
		const edited = await call("issue_edit", {
			ref: "ATL-44",
			status: "in_progress",
			expected_revision: revision,
		});
		const stale = await call("issue_edit", {
			ref: "ATL-44",
			status: "done",
			expected_revision: revision,
		});
		expect(stale.ok || stale.error.code).toBe("conflict.stale_revision");
		await watcher.settle(2);
		expect(watcher.changes()).toMatchObject([
			{ kind: "issue.created", issue: { id: "ATL-44" }, revision },
			{ kind: "issue.edited", issue: { id: "ATL-44" }, revision: revisionOf(edited, ["revision"]) },
		]);
	});

	it("gets nothing for a write made in-process while no service ran", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		expect(shipfr(["issue", "edit", "ATL-42", "--status", "review"], atlas, m).code).toBe(0);
		await startService(m);
		const watcher = await watch(m);
		expect(watcher.events).toStrictEqual([
			{ type: "ready", cursor: expect.stringMatching(/^[0-9a-f]{16}\.0$/) },
		]);
	});

	it("is followed through @shipfr/client across a dropped connection, and resynced after a restart", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		await startService(m);
		const first = await watch(m);
		expect(shipfr(["issue", "edit", "ATL-42", "--status", "review"], atlas, m).code).toBe(0);
		await first.settle(1);
		const cursor = first.changes()[0]?.cursor;
		first.stop();
		expect((await first.done).reason).toBe("aborted");

		// Two writes while no one listens; a client that comes back with its cursor gets them once each, in order.
		expect(shipfr(["issue", "edit", "ATL-42", "--status", "done"], atlas, m).code).toBe(0);
		expect(shipfr(["issue", "edit", "ATL-9", "--assignee", "lee"], atlas, m).code).toBe(0);
		const back = await watch(m, cursor);
		expect(back.events.map((e) => `${e.type}:${e.cursor.split(".")[1]}`)).toStrictEqual([
			"change:2",
			"change:3",
			"ready:3",
		]);

		// A restart: the old cursor is from an earlier run.
		expect(shipfr(["service", "stop"], m.home, m).code).toBe(0);
		expect(await back.done).toMatchObject({ reason: "stopped", event: { reason: "asked" } });
		await startService(m);
		const after = await watch(m, cursor);
		expect(after.events).toStrictEqual([
			{ type: "resync", cursor: expect.stringMatching(/\.0$/), reason: "other_run" },
		]);
	});

	it("refuses a stream with a wrong token or from a foreign page, like the API, with no CORS headers", async () => {
		const m = machine();
		const { address } = await startService(m);
		const token = serviceFiles(m).read()?.token ?? "";
		const url = `${address}${EVENTS_ROUTE}`;
		const port = new URL(address).port;
		const cases: [Record<string, string>, number][] = [
			[{ "sec-fetch-site": "cross-site" }, 403],
			[{ origin: "https://evil.example" }, 403],
			[{ authorization: "Bearer wrong" }, 401],
			[{ authorization: `Bearer ${token}`, origin: "https://evil.example" }, 403],
			[{ authorization: `Bearer ${token}`, host: `evil.example:${port}` }, 403],
		];
		for (const [headers, code] of cases) {
			const answer = await rawGet(url, headers);
			expect(answer.status).toBe(code);
			expect(JSON.parse(answer.body).error.code).toBe("service.refused");
			expect(Object.keys(answer.headers).filter((k) => k.startsWith("access-control-"))).toEqual(
				[],
			);
		}
		const preflight = await rawGet(
			url,
			{
				origin: "https://evil.example",
				"access-control-request-method": "GET",
			},
			"OPTIONS",
		);
		expect(Object.keys(preflight.headers).filter((k) => k.startsWith("access-control-"))).toEqual(
			[],
		);
		const live = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
		expect(live.status).toBe(200);
		expect([...live.headers.keys()].filter((k) => k.startsWith("access-control-"))).toEqual([]);
		await live.body?.cancel();
	});

	it("holds off the idle exit while a stream is open, and ends open streams with stopped on a stop", async () => {
		const m = machine();
		// Long enough that the stream opens before the service idles out on a busy machine (SHIP-325), and held well past it.
		const idleMs = 3000;
		const service = await startService(m, { SHIPFR_SERVICE_IDLE_MS: String(idleMs) });
		const watcher = await watch(m);
		await new Promise((resolve) => setTimeout(resolve, idleMs + 1500));
		expect(alive(service.pid)).toBe(true);
		expect(JSON.parse(shipfr(["service", "status", "--json"], m.home, m).stdout).data.running).toBe(
			true,
		);
		watcher.stop();
		await watcher.done;
		await until(() => !alive(service.pid), idleMs + 10_000);
		expect(readFileSync(serviceFiles(m).log, "utf8")).toMatch(/stopped: idle\n$/);

		const again = await startService(m);
		const a = await watch(m);
		const b = await watch(m);
		const stop = shipfr(["service", "stop"], m.home, m);
		expect(stop.code).toBe(0);
		expect(alive(again.pid)).toBe(false);
		for (const watcher of [a, b]) {
			expect(await watcher.done).toMatchObject({
				reason: "stopped",
				event: { type: "stopped", reason: "asked" },
			});
			expect(watcher.events.at(-1)?.type).toBe("stopped");
		}
	});
});

/** A GET (or other method) with exactly these headers, Host included, which `fetch` won't send as given. */
async function rawGet(
	url: string,
	headers: Record<string, string>,
	method = "GET",
): Promise<{ status: number; headers: Record<string, string>; body: string }> {
	const { request } = await import("node:http");
	const target = new URL(url);
	return new Promise((resolve, reject) => {
		const req = request(
			{ host: target.hostname, port: target.port, path: target.pathname, method, headers },
			(res) => {
				let body = "";
				res.setEncoding("utf8");
				res.on("data", (chunk: string) => {
					body += chunk;
				});
				res.on("end", () =>
					resolve({
						status: res.statusCode ?? 0,
						headers: res.headers as Record<string, string>,
						body,
					}),
				);
			},
		);
		req.on("error", reject);
		req.end();
	});
}
