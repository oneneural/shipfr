import { describe, expect, it } from "vitest";
import { NotThere, until } from "./service-harness.ts";

/** A check that does each step in turn, one a look, then the last again; `looks` counts them. */
function steps(...each: (() => boolean)[]): { check: () => boolean; looks: () => number } {
	let looks = 0;
	return {
		check: () => {
			looks += 1;
			return (each[looks - 1] ?? (each.at(-1) as () => boolean))();
		},
		looks: () => looks,
	};
}

const missing = (what: string) => (): boolean => {
	throw new NotThere(what);
};

describe("until (SHIP-765)", () => {
	it("goes on while the thing isn't there", async () => {
		const { check, looks } = steps(
			missing("no ATL-44"),
			() => false,
			missing("no ATL-44"),
			() => true,
		);
		await until(check);
		expect(looks()).toBe(4);
	});

	it("fails with the last reason when the thing never comes", async () => {
		const { check, looks } = steps(missing("no folder"), missing("no ATL-44"));
		await expect(until(check, 60)).rejects.toThrow(/^timed out waiting: no ATL-44$/);
		expect(looks()).toBeGreaterThan(1);
	});

	it("gives no reason of an earlier look when the thing came and the check didn't hold", async () => {
		const { check } = steps(missing("no ATL-44"), () => false);
		await expect(until(check, 60)).rejects.toThrow(/^timed out waiting$/);
	});

	it("ends at once on any other error", async () => {
		const { check, looks } = steps(() => {
			throw new Error("store.locked");
		});
		await expect(until(check)).rejects.toThrow(/^store\.locked$/);
		expect(looks()).toBe(1);
	});
});
