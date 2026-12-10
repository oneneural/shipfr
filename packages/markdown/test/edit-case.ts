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

const KEYS = new Set(["fields", "body", "lines", "section"]);

/** Reads an `edit.json`'s text; throws naming what is wrong with it. */
export function readEditCase(text: string): EditCase {
	const edit: unknown = JSON.parse(text);
	if (typeof edit !== "object" || edit === null || Array.isArray(edit)) {
		throw new Error("edit.json is not an object");
	}
	const unknown = Object.keys(edit).filter((key) => !KEYS.has(key));
	if (unknown.length > 0) throw new Error(`edit.json has unknown keys: ${unknown.join(", ")}`);
	const given = ["body", "lines", "section"].filter((key) => Object.hasOwn(edit, key));
	if (given.length > 1) throw new Error(`edit.json gives ${given.join(" and ")}; give one`);
	return edit as EditCase;
}

/** Applies an edit case to `before.md`'s bytes through `@shipfr/markdown`, as ShipFR's writes do. */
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
