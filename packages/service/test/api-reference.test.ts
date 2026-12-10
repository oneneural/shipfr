import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	API_ACCESS,
	API_ACCESS_WRITE_WHEN,
	API_GUARD,
	API_ROUTES,
	API_VERSION,
	EVENTS_ROUTE,
	IMAGE_ROUTE,
	OPENAPI_ROUTE,
	SERVICE_STATUS_ROUTE,
	SERVICE_STOP_ROUTE,
	type ShipfrApi,
	WEB_KEY_ROUTE,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	apiReference,
	type JsonObject,
	type RecordedVersion,
	referenceText,
	routesDigest,
} from "../src/reference.ts";
import { incompatibilities } from "./api-compat.ts";

// ADR 0035, the reference: OpenAPI 3.1 built from the code, committed as docs/openapi.json and checked two ways. Fresh
// and versioned: the file is what the service builds now, and a change to the routes, their inputs or their guards
// comes with a new minor (test/fixtures/api/versions.json). Compatible: it keeps every promise each released minor
// made (test/fixtures/api/v<major>.<minor>.json).

type Node = Readonly<Record<string, unknown>>;

const service = join(import.meta.dirname, "..");
const fixtures = join(service, "test", "fixtures", "api");
const committed = join(service, "docs", "openapi.json");

const read = (file: string): Node => JSON.parse(readFileSync(file, "utf8")) as Node;
const node = (value: unknown): Node =>
	typeof value === "object" && value !== null ? (value as Node) : {};
const operationOf = (reference: Node, path: string, verb = "post"): Node =>
	node(node(node(reference.paths)[path])[verb]);
const released = (): string[] =>
	readdirSync(fixtures)
		.filter((name) => /^v\d+\.\d+\.json$/.test(name))
		.sort();

describe("the API reference (ADR 0035)", () => {
	it("is committed as the service builds it, so a stale file fails: run pnpm api:reference", () => {
		const built = referenceText(apiReference());
		const file = readFileSync(committed, "utf8");
		// Compared plainly, then by its first differing line, so a failure doesn't print half a megabyte.
		if (file !== built) {
			const lines = file.split("\n");
			const at = built.split("\n").findIndex((line, index) => line !== lines[index]);
			expect({ line: at + 1, file: lines[at] }).toStrictEqual({
				line: at + 1,
				file: built.split("\n")[at],
			});
		}
		expect(file === built).toBe(true);
	});

	it("records each version's routes once, and this one's as built: a change to them raises the minor", () => {
		const versions = read(join(fixtures, "versions.json")) as unknown as RecordedVersion[];
		const named = versions.map((entry) => entry.version);
		expect(new Set(named).size).toBe(named.length);
		expect(named.at(-1)).toBe(API_VERSION);
		expect(versions.find((entry) => entry.version === API_VERSION)?.sha256).toBe(
			routesDigest(apiReference()),
		);
	});

	it("keeps a released fixture for every recorded version but this one, each the reference that version recorded", () => {
		const versions = read(join(fixtures, "versions.json")) as unknown as RecordedVersion[];
		const kept = released().map((name) => name.slice(1, -".json".length));
		// Every version before this one was released, so its fixture holds later builds to it.
		const missing = versions
			.map((entry) => entry.version)
			.filter((version) => version !== API_VERSION && !kept.includes(version));
		expect(missing).toStrictEqual([]);
		// A fixture is the reference its version recorded: not emptied, not made again from another build.
		const wrong = kept.filter(
			(version) =>
				versions.find((entry) => entry.version === version)?.sha256 !==
				routesDigest(read(join(fixtures, `v${version}.json`)) as JsonObject),
		);
		expect(wrong).toStrictEqual([]);
	});

	it("records the routes, not their wording: a description changes the file, not the digest", () => {
		const reference = structuredClone(apiReference()) as Record<string, unknown>;
		const status = node(node(reference.paths)[SERVICE_STATUS_ROUTE]).get as Record<string, unknown>;
		status.description = "Reworded.";
		expect(routesDigest(reference as JsonObject)).toBe(routesDigest(apiReference()));
		status.operationId = "renamed";
		expect(routesDigest(reference as JsonObject)).not.toBe(routesDigest(apiReference()));
	});

	it("says its version, and has a route for every method and the six routes beyond them", () => {
		const reference = apiReference();
		expect(node(reference.info).version).toBe(API_VERSION);
		expect(reference.openapi).toBe("3.1.0");
		const others = [
			`GET ${SERVICE_STATUS_ROUTE}`,
			`GET ${EVENTS_ROUTE}`,
			`GET ${IMAGE_ROUTE}`,
			`GET ${OPENAPI_ROUTE}`,
			`GET ${WEB_KEY_ROUTE}`,
			`POST ${SERVICE_STOP_ROUTE}`,
		];
		const routes = Object.entries(node(reference.paths)).flatMap(([path, item]) =>
			Object.keys(node(item)).map((verb) => `${verb.toUpperCase()} ${path}`),
		);
		expect(routes.sort()).toStrictEqual(
			[...Object.values(API_ROUTES).map((path) => `POST ${path}`), ...others].sort(),
		);
	});

	it("gives each method its access, its guard and its output's name as the contracts do", () => {
		const reference = apiReference();
		const api = readFileSync(join(service, "..", "contracts", "src", "api.ts"), "utf8");
		const body = api.slice(api.indexOf("export interface ShipfrApi {"));
		const wrong: string[] = [];
		for (const method of Object.keys(API_ROUTES) as (keyof ShipfrApi)[]) {
			const operation = operationOf(reference, API_ROUTES[method]);
			const access = node(operation["x-shipfr-access"]);
			if (operation.operationId !== method) wrong.push(`${method}: operationId`);
			if (
				access.class !== API_ACCESS[method] ||
				access.write_when !== API_ACCESS_WRITE_WHEN[method]
			) {
				wrong.push(`${method}: access ${JSON.stringify(access)}`);
			}
			const guard = Object.hasOwn(API_GUARD, method)
				? API_GUARD[method as keyof typeof API_GUARD]
				: undefined;
			if (JSON.stringify(operation["x-shipfr-guard"]) !== JSON.stringify(guard && { ...guard })) {
				wrong.push(`${method}: guard`);
			}
			const declared = new RegExp(`\\n\\t${method}\\([^)]*\\): Promise<Outcome<(\\w+)>>;`).exec(
				body,
			)?.[1];
			if (declared === undefined || operation["x-shipfr-type"] !== declared) {
				wrong.push(`${method}: type ${String(operation["x-shipfr-type"])}, declared ${declared}`);
			}
			const schemes = (operation.security as Node[]).flatMap((entry) => Object.keys(entry));
			if (schemes.includes("read_token") !== (API_ACCESS[method] === "read")) {
				wrong.push(`${method}: read token ${schemes.join(",")}`);
			}
			if (schemes.includes("browser") !== (node(operation["x-shipfr-browser"]).page === true)) {
				wrong.push(`${method}: browser ${schemes.join(",")}`);
			}
		}
		expect(wrong).toStrictEqual([]);
		// Every write has a guard, and so does nextIssue, which writes with claim; listControls' check-in has none.
		const guarded = (Object.keys(API_ROUTES) as (keyof ShipfrApi)[]).filter(
			(method) => operationOf(reference, API_ROUTES[method])["x-shipfr-guard"] !== undefined,
		);
		expect(guarded.sort()).toStrictEqual(
			[
				...(Object.keys(API_ACCESS) as (keyof ShipfrApi)[]).filter(
					(method) => API_ACCESS[method] === "write",
				),
				"nextIssue",
			].sort(),
		);
		expect(operationOf(reference, API_ROUTES.nextIssue)["x-shipfr-guard"]).toStrictEqual({
			class: "claim",
			fields: [],
			when: { claim: true },
		});
	});

	it("opens the reference to the token, the read token and a page, and the stop to the token only", () => {
		const reference = apiReference();
		const schemes = (path: string, verb: string): string[] =>
			(operationOf(reference, path, verb).security as Node[]).flatMap((entry) =>
				Object.keys(entry),
			);
		expect(schemes(OPENAPI_ROUTE, "get")).toStrictEqual(["token", "read_token", "browser"]);
		expect(schemes(SERVICE_STATUS_ROUTE, "get")).toStrictEqual(["token", "read_token", "browser"]);
		expect(schemes(WEB_KEY_ROUTE, "get")).toStrictEqual(["token", "browser"]);
		expect(schemes(SERVICE_STOP_ROUTE, "post")).toStrictEqual(["token"]);
	});

	it("resolves every $ref it makes", () => {
		const reference = apiReference();
		const missing: string[] = [];
		const walk = (value: unknown): void => {
			if (Array.isArray(value)) {
				for (const item of value) walk(item);
				return;
			}
			if (typeof value !== "object" || value === null) return;
			for (const [key, item] of Object.entries(value)) {
				if (key === "$ref" && typeof item === "string") {
					const target = item
						.replace(/^#\//, "")
						.split("/")
						.reduce<unknown>((at, part) => node(at)[part], reference);
					if (target === undefined) missing.push(item);
				} else walk(item);
			}
		};
		walk(reference);
		expect(missing).toStrictEqual([]);
	});

	it("keeps every promise each released minor made", () => {
		expect(released()).toContain("v1.0.json");
		const current = apiReference();
		const broken = released().flatMap((name) =>
			incompatibilities(read(join(fixtures, name)), current).map((line) => `${name}: ${line}`),
		);
		expect(broken).toStrictEqual([]);
	});
});

describe("the compatibility check (ADR 0035)", () => {
	type Mutable = Record<string, unknown>;
	const base = (): Mutable => structuredClone(read(join(fixtures, "v1.0.json"))) as Mutable;
	const at = (reference: Mutable, ...keys: string[]): Mutable =>
		keys.reduce<Mutable>((value, key) => value[key] as Mutable, reference);
	const body = (reference: Mutable, method: keyof ShipfrApi): Mutable =>
		at(
			reference,
			"paths",
			API_ROUTES[method],
			"post",
			"requestBody",
			"content",
			"application/json",
			"schema",
		);
	const broken = (change: (reference: Mutable) => void): string[] => {
		const reference = base();
		change(reference);
		return incompatibilities(base(), reference);
	};

	it("passes the released reference against itself", () => {
		expect(incompatibilities(base(), base())).toStrictEqual([]);
	});

	it("fails on a removed key", () => {
		expect(
			broken((reference) => {
				delete at(body(reference, "listIssues"), "properties").limit;
			}),
		).toStrictEqual(["POST /v1/listIssues body.limit: removed"]);
	});

	it("fails on a new required key, and on an optional key made required", () => {
		expect(
			broken((reference) => {
				const schema = body(reference, "createIssue");
				at(schema, "properties").colour = { type: "string" };
				(schema.required as string[]).push("colour");
			}),
		).toStrictEqual(["POST /v1/createIssue body.colour: a new required key"]);
		expect(
			broken((reference) => {
				(body(reference, "editIssue").required as string[]).push("title");
			}),
		).toStrictEqual(["POST /v1/editIssue body.title: became required"]);
	});

	it("fails on a narrowed enum, type or bound", () => {
		expect(
			broken((reference) => {
				const sort = at(body(reference, "listIssues"), "properties", "sort");
				sort.enum = (sort.enum as string[]).filter((value) => value !== "title");
			}),
		).toStrictEqual(['POST /v1/listIssues body.sort: no longer takes "title"']);
		expect(
			broken((reference) => {
				at(body(reference, "editIssue"), "properties", "due").type = "string";
			}),
		).toStrictEqual(["POST /v1/editIssue body.due: no longer takes null"]);
		expect(
			broken((reference) => {
				at(body(reference, "listIssues"), "properties", "limit").maximum = 50;
			}),
		).toStrictEqual(["POST /v1/listIssues body.limit: maximum fell to 50"]);
	});

	it("fails on a removed route, a read made a write, a status no longer answered, and a changed status or category", () => {
		expect(
			broken((reference) => {
				delete at(reference, "paths", API_ROUTES.showIssue, "post", "responses")["409"];
			}),
		).toStrictEqual(["POST /v1/showIssue: no longer answers 409"]);
		expect(
			broken((reference) => {
				delete at(reference, "paths")[API_ROUTES.showIssue];
			}),
		).toStrictEqual(["POST /v1/showIssue: removed"]);
		expect(
			broken((reference) => {
				at(reference, "paths", API_ROUTES.listDocs, "post", "x-shipfr-access").class = "write";
			}),
		).toStrictEqual(["POST /v1/listDocs: a read became a write"]);
		expect(
			broken((reference) => {
				at(reference, "components", "x-shipfr-statuses").conflict = 400;
			}),
		).toStrictEqual(["category conflict: its status changed from 409 to 400"]);
		expect(
			broken((reference) => {
				at(reference, "components", "x-shipfr-errors")["conflict.stale_revision"] =
					"invalid_argument";
			}),
		).toStrictEqual([
			"error conflict.stale_revision: its category changed from conflict to invalid_argument",
		]);
	});

	it("fails on a stricter guard: a required revision, a new mode that needs one, a renamed field", () => {
		const guardOf = (reference: Mutable, method: keyof ShipfrApi): Mutable =>
			at(reference, "paths", API_ROUTES[method], "post", "x-shipfr-guard");
		expect(
			broken((reference) => {
				guardOf(reference, "rankIssue").class = "revision_required";
			}),
		).toStrictEqual(["POST /v1/rankIssue guard: revision_optional became revision_required"]);
		expect(
			broken((reference) => {
				(guardOf(reference, "editEpic").modes as unknown[]).push({
					when: { title: true },
					class: "revision_required",
					fields: ["expected_revision"],
				});
			}),
		).toStrictEqual([
			'POST /v1/editEpic guard: a new mode, {"title":true}, is revision_required where it was revision_optional',
		]);
		expect(
			broken((reference) => {
				guardOf(reference, "updateDoc").fields = ["revision"];
			}),
		).toStrictEqual([
			"POST /v1/updateDoc guard: no longer reads expected_revision",
			"POST /v1/updateDoc guard: needs revision now",
		]);
	});

	it("fails on any other guard change: another class, a mode dropped or added, the mode it holds in", () => {
		const guardOf = (reference: Mutable, method: keyof ShipfrApi): Mutable =>
			at(reference, "paths", API_ROUTES[method], "post", "x-shipfr-guard");
		expect(
			broken((reference) => {
				guardOf(reference, "addAgent").class = "claim";
			}),
		).toStrictEqual(["POST /v1/addAgent guard: state became claim"]);
		expect(
			broken((reference) => {
				guardOf(reference, "checkImportBundle").class = "claim";
			}),
		).toStrictEqual(["POST /v1/checkImportBundle guard: no_write became claim"]);
		expect(
			broken((reference) => {
				delete guardOf(reference, "nextIssue").when;
			}),
		).toStrictEqual(['POST /v1/nextIssue guard: holds always now, not {"claim":true}']);
		expect(
			broken((reference) => {
				guardOf(reference, "addAgent").modes = [
					{ when: { name: true }, class: "claim", fields: [] },
				];
			}),
		).toStrictEqual([
			'POST /v1/addAgent guard: a new mode, {"name":true}, is claim where it was state',
		]);
		expect(
			broken((reference) => {
				delete guardOf(reference, "importBundle").modes;
			}),
		).toStrictEqual([
			'POST /v1/importBundle guard: the mode {"mode":"init"} is revision_required now, not create',
		]);
	});

	it("allows a guard to loosen: a required revision made optional, a new optional field", () => {
		expect(
			broken((reference) => {
				const guard = at(reference, "paths", API_ROUTES.removeView, "post", "x-shipfr-guard");
				guard.class = "revision_optional";
				const create = at(reference, "paths", API_ROUTES.createProject, "post", "x-shipfr-guard");
				create.fields = ["idempotency_key"];
				const responses = at(reference, "paths", API_ROUTES.showIssue, "post", "responses");
				responses["418"] = responses["409"];
			}),
		).toStrictEqual([]);
	});

	it("allows what a minor may add: a method, an optional key, a wider enum, an error code", () => {
		expect(
			broken((reference) => {
				at(reference, "paths")["/v1/newMethod"] = structuredClone(
					at(reference, "paths", API_ROUTES.showIssue),
				);
				at(body(reference, "listIssues"), "properties").colour = { type: "string" };
				const sort = at(body(reference, "listIssues"), "properties", "sort");
				sort.enum = [...(sort.enum as string[]), "colour"];
				at(reference, "components", "x-shipfr-errors")["issue.new_code"] = "conflict";
			}),
		).toStrictEqual([]);
	});
});
