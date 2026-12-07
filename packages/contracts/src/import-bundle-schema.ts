import {
	BUNDLE_RECORD_KEYS,
	type BundleRecordKind,
	IMPORT_BUNDLE_VERSION,
} from "./import-bundle.ts";
import { WORKFLOW_CATEGORIES } from "./workflow.ts";

/**
 * The import bundle's JSON Schema (ADR 0019, "The interchange form"; SHIP-293.2), as `shipfr import schema` prints it.
 * It describes one line of `bundle.jsonl`: the header, or one record told apart by `kind`. What one line can't say,
 * `shipfr import check` adds: line 1 is the header and no other line is, and each `id` is used once per kind.
 *
 * Draft 2020-12, with only the keywords core's checker reads (`checkBundleLine`): `$ref` to `#/$defs/...`, `oneOf`
 * (of objects told apart by `kind`, or the header), `type`, `const`, `enum`, `pattern`, `minLength`,
 * `exclusiveMinimum`, `required`, `properties`, `additionalProperties: false` and `items`. A `description` on a
 * definition is what the checker says a value must be.
 *
 * Versioning: `shipfr_import` stays 1 while a change only adds an optional key; renaming or removing a key, or changing
 * what one means, makes it 2, and ShipFR keeps reading 1. An older ShipFR refuses a key it doesn't know by name.
 */

/** One node of the schema, as far as the bundle's schema uses JSON Schema. */
export interface BundleSchemaNode {
	readonly $schema?: string;
	readonly $id?: string;
	readonly $ref?: string;
	readonly $defs?: Readonly<Record<string, BundleSchemaNode>>;
	readonly title?: string;
	readonly description?: string;
	readonly type?: BundleSchemaType | readonly BundleSchemaType[];
	readonly const?: string | number;
	readonly enum?: readonly string[];
	readonly pattern?: string;
	readonly minLength?: number;
	readonly exclusiveMinimum?: number;
	readonly required?: readonly string[];
	readonly properties?: Readonly<Record<string, BundleSchemaNode>>;
	readonly additionalProperties?: false;
	readonly items?: BundleSchemaNode;
	readonly oneOf?: readonly BundleSchemaNode[];
}

export type BundleSchemaType = "object" | "array" | "string" | "number" | "boolean" | "null";

/** The schema's `$id`: a name, never fetched. */
export const IMPORT_BUNDLE_SCHEMA_ID = `urn:shipfr:import-bundle:${IMPORT_BUNDLE_VERSION}`;

const ref = (name: string): BundleSchemaNode => ({ $ref: `#/$defs/${name}` });
const text = ref("text");
const dateTime = ref("date_time");
const date = ref("date");
const body = ref("body");
const fields = ref("fields");
const textList: BundleSchemaNode = { type: "array", items: text };

/** A record kind's schema: `kind` its name, `additionalProperties: false`, the keys `BUNDLE_RECORD_KEYS` names. */
function record(
	kind: BundleRecordKind,
	description: string,
	properties: Readonly<Record<string, BundleSchemaNode>>,
): BundleSchemaNode {
	return {
		title: kind,
		description,
		type: "object",
		required: BUNDLE_RECORD_KEYS[kind].required,
		properties: { kind: { const: kind }, id: text, ...properties },
		additionalProperties: false,
	};
}

export const IMPORT_BUNDLE_SCHEMA: BundleSchemaNode = {
	$schema: "https://json-schema.org/draft/2020-12/schema",
	$id: IMPORT_BUNDLE_SCHEMA_ID,
	title: "ShipFR import bundle line",
	description:
		"One line of a ShipFR import bundle (bundle.jsonl, UTF-8 JSON Lines): line 1 is the header, every other line one record with a kind. Values are in the source's own words; the import's mapping turns them into ShipFR's. id is the record's stable ID in the source, unique per kind.",
	oneOf: [
		ref("header"),
		ref("issue"),
		ref("milestone"),
		ref("document"),
		ref("person"),
		ref("comment"),
		ref("attachment"),
	],
	$defs: {
		header: {
			title: "header",
			description: "Line 1: which source the bundle is, and the source's statuses and priorities.",
			type: "object",
			required: ["shipfr_import", "source"],
			properties: {
				shipfr_import: { const: IMPORT_BUNDLE_VERSION },
				source: {
					type: "object",
					required: ["name"],
					properties: {
						name: ref("namespace"),
						title: text,
						exported_at: dateTime,
						converter: text,
					},
					additionalProperties: false,
				},
				statuses: {
					type: "array",
					items: {
						type: "object",
						required: ["name"],
						properties: { name: text, category: { enum: WORKFLOW_CATEGORIES } },
						additionalProperties: false,
					},
				},
				priorities: textList,
				revision: text,
			},
			additionalProperties: false,
		},
		issue: record("issue", "An issue, task or ticket.", {
			title: text,
			status: text,
			key: text,
			priority: text,
			type: text,
			labels: textList,
			assignee: text,
			delegate: text,
			created_at: dateTime,
			updated_at: dateTime,
			due: date,
			estimate: ref("estimate"),
			parent: { type: ["string", "null"], minLength: 1 },
			milestone: text,
			relations: { type: "array", items: ref("relation") },
			body,
			criteria: { type: "array", items: ref("criterion") },
			done_criteria: { type: "array", items: ref("criterion") },
			fields,
			url: text,
			archived: { type: "boolean" },
		}),
		milestone: record("milestone", "A milestone, project milestone or sprint.", {
			title: text,
			status: text,
			due: date,
			body,
			fields,
		}),
		document: record("document", "A document or decision record.", {
			title: text,
			path: text,
			series_id: text,
			status: text,
			date,
			updated_at: dateTime,
			body,
			fields,
		}),
		person: record("person", "A person as the source shows them; never an email address.", {
			name: text,
			handle: text,
		}),
		comment: record("comment", "A comment on an issue.", {
			issue: text,
			author: text,
			created_at: dateTime,
			body,
			parent: text,
		}),
		attachment: record("attachment", "A file attached to an issue, kept as a link.", {
			issue: text,
			title: text,
			url: text,
			file: text,
			sha256: ref("sha256"),
		}),
		text: { description: "a non-empty string", type: "string", minLength: 1 },
		namespace: {
			description:
				"lowercase letters, digits, hyphens and dots, starting with a letter, such as linear or backlog-md",
			type: "string",
			pattern: "^[a-z][a-z0-9.-]*$",
		},
		date_time: {
			description: "an RFC 3339 date and time, such as 2026-12-04T09:00:00Z",
			type: "string",
			pattern:
				"^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:([0-5][0-9]|60)(\\.[0-9]+)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$",
		},
		date: {
			description: "a date, such as 2027-01-15",
			type: "string",
			pattern: "^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$",
		},
		sha256: {
			description: "64 lowercase hexadecimal digits",
			type: "string",
			pattern: "^[0-9a-f]{64}$",
		},
		body: {
			description: "a body: format markdown or text, and its text",
			type: "object",
			required: ["format", "text"],
			properties: { format: { enum: ["markdown", "text"] }, text: { type: "string" } },
			additionalProperties: false,
		},
		relation: {
			description: "a link: the source's type for it and the target record's id",
			type: "object",
			required: ["type", "target"],
			properties: { type: text, target: text },
			additionalProperties: false,
		},
		criterion: {
			description: "a criterion: its text and whether it is checked",
			type: "object",
			required: ["text", "checked"],
			properties: { text, checked: { type: "boolean" } },
			additionalProperties: false,
		},
		estimate: {
			description: "an estimate: a positive value and its unit, points, hours or days",
			type: "object",
			required: ["value", "unit"],
			properties: {
				value: { type: "number", exclusiveMinimum: 0 },
				unit: { enum: ["points", "hours", "days"] },
			},
			additionalProperties: false,
		},
		fields: {
			description: "an object of the source's other fields, by the source's field name",
			type: "object",
		},
	},
};
