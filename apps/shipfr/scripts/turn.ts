// The racing writers of the smoke test and the journey. A write waits 2 s for the one that holds the project's lock,
// and a slow machine can hold it for longer: the other is refused with `store.locked`, nothing written, and its hint says
// to try again (SHIP-674). The tests' own helper, test/racing.ts, loads Vitest, which these scripts run without.

/** How often a racing write refused with `store.locked` is sent in all: over 10 s of waiting at 2 s a try. */
export const TURNS = 6;

/**
 * One racing writer: `send`, sent again while `refusal` finds `store.locked` in its answer, and only then, up to `TURNS`
 * times. Any other answer comes back as it is. Start the writers together, in one `Promise.all`: they still race.
 */
export async function turn<T>(
	send: () => Promise<T>,
	refusal: (answer: T) => string | undefined,
): Promise<T> {
	for (let sent = 1; ; sent += 1) {
		const answer = await send();
		if (sent === TURNS || refusal(answer) !== "store.locked") return answer;
	}
}
