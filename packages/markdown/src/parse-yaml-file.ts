import type { Diagnostic } from "@shipfr/contracts";
import { isMap } from "yaml";
import { decodeUtf8 } from "./decode.ts";
import { sourceError } from "./diagnostic.ts";
import { lineMap, positionAt } from "./lines.ts";
import { plainData } from "./plain-data.ts";
import { readYaml } from "./read-yaml.ts";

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
	const parsed = readYaml(text);
	if (!parsed.ok) {
		const lines = lineMap(text);
		return {
			ok: false,
			diagnostics: parsed.problems.map(({ duplicateKey, message, offset }) => {
				const { line, column } = lines.at(offset);
				return sourceError(
					duplicateKey ? "malformed.duplicate_key" : "malformed.yaml",
					`YAML: ${message}`,
					line,
					column,
				);
			}),
		};
	}
	const { document } = parsed;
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
