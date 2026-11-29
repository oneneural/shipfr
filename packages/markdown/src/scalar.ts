import { isMap, isScalar, parseDocument, Scalar } from "yaml";
import { YAML_OPTIONS } from "./issue-source.ts";

/**
 * Writes a string as a YAML scalar in the given style: double-quoted and single-quoted keep their quotes, and
 * plain stays plain only when it reads back as the same string; otherwise it becomes double-quoted.
 */
export function renderScalar(value: string, style: Scalar.Type | undefined): string {
	if (style === Scalar.QUOTE_SINGLE) return `'${value.replaceAll("'", "''")}'`;
	if (style === Scalar.QUOTE_DOUBLE) return doubleQuoted(value);
	return isSafePlain(value) ? value : doubleQuoted(value);
}

/** JSON strings are valid YAML double-quoted scalars. */
function doubleQuoted(value: string): string {
	return JSON.stringify(value);
}

/** True when `value` written unquoted after a key parses back as exactly that string (not a number, null, comment...). */
export function isSafePlain(value: string): boolean {
	const document = parseDocument(`key: ${value}\n`, YAML_OPTIONS);
	if (document.errors.length > 0 || document.warnings.length > 0) return false;
	const contents = document.contents;
	if (!isMap(contents) || contents.items.length !== 1) return false;
	const node = contents.items[0]?.value;
	return isScalar(node) && node.type === Scalar.PLAIN && node.value === value;
}
