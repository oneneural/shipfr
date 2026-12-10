/**
 * One node of a JSON Schema (Draft 2020-12), as far as ShipFR's published schemas use it: the import bundle's
 * (`IMPORT_BUNDLE_SCHEMA`) and the file format's (`FORMAT_SCHEMAS`, ADR 0037). Core's checker reads exactly these
 * keywords, so ShipFR checks its own schemas with no dependency: `$ref` to `#/$defs/<name>`, `type`, `const`, `enum`,
 * `pattern`, `minLength`, `maxLength`, `minimum`, `maximum`, `exclusiveMinimum`, `required`, `properties`,
 * `additionalProperties` (`false` or a schema), `propertyNames`, `items`, `minItems`, `maxItems`, `uniqueItems`,
 * `contains`, `allOf`, `anyOf`, `oneOf`, `not`, and `if` with `then`. A `description` says what a value must be.
 */
export interface SchemaNode {
	readonly $schema?: string;
	readonly $id?: string;
	readonly $ref?: string;
	readonly $defs?: Readonly<Record<string, SchemaNode>>;
	readonly title?: string;
	readonly description?: string;
	readonly type?: SchemaType | readonly SchemaType[];
	readonly const?: string | number | boolean | null;
	readonly enum?: readonly (string | null)[];
	readonly pattern?: string;
	readonly minLength?: number;
	readonly maxLength?: number;
	readonly minimum?: number;
	readonly maximum?: number;
	readonly exclusiveMinimum?: number;
	readonly required?: readonly string[];
	readonly properties?: Readonly<Record<string, SchemaNode>>;
	readonly additionalProperties?: false | SchemaNode;
	readonly propertyNames?: SchemaNode;
	readonly items?: SchemaNode;
	readonly minItems?: number;
	readonly maxItems?: number;
	readonly uniqueItems?: boolean;
	readonly contains?: SchemaNode;
	readonly allOf?: readonly SchemaNode[];
	readonly anyOf?: readonly SchemaNode[];
	readonly oneOf?: readonly SchemaNode[];
	readonly not?: SchemaNode;
	readonly if?: SchemaNode;
	readonly then?: SchemaNode;
}

/** JSON Schema's types; `integer` is a number with no fraction, so `1.0` is one. */
export type SchemaType = "object" | "array" | "string" | "number" | "integer" | "boolean" | "null";

/** The Draft 2020-12 meta-schema every ShipFR schema names in `$schema`. */
export const SCHEMA_DRAFT = "https://json-schema.org/draft/2020-12/schema";
