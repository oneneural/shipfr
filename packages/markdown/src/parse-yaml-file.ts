import type { Diagnostic } from "@shipfr/contracts";
import { isMap, parseDocument } from "yaml";
import { decodeUtf8 } from "./decode.ts";
import { sourceError } from "./diagnostic.ts";
import { positionAt } from "./lines.ts";
import { plainData, YAML_OPTIONS } from "./plain-data.ts";

export type ParsedYamlFile =
	| { readonly ok: true; readonly data: Readonly<Record<string, unknown>> }
	| { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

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
	const read = plainData(document, text);
	if (read.ok) return read;
	const { line, column } = positionAt(text, read.offset ?? 0);
	const at = read.offset === null ? undefined : column;
	return {
		ok: false,
		diagnostics: [sourceError("malformed.yaml", `YAML: ${read.message}`, line, at)],
	};
}
