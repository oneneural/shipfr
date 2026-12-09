import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { API_ROUTES, ERROR_CATEGORY, type ShipfrApi } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { INPUT_SCHEMAS } from "../src/schemas.ts";

// ADR 0035's 1.0 request fixtures: one file per method, kept as API 1.0 took them. apps/shipfr's
// api-requests-1.0.test.ts sends them through the service over the real core; this checks that every method has one,
// driven by API_ROUTES so a new method needs its own, and that each body still fits its method's input schema.

const FOLDER = fileURLToPath(new URL("./fixtures/api/requests-1.0/", import.meta.url));

type Method = keyof ShipfrApi;

interface Fixture {
	readonly method: string;
	readonly requests: readonly {
		readonly method?: string;
		readonly body: unknown;
		readonly answer: { readonly ok: boolean; readonly code?: string };
	}[];
}

const methods = Object.keys(API_ROUTES) as Method[];
const files = readdirSync(FOLDER).sort();
const fixtures = files.map(
	(name) => [name, JSON.parse(readFileSync(join(FOLDER, name), "utf8")) as Fixture] as const,
);

/**
 * A body with its placeholders given values of the shape they stand for: a place for `{home}` and `{project}`, and for
 * an earlier answer's value, a revision where it names one.
 */
function standIns(value: unknown): unknown {
	if (typeof value === "string") {
		const earlier = /^\{\d+\.([\w.]+)\}$/.exec(value);
		if (earlier !== null) {
			return earlier[1]?.endsWith("revision") ? `sha256:${"0".repeat(64)}` : "/home/dana/x";
		}
		return value.replaceAll("{home}", "/home/dana").replaceAll("{project}", "/home/dana/dev/atlas");
	}
	if (Array.isArray(value)) return value.map(standIns);
	if (typeof value === "object" && value !== null) {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, standIns(item)]));
	}
	return value;
}

describe("API 1.0's request fixtures (ADR 0035)", () => {
	it("are the seed and one file for every method, named by it", () => {
		expect(files).toStrictEqual(["seed.json", ...methods.map((method) => `${method}.json`)].sort());
		for (const [name, fixture] of fixtures) expect(`${fixture.method}.json`).toBe(name);
	});

	it("call their own method, and every request names a method and records what 1.0 answered", () => {
		const wrong: string[] = [];
		for (const [name, fixture] of fixtures) {
			if (
				fixture.method !== "seed" &&
				!fixture.requests.some((request) => (request.method ?? fixture.method) === fixture.method)
			) {
				wrong.push(`${name}: never calls ${fixture.method}`);
			}
			for (const [index, request] of fixture.requests.entries()) {
				const method = request.method ?? fixture.method;
				if (!(method in API_ROUTES)) wrong.push(`${name} #${index}: no method ${method}`);
				const { answer } = request;
				const recorded =
					answer.ok === true
						? answer.code === undefined
						: typeof answer.code === "string" && answer.code in ERROR_CATEGORY;
				// A refusal of the body is never what a fixture keeps: it would promise nothing.
				if (!recorded || answer.code === "invalid_input") {
					wrong.push(`${name} #${index}: answer ${JSON.stringify(answer)}`);
				}
			}
		}
		expect(wrong).toStrictEqual([]);
	});

	it("each fit their method's input schema", () => {
		const unfit: string[] = [];
		for (const [name, fixture] of fixtures) {
			for (const [index, request] of fixture.requests.entries()) {
				const method = (request.method ?? fixture.method) as Method;
				const parsed = INPUT_SCHEMAS[method]?.safeParse(standIns(request.body));
				if (parsed?.success !== true) {
					unfit.push(`${name} #${index} (${method}): ${JSON.stringify(parsed?.error.issues)}`);
				}
			}
		}
		expect(unfit).toStrictEqual([]);
	});
});
