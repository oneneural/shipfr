/**
 * What a clone lacks and what a person can run, as part of a sentence (ADR 0028): one made with a depth (`shallow`) or
 * with a filter (`partial`). `fetches` is the command that makes Git fetch what a partial clone lacks here, since
 * ShipFR never does.
 */
export function cloneGapText(kind: "shallow" | "partial", fetches = "git fetch"): string {
	return kind === "shallow"
		? "the local clone's history is cut; run `git fetch --unshallow` there to bring the rest"
		: `the local clone was made with a filter, and ShipFR fetches nothing; run \`${fetches}\` there to let Git fetch it`;
}
