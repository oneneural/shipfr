// Readable issue IDs (ADR 0001, ADR 0017): the project's key, `-`, a positive integer, then zero or more `.` and a
// positive integer, none with leading zeros: `SHIP-282`, `SHIP-282.2`, `SHIP-282.2.1`. This is the one parser every
// use reads them with: validation, references in commands, search's exact-ID match, list and ready order, execution
// IDs and the ID prefix of a file name.

const KEY = "[A-Z][A-Z0-9]{1,9}";
const NUMBER = "[1-9][0-9]*";
/** The ID form as a pattern source, without anchors, to build other patterns (execution IDs) on. */
export const ISSUE_ID_SOURCE = `${KEY}-${NUMBER}(?:\\.${NUMBER})*`;

const ISSUE_ID = new RegExp(`^${ISSUE_ID_SOURCE}$`);
/** As a person types it: any case, leading zeros allowed in each number. */
const ISSUE_ID_ANY_CASE = /^([A-Za-z][A-Za-z0-9]{1,9})-((?:0*[1-9][0-9]*)(?:\.0*[1-9][0-9]*)*)$/;
/** The longest ID a file name starts with, followed by `-` or `.md`. */
const FILE_NAME_ID = new RegExp(`^(${ISSUE_ID_SOURCE})(?:-.*)?\\.md$`);

/** True for an ID in its written form: uppercase key, no leading zeros (`ATL-42`, `SHIP-282.5`). */
export function isIssueId(text: string): boolean {
	return ISSUE_ID.test(text);
}

/**
 * The ID a reference names, in its written form: any case, leading zeros dropped (`ship-271.04` is `SHIP-271.4`);
 * null when the text isn't one.
 */
export function normalizeIssueId(text: string): string | null {
	const match = ISSUE_ID_ANY_CASE.exec(text);
	if (match === null) return null;
	const [, key = "", numbers = ""] = match;
	return `${key.toUpperCase()}-${numbers
		.split(".")
		.map((n) => n.replace(/^0+/, ""))
		.join(".")}`;
}

/** The ID a file name starts with (`SHIP-282.2` for `SHIP-282.2-decide.md`), or null. */
export function fileNameId(name: string): string | null {
	return FILE_NAME_ID.exec(name)?.[1] ?? null;
}

/** The key of an ID in its written form: everything before the last `-` (a key has no hyphen). */
export function keyOfId(id: string): string {
	return id.slice(0, id.lastIndexOf("-"));
}

/** The numbers of an ID, left to right, as digit strings: `["282", "5"]` for `SHIP-282.5`. */
export function numbersOfId(id: string): string[] {
	return id.slice(id.lastIndexOf("-") + 1).split(".");
}

/**
 * Orders two lists of digit strings without leading zeros number by number, left to right; a list that is a prefix
 * of the other comes first: `282` < `282.1` < `282.2` < `282.10` < `283`.
 */
export function compareNumbers(a: readonly string[], b: readonly string[]): number {
	const length = Math.min(a.length, b.length);
	for (let i = 0; i < length; i += 1) {
		const x = a[i] as string;
		const y = b[i] as string;
		if (x === y) continue;
		// A longer digit string is larger, so no number is too big to compare.
		if (x.length !== y.length) return x.length - y.length;
		return x < y ? -1 : 1;
	}
	return a.length - b.length;
}

/** Orders two IDs in their written form by their numbers (ADR 0017, Order); the key is not compared. */
export function compareIssueIds(a: string, b: string): number {
	return compareNumbers(numbersOfId(a), numbersOfId(b));
}

/** A dotted string of numbers (`282.5`), as a ready cursor holds it. */
export function isNumberPath(text: string): boolean {
	return new RegExp(`^${NUMBER}(?:\\.${NUMBER})*$`).test(text);
}

/**
 * The numbers an ID written in a frontmatter `id` or a file name holds, as ShipFR counts them to allocate: any case,
 * leading zeros dropped (`0` stays `0`), with its key in uppercase; null when it isn't of the form at all.
 */
export function heldNumbers(
	text: string,
	from: "id" | "name",
): { readonly key: string; readonly numbers: readonly bigint[] } | null {
	const match = (from === "id" ? HELD_ID : HELD_NAME).exec(text);
	if (match === null) return null;
	const [, key = "", digits = ""] = match;
	return { key, numbers: digits.split(".").map((n) => BigInt(n)) };
}

const HELD_ID = /^\s*([A-Za-z][A-Za-z0-9]{1,9})-(\d+(?:\.\d+)*)\s*$/;
const HELD_NAME = /^([A-Za-z][A-Za-z0-9]{1,9})-(\d+(?:\.\d+)*)(?=[-.])/;
