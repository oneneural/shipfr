import { expect, it } from "vitest";
import { TURNS, turn } from "../scripts/turn.ts";

// The release smoke test's and the journey's racing writers (scripts/turn.ts).

/** Sends a writer that gives `answers` in order, then the last one for ever: its answer, and how often it was sent. */
async function sent(...answers: readonly (string | undefined)[]) {
	let times = 0;
	const answer = await turn(
		async () => {
			times += 1;
			return { code: answers[Math.min(times, answers.length) - 1] };
		},
		({ code }) => code,
	);
	return { code: answer.code, times };
}

it("sends a racing write again after store.locked and only then, and not for ever", async () => {
	expect(await sent("store.locked", undefined)).toStrictEqual({ code: undefined, times: 2 });
	expect(await sent("store.locked", "conflict.claim_held")).toStrictEqual({
		code: "conflict.claim_held",
		times: 2,
	});
	expect(await sent(undefined)).toStrictEqual({ code: undefined, times: 1 });
	expect(await sent("io.failure")).toStrictEqual({ code: "io.failure", times: 1 });
	expect(await sent("store.locked")).toStrictEqual({ code: "store.locked", times: TURNS });
});
