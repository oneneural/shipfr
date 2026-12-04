/** The writes waiting for each issue, by `project:issue`: the tail of each one's chain. */
const tails = new Map<string, Promise<void>>();

/**
 * Runs `job` after every write already queued for the same issue (ADR 0020): one at a time, in the order the person
 * made them, so each sends the revision the previous answer left. Box ticks and field edits share the queue. Moves in
 * the manual order share one queue per project, under a name no issue has (`ranking.ts`).
 */
export function enqueueWrite(projectUid: string, issueRef: string, job: () => Promise<void>): void {
	const key = `${projectUid}:${issueRef.toUpperCase()}`;
	const next = (tails.get(key) ?? Promise.resolve()).then(job).catch(() => undefined);
	tails.set(key, next);
	void next.then(() => {
		if (tails.get(key) === next) tails.delete(key);
	});
}
