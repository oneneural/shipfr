import {
	API_ROUTES,
	IMAGE_ROUTE,
	type ImageFile,
	type ImageReader,
	type Outcome,
	type ServiceStatus,
	type ShipfrApi,
	type ShowImageInput,
	WEB_CODE_ROUTE,
	WEB_SIGN_IN_ROUTE,
	type WebCode,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createEventLog, createServiceApp, createWebSessions } from "../src/index.ts";

// SHIP-305.3: the image route answers core's bytes behind the same checks as every route, with headers that keep
// them an image, and a refusal as its Outcome.

const TOKEN = "s3cret-token";
const PORT = 4322;
const BASE = `http://127.0.0.1:${PORT}`;
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const status = (requests: number): ServiceStatus => ({
	running: true,
	stale: false,
	data_folder: "/data",
	pid: 42,
	address: BASE,
	version: "0.2.0-pre.1",
	started_at: "2026-11-30T10:00:00Z",
	uptime_seconds: 5,
	requests,
	network: [],
	settings: { port: null, network: false },
});

function setup(options: { readonly images?: boolean } = {}) {
	const asked: ShowImageInput[] = [];
	const images: ImageReader = {
		async readImage(input): Promise<Outcome<ImageFile>> {
			asked.push(input);
			if (input.src === "missing.png") {
				return {
					ok: false,
					error: {
						code: "not_found.image",
						message: "no",
						details: { path: input.src, reason: "missing" },
					},
				};
			}
			return {
				ok: true,
				value: {
					project: { uid: "u", key: "ATL", name: "Atlas", path: "/p", state: "ok" },
					path: "docs/img/flow.png",
					mount: "docs",
					type: "image/png",
					size: PNG.length,
					width: 1,
					height: 1,
					bytes: PNG,
				},
				warnings: [],
			};
		},
	};
	const calls: string[] = [];
	const api = Object.fromEntries(
		Object.keys(API_ROUTES).map((name) => [
			name,
			async () => {
				calls.push(name);
				return { ok: true, value: name, warnings: [] };
			},
		]),
	) as unknown as ShipfrApi;
	const app = createServiceApp({
		api,
		token: TOKEN,
		port: () => PORT,
		status,
		onStop: () => undefined,
		events: createEventLog(),
		heartbeatMs: 60_000,
		sessions: createWebSessions({ now: () => new Date("2026-11-30T10:00:00Z") }),
		...(options.images === false ? {} : { images }),
	});
	const request = (path: string, init: RequestInit = {}) =>
		app.request(path.startsWith("http") ? path : `${BASE}${path}`, init);
	const cookie = async (): Promise<string> => {
		const minted = await request(WEB_CODE_ROUTE, {
			method: "POST",
			headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
			body: "{}",
		});
		const { value } = (await minted.json()) as { value: WebCode };
		const signed = await request(`${WEB_SIGN_IN_ROUTE}?code=${value.code}`);
		const set = signed.headers.get("set-cookie");
		if (set === null) throw new Error("no cookie");
		return set.split(";")[0] as string;
	};
	return { request, cookie, asked, calls };
}

const url = (query: Record<string, string>): string =>
	`${IMAGE_ROUTE}?${new URLSearchParams(query)}`;

describe("GET /v1/image", () => {
	it("answers the bytes with the type core read from them, and headers that keep them an image", async () => {
		const { request, asked } = setup();
		const response = await request(
			url({ project: "ATL", document: "docs/a.md", src: "img/flow.png" }),
			{
				headers: { authorization: `Bearer ${TOKEN}` },
			},
		);
		expect(response.status).toBe(200);
		expect(new Uint8Array(await response.arrayBuffer())).toStrictEqual(PNG);
		expect(Object.fromEntries(response.headers)).toMatchObject({
			"content-type": "image/png",
			"content-length": String(PNG.length),
			"x-content-type-options": "nosniff",
			"content-security-policy": "default-src 'none'; sandbox",
			"cross-origin-resource-policy": "same-origin",
			"referrer-policy": "no-referrer",
			"cache-control": "no-store",
		});
		expect(response.headers.get("content-disposition")).toBeNull();
		expect(asked).toStrictEqual([
			{ scope: { cwd: "/", project: "ATL" }, src: "img/flow.png", document: "docs/a.md" },
		]);
	});

	it("asks for an issue body's image with no document", async () => {
		const { request, asked } = setup();
		await request(url({ project: "ATL", src: "assets/a.png" }), {
			headers: { authorization: `Bearer ${TOKEN}` },
		});
		expect(asked).toStrictEqual([{ scope: { cwd: "/", project: "ATL" }, src: "assets/a.png" }]);
	});

	it("answers a refusal as its Outcome, with its status", async () => {
		const { request } = setup();
		const response = await request(url({ project: "ATL", src: "missing.png" }), {
			headers: { authorization: `Bearer ${TOKEN}` },
		});
		expect(response.status).toBe(404);
		expect(response.headers.get("content-type")).toContain("application/json");
		expect(await response.json()).toMatchObject({
			ok: false,
			error: { code: "not_found.image", details: { reason: "missing" } },
		});
	});

	it("refuses a request without the project or the address, or with either twice, before reading", async () => {
		const { request, asked } = setup();
		const auth = { headers: { authorization: `Bearer ${TOKEN}` } };
		for (const path of [
			`${IMAGE_ROUTE}?src=a.png`,
			`${IMAGE_ROUTE}?project=ATL`,
			`${IMAGE_ROUTE}?project=&src=a.png`,
			`${IMAGE_ROUTE}?project=ATL&src=a.png&src=b.png`,
			`${IMAGE_ROUTE}?project=ATL&src=a.png&document=a.md&document=b.md`,
		]) {
			const response = await request(path, auth);
			expect(response.status, path).toBe(400);
			expect(await response.json()).toMatchObject({ error: { code: "invalid_input" } });
		}
		expect(asked).toStrictEqual([]);
	});

	it("refuses a request without the token or a session (401), reading nothing", async () => {
		const { request, asked } = setup();
		const response = await request(url({ project: "ATL", src: "a.png" }));
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({
			error: { code: "service.refused", details: { reason: "token" } },
		});
		expect(
			(
				await request(url({ project: "ATL", src: "a.png" }), {
					headers: { authorization: "Bearer nope" },
				})
			).status,
		).toBe(401);
		expect(asked).toStrictEqual([]);
	});

	it("takes a signed-in browser's cookie from the app's own page, as an <img> sends it", async () => {
		const { request, cookie } = setup();
		const session = await cookie();
		const response = await request(url({ project: "ATL", src: "a.png" }), {
			headers: { cookie: session, "sec-fetch-site": "same-origin", "sec-fetch-dest": "image" },
		});
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("image/png");
	});

	it("refuses the cookie from another site, a foreign Host and a foreign Origin", async () => {
		const { request, cookie, asked } = setup();
		const session = await cookie();
		const crossSite = await request(url({ project: "ATL", src: "a.png" }), {
			headers: { cookie: session, "sec-fetch-site": "cross-site" },
		});
		expect(crossSite.status).toBe(403);
		const rebound = await request(
			`http://evil.example:${PORT}${url({ project: "ATL", src: "a.png" })}`,
			{
				headers: { authorization: `Bearer ${TOKEN}` },
			},
		);
		expect(rebound.status).toBe(403);
		const foreign = await request(url({ project: "ATL", src: "a.png" }), {
			headers: { cookie: session, origin: "http://evil.example" },
		});
		expect(foreign.status).toBe(403);
		expect(asked).toStrictEqual([]);
	});

	it("lets the browser ask showImage for an image's size", async () => {
		const { request, cookie, calls } = setup();
		const response = await request(API_ROUTES.showImage, {
			method: "POST",
			headers: {
				cookie: await cookie(),
				origin: BASE,
				"sec-fetch-site": "same-origin",
				"content-type": "application/json",
			},
			body: JSON.stringify({ scope: { cwd: "/", project: "ATL" }, src: "a.png" }),
		});
		expect(response.status).toBe(200);
		expect(calls).toStrictEqual(["showImage"]);
	});

	it("is not found when the service has no image reader", async () => {
		const { request } = setup({ images: false });
		const response = await request(url({ project: "ATL", src: "a.png" }), {
			headers: { authorization: `Bearer ${TOKEN}` },
		});
		expect(response.status).toBe(404);
	});
});
