import type { SchemaNode } from "@shipfr/contracts";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { checkSchema, faultMessage, type SchemaFault } from "../src/json-schema.ts";

// Core's JSON Schema checker (SHIP-365.4): each keyword it reads passes and fails as ajv does, and says why.

const faultsOf = (schema: SchemaNode, value: unknown): SchemaFault[] => {
	const out: SchemaFault[] = [];
	checkSchema(schema, value, out);
	return out;
};
const messages = (schema: SchemaNode, value: unknown): string[] =>
	faultsOf(schema, value).map((fault) => faultMessage(fault));

/** Each keyword with values that pass and values that fail it. */
const CASES: readonly { name: string; schema: SchemaNode; pass: unknown[]; fail: unknown[] }[] = [
	{ name: "integer", schema: { type: "integer" }, pass: [1, 1.0, -3], fail: [1.5, "1", null] },
	{ name: "type list", schema: { type: ["string", "null"] }, pass: ["a", null], fail: [1, []] },
	{ name: "enum with null", schema: { enum: ["a", null] }, pass: ["a", null], fail: ["b", 0] },
	{ name: "const", schema: { const: 1 }, pass: [1], fail: [2, "1"] },
	{
		name: "minimum and maximum",
		schema: { type: "number", minimum: 1, maximum: 6 },
		pass: [1, 6],
		fail: [0, 7],
	},
	{
		name: "minLength and maxLength count code points",
		schema: { type: "string", minLength: 1, maxLength: 2 },
		pass: ["a", "😀😀"],
		fail: ["", "abc"],
	},
	{
		name: "pattern with Unicode",
		schema: { type: "string", pattern: "^[^\\u0085]+$" },
		pass: ["a"],
		fail: ["a\u0085"],
	},
	{
		name: "minItems, maxItems and uniqueItems",
		schema: { type: "array", minItems: 1, maxItems: 3, uniqueItems: true },
		pass: [[1], [{ a: 1, b: 2 }, { a: 2 }]],
		fail: [
			[],
			[1, 2, 3, 4],
			[
				{ a: 1, b: 2 },
				{ b: 2, a: 1 },
			],
		],
	},
	{
		name: "contains",
		schema: { type: "array", contains: { const: "done" } },
		pass: [["a", "done"]],
		fail: [["a"], []],
	},
	{
		name: "propertyNames",
		schema: { type: "object", propertyNames: { type: "string", pattern: "^(?!shipfr$)[a-z]+$" } },
		pass: [{ acme: 1 }, {}],
		fail: [{ shipfr: 1 }, { Acme: 1 }],
	},
	{
		name: "additionalProperties as a schema",
		schema: { type: "object", additionalProperties: { type: "string" } },
		pass: [{ a: "x" }],
		fail: [{ a: 1 }],
	},
	{
		name: "allOf",
		schema: { allOf: [{ type: "string" }, { minLength: 2 }] },
		pass: ["ab"],
		fail: ["a", 1],
	},
	{
		name: "anyOf",
		schema: { anyOf: [{ type: "null" }, { type: "string", pattern: "^a" }] },
		pass: [null, "ab"],
		fail: ["b", 1],
	},
	{
		name: "oneOf",
		schema: { oneOf: [{ type: "integer" }, { type: "number", minimum: 2 }] },
		pass: [1, 2.5],
		fail: [3, "x"],
	},
	{ name: "not", schema: { not: { type: "null" } }, pass: [1, "a"], fail: [null] },
	{
		name: "if and then",
		schema: {
			type: "object",
			if: { required: ["kind"], properties: { kind: { const: "decision" } } },
			// biome-ignore lint/suspicious/noThenProperty: JSON Schema's `then` keyword, never awaited.
			then: { required: ["options"] },
		},
		pass: [{ kind: "question" }, { kind: "decision", options: [] }, {}],
		fail: [{ kind: "decision" }],
	},
	{
		name: "$ref to $defs",
		schema: { $defs: { id: { type: "string", pattern: "^m-" } }, $ref: "#/$defs/id" },
		pass: ["m-1"],
		fail: ["x"],
	},
];

describe("core's JSON Schema checker", () => {
	it.each(CASES)("reads $name as ajv does", ({ schema, pass, fail }) => {
		const ajv = new Ajv2020({ strict: false }).compile(schema);
		for (const value of pass) {
			expect(faultsOf(schema, value), JSON.stringify(value)).toStrictEqual([]);
			expect(ajv(value), JSON.stringify(value)).toBe(true);
		}
		for (const value of fail) {
			expect(faultsOf(schema, value).length, JSON.stringify(value)).toBeGreaterThan(0);
			expect(ajv(value), JSON.stringify(value)).toBe(false);
		}
	});

	it("names the key and what it must be", () => {
		const schema: SchemaNode = {
			type: "object",
			required: ["uid"],
			properties: {
				due: {
					anyOf: [{ type: "null" }, { description: "a date", type: "string", pattern: "^d" }],
				},
				kind: { enum: ["a", "b"] },
				delimiter: { description: "absent: only a csv import has one", not: {} },
			},
			additionalProperties: false,
		};
		expect(messages(schema, { due: "x", kind: "c", delimiter: ",", extra: 1 })).toStrictEqual([
			"Missing required key `uid`.",
			'`due` must be a date (it is "x").',
			'`kind` must be one of a, b (it is "c").',
			'`delimiter` must be absent: only a csv import has one (it is ",").',
			"Unknown key `extra`.",
		]);
	});

	it("says what any branch allows when no single branch takes the value's type", () => {
		const schema: SchemaNode = {
			anyOf: [
				{ type: "string", pattern: "^a", description: "a name" },
				{ type: "string", pattern: "^b", description: "a path" },
			],
		};
		expect(messages(schema, "c")).toStrictEqual([
			'The value must be a name, or a path (it is "c").',
		]);
		expect(messages({ anyOf: [{ const: "any" }, { type: "array" }] }, 3)).toStrictEqual([
			'The value must be "any", or an array (it is 3).',
		]);
	});
});
