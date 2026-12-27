import { type Document, isMap, isScalar, type Pair, type YAMLMap } from "yaml";
import { decodeUtf8 } from "./decode.ts";
import { type SourceDiagnostic, sourceError } from "./diagnostic.ts";
import { type FrontmatterBlock, findFrontmatter } from "./frontmatter.ts";
import { lineMap, positionAt } from "./lines.ts";
import { plainData } from "./plain-data.ts";
import { readYaml, type YamlProblem } from "./read-yaml.ts";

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

	const yaml = text.slice(block.start, block.end);
	const parsed = readYaml(yaml);
	if (!parsed.ok) return { ok: false, diagnostics: diagnosed(text, block.start, parsed.problems) };
	const { document } = parsed;

	const contents = document.contents;
	if (contents !== null && !isMap(contents)) {
		const { line } = positionAt(text, block.start + (contents.range?.[0] ?? 0));
		const message = "The frontmatter must be a mapping of keys to values.";
		return { ok: false, diagnostics: [sourceError("malformed.not_a_mapping", message, line)] };
	}

	const read = plainData(document, yaml);
	if (!read.ok) {
		const message = `Frontmatter YAML: ${read.message}`;
		const { line, column } = positionAt(text, block.start + (read.offset ?? 0));
		const at = read.offset === null ? undefined : column;
		return { ok: false, diagnostics: [sourceError("malformed.yaml", message, line, at)] };
	}

	return { ok: true, source: { text, block, document, root: contents, data: read.data } };
}

/** The diagnostics of what is wrong with the YAML that starts at `start` of the file's text. */
function diagnosed(
	text: string,
	start: number,
	problems: readonly YamlProblem[],
): readonly SourceDiagnostic[] {
	const lines = lineMap(text);
	const keys = new Map<number, string | null>();
	return problems.map(({ duplicateKey, message, offset }) => {
		const { line, column } = lines.at(start + offset);
		if (!duplicateKey) {
			return sourceError("malformed.yaml", `Frontmatter YAML: ${message}`, line, column);
		}
		let key = keys.get(line);
		if (key === undefined) {
			key = keyOn(lines.line(line));
			keys.set(line, key);
		}
		const named = key === null ? "" : `"${key}" `;
		return sourceError(
			"malformed.duplicate_key",
			`Frontmatter YAML: the key ${named}appears more than once.`,
			line,
			column,
		);
	});
}

/** The key written on a line, for naming it in a diagnostic; null when its text can't be told simply. */
function keyOn(line: string): string | null {
	const written = line.trimStart();
	const [, quote = "", text = ""] = /^(["']?)([^"':#]*)/.exec(written) ?? [];
	const after = written.slice(quote.length + text.length);
	if (text === "") {
		// An indented line that starts with `:` has an empty key, named by the blank before it.
		const blank = line.slice(0, line.length - written.length).slice(-1);
		return blank !== "" && /^["']?\s*:/.test(written) ? blank : null;
	}
	if (after.startsWith(":")) return text.trimEnd() || text.slice(0, 1);
	return /^["']\s*:/.test(after) ? text : null;
}

/** The top-level entry for `key`, if the frontmatter has one. The same key nested deeper is not it. */
export function findPair(root: YAMLMap | null, key: string): Pair | undefined {
	return root?.items.find((pair) => isScalar(pair.key) && pair.key.value === key);
}
