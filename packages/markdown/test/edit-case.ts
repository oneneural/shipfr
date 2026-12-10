import {
	type BodyLineEdit,
	type EditSourceResult,
	editSource,
	type FieldValue,
	parseSource,
	planSection,
	revisionOf,
	type SectionWrite,
} from "../src/index.ts";

/**
 * An edit case's `edit.json` (docs/format/conformance/README.md): `editSource`'s input without the revision, which is
 * `before.md`'s, or a section write that `planSection` plans on the body as line edits.
 */
export interface EditCase {
	readonly fields?: readonly FieldValue[];
	readonly body?: string;
	readonly lines?: readonly BodyLineEdit[];
	readonly section?: SectionWrite;
}

const FIELD_KEYS = ["quote", "replaceCollection", "replaceScalar", "block", "whole"];
const LINE_KEYS = new Map([
	["splice", ["line", "start", "end", "text"]],
	["insert", ["before", "lines"]],
	["replace", ["from", "to", "lines"]],
]);

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Checks that `value` is an object with every required key, and no key but those and the optional ones. */
function checkKeys(
	where: string,
	value: unknown,
	required: readonly string[],
	optional: readonly string[] = [],
): Record<string, unknown> {
	if (!isObject(value)) throw new Error(`${where} is not an object`);
	const missing = required.filter((key) => !Object.hasOwn(value, key));
	if (missing.length > 0) throw new Error(`${where} lacks ${missing.join(", ")}`);
	const known = new Set([...required, ...optional]);
	const unknown = Object.keys(value).filter((key) => !known.has(key));
	if (unknown.length > 0) throw new Error(`${where} has unknown keys: ${unknown.join(", ")}`);
	return value;
}

function checkList(
	where: string,
	value: unknown,
	check: (item: unknown, at: string) => void,
): void {
	if (!Array.isArray(value)) throw new Error(`${where} is not a list`);
	for (const [index, item] of value.entries()) check(item, `${where}[${index}]`);
}

/** Reads an `edit.json`'s text; throws naming what is wrong with it, a misspelled key at any depth included. */
export function readEditCase(text: string): EditCase {
	const edit = checkKeys("edit.json", JSON.parse(text), [], ["fields", "body", "lines", "section"]);
	const given = ["body", "lines", "section"].filter((key) => Object.hasOwn(edit, key));
	if (given.length > 1) throw new Error(`edit.json gives ${given.join(" and ")}; give one`);
	if (Object.hasOwn(edit, "fields")) {
		checkList("fields", edit.fields, (field, at) =>
			checkKeys(at, field, ["key", "value"], FIELD_KEYS),
		);
	}
	if (Object.hasOwn(edit, "lines")) {
		checkList("lines", edit.lines, (line, at) => {
			const kind = isObject(line) ? line.kind : undefined;
			const keys = typeof kind === "string" ? LINE_KEYS.get(kind) : undefined;
			if (keys === undefined) throw new Error(`${at}.kind is not splice, insert or replace`);
			checkKeys(at, line, ["kind", ...keys]);
		});
	}
	if (Object.hasOwn(edit, "section")) {
		checkKeys("section", edit.section, ["mode", "names", "heading", "lines"]);
	}
	return edit as EditCase;
}

/**
 * Applies an edit case to `before.md`'s bytes through `@shipfr/markdown`, as ShipFR's writes do. A section write is
 * planned with `planSection` and applied as line edits. Core's `planSectionWrite` also reads the section back and
 * refuses the write when it can't find it (it returns null); that never happens for a body that parses, and no case
 * reaches it, so this doesn't repeat it.
 */
export function applyEditCase(before: Uint8Array, edit: EditCase): EditSourceResult {
	const expectedRevision = revisionOf(before);
	const fields = edit.fields ?? [];
	if (edit.section !== undefined) {
		const parsed = parseSource(before);
		if (!parsed.ok) throw new Error("before.md doesn't parse");
		const { edits } = planSection(parsed.body, edit.section);
		return editSource(before, { fields, lines: edits, expectedRevision });
	}
	return editSource(before, {
		fields,
		...(edit.body === undefined ? {} : { body: edit.body }),
		...(edit.lines === undefined ? {} : { lines: edit.lines }),
		expectedRevision,
	});
}
