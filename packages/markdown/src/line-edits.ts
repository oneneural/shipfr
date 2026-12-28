import type { BodyLineEdit } from "./body-lines.ts";
import { diffLines } from "./line-diff.ts";

/**
 * The edits that turn some of a body's lines into others (SHIP-427, SHIP-429): only the lines that differ, so every
 * other line keeps its bytes and its ending. `now` starts on the body's line `first`, counted from 0.
 */
export function lineEdits(
	now: readonly string[],
	next: readonly string[],
	first: number,
): BodyLineEdit[] {
	let head = 0;
	while (head < now.length && head < next.length && now[head] === next[head]) head += 1;
	let tail = 0;
	const room = Math.min(now.length, next.length) - head;
	while (tail < room && now[now.length - 1 - tail] === next[next.length - 1 - tail]) tail += 1;
	const edits: BodyLineEdit[] = [];
	let at = first + head;
	let removed: string[] = [];
	let added: string[] = [];
	const flush = (): void => {
		const from = at - removed.length;
		if (removed.length === added.length) {
			for (const [i, line] of added.entries()) {
				edits.push(spliceOf(from + i, removed[i] ?? "", line));
			}
		} else if (removed.length === 0) edits.push({ kind: "insert", before: at, lines: added });
		else edits.push({ kind: "replace", from, to: at, lines: added });
		removed = [];
		added = [];
	};
	const middle = diffLines(
		now.slice(head, now.length - tail),
		next.slice(head, next.length - tail),
	);
	for (const { op, text } of middle) {
		if (op === " ") {
			flush();
			at += 1;
		} else if (op === "-") {
			removed.push(text);
			at += 1;
		} else added.push(text);
	}
	flush();
	return edits;
}

/** One line changed where it differs, so a character ShipFR never writes (a lone CR) stays where it was. */
function spliceOf(line: number, was: string, now: string): BodyLineEdit {
	const room = Math.min(was.length, now.length);
	let head = 0;
	while (head < room && was[head] === now[head]) head += 1;
	let tail = 0;
	while (tail < room - head && was[was.length - 1 - tail] === now[now.length - 1 - tail]) {
		tail += 1;
	}
	return {
		kind: "splice",
		line,
		start: head,
		end: was.length - tail,
		text: now.slice(head, now.length - tail),
	};
}
