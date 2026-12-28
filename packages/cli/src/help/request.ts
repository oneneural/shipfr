import type { Examples } from "./examples.ts";

// `shipfr request --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		[
			'shipfr issue ask ATL-1 "Which provider?" --option postmark=Postmark --option ses=SES',
			"ask for a decision on an issue",
		],
		["shipfr request list", "the project's requests"],
		["shipfr request show ATL-1-q1", "one request, its options and its answer"],
		[
			"shipfr request answer ATL-1-q1 --option postmark",
			"answer it in a terminal, after you type yes",
		],
	],
	script: [
		"shipfr request list --json | jq -r '.data.requests[] | select(.state == \"pending\") | .id'",
		"the requests still waiting",
	],
};
