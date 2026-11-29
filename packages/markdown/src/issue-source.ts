import { type Document, isMap, isScalar, type Pair, parseDocument, type YAMLMap } from "yaml";
import { decodeUtf8 } from "./decode.ts";
import { type SourceDiagnostic, sourceError } from "./diagnostic.ts";
import { type FrontmatterBlock, findFrontmatter } from "./frontmatter.ts";
import { positionAt } from "./lines.ts";

/** An issue file read for editing: its text, where the frontmatter is, and the parsed YAML. */
export interface IssueSource {
	readonly text: string;
	readonly block: FrontmatterBlock;
	readonly document: Document;
	/** The root mapping, or null when the frontmatter holds no YAML at all (empty or comments only). */
	readonly root: YAMLMap | null;
	readonly data: Readonly<Record<string, unknown>>;
}

export type ReadResult =
	| { readonly ok: true; readonly source: IssueSource }
	| { readonly ok: false; readonly diagnostics: readonly SourceDiagnostic[] };

/** YAML 1.2 core schema, duplicate keys rejected, no custom tags, so nothing but plain data is ever built. */
export const YAML_OPTIONS = {
	version: "1.2",
	schema: "core",
	strict: true,
	uniqueKeys: true,
	prettyErrors: false,
} as const;

const MAX_ALIAS_COUNT = 100;

export function readIssueSource(bytes: Uint8Array): ReadResult {
	const decoded = decodeUtf8(bytes);
	if (!decoded.ok) return { ok: false, diagnostics: [decoded.diagnostic] };
	const { text, bomLength } = decoded;

	const found = findFrontmatter(text, bomLength);
	if (found.kind === "absent") {
		const message =
			"The file has no YAML frontmatter (a first line of `---`), so it is not an issue file.";
		return { ok: false, diagnostics: [sourceError("refused.no_frontmatter", message, 1)] };
	}
	if (found.kind === "unterminated") {
		const message = "The frontmatter opened on line 1 has no closing `---` line.";
		return {
			ok: false,
			diagnostics: [sourceError("malformed.unterminated_frontmatter", message, 1)],
		};
	}
	const { block } = found;

	const document = parseDocument(text.slice(block.start, block.end), YAML_OPTIONS);
	if (document.errors.length > 0) {
		const diagnostics = document.errors.map((error): SourceDiagnostic => {
			const index = block.start + error.pos[0];
			const { line, column } = positionAt(text, index);
			if (error.code === "DUPLICATE_KEY") {
				const key = keyAt(text, index);
				const message = `Frontmatter YAML: the key ${key === null ? "" : `"${key}" `}appears more than once.`;
				return sourceError("malformed.duplicate_key", message, line, column);
			}
			return sourceError("malformed.yaml", `Frontmatter YAML: ${error.message}`, line, column);
		});
		return { ok: false, diagnostics };
	}

	const contents = document.contents;
	if (contents !== null && !isMap(contents)) {
		const { line } = positionAt(text, block.start + (contents.range?.[0] ?? 0));
		const message = "The frontmatter must be a mapping of keys to values.";
		return { ok: false, diagnostics: [sourceError("malformed.not_a_mapping", message, line)] };
	}

	let data: Record<string, unknown>;
	try {
		data = (document.toJS({ maxAliasCount: MAX_ALIAS_COUNT }) ?? {}) as Record<string, unknown>;
	} catch (error) {
		const message = `Frontmatter YAML: ${error instanceof Error ? error.message : String(error)}`;
		const { line } = positionAt(text, block.start);
		return { ok: false, diagnostics: [sourceError("malformed.yaml", message, line)] };
	}

	return { ok: true, source: { text, block, document, root: contents, data } };
}

/** The key written on the line at `index`, for naming it in a diagnostic. */
function keyAt(text: string, index: number): string | null {
	const lineStart = text.lastIndexOf("\n", index - 1) + 1;
	const lineEnd = text.indexOf("\n", index);
	const line = text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd);
	return /^\s*["']?([^"':#]+?)["']?\s*:/.exec(line)?.[1] ?? null;
}

/** The top-level `status` entry, if the frontmatter has one. A `status` key nested deeper is not the status. */
export function findStatusPair(root: YAMLMap | null): Pair | undefined {
	return root?.items.find((pair) => isScalar(pair.key) && pair.key.value === "status");
}
