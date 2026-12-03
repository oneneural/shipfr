import type { Diagnostic } from "@shipfr/contracts";
import { isMap, parseDocument } from "yaml";
import { decodeUtf8 } from "./decode.ts";
import { sourceError } from "./diagnostic.ts";
import { YAML_OPTIONS } from "./issue-source.ts";
import { positionAt } from "./lines.ts";

export type ParsedYamlFile =
	| { readonly ok: true; readonly data: Readonly<Record<string, unknown>> }
	| { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

const MAX_ALIAS_COUNT = 100;

/**
 * Reads a whole file of YAML that holds a mapping (Backlog.md's `config.yml`), as frontmatter is read: YAML 1.2's
 * core schema, duplicate keys refused, nothing but plain data built. An empty file is an empty mapping.
 */
export function parseYamlFile(bytes: Uint8Array): ParsedYamlFile {
	const decoded = decodeUtf8(bytes);
	if (!decoded.ok) return { ok: false, diagnostics: [decoded.diagnostic] };
	const text = decoded.text.slice(decoded.bomLength);
	const document = parseDocument(text, YAML_OPTIONS);
	if (document.errors.length > 0) {
		return {
			ok: false,
			diagnostics: document.errors.map((error) => {
				const { line, column } = positionAt(text, error.pos[0]);
				return sourceError(
					error.code === "DUPLICATE_KEY" ? "malformed.duplicate_key" : "malformed.yaml",
					`YAML: ${error.message}`,
					line,
					column,
				);
			}),
		};
	}
	if (document.contents !== null && !isMap(document.contents)) {
		return {
			ok: false,
			diagnostics: [
				sourceError("malformed.not_a_mapping", "The file must be a mapping of keys to values.", 1),
			],
		};
	}
	try {
		return {
			ok: true,
			data: (document.toJS({ maxAliasCount: MAX_ALIAS_COUNT }) ?? {}) as Record<string, unknown>,
		};
	} catch (error) {
		return {
			ok: false,
			diagnostics: [
				sourceError(
					"malformed.yaml",
					`YAML: ${error instanceof Error ? error.message : String(error)}`,
					1,
				),
			],
		};
	}
}
