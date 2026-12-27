import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { API_ROUTES, API_SINCE, API_VERSION, apiMinorFor, type ShipfrApi } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { apiReference } from "../src/reference.ts";

// ADR 0035 (SHIP-421): `API_SINCE` tells a client what an older service lacks before it sends a call, so it must name
// every method, input key and value a minor added. This compares the released references with each other and with the
// one built now, and fails on an addition the table doesn't have.

type Node = Readonly<Record<string, unknown>>;
const node = (value: unknown): Node =>
	typeof value === "object" && value !== null ? (value as Node) : {};

/** Every input key a schema takes, as a dotted path (a list's items keep its path), and each value of an enum. */
function takes(schema: Node, at = "", found = new Set<string>()): Set<string> {
	for (const [key, child] of Object.entries(node(schema.properties))) {
		const path = at === "" ? key : `${at}.${key}`;
		found.add(path);
		takes(node(child), path, found);
	}
	for (const value of [
		...(Array.isArray(schema.enum) ? schema.enum : []),
		...(schema.const === undefined ? [] : [schema.const]),
	]) {
		if (typeof value === "string") found.add(`${at}=${value}`);
	}
	if (schema.items !== undefined) takes(node(schema.items), at, found);
	for (const each of ["anyOf", "oneOf", "allOf"]) {
		for (const child of Array.isArray(schema[each]) ? (schema[each] as unknown[]) : []) {
			takes(node(child), at, found);
		}
	}
	return found;
}

function inputOf(reference: Node, method: string): Set<string> | null {
	const post = node(node(node(reference.paths)[`/v1/${method}`]).post);
	if (Object.keys(post).length === 0) return null;
	const json = node(node(node(post.requestBody).content)["application/json"]);
	return takes(node(json.schema));
}

const fixtures = join(import.meta.dirname, "fixtures", "api");
const minorOf = (version: string): number => Number(version.split(".")[1]);
const references = new Map<number, Node>(
	readdirSync(fixtures)
		.filter((name) => /^v1\.\d+\.json$/.test(name))
		.map((name) => [
			minorOf(name.slice(1, -".json".length)),
			JSON.parse(readFileSync(join(fixtures, name), "utf8")) as Node,
		]),
);
references.set(minorOf(API_VERSION), apiReference());

describe("what each API minor added", () => {
	it("is in API_SINCE, all of it and nothing else", () => {
		const added: Record<string, { method?: number; inputs?: Record<string, number> }> = {};
		const minors = [...references.keys()].sort((a, b) => a - b);
		for (const [index, minor] of minors.entries()) {
			const before = references.get(minors[index - 1] ?? -1);
			if (before === undefined) continue;
			for (const method of Object.keys(API_ROUTES)) {
				const now = inputOf(node(references.get(minor)), method);
				if (now === null) continue;
				const then = inputOf(before, method);
				if (then === null) {
					added[method] = { method: minor };
					continue;
				}
				for (const path of now) {
					if (then.has(path)) continue;
					const entry = added[method] ?? {};
					added[method] = { ...entry, inputs: { ...entry.inputs, [path]: minor } };
				}
			}
		}
		// A changed answer isn't in a reference: the table alone says it, for a method the older minors have.
		const shown = Object.entries(API_SINCE).map(([method, { answer, ...rest }]) => {
			if (answer !== undefined) {
				expect(answer).toBeGreaterThan(rest.method ?? 0);
				expect(answer).toBeLessThanOrEqual(minorOf(API_VERSION));
			}
			return [method, rest];
		});
		expect(Object.fromEntries(shown)).toStrictEqual(added);
	});

	it("finds a key added deep in a list and a value added to an enum", () => {
		const schema = (more: object, values: string[]) => ({
			properties: {
				items: {
					type: "array",
					items: { anyOf: [{ properties: { ref: {}, ...more } }] },
				},
				status: { enum: values },
			},
		});
		const old = takes(schema({}, ["todo"]));
		const now = [...takes(schema({ later: {} }, ["todo", "parked"]))].filter((p) => !old.has(p));
		expect(now).toStrictEqual(["items.later", "status=parked"]);
	});
});

describe("the minor a call needs", () => {
	it("is the method's, and 0 for what 1.0 had", () => {
		expect(apiMinorFor("projectHome", { scope: { cwd: "/a" } })).toBe(2);
		expect(apiMinorFor("rankMilestone", {})).toBe(1);
		expect(apiMinorFor("showIssue", { ref: "ATL-1" })).toBe(0);
	});

	it("is the answer's for every import from Backlog.md, whatever the input sends (SHIP-582)", () => {
		for (const mode of ["dry_run", "apply", "verify"]) {
			expect(apiMinorFor("importBacklog", { mode, folder: "/a" })).toBe(4);
		}
		expect(apiMinorFor("importBacklog", undefined)).toBe(4);
		expect(apiMinorFor("importBundle", { mode: "dry_run" })).toBe(0);
	});

	it("is 5 for controls asked by the state unverified, which an older service refuses", () => {
		expect(apiMinorFor("listControls", { state: ["pending", "unverified"] })).toBe(5);
		expect(apiMinorFor("listControls", { state: ["pending"] })).toBe(0);
	});

	it("is a sent key's or value's when that is later, wherever it is, and only when it is sent", () => {
		const since = {
			editIssue: { inputs: { "items.later": 3, "status=parked": 4 } },
		} as unknown as Partial<Record<keyof ShipfrApi, object>>;
		const minor = (input: unknown) => apiMinorFor("editIssue", input, since);
		expect(minor({ items: [{ ref: "A-1" }, { later: null }] })).toBe(3);
		expect(minor({ items: [{ later: 1 }], status: "parked" })).toBe(4);
		expect(minor({ items: [{ later: undefined }], status: "todo", later: 1 })).toBe(0);
		expect(minor(undefined)).toBe(0);
	});
});
