import type { StartInfo } from "@shipfr/contracts";
import { count, type HumanContext } from "./format.ts";

// Human output of bare `shipfr` (ADR 0034): where to start.

/** The start text: what ShipFR is, three lines to start with, what is registered, and where to read more. */
export function startText(
	info: StartInfo,
	about: { readonly description: string; readonly doctor: boolean },
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const current = info.current;
	const here =
		current === null
			? "this folder is in none of them"
			: `you are in ${current.key ?? current.name ?? current.uid}`;
	const registered =
		info.projects.length === 0
			? "No projects yet."
			: `${count(info.projects.length, "project")}; ${here}.`;
	return [
		about.description,
		"",
		style.bold("Start here:"),
		"  shipfr project add --init --key ATL   start a project in this folder (project add registers one already there)",
		'  shipfr issue create --title "Add email sign-in"',
		"  shipfr open                           the board in your browser",
		"",
		registered,
		about.doctor
			? "`shipfr doctor` checks everything; `shipfr --help` lists every command."
			: "`shipfr --help` lists every command.",
		"",
	].join("\n");
}
