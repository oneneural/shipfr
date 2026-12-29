import {
	CRITERIA_SECTION_LABEL,
	type Outcome,
	SECTION_SHORT_NAMES,
	type SectionEdit,
	type SectionEditInput,
	type SectionMode,
} from "@shipfr/contracts";
import {
	applyBodyLines,
	type BodyLineEdit,
	openFenceIn,
	planSection,
	readPlan,
	readSections,
	sectionKey,
	sectionTextProblem,
	startsWithBlock,
	withoutEnding,
} from "@shipfr/markdown";
import { failure, success } from "./outcome.ts";

/** A section write as asked (ADR 0017), checked before anything is read for writing. */
export interface SectionAsk {
	readonly mode: SectionMode;
	/** The headings it matches, in the order they are tried. */
	readonly names: readonly string[];
	/** The heading written when the section is missing. */
	readonly heading: string;
	/** The text's lines, final line breaks trimmed. */
	readonly lines: readonly string[];
}

const CRITERIA_KEYS: Readonly<Record<string, keyof typeof CRITERIA_SECTION_LABEL>> = {
	"acceptance criteria": "acceptance_criteria",
	"definition of done": "definition_of_done",
};
// Control characters (line breaks among them), the Unicode line and paragraph separators, and `#`.
const UNSAFE_NAME = /[\p{Cc}\u2028\u2029#]/u;

/**
 * Checks a section write's name, mode and text (ADR 0017). The name is a non-empty single line without `#`; the
 * Acceptance criteria and Definition of Done sections are refused (`criteria_section`), since their commands keep IDs
 * and the claim fence. The text loses its final line breaks, must not be blank, and must not hold a level-1 or level-2
 * heading outside fenced code or leave a fence open, which would end the section early: an append's text is checked as
 * its entry will be written, the date in front.
 */
export function parseSectionAsk(given: SectionEditInput): Outcome<SectionAsk> {
	if (typeof given !== "object" || given === null) {
		return failure("invalid_input", "`section` must give a name, a mode and a text.", {
			details: { field: "section" },
		});
	}
	const { name, mode, text } = given;
	if (mode !== "append" && mode !== "set") {
		return failure(
			"invalid_input",
			`${JSON.stringify(mode)} is not a section mode: use append or set.`,
			{
				details: { field: "section.mode", value: mode, allowed: ["append", "set"] },
			},
		);
	}
	if (typeof name !== "string" || name.trim() === "" || UNSAFE_NAME.test(name)) {
		return failure(
			"invalid_input",
			`${JSON.stringify(name)} is not a section name: give the heading's text on one line, without #, such as Notes or "Implementation Plan".`,
			{ details: { field: "section.name", value: name } },
		);
	}
	const key = sectionKey(name);
	// Only the tables' own names have meaning: `constructor` or `__proto__` is a section like any other (ADR 0037 C7).
	const criteria = Object.hasOwn(CRITERIA_KEYS, key) ? CRITERIA_KEYS[key] : undefined;
	if (criteria !== undefined) {
		const command = criteria === "acceptance_criteria" ? "ac" : "dod";
		return failure(
			"invalid_input",
			`${CRITERIA_SECTION_LABEL[criteria]} is changed item by item, so it can't be written as a section. Nothing was written.`,
			{
				hint: `Use \`shipfr issue ${command} add|check|uncheck|remove\` (MCP issue_criteria), which keeps the items' IDs and the claim fence.`,
				details: { field: "section.name", value: name, reason: "criteria_section" },
			},
		);
	}
	if (typeof text !== "string" || text.includes("\0")) {
		return failure("invalid_input", "The section's text must be text without NUL characters.", {
			details: { field: "section.text" },
		});
	}
	// Its size is the file's: the content store refuses a write that would leave the file over `limits.document_bytes`.
	// Blank lines before the text and line breaks after it are trimmed, so an entry starts on its date line.
	const lead = /^(?:[ \t]*(?:\r?\n|\r))+/.exec(text)?.[0] ?? "";
	const trimmed = withoutEnding(text.slice(lead.length), "\r\n");
	if (trimmed.trim() === "") {
		return failure("invalid_input", "The section's text is empty: give the text to write.", {
			details: { field: "section.text", reason: "empty" },
		});
	}
	const lines = trimmed.split(/\r?\n|\r/);
	const written = mode === "append" ? entryLines("date who:", lines) : lines;
	const problem = sectionTextProblem(written);
	if (problem !== null) {
		// The line of the text as it was given, the blank ones before it counted.
		const before = lead.split(/\r?\n|\r/).length - 1;
		const line = before + problem.line - (written.length - lines.length);
		return failure(
			"invalid_input",
			problem.reason === "heading_in_text"
				? `Line ${line} of the text is a level-1 or level-2 heading, which would end the section there. Nothing was written.`
				: `The code fence on line ${line} of the text is never closed, so it would swallow the rest of the body. Nothing was written.`,
			{
				hint:
					problem.reason === "heading_in_text"
						? "Use ### or lower for headings inside a section."
						: "Close the fence with the same ``` or ~~~ it opens with.",
				details: { field: "section.text", reason: problem.reason, line },
			},
		);
	}
	const short = Object.hasOwn(SECTION_SHORT_NAMES, key) ? SECTION_SHORT_NAMES[key] : undefined;
	const heading = name.trim();
	return success({
		mode,
		names: short ?? [heading],
		heading: short?.[0] ?? heading,
		lines,
	});
}

/**
 * An append's entry: `<date> <who>:` before the text's first line, or on a line of its own with a blank line after it
 * when the text starts with a block, such as a code fence or a list, which must stay at the start of its line.
 */
function entryLines(stamp: string, lines: readonly string[]): readonly string[] {
	if (startsWithBlock(lines)) return [stamp, "", ...lines];
	const [first = "", ...rest] = lines;
	return [`${stamp} ${first}`, ...rest];
}

/** The line edits of a section write and what it did, against the body as read under the lock. */
export interface PlannedSectionWrite {
	readonly lines: readonly BodyLineEdit[];
	/** The body after the write, its new lines ending in LF as `applyBodyLines` gives them here. */
	readonly body: string;
	readonly edit: SectionEdit;
}

/** The issue a section write changes, as its refusals name it. */
export interface SectionTarget {
	/** Its ID, or the reference asked for. */
	readonly shown: string;
	readonly file: string;
	/** The file line its body starts on. */
	readonly bodyLine: number;
}

/**
 * Plans a section write (ADR 0017). An append's entry is `<date> <who>: ` and the text (`entryLines`), `date` today in
 * UTC. Refused when a code block that is never closed runs through the section, or through the place a missing one would
 * go: the section's end can't be told there, so an entry would be hidden and a set would delete what follows.
 */
export function planSectionWrite(
	body: string,
	ask: SectionAsk,
	by: { readonly who: string; readonly date: string } | null,
	target: SectionTarget,
): Outcome<PlannedSectionWrite> {
	const lines =
		ask.mode === "append" && by !== null
			? entryLines(`${by.date} ${by.who}:`, ask.lines)
			: ask.lines;
	const planned = planSection(body, {
		mode: ask.mode,
		names: ask.names,
		heading: ask.heading,
		lines,
	});
	const fence = openFenceIn(body);
	// A section whose heading is outside the open block ends before it, unless it is the one the block runs through.
	if (fence !== null && (planned.found === null || planned.found.end >= fence.line)) {
		const line = target.bodyLine + fence.line - 1;
		return failure(
			"invalid_input",
			`The code block opened at line ${line} of ${target.file} is never closed, so everything after it is code and ${target.shown}'s ${planned.found?.title ?? ask.heading} section can't be written without hiding or deleting text. Nothing was written.`,
			{
				hint: `End the block with a line of only ${fence.mark}, in an editor or with a new body (issue edit), then write again. If line ${line} was meant to end a block, the ${fence.mark} that starts it stands behind other text: put that one at the start of a line of its own.`,
				details: {
					field: "section",
					reason: "unclosed_fence",
					where: "issue",
					file: target.file,
					line,
				},
			},
		);
	}
	const applied = applyBodyLines(body, planned.edits, "\n");
	// The section, read again in the new body: the heading's line and its title as written.
	const keys = (planned.found === null ? [ask.heading] : [planned.found.title]).map(sectionKey);
	const after = applied.ok
		? readSections(applied.body).find((section) => keys.includes(sectionKey(section.title)))
		: undefined;
	if (!applied.ok || after === undefined) {
		// It never happens for a body core could read: a last check before anything is written.
		return failure(
			"edit.refused",
			`${target.shown} (${target.file}) can't have its ${ask.heading} section written by changing only its lines, so nothing was written.`,
			{ hint: "Edit the section in an editor.", details: { file: target.file } },
		);
	}
	return success({
		lines: planned.edits,
		body: applied.body,
		edit: {
			section: after.title,
			mode: ask.mode,
			created: planned.found === null,
			entry: ask.mode === "append" ? lines.join("\n") : null,
			line: target.bodyLine + after.heading,
			plan_revision: readPlan(applied.body)?.revision ?? null,
		},
	});
}
