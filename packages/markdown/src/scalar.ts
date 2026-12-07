import { isMap, isScalar, isSeq, type Node, parseDocument, Scalar } from "yaml";
import { YAML_OPTIONS } from "./issue-source.ts";

/** Where a new scalar is written: after `key: `, after `- ` in a block list, or inside `[...]` or `{...}`. */
export type ScalarContext = "map" | "list" | "flow";

/**
 * Writes a string as a YAML scalar in the given style: double-quoted and single-quoted keep their quotes, and
 * plain stays plain only when it reads back as the same string where it is written; otherwise it becomes
 * double-quoted.
 */
export function renderScalar(
	value: string,
	style: Scalar.Type | undefined,
	context: ScalarContext = "map",
): string {
	if (style === Scalar.QUOTE_SINGLE) return `'${value.replaceAll("'", "''")}'`;
	if (style === Scalar.QUOTE_DOUBLE) return doubleQuoted(value);
	return isSafePlain(value, context) ? value : doubleQuoted(value);
}

/** A number as YAML reads it back: the shortest decimal JavaScript gives. Callers pass finite numbers only. */
export function renderNumber(value: number): string {
	return String(value);
}

/** A new list on one line, `[a, b]`, each item plain when it reads back inside a flow list. */
export function renderFlowList(
	items: readonly (string | Readonly<Record<string, string>>)[],
): string {
	const rendered = items.map((item) =>
		typeof item === "string" ? renderScalar(item, Scalar.PLAIN, "flow") : renderFlowMapping(item),
	);
	return `[${rendered.join(", ")}]`;
}

/**
 * A new block list item's lines, without the dash and its indent (ADR 0013): one line for a string, one per key for a
 * mapping, its values plain when they read back the same.
 */
export function renderBlockItem(item: string | Readonly<Record<string, string>>): string[] {
	if (typeof item === "string") return [renderScalar(item, undefined, "list")];
	return Object.entries(item).map(
		([key, value]) => `${key}: ${renderScalar(value, undefined, "map")}`,
	);
}

/** A new block list's lines under its key: `  - ` before an item's first line, `    ` before the rest. */
export function renderBlockList(
	items: readonly (string | Readonly<Record<string, string>>)[],
): string[] {
	return items.flatMap((item) =>
		renderBlockItem(item).map((line, i) => `${i === 0 ? "  - " : "    "}${line}`),
	);
}

/** A new block mapping's lines under its key, two spaces in, one key per line, in the given key order. */
export function renderBlockMapping(entries: Readonly<Record<string, string | number>>): string[] {
	return Object.entries(entries).map(
		([key, value]) =>
			`  ${key}: ${typeof value === "number" ? renderNumber(value) : renderScalar(value, undefined, "map")}`,
	);
}

/** A new mapping on one line, `{ value: 3, unit: points }`, in the given key order. */
export function renderFlowMapping(entries: Readonly<Record<string, string | number>>): string {
	const pairs = Object.entries(entries).map(
		([key, value]) =>
			`${key}: ${typeof value === "number" ? renderNumber(value) : renderScalar(value, Scalar.PLAIN, "flow")}`,
	);
	return `{ ${pairs.join(", ")} }`;
}

/** JSON strings are valid YAML double-quoted scalars. */
function doubleQuoted(value: string): string {
	return JSON.stringify(value);
}

const PROBE: Readonly<Record<ScalarContext, (value: string) => string>> = {
	map: (value) => `key: ${value}\n`,
	list: (value) => `- ${value}\n`,
	flow: (value) => `[${value}]\n`,
};

/**
 * The words YAML 1.1 reads as a boolean, in any case. ShipFR reads YAML 1.2, where most of them are strings, but
 * a person's other tools may read `assignee: no` as false, so ShipFR never writes one plain.
 */
const YAML11_BOOLEAN = /^(?:y|yes|n|no|on|off|true|false)$/i;

/**
 * True when `value` written unquoted in `context` parses back as exactly that string (not a number, null,
 * comment...) and is not a word YAML 1.1 reads as a boolean.
 */
export function isSafePlain(value: string, context: ScalarContext = "map"): boolean {
	if (YAML11_BOOLEAN.test(value)) return false;
	const document = parseDocument(PROBE[context](value), YAML_OPTIONS);
	if (document.errors.length > 0 || document.warnings.length > 0) return false;
	const contents = document.contents;
	let node: Node | null | undefined;
	if (context === "map") {
		if (!isMap(contents) || contents.items.length !== 1) return false;
		const item = contents.items[0]?.value;
		node = isScalar(item) ? item : null;
	} else {
		if (!isSeq(contents) || contents.items.length !== 1) return false;
		const item = contents.items[0];
		node = isScalar(item) ? item : null;
	}
	return isScalar(node) && node.type === Scalar.PLAIN && node.value === value;
}
