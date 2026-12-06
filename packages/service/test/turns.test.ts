import { describe, expect, it } from "vitest";
import { createTurns } from "../src/index.ts";

// SHIP-148.2: the watching's reads take turns with the requests: one caller a turn of the event loop, oldest first.

describe("turns", () => {
	it("gives one caller a turn, oldest first, with the loop's other work between", async () => {
		const turn = createTurns();
		const order: string[] = [];
		const callers = ["a", "b", "c"].map(async (name) => {
			await turn();
			order.push(name);
			// Work queued now runs before the next caller's turn.
			if (name === "a") setImmediate(() => order.push("after a"));
		});
		await Promise.all(callers);
		expect(order).toStrictEqual(["a", "b", "after a", "c"]);
	});

	it("serves callers that come while turns are being given, and again once none are left", async () => {
		const turn = createTurns();
		const order: string[] = [];
		await Promise.all([
			(async () => {
				await turn();
				order.push("first");
				await turn();
				order.push("first again");
			})(),
			(async () => {
				await turn();
				order.push("second");
			})(),
		]);
		await turn();
		order.push("later");
		expect(order).toStrictEqual(["first", "second", "first again", "later"]);
	});
});
