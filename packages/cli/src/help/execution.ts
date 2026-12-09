import type { Examples } from "./examples.ts";

// `shipfr execution --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr execution start ATL-1", "claim it and open an execution, a record of the work"],
		[
			'shipfr execution progress ATL-1 --phase build --summary "The route works"',
			"say how far it is; renews the claim",
		],
		[
			"shipfr execution handoff ATL-1 --body-file handoff.md",
			"### Done, ### Remaining, ### Next step",
		],
		["shipfr execution show ATL-1", "its state, the last handoff and every entry"],
	],
	script: [
		"shipfr execution list --live --json | jq -r '.data.executions[] | \"\\(.id) \\(.actor)\"'",
		"the live executions and who runs them",
	],
};
