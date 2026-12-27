import type { Envelope, Outcome } from "@shipfr/contracts";
import { type Ran, ranAs } from "./service-harness.ts";

// Writers that race on purpose prove that no change is lost, not how long a lock waits. A write waits 2 s for the one
// that holds the project's lock, and on a busy machine one write can hold it for longer: the other is then refused with
// `store.locked`, with nothing written (SHIP-407, SHIP-674). `shipfr` has no setting for that wait, as the store's own
// tests have (packages/store/test/queued.ts), so a racing writer does what the refusal's hint says: the same again.

/** How often a racing write refused with `store.locked` is sent in all: over 10 s of waiting at 2 s a try. */
export const TURNS = 6;

/** What a racing writer gets back: a run of `shipfr`, an answer over MCP or HTTP, or one of those kept with its status. */
type Answer =
	| Ran
	| Envelope<unknown>
	| Outcome<unknown>
	| { readonly envelope: Envelope<unknown> }
	| { readonly outcome: Outcome<unknown> };

/**
 * One racing writer: `send`, sent again while it is refused with `store.locked`, and only then, up to `TURNS` times. Any
 * other answer is the writer's, as it is, and so is the last refusal of a lock that is never let go. `send` keeps what
 * it names, its first `--expected-revision` included, so a writer sent again after the other won is still stale. Start
 * the writers together, in one `Promise.all`: they still race.
 */
export async function turn<T extends Answer>(send: () => Promise<T>): Promise<T> {
	for (let sent = 1; ; sent += 1) {
		const answer = await send();
		if (sent === TURNS || !isLocked(answer)) return answer;
	}
}

function isLocked(answer: Answer): boolean {
	if ("envelope" in answer) return isLocked(answer.envelope);
	if ("outcome" in answer) return isLocked(answer.outcome);
	if ("ok" in answer) return !answer.ok && answer.error.code === "store.locked";
	// The code is in the `--json` envelope on stdout, or in the message on stderr.
	return answer.code === 6 && `${answer.stdout}\n${answer.stderr}`.includes("store.locked");
}

/** Every racing run's exit code and output, for an assertion's message: which writer was refused, and why. */
export function saidBy(...runs: readonly Ran[]): string {
	return runs.map((run, index) => `writer ${index + 1}: ${ranAs(run)}`).join("\n\n");
}
