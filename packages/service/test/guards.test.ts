import {
	API_ACCESS,
	API_GUARD,
	type ApiGuardWhen,
	type GuardedMethod,
	type ShipfrApi,
	type WriteMethod,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { INPUT_SCHEMAS } from "../src/schemas.ts";

// ADR 0035: API_GUARD gives every write method its guard (and nextIssue, which writes with claim), and each field and mode it names is an input key the
// service's schema for that method takes, so the reference built from both (x-shipfr-guard) can't name a key a caller
// can't send.

interface JsonNode {
	readonly type?: string | readonly string[];
	readonly properties?: Readonly<Record<string, JsonNode>>;
	readonly items?: JsonNode;
	readonly anyOf?: readonly JsonNode[];
	readonly oneOf?: readonly JsonNode[];
}

/** Whether the schema takes the dotted path: `items.expected_revision` is the key in each item of `items`. */
function takes(node: JsonNode, path: readonly string[]): boolean {
	if (path.length === 0) return true;
	const options = [node, ...(node.anyOf ?? []), ...(node.oneOf ?? [])];
	return options.some((option) => {
		const object = option.items ?? option;
		const [head, ...rest] = path;
		const next = head === undefined ? undefined : object.properties?.[head];
		return next !== undefined && takes(next, rest);
	});
}

describe("API_GUARD (ADR 0035)", () => {
	const writes = (Object.keys(API_ACCESS) as (keyof ShipfrApi)[])
		.filter((method) => API_ACCESS[method] === "write")
		.sort();

	it("classes exactly the write methods, and nextIssue in its claiming form", () => {
		expect(Object.keys(API_GUARD).sort()).toStrictEqual([...writes, "nextIssue"].sort());
		expect(API_GUARD.nextIssue).toStrictEqual({
			class: "claim",
			fields: [],
			when: { claim: true },
		});
	});

	it("names only keys each method's input schema takes, in its fields and its modes", () => {
		const unknown: string[] = [];
		for (const [method, guard] of Object.entries(API_GUARD) as [
			GuardedMethod,
			(typeof API_GUARD)[GuardedMethod],
		][]) {
			const schema = z.toJSONSchema(INPUT_SCHEMAS[method], {
				unrepresentable: "any",
				io: "input",
			}) as JsonNode;
			const whens: ApiGuardWhen[] = [
				...(guard.when === undefined ? [] : [guard.when]),
				...(guard.modes ?? []).map((mode) => mode.when),
			];
			const keys = [
				...guard.fields,
				...(guard.modes ?? []).flatMap((mode) => mode.fields),
				...whens.flatMap((when) => Object.keys(when)),
			];
			for (const key of keys) {
				if (!takes(schema, key.split("."))) unknown.push(`${method}: ${key}`);
			}
		}
		expect(unknown).toStrictEqual([]);
	});

	it("names a revision for every revision class, and keeps a mode's class apart from its method's", () => {
		const wrong: string[] = [];
		for (const [method, guard] of Object.entries(API_GUARD)) {
			const classes = [guard, ...(guard.modes ?? [])];
			for (const { class: kind, fields } of classes) {
				const revision = kind === "revision_required" || kind === "revision_optional";
				if (revision && fields.length === 0) wrong.push(`${method}: ${kind} reads no field`);
			}
			for (const mode of guard.modes ?? []) {
				if (mode.class === guard.class) wrong.push(`${method}: a mode repeats ${guard.class}`);
			}
		}
		expect(wrong).toStrictEqual([]);
	});

	it("requires the revision for every whole-body replace, a section set and a view's removal", () => {
		const required = (method: WriteMethod): string[] => {
			const guard = API_GUARD[method];
			return [
				...(guard.class === "revision_required" ? ["always"] : []),
				...(guard.modes ?? [])
					.filter((mode) => mode.class === "revision_required")
					.map((mode) => JSON.stringify(mode.when)),
			];
		};
		expect({
			editIssue: required("editIssue"),
			editMilestone: required("editMilestone"),
			editEpic: required("editEpic"),
			editCycle: required("editCycle"),
			editRelease: required("editRelease"),
			editView: required("editView"),
			removeView: required("removeView"),
		}).toStrictEqual({
			editIssue: ['{"body":true}', '{"description":true}', '{"section.mode":"set"}'],
			editMilestone: ['{"body":true}'],
			editEpic: ['{"body":true}'],
			editCycle: ['{"body":true}'],
			editRelease: ['{"body":true}', '{"regenerate_notes":true}'],
			editView: ['{"body":true}'],
			removeView: ["always"],
		});
	});
});
