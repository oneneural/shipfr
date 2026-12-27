import { describe, expect, it } from "vitest";
import { saidBy, TURNS, turn } from "./racing.ts";

// The racing tests' own helper: it must never hide a refusal other than a lock's.

const refused = (code: "store.locked" | "io.failure") => ({
	schema_version: 1 as const,
	ok: false as const,
	command: "issue.edit" as const,
	error: {
		code,
		category: "store_unavailable" as const,
		message: "Refused.",
		hint: "Again.",
		retryable: true,
		details: {},
	},
});
const ran = (code: number, stdout = "", stderr = "") => ({ code, stdout, stderr });

/** A writer that gives `answers` in order, then the last one for ever, and how often it was sent. */
function writer<T>(...answers: readonly T[]) {
	const sent = { times: 0 };
	const send = async (): Promise<T> => {
		sent.times += 1;
		return answers[Math.min(sent.times, answers.length) - 1] as T;
	};
	return { sent, send };
}

describe("a racing writer's turn", () => {
	it.each([
		["a run", ran(6, "", "error: held (store.locked)"), ran(4)],
		["a --json run", ran(6, JSON.stringify(refused("store.locked"))), ran(0)],
		["an MCP answer", refused("store.locked"), refused("io.failure")],
		["a kept envelope", { envelope: refused("store.locked") }, { envelope: refused("io.failure") }],
		["an HTTP answer", { outcome: refused("store.locked") }, { outcome: refused("io.failure") }],
	])("sends %s again after store.locked, and gives its next answer", async (_, locked, next) => {
		const { sent, send } = writer(locked, locked, next);
		expect(await turn(send)).toBe(next);
		expect(sent.times).toBe(3);
	});

	it.each([
		["a success", ran(0, "store.locked")],
		["a stale revision", ran(4, "", "error: stale (conflict.stale_revision)")],
		["another failure with exit 6", ran(6, "", "error: disk (io.failure)")],
		["another failure over MCP", refused("io.failure")],
	])("gives %s as it is, sent once", async (_, answer) => {
		const { sent, send } = writer(answer);
		expect(await turn(send)).toBe(answer);
		expect(sent.times).toBe(1);
	});

	it("gives the refusal of a lock that is never let go, after its last turn", async () => {
		const locked = ran(6, "", "error: held (store.locked)");
		const { sent, send } = writer(locked);
		expect(await turn(send)).toBe(locked);
		expect(sent.times).toBe(TURNS);
	});
});

it("says every racing run's exit code and output", () => {
	expect(saidBy(ran(0, "Saved."), ran(6, "", "held (store.locked)"))).toBe(
		"writer 1: exited 0\nstderr: (none)\nstdout: Saved.\n\nwriter 2: exited 6\nstderr: held (store.locked)\nstdout: (none)",
	);
});
