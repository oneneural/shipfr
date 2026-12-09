/**
 * The hero's terminal (components/landing/HeroWindow.astro): agent-1's turn on ATL-4, in step with the chapters of the
 * hero video (data/hero.ts), as the released CLI (shipfr 0.12.0-pre.1) printed it in a throwaway HOME with `TZ=UTC`.
 * The project is the video's own: Atlas, with its workflow (Triage, Ready, In Progress, Review, Done), its twelve
 * issues, ATL-4 ranked first among the ready ones with three criteria, and agent-2 and agent-3 at work on ATL-2 and
 * ATL-9. From `~/ShipFR/atlas`, as agent-1:
 *
 *   shipfr issue next
 *   shipfr issue next --claim --start
 *   shipfr issue move ATL-4 --to in_progress
 *   shipfr execution handoff ATL-4 --body-file handoff.md
 *   shipfr issue ac check ATL-4 AC-1 AC-2 AC-3
 *   shipfr issue submit ATL-4 --body-file summary.md
 *
 * The terminal shows all six, in this order, so a reader who types them gets what it shows: without the move or the
 * criteria, the submit is refused (`workflow.transition_refused`).
 *
 * handoff.md is the video's handoff ("Found it: stops used the departure timezone.", then Done, Remaining and Next
 * step), and summary.md says "Stops keep their own timezone; the date-line test passes". Each step keeps its command as
 * typed and the lines of output that tell the story, word for word; the rest (the project line, revisions, the lease's
 * time and each criterion's line) is left out. Make it again the same way when the CLI's output
 * changes.
 */

/**
 * A command and the lines of its output the terminal shows. A step with a `chapter` (its index in CHAPTERS) shows its
 * output as that chapter starts; one without follows the step before it.
 */
export interface TerminalStep {
	readonly command: string;
	readonly output: readonly string[];
	readonly chapter?: number;
}

/** In the order they run: one step meets each chapter, and the move and the criteria follow the steps before them. */
export const TERMINAL: readonly TerminalStep[] = [
	{
		chapter: 0,
		command: "shipfr issue next",
		output: ["Next: ATL-4  Fix timezone drift on overnight stops"],
	},
	{
		chapter: 1,
		command: "shipfr issue next --claim --start",
		output: ["Claimed ATL-4  Fix timezone drift on overnight stops", "Claimed by  agent-1 (cli)"],
	},
	{
		command: "shipfr issue move ATL-4 --to in_progress",
		output: ["Moved from Ready to In Progress."],
	},
	{
		chapter: 2,
		command: "shipfr execution handoff ATL-4 --body-file handoff.md",
		output: [
			"Handoff 1 posted to ATL-4-e1 on ATL-4  running",
			"  Found it: stops used the departure timezone.",
		],
	},
	{
		command: "shipfr issue ac check ATL-4 AC-1 AC-2 AC-3",
		output: ["Acceptance criteria  3/3 checked (self-reported)"],
	},
	{
		chapter: 3,
		command: "shipfr issue submit ATL-4 --body-file summary.md",
		output: ["Submitted ATL-4  In Progress -> Review", "Claim      released"],
	},
];
