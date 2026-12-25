import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createServiceClient } from "@shipfr/client";
import {
	API_ACCESS,
	API_ACCESS_WRITE_WHEN,
	API_ROUTES,
	IMAGE_ROUTE,
	type LiveClaimList,
	type Outcome,
	SERVICE_STATUS_ROUTE,
	SERVICE_STOP_ROUTE,
	type ServiceEvent,
	type ShipfrApi,
	WEB_KEY_ROUTE,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { machine, snapshot } from "./harness.ts";
import { alive, startService, until } from "./service-harness.ts";

// SHIP-363.2, ADR 0035: a request with the service's read token calls the reads and nothing else. Every write, the
// two reads in their writing form, the stop and the web key answer 403 access.read_only, and nothing is written or
// published: the project's files are byte for byte the same, no event goes out and no claim is taken. Driven by
// API_ACCESS, not a list of its own, so a new method is covered as soon as it is classed.

const methods = Object.keys(API_ROUTES) as (keyof ShipfrApi)[];

const streams: AbortController[] = [];
afterEach(() => {
	for (const stream of streams.splice(0)) stream.abort();
});

async function readOnlyService() {
	const m = machine();
	const project = m.project("atlas");
	expect((await m.run(["project", "add"], project)).code).toBe(0);
	const service = await startService(m);
	const record = JSON.parse(readFileSync(join(m.data, "service", "service.json"), "utf8")) as {
		token: string;
		read_token: string;
	};
	const send = (token: string, path: string, body?: unknown) =>
		fetch(`${service.address}${path}`, {
			method: body === undefined ? "GET" : "POST",
			headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
	return { m, project, service, record, send };
}

/** A body for each method: a real one for the writes a reader would most want, a plain scope for the rest. */
function bodyOf(method: keyof ShipfrApi, cwd: string): unknown {
	const scope = { cwd };
	switch (method) {
		case "createIssue":
			return { scope, title: "Written by a reader" };
		case "editIssue":
			return { scope, ref: "ATL-42", status: "done", title: "Changed by a reader" };
		case "addComment":
			return { scope, ref: "ATL-42", body: "A reader's comment.", author: { actor: "reader" } };
		case "claimIssue":
			return { scope, ref: "ATL-42", holder: { actor: "reader", via: "cli" } };
		default:
			return { scope, ref: "ATL-42" };
	}
}

describe("a read-only connection (AC-1)", () => {
	it("is refused every write, the stop and the web key, with nothing written or published", async () => {
		const { m, project, service, record, send } = await readOnlyService();
		expect(record.read_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(record.read_token).not.toBe(record.token);

		// The read token opens the event stream; every event it sees until the token's own write below is `ready`.
		const seen: ServiceEvent[] = [];
		const stream = new AbortController();
		streams.push(stream);
		void createServiceClient({ address: service.address, token: record.read_token }).subscribe({
			onEvent: (event) => seen.push(event),
			signal: stream.signal,
			retryMs: 50,
		});
		await until(() => seen.some((event) => event.type === "ready"));

		const before = snapshot(project);
		const refused: string[] = [];
		const writes = methods.filter((method) => API_ACCESS[method] === "write");
		expect(writes.length).toBe(66);
		const calls: [string, string, unknown][] = [
			...writes.map((method): [string, string, unknown] => [
				method,
				API_ROUTES[method],
				bodyOf(method, project),
			]),
			...(Object.entries(API_ACCESS_WRITE_WHEN) as [keyof ShipfrApi, string][]).map(
				([method, key]): [string, string, unknown] => [
					method,
					API_ROUTES[method],
					{ scope: { cwd: project }, [key]: key === "claim" ? true : { name: "reader" } },
				],
			),
		];
		for (const [method, path, body] of calls) {
			const response = await send(record.read_token, path, body);
			const outcome = (await response.json()) as Outcome<unknown>;
			if (
				response.status !== 403 ||
				outcome.ok ||
				outcome.error.code !== "access.read_only" ||
				outcome.error.details?.method !== method
			) {
				refused.push(`${method}: ${response.status} ${JSON.stringify(outcome)}`);
			}
		}
		const stop = await send(record.read_token, SERVICE_STOP_ROUTE, {});
		const key = await send(record.read_token, WEB_KEY_ROUTE);
		expect(refused).toStrictEqual([]);
		expect([stop.status, key.status]).toStrictEqual([403, 403]);
		expect(await stop.json()).toMatchObject({
			error: { code: "access.read_only", details: { route: `POST ${SERVICE_STOP_ROUTE}` } },
		});
		expect(await key.json()).toMatchObject({
			error: { code: "access.read_only", details: { route: `GET ${WEB_KEY_ROUTE}` } },
		});

		// HEAD runs the GET handler: refused too, and the web app's key file is left as it was (none made).
		const keyFile = join(m.data, "browser.key");
		const hadKey = existsSync(keyFile);
		const head = await fetch(`${service.address}${WEB_KEY_ROUTE}`, {
			method: "HEAD",
			headers: { authorization: `Bearer ${record.read_token}` },
		});
		expect(head.status).toBe(403);
		expect(existsSync(keyFile)).toBe(hadKey);

		// Nothing was written: the project's files are the same bytes, no claim is live, and the service still runs.
		expect(snapshot(project)).toStrictEqual(before);
		expect(alive(service.pid)).toBe(true);
		const claims = (await (
			await send(record.token, API_ROUTES.listLiveClaims, {})
		).json()) as Outcome<LiveClaimList>;
		expect(claims.ok && claims.value.total).toBe(0);

		// Nothing was published: the token's own write is the first change the stream sees.
		const comment = await send(record.token, API_ROUTES.addComment, {
			scope: { cwd: project },
			ref: "ATL-42",
			body: "The person's comment.",
			author: { actor: "dana", via: "cli" },
		});
		expect(comment.status).toBe(200);
		await until(() => seen.some((event) => event.type !== "ready"));
		const changes = seen.flatMap((event) =>
			event.type === "ready" ? [] : [event.type === "change" ? event.kind : event.type],
		);
		expect(changes).toStrictEqual(["comment.added"]);
	});

	it("is answered every read, the status, the event stream and the images", async () => {
		const { project, record, send } = await readOnlyService();
		const before = snapshot(project);
		const unanswered: string[] = [];
		for (const method of methods.filter((name) => API_ACCESS[name] === "read")) {
			const response = await send(record.read_token, API_ROUTES[method], bodyOf(method, project));
			const outcome = (await response.json()) as Outcome<unknown>;
			// A body this test didn't fit to the method may be invalid_input: answered, as for the token.
			if (
				response.status === 401 ||
				response.status === 403 ||
				(!outcome.ok && outcome.error.code === "access.read_only")
			) {
				unanswered.push(`${method}: ${response.status} ${JSON.stringify(outcome)}`);
			}
		}
		expect(unanswered).toStrictEqual([]);

		const shown = (await (
			await send(record.read_token, API_ROUTES.showIssue, {
				scope: { cwd: project },
				ref: "ATL-42",
			})
		).json()) as Outcome<{ issue: { id: string } }>;
		expect(shown.ok && shown.value.issue.id).toBe("ATL-42");
		const next = await send(record.read_token, API_ROUTES.nextIssue, {
			scope: { cwd: project },
			claim: false,
		});
		expect(next.status).not.toBe(403);
		expect((await send(record.read_token, SERVICE_STATUS_ROUTE)).status).toBe(200);
		const image = await send(record.read_token, IMAGE_ROUTE);
		// Answered: without a project and an address the route says what it needs, as for the token.
		expect(image.status).toBe(400);
		expect(snapshot(project)).toStrictEqual(before);
	});
});
