/**
 * Where JSON text stops being JSON, as ` at line L, column C`, or "" when that can't be told. A parser's message
 * quotes the text around the fault, which can be a person's words, so a message names only the position
 * (ADR 0033, SHIP-346.5).
 */
export function jsonFault(text: string, error: unknown): string {
	const message = error instanceof Error ? error.message : "";
	const at = positionIn(message) ?? firstFault(text);
	if (at === undefined) return "";
	const before = text.slice(0, at).split("\n");
	const line = before.length;
	const column = (before.at(-1)?.length ?? 0) + 1;
	return ` at line ${line}, column ${column}`;
}

function positionIn(message: string): number | undefined {
	const found = /\bat position (\d+)\b/.exec(message);
	return found === null ? undefined : Number(found[1]);
}

/**
 * The fault's offset when the parser didn't give one (`Unexpected token`): the shortest prefix that fails before its
 * end. A prefix that is only cut short fails at its end, so the test is monotone and a binary search finds it.
 */
function firstFault(text: string): number | undefined {
	if (!faultWithin(text, text.length)) return undefined;
	let low = 0;
	let high = text.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (faultWithin(text, middle)) high = middle;
		else low = middle + 1;
	}
	return Math.max(0, low - 1);
}

function faultWithin(text: string, end: number): boolean {
	try {
		JSON.parse(text.slice(0, end));
		return false;
	} catch (error) {
		const message = error instanceof Error ? error.message : "";
		if (message.startsWith("Unexpected end of JSON input")) return false;
		const at = positionIn(message);
		return at === undefined || at < end;
	}
}
