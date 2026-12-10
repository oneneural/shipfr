import type { SchemaNode, SchemaType } from "@shipfr/contracts";

/**
 * Core's JSON Schema checker: the subset of Draft 2020-12 ShipFR's published schemas use (`SchemaNode` lists it), read
 * from the schema itself, so a check is exactly what the published schema says. The import bundle's check
 * (`bundle-check.ts`) and the file format's schemas (ADR 0037) share it, and no dependency is needed. Pure.
 *
 * A node's own keywords are checked first (`const`, `enum`, `type`, then a string's, a number's or a list's bounds);
 * the first that fails is the one fault reported, and nothing inside the value is checked. Then each item, each key,
 * and `allOf`, `anyOf`, `oneOf`, `not` and `if`/`then`, each adding its own faults.
 */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

/** One way a value breaks its schema. `key` and `path` are dotted, with `[i]` for an item; "" is the whole value. */
export type SchemaFault =
	| { readonly kind: "missing"; readonly key: string }
	| {
			readonly kind: "unknown";
			readonly key: string;
			/** The object the key is in, and its schema, which doesn't name the key. */
			readonly path: string;
			readonly parent: SchemaNode;
	  }
	| {
			readonly kind: "value";
			readonly path: string;
			/** What the value must be: the node's `description`, or words for the keyword it breaks. */
			readonly wanted: string;
			readonly value: Json;
	  };

/**
 * Checks `value` against `node` (by default `root`), adding a fault to `out` for each part that fails. `$ref`s are
 * `#/$defs/<name>` of `root`. True when nothing failed.
 */
export function checkSchema(
	root: SchemaNode,
	value: unknown,
	out: SchemaFault[],
	given: SchemaNode = root,
	path = "",
): boolean {
	const node = resolveRef(root, given);
	const must = node.description ?? null;
	const bad = (wanted: string): false => {
		out.push({ kind: "value", path, wanted, value: value as Json });
		return false;
	};
	if (node.const !== undefined && value !== node.const) return bad(JSON.stringify(node.const));
	if (node.enum !== undefined && !node.enum.some((allowed) => allowed === value)) {
		return bad(`one of ${node.enum.map(String).join(", ")}`);
	}
	if (node.type !== undefined) {
		const types = typesOf(node);
		if (!types.some((type) => isType(value, type))) {
			return bad(must ?? types.map(typeWords).join(" or "));
		}
	}
	if (typeof value === "string") {
		const length = [...value].length;
		if (node.minLength !== undefined && length < node.minLength) {
			return bad(must ?? `at least ${node.minLength} characters`);
		}
		if (node.maxLength !== undefined && length > node.maxLength) {
			return bad(must ?? `at most ${node.maxLength} characters`);
		}
		if (node.pattern !== undefined && !patternOf(node.pattern).test(value)) {
			return bad(must ?? `of the form ${node.pattern}`);
		}
	}
	if (typeof value === "number") {
		if (node.exclusiveMinimum !== undefined && !(value > node.exclusiveMinimum)) {
			return bad(`greater than ${node.exclusiveMinimum}`);
		}
		if (node.minimum !== undefined && !(value >= node.minimum)) {
			return bad(must ?? `at least ${node.minimum}`);
		}
		if (node.maximum !== undefined && !(value <= node.maximum)) {
			return bad(must ?? `at most ${node.maximum}`);
		}
	}
	let ok = true;
	if (Array.isArray(value)) {
		if (node.minItems !== undefined && value.length < node.minItems) {
			return bad(must ?? `a list of at least ${node.minItems} items`);
		}
		if (node.maxItems !== undefined && value.length > node.maxItems) {
			return bad(must ?? `a list of at most ${node.maxItems} items`);
		}
		if (node.uniqueItems === true && new Set(value.map(canonical)).size !== value.length) {
			return bad(must ?? "a list whose items all differ");
		}
		const contains = node.contains;
		if (contains !== undefined && !value.some((item) => matches(root, contains, item))) {
			return bad(must ?? `a list with an item that is ${summary(root, contains)}`);
		}
		const items = node.items;
		if (items !== undefined) {
			value.forEach((item, i) => {
				ok = checkSchema(root, item, out, items, `${path}[${i}]`) && ok;
			});
		}
	}
	if (isJsonObject(value)) {
		const properties = node.properties ?? {};
		for (const key of node.required ?? []) {
			if (Object.hasOwn(value, key)) continue;
			ok = false;
			out.push({ kind: "missing", key: join(path, key) });
		}
		for (const key of Object.keys(value)) {
			const at = join(path, key);
			if (
				node.propertyNames !== undefined &&
				!checkSchema(root, key, out, node.propertyNames, at)
			) {
				ok = false;
				continue;
			}
			const property = Object.hasOwn(properties, key) ? properties[key] : undefined;
			const rule = property ?? node.additionalProperties;
			if (rule === undefined) continue;
			if (rule === false) {
				ok = false;
				out.push({ kind: "unknown", key: at, path, parent: node });
				continue;
			}
			ok = checkSchema(root, value[key], out, rule, at) && ok;
		}
	}
	for (const part of node.allOf ?? []) ok = checkSchema(root, value, out, part, path) && ok;
	if (node.anyOf !== undefined && !node.anyOf.some((part) => matches(root, part, value))) {
		ok = false;
		either(node.anyOf);
	}
	if (node.oneOf !== undefined) {
		const matched = node.oneOf.filter((part) => matches(root, part, value)).length;
		if (matched === 0) either(node.oneOf);
		else if (matched > 1) bad(must ?? `only one of ${forms(node.oneOf)}`);
		ok = matched === 1 && ok;
	}
	if (node.not !== undefined && matches(root, node.not, value)) {
		ok = bad(must ?? `not ${summary(root, node.not)}`);
	}
	if (node.if !== undefined && node.then !== undefined && matches(root, node.if, value)) {
		ok = checkSchema(root, value, out, node.then, path) && ok;
	}
	return ok;

	/** No branch matched: the faults of the one branch of the value's type, or what the branches allow. */
	function either(branches: readonly SchemaNode[]): void {
		const fitting = branches.filter((part) => fitsType(root, part, value));
		const [only] = fitting;
		if (fitting.length === 1 && only !== undefined) checkSchema(root, value, out, only, path);
		else bad(must ?? forms(branches));
	}

	function forms(branches: readonly SchemaNode[]): string {
		return branches.map((part) => summary(root, part)).join(", or ");
	}
}

/** Whether `value` passes `node`, reporting nothing. */
function matches(root: SchemaNode, node: SchemaNode, value: unknown): boolean {
	return checkSchema(root, value, [], node);
}

/** A fault as a sentence; `whole` names the value itself, such as "The line" or "The frontmatter". */
export function faultMessage(fault: SchemaFault, whole = "The value"): string {
	switch (fault.kind) {
		case "missing":
			return `Missing required key \`${fault.key}\`.`;
		case "unknown":
			return `Unknown key \`${fault.key}\`.`;
		default: {
			const shown = fault.path === "" ? whole : `\`${fault.path}\``;
			return `${shown} must be ${fault.wanted} (it is ${shortJson(fault.value)}).`;
		}
	}
}

/** A node with its `$ref` followed (only `#/$defs/<name>` of `root`). */
export function resolveRef(root: SchemaNode, node: SchemaNode): SchemaNode {
	if (node.$ref === undefined) return node;
	const name = node.$ref.replace(/^#\/\$defs\//, "");
	const defs = root.$defs ?? {};
	const target = Object.hasOwn(defs, name) ? defs[name] : undefined;
	if (target === undefined || name === node.$ref) {
		throw new Error(`The schema ${root.$id ?? ""} names ${node.$ref}, which it doesn't define.`);
	}
	return resolveRef(root, target);
}

export function isJsonObject(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function typeWords(type: SchemaType): string {
	if (type === "null") return "null";
	return /^[aeiou]/.test(type) ? `an ${type}` : `a ${type}`;
}

/** A value as JSON, cut to 40 characters. */
export function shortJson(value: Json): string {
	const text = value === undefined ? "missing" : JSON.stringify(value);
	return text.length > 40 ? `${text.slice(0, 37)}...` : text;
}

/** What a node allows, in a few words: its description, else its constant, values or types. */
function summary(root: SchemaNode, given: SchemaNode): string {
	const node = resolveRef(root, given);
	if (node.description !== undefined) return node.description;
	if (node.const !== undefined) return JSON.stringify(node.const);
	if (node.enum !== undefined) return `one of ${node.enum.map(String).join(", ")}`;
	if (node.type !== undefined) return typesOf(node).map(typeWords).join(" or ");
	return "of another form";
}

/** Whether a branch is for the value's type: by its `type`, else its constant's or values' types; any type without. */
function fitsType(root: SchemaNode, given: SchemaNode, value: unknown): boolean {
	const node = resolveRef(root, given);
	if (node.type !== undefined) return typesOf(node).some((type) => isType(value, type));
	const allowed = node.const !== undefined ? [node.const] : node.enum;
	return allowed === undefined || allowed.some((each) => typeof each === typeof value);
}

function typesOf(node: SchemaNode): readonly SchemaType[] {
	const { type } = node;
	return type === undefined ? [] : typeof type === "string" ? [type] : type;
}

function isType(value: unknown, type: SchemaType): boolean {
	switch (type) {
		case "object":
			return isJsonObject(value);
		case "array":
			return Array.isArray(value);
		case "null":
			return value === null;
		case "integer":
			return Number.isInteger(value);
		default:
			return typeof value === type;
	}
}

/** Patterns as JSON Schema reads them: ECMA-262 with Unicode, unanchored. */
const PATTERNS = new Map<string, RegExp>();

function patternOf(source: string): RegExp {
	let pattern = PATTERNS.get(source);
	if (pattern === undefined) {
		pattern = new RegExp(source, "u");
		PATTERNS.set(source, pattern);
	}
	return pattern;
}

/** A JSON value as text with its keys sorted, so two equal values give one text (`uniqueItems`). */
function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	if (isJsonObject(value)) {
		const keys = Object.keys(value).sort();
		return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

function join(path: string, key: string): string {
	return path === "" ? key : `${path}.${key}`;
}
