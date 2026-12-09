/**
 * What the hero's terminal shows at a moment of the video's loop (scripts/hero.ts), worked out from that moment alone,
 * so the terminal follows the video wherever it is: playing, stalled, paused, sought or starting the loop again.
 *
 * A step with a chapter shows its output just after that chapter starts (LANDS_AFTER), when the video shows what the
 * command did: the claim, the handoff, the issue in review. Its command types just before, at an agent's speed, and a
 * new prompt waits after its output. A step without a chapter types as soon as the step before it is done. The first
 * step has no change in the video to meet, so it types as the loop starts.
 */
import type { Chapter } from "../data/hero.ts";
import type { TerminalStep } from "../data/terminal.ts";

/** A line of the terminal: a command after its prompt (empty while it waits), or a line of output. */
export interface TerminalLine {
	readonly prompt: boolean;
	readonly text: string;
}

/** When a step types its command and when its output starts, in seconds into the loop. */
export interface StepTimes {
	readonly typing: number;
	readonly output: number;
}

/** Seconds from a chapter's start to its step's first line of output. */
export const LANDS_AFTER = 0.4;
/** The earliest a command starts typing, so every loop starts on an empty prompt. */
export const FIRST_TYPING = 0.5;
/** Characters a command types per second. */
export const TYPE_RATE = 45;
/** Seconds from a command's last character to its output's first line. */
const OUTPUT_DELAY = 0.35;
/** Seconds between two lines of output. */
export const LINE_GAP = 0.12;
/** Seconds at least between a step's last line and the next command's first character. */
const REST = 0.4;

/**
 * When each step types and prints: its output LANDS_AFTER into its chapter, unless the step before isn't done; a step
 * with no chapter, as soon as the step before is done.
 */
export function terminalSchedule(
	steps: readonly TerminalStep[],
	chapters: readonly Chapter[],
): StepTimes[] {
	let free = FIRST_TYPING;
	return steps.map((step) => {
		const typingFor = step.command.length / TYPE_RATE;
		const chapter = step.chapter === undefined ? undefined : chapters[step.chapter];
		const typing =
			chapter === undefined
				? free
				: Math.max(free, chapter.at + LANDS_AFTER - OUTPUT_DELAY - typingFor);
		const output = typing + typingFor + OUTPUT_DELAY;
		free = output + LINE_GAP * Math.max(0, step.output.length - 1) + REST;
		return { typing, output };
	});
}

/**
 * The terminal's lines at time `t` (seconds into the loop): the steps begun by then, the latest one maybe still typing
 * or printing, and a waiting prompt after a step that is done. Infinity gives every step.
 */
export function terminalAt(
	t: number,
	steps: readonly TerminalStep[],
	chapters: readonly Chapter[],
): TerminalLine[] {
	const times = terminalSchedule(steps, chapters);
	const lines: TerminalLine[] = [];
	for (const [index, step] of steps.entries()) {
		const { typing, output } = times[index] ?? { typing: 0, output: 0 };
		if (t < typing) break;
		const typed = Math.min(step.command.length, Math.floor((t - typing) * TYPE_RATE));
		lines.push({ prompt: true, text: step.command.slice(0, typed) });
		if (typed < step.command.length) return lines;
		const shown =
			t < output ? 0 : Math.min(step.output.length, 1 + Math.floor((t - output) / LINE_GAP));
		for (const text of step.output.slice(0, shown)) lines.push({ prompt: false, text });
		if (shown < step.output.length) return lines;
	}
	lines.push({ prompt: true, text: "" });
	return lines;
}

const escapeHtml = (text: string): string =>
	text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The lines as HTML for a `<pre>`: the prompt in the accent, the command bright, and the cursor last when asked. */
export function terminalHtml(lines: readonly TerminalLine[], cursor: boolean): string {
	const html = lines
		.map(({ prompt, text }) => {
			if (!prompt) return escapeHtml(text);
			const command = text === "" ? "" : `<span class="term-command">${escapeHtml(text)}</span>`;
			return `<span class="term-prompt">$</span> ${command}`;
		})
		.join("\n");
	return cursor ? `${html}<span class="term-cursor"></span>` : html;
}
