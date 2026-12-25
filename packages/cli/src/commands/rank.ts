import type { RankPlace } from "@shipfr/contracts";
import type { Command } from "commander";

// The flags of `issue rank` and `milestone rank` (ADR 0018): one place in the manual order.

export interface PlaceOptions {
	readonly top?: boolean;
	readonly bottom?: boolean;
	readonly before?: string;
	readonly after?: string;
	readonly clear?: boolean;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

/** Adds the flags that say where a move goes, and what every move takes. */
export function placeOptions(
	command: Command,
	noun: "issue" | "milestone",
	number: string,
): Command {
	return command
		.option("--top", "first in the order")
		.option("--bottom", `last in the order (new ${noun}s still arrive after it)`)
		.option("--before <ref>", `just before this ${noun}`)
		.option("--after <ref>", `just after this ${noun}`)
		.option("--clear", `out of the manual order: the ${noun} sorts at ${number} again`)
		.option(
			"--expected-revision <revision>",
			`rank only if the file still has this revision (as ${noun} show prints it)`,
		)
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.option(
			"--actor <name>",
			"who moves it, named in the change event (default: SHIPFR_ACTOR, else your user name)",
		);
}

/** The one place the flags name, or null for none or more than one. */
export function placeOf(
	options: PlaceOptions,
): { readonly to: RankPlace; readonly anchor?: string } | null {
	const places: { readonly to: RankPlace; readonly anchor?: string }[] = [];
	if (options.top === true) places.push({ to: "top" });
	if (options.bottom === true) places.push({ to: "bottom" });
	if (options.before !== undefined) places.push({ to: "before", anchor: options.before });
	if (options.after !== undefined) places.push({ to: "after", anchor: options.after });
	if (options.clear === true) places.push({ to: "none" });
	return places.length === 1 ? (places[0] ?? null) : null;
}

/** What a move without exactly one place is told. */
export function placeUsage(command: "issue rank" | "milestone rank", example: string): string {
	return `${command} needs one of --top, --bottom, --before <ref>, --after <ref> or --clear, such as ${command} ${example} --top.`;
}
