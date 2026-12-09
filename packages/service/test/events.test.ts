import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
	API_ROUTES,
	type Change,
	EVENTS_ROUTE,
	type Outcome,
	type ServiceEvent,
	type ServiceStatus,
	type ShipfrApi,
} from "@shipfr/contracts";
import { createServiceFiles } from "@shipfr/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createEventLog,
	createServiceApp,
	type EventLog,
	type RunServiceResult,
} from "../src/index.ts";
import { onTestPort } from "./listen.ts";
import { frames } from "./sse.ts";

const TOKEN = "s3cret-token";
const PORT = 4321;
const BASE = `http://127.0.0.1:${PORT}`;
const RUN = "0123456789abcdef";

const status = (requests: number): ServiceStatus => ({
	running: true,
	stale: false,
	data_folder: "/data",
	pid: 42,
	address: BASE,
	version: "0.2.0-pre.1",
	api_version: "1.0",
	started_at: "2026-11-30T10:00:00Z",
	uptime_seconds: 5,
	requests,
	network: [],
	settings: { port: null, network: false },
	owner_check: "enforced",
});

const ok = <T>(value: T): Outcome<T> => ({ ok: true, value, warnings: [] });

const change = (n: number): Change => ({
	kind: "issue.edited",
	origin: "shipfr",
	project: { uid: "p", key: "ATL", path: "/dev/atlas" },
	issue: { uid: `u${n}`, id: `ATL-${n}`, file: `ATL-${n}.md`, previous_file: null },
	revision: `sha256:${n}`,
	fields: ["status"],
});

/** An api whose `editIssue` publishes one change, as core does, and whose other methods answer their name. */
function publishingApi(events: EventLog): ShipfrApi {
	let n = 0;
	const api = Object.fromEntries(
		Object.keys(API_ROUTES).map((name) => [name, async () => ok(name)]),
	) as unknown as Record<string, unknown>;
	api.editIssue = async () => {
		n += 1;
		events.publish(change(n));
		return ok(n);
	};
	return api as unknown as ShipfrApi;
}

describe("GET /v1/events", () => {
	function setup() {
		const events = createEventLog({ run: RUN });
		const activity = { begin: vi.fn(), end: vi.fn() };
		const app = createServiceApp({
			api: publishingApi(events),
			token: TOKEN,
			port: () => PORT,
			status,
			onStop: () => undefined,
			activity,
			events,
		});
		const get = (headers: Record<string, string> = {}, url = BASE) =>
			app.request(`${url}${EVENTS_ROUTE}`, {
				headers: { authorization: `Bearer ${TOKEN}`, ...headers },
			});
		return { app, events, activity, get };
	}

	it.each([
		["no token", { authorization: "" }, BASE, 401],
		["a wrong token", { authorization: "Bearer nope" }, BASE, 401],
		["a foreign Origin", { origin: "https://evil.example" }, BASE, 403],
		["a foreign Host", {}, "http://evil.example:4321", 403],
	] as const)(
		"refuses a request with %s like the API, without CORS headers",
		async (_what, headers, url, code) => {
			const { get, events } = setup();
			const response = await get(headers, url);
			expect(response.status).toBe(code);
			const body = (await response.json()) as Outcome<never>;
			expect(body.ok || body.error.code).toBe("service.refused");
			expect([...response.headers.keys()].filter((k) => k.startsWith("access-control-"))).toEqual(
				[],
			);
			expect(events.open).toBe(0);
		},
	);

	it("streams retry, ready, then each change as it happens, with no CORS headers", async () => {
		const { app, get, events, activity } = setup();
		const response = await get({ origin: BASE });
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect([...response.headers.keys()].filter((k) => k.startsWith("access-control-"))).toEqual([]);
		const stream = frames(response.body);
		expect((await stream.next())?.raw).toBe("retry: 1000");
		expect((await stream.next())?.raw).toBe(
			`id: ${RUN}.0\nevent: ready\ndata: {"type":"ready","cursor":"${RUN}.0"}`,
		);
		await app.request(`${BASE}${API_ROUTES.editIssue}`, {
			method: "POST",
			headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
			body: JSON.stringify({ scope: { cwd: "/a" }, ref: "ATL-1", status: "done" }),
		});
		const frame = await stream.next();
		expect(frame).toMatchObject({ id: `${RUN}.1`, event: "change" });
		expect(frame?.data).toMatchObject({ ...change(1), type: "change", cursor: `${RUN}.1` });
		expect(events.open).toBe(1);
		await stream.cancel();
		expect(events.open).toBe(0);
		// The two requests' begin and end, and the stream's from open to close.
		expect(activity.begin).toHaveBeenCalledTimes(3);
		expect(activity.end).toHaveBeenCalledTimes(3);
	});

	it("replays after Last-Event-ID", async () => {
		const { get, events } = setup();
		for (let n = 1; n <= 3; n += 1) events.publish(change(n));
		const stream = frames((await get({ "last-event-id": `${RUN}.1` })).body);
		const seen = [await stream.event(), await stream.event(), await stream.event()];
		expect(seen.map((e) => `${e?.type}:${e?.cursor}`)).toStrictEqual([
			`change:${RUN}.2`,
			`change:${RUN}.3`,
			`ready:${RUN}.3`,
		]);
		await stream.cancel();
	});

	it("sends resync to a reader too far behind, instead of the backlog", async () => {
		const events = createEventLog({ run: RUN, keep: 3 });
		const app = createServiceApp({
			api: publishingApi(events),
			token: TOKEN,
			port: () => PORT,
			status,
			onStop: () => undefined,
			events,
		});
		const response = await app.request(`${BASE}${EVENTS_ROUTE}`, {
			headers: { authorization: `Bearer ${TOKEN}` },
		});
		// Nothing read yet: retry and ready wait in the stream's queue, then 3 more changes overflow it.
		for (let n = 1; n <= 4; n += 1) events.publish(change(n));
		const stream = frames(response.body);
		const first = await stream.event();
		expect(first).toStrictEqual({ type: "resync", cursor: `${RUN}.2`, reason: "too_old" });
		expect(await stream.event()).toMatchObject({ type: "change", cursor: `${RUN}.3` });
		expect(await stream.event()).toMatchObject({ type: "change", cursor: `${RUN}.4` });
		await stream.cancel();
	});

	it("sends a comment line while nothing happens", async () => {
		const events = createEventLog({ run: RUN });
		const app = createServiceApp({
			api: publishingApi(events),
			token: TOKEN,
			port: () => PORT,
			status,
			onStop: () => undefined,
			events,
			heartbeatMs: 30,
		});
		const response = await app.request(`${BASE}${EVENTS_ROUTE}`, {
			headers: { authorization: `Bearer ${TOKEN}` },
		});
		const stream = frames(response.body);
		await stream.next();
		await stream.next();
		expect(await stream.next()).toMatchObject({ raw: ": ping", comment: "ping" });
		await stream.cancel();
	});
});

describe("the event stream of a running service", () => {
	const made: string[] = [];
	const running: Extract<RunServiceResult, { kind: "started" }>[] = [];

	afterEach(async () => {
		for (const service of running.splice(0)) {
			service.stop("asked");
			await service.stopped;
		}
		for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
	});

	async function start(options: { idleMs?: number; keep?: number } = {}) {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "shipfr-events-")));
		made.push(root);
		const files = createServiceFiles(join(root, "data"));
		const events = createEventLog({
			...(options.keep === undefined ? {} : { keep: options.keep }),
		});
		const result = await onTestPort({
			api: publishingApi(events),
			events,
			files,
			idleMs: options.idleMs ?? 60_000,
			version: "0.2.0-pre.1",
			pid: process.pid,
		});
		if (result.kind !== "started") throw new Error(result.kind);
		running.push(result);
		const { record } = await files.read();
		const address = result.status.address ?? "";
		const token = record?.token ?? "";
		const open = async (lastEventId?: string) => {
			const response = await fetch(`${address}${EVENTS_ROUTE}`, {
				headers: {
					authorization: `Bearer ${token}`,
					...(lastEventId === undefined ? {} : { "last-event-id": lastEventId }),
				},
			});
			expect(response.status).toBe(200);
			return frames(response.body);
		};
		const edit = async () => {
			const response = await fetch(`${address}${API_ROUTES.editIssue}`, {
				method: "POST",
				headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
				body: JSON.stringify({ scope: { cwd: "/a" }, ref: "ATL-1", status: "done" }),
			});
			expect(response.status).toBe(200);
		};
		return { service: result, open, edit, events };
	}

	const kinds = (list: readonly (ServiceEvent | null)[]): string[] =>
		list.map((e) => (e === null ? "end" : `${e.type}:${e.cursor.split(".")[1]}`));

	it("delivers writes in order, and a reconnect with the last cursor gets the missed ones once each", async () => {
		const { open, edit } = await start();
		const first = await open();
		expect(kinds([await first.event()])).toStrictEqual(["ready:0"]);
		await edit();
		await edit();
		const seen = [await first.event(), await first.event()];
		expect(kinds(seen)).toStrictEqual(["change:1", "change:2"]);
		await first.cancel();
		await edit();
		await edit();
		const again = await open(seen[1]?.cursor);
		expect(kinds([await again.event(), await again.event(), await again.event()])).toStrictEqual([
			"change:3",
			"change:4",
			"ready:4",
		]);
		await edit();
		expect(kinds([await again.event()])).toStrictEqual(["change:5"]);
		await again.cancel();
	});

	it("sends resync to a cursor older than it keeps, and to one from an earlier run", async () => {
		const earlier = await start();
		const old = await earlier.open();
		const oldReady = await old.event();
		await old.cancel();
		const { open, edit } = await start({ keep: 3 });
		const stream = await open();
		const ready = await stream.event();
		for (let n = 0; n < 5; n += 1) await edit();
		await stream.cancel();
		const behind = await open(ready?.cursor);
		expect(await behind.event()).toMatchObject({ type: "resync", reason: "too_old" });
		await behind.cancel();
		const other = await open(oldReady?.cursor);
		expect(await other.event()).toMatchObject({ type: "resync", reason: "other_run" });
		await other.cancel();
	});

	it("doesn't exit for idleness while a stream is open, and does once it closes", async () => {
		const { open, service } = await start({ idleMs: 300 });
		let stopped = false;
		void service.stopped.then(() => {
			stopped = true;
		});
		const stream = await open();
		await stream.event();
		await sleep(1000);
		expect(stopped).toBe(false);
		await stream.cancel();
		await sleep(900);
		expect(stopped).toBe(true);
	});

	it("ends every open stream with stopped when it stops, then closes", async () => {
		const { open, service, events } = await start();
		const a = await open();
		const b = await open();
		await a.event();
		await b.event();
		service.stop("asked");
		const ends = await Promise.all([
			(async () => [await a.event(), await a.next()])(),
			(async () => [await b.event(), await b.next()])(),
		]);
		for (const [event, after] of ends) {
			expect(event).toMatchObject({ type: "stopped", reason: "asked" });
			expect(after).toBeNull();
		}
		await service.stopped;
		expect(events.open).toBe(0);
	});
});
