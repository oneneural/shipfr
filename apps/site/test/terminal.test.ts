import { expect, test } from "vitest";
import { CHAPTERS, LOOP_SECONDS } from "../src/data/hero.ts";
import { TERMINAL } from "../src/data/terminal.ts";
import {
	FIRST_TYPING,
	LANDS_AFTER,
	LINE_GAP,
	type TerminalLine,
	TYPE_RATE,
	terminalAt,
	terminalHtml,
	terminalSchedule,
} from "../src/lib/terminal.ts";

// The hero's terminal: what it shows at a moment of the video's loop, so it follows the video wherever it is.

const at = (t: number): TerminalLine[] => terminalAt(t, TERMINAL, CHAPTERS);
const prompt = (text: string): TerminalLine => ({ prompt: true, text });
const out = (text: string): TerminalLine => ({ prompt: false, text });
/** Every line of the first `count` steps, then a waiting prompt. */
const steps = (count: number): TerminalLine[] => [
	...TERMINAL.slice(0, count).flatMap((step) => [prompt(step.command), ...step.output.map(out)]),
	prompt(""),
];
const schedule = terminalSchedule(TERMINAL, CHAPTERS);

test("meets each chapter with one step, in order", () => {
	const chapters = TERMINAL.flatMap((step) => (step.chapter === undefined ? [] : [step.chapter]));
	expect(chapters).toEqual(CHAPTERS.map((_, index) => index));
});

test("waits at an empty prompt when the loop starts", () => {
	expect(at(0)).toEqual([prompt("")]);
	expect(at(-1)).toEqual([prompt("")]);
	expect(at(FIRST_TYPING - 0.01)).toEqual([prompt("")]);
	expect(at(FIRST_TYPING + 5.5 / TYPE_RATE)).toEqual([prompt("shipf")]);
});

test("shows each step's output just after its chapter starts", () => {
	const wrong = TERMINAL.flatMap((step, index) => {
		const chapter = step.chapter === undefined ? undefined : CHAPTERS[step.chapter];
		if (chapter === undefined) return [];
		const before = at(chapter.at);
		const after = at((schedule[index]?.output ?? 0) + LINE_GAP * step.output.length);
		// At the chapter's start the step's output isn't there yet; just after, all of it is, with every step before
		// it. From the second chapter on, the output lands LANDS_AFTER into it, as the app then shows it.
		const ok =
			JSON.stringify(after.slice(0, steps(index + 1).length - 1)) ===
				JSON.stringify(steps(index + 1).slice(0, -1)) &&
			!before.some((line) => !line.prompt && step.output.includes(line.text)) &&
			(step.chapter === 0 ||
				Math.abs((schedule[index]?.output ?? 0) - (chapter.at + LANDS_AFTER)) < 1e-9);
		return ok ? [] : [{ chapter: chapter.at, before, after }];
	});
	expect(wrong).toEqual([]);
});

test("runs a step without a chapter straight after the step before it", () => {
	const wrong = TERMINAL.flatMap((step, index) => {
		const before = TERMINAL[index - 1];
		if (step.chapter !== undefined || before === undefined) return [];
		const done = (schedule[index - 1]?.output ?? 0) + LINE_GAP * (before.output.length - 1);
		const gap = (schedule[index]?.typing ?? 0) - done;
		return gap > 0 && gap < 1 ? [] : [{ step: step.command, gap }];
	});
	expect(wrong).toEqual([]);
	// The move comes between the claim and the handoff, the criteria between the handoff and the submit.
	expect(TERMINAL.map((step) => step.command.split(" ").slice(1, 3).join(" "))).toEqual([
		"issue next",
		"issue next",
		"issue move",
		"execution handoff",
		"issue ac",
		"issue submit",
	]);
});

test("types a command before its output, and prints the output a line at a time", () => {
	const { typing = 0, output = 0 } = schedule[1] ?? {};
	const command = TERMINAL[1]?.command ?? "";
	expect(at(typing + 6.5 / TYPE_RATE)).toEqual([...steps(1).slice(0, -1), prompt("shipfr")]);
	expect(at(output - 0.01)).toEqual([...steps(1).slice(0, -1), prompt(command)]);
	expect(at(output + 0.01)).toEqual([
		...steps(1).slice(0, -1),
		prompt(command),
		out(TERMINAL[1]?.output[0] ?? ""),
	]);
	expect(at(output + LINE_GAP + 0.01)).toEqual(steps(2));
});

test("never types two steps at once", () => {
	const overlaps = schedule.flatMap((step, index) => {
		const next = schedule[index + 1];
		const last = step.output + LINE_GAP * ((TERMINAL[index]?.output.length ?? 1) - 1);
		return next !== undefined && next.typing <= last ? [index] : [];
	});
	expect(overlaps).toEqual([]);
});

test("keeps the whole turn on screen until the loop ends", () => {
	expect(at(LOOP_SECONDS - 0.01)).toEqual(steps(TERMINAL.length));
	expect(at(Number.POSITIVE_INFINITY)).toEqual(steps(TERMINAL.length));
});

test("writes the lines as escaped HTML, with a cursor when asked", () => {
	const lines = [
		prompt("shipfr issue next"),
		out("In Progress -> Review <now> & then"),
		prompt(""),
	];
	expect(terminalHtml(lines, false)).toBe(
		[
			'<span class="term-prompt">$</span> <span class="term-command">shipfr issue next</span>',
			"In Progress -&gt; Review &lt;now&gt; &amp; then",
			'<span class="term-prompt">$</span> ',
		].join("\n"),
	);
	expect(terminalHtml(lines, true)).toBe(
		`${terminalHtml(lines, false)}<span class="term-cursor"></span>`,
	);
});
