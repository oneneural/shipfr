import { readFileSync } from "node:fs";
import { join } from "node:path";
import { API_ROUTES, EVENTS_ROUTE, type Outcome, SERVICE_STATUS_ROUTE } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { machine, snapshot } from "./harness.ts";
import { startService } from "./service-harness.ts";

// ADR 0035 on the built binary's service: every answer under /v1/ says ShipFR-API-Version: 1.3, GET /v1/service has
// api_version, and a request asking for a version the service doesn't have is refused before it runs.

async function running() {
	const m = machine();
	const project = m.project("atlas");
	expect((await m.run(["project", "add"], project)).code).toBe(0);
	const service = await startService(m);
	const { token } = JSON.parse(readFileSync(join(m.data, "service", "service.json"), "utf8")) as {
		token: string;
	};
	const send = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
		fetch(`${service.address}${path}`, {
			method: body === undefined ? "GET" : "POST",
			headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
	return { m, project, service, send };
}

describe("the API version on a running service (ADR 0035)", () => {
	it("is told on every /v1/ answer and in GET /v1/service, and not on the web app's page", async () => {
		const { service, send, project } = await running();
		const status = await send(SERVICE_STATUS_ROUTE);
		expect(status.headers.get("shipfr-api-version")).toBe("1.3");
		expect(((await status.json()) as Outcome<{ api_version: string }>).ok).toBe(true);
		expect(await (await send(SERVICE_STATUS_ROUTE)).json()).toMatchObject({
			value: { api_version: "1.3" },
		});
		const read = await send(API_ROUTES.showIssue, { scope: { cwd: project }, ref: "ATL-42" });
		const missing = await send(API_ROUTES.showIssue, { scope: { cwd: project }, ref: "ATL-999" });
		const refused = await fetch(`${service.address}${API_ROUTES.listProjects}`, { method: "POST" });
		const stream = await send(EVENTS_ROUTE);
		await stream.body?.cancel();
		expect([read.status, missing.status, refused.status, stream.status]).toStrictEqual([
			200, 404, 403, 200,
		]);
		for (const answer of [read, missing, refused, stream]) {
			expect(answer.headers.get("shipfr-api-version")).toBe("1.3");
		}
		const page = await fetch(`${service.address}/`);
		expect(page.headers.get("shipfr-api-version")).toBeNull();
	});

	it("refuses a write asking for a newer minor before it runs, and answers it asking for its own", async () => {
		const { send, project } = await running();
		const before = snapshot(project);
		const edit = { scope: { cwd: project }, ref: "ATL-42", title: "Asked for 1.3" };
		const newer = await send(API_ROUTES.editIssue, edit, { "ShipFR-API-Version": "1.4" });
		expect(newer.status).toBe(422);
		expect(await newer.json()).toMatchObject({
			ok: false,
			error: {
				code: "api.version_unsupported",
				details: { requested: "1.4", supported: "1.3" },
			},
		});
		const malformed = await send(API_ROUTES.editIssue, edit, { "ShipFR-API-Version": "1" });
		expect(malformed.status).toBe(400);
		expect(await malformed.json()).toMatchObject({
			error: { code: "invalid_input", details: { field: "ShipFR-API-Version" } },
		});
		expect(snapshot(project)).toStrictEqual(before);
		const same = await send(API_ROUTES.editIssue, edit, { "ShipFR-API-Version": "1.3" });
		expect(same.status).toBe(200);
		expect(snapshot(project)).not.toStrictEqual(before);
	});
});
