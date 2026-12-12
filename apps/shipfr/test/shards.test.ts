import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { TestSpecification } from "vitest/node";
import {
	durationPlatform,
	durationsOf,
	median,
	shardEstimate,
	splitShards,
	type TimedFile,
	TimedSequencer,
} from "../../../test/shards.ts";

// SHIP-393: CI's shards are split by each file's time in CI (test/durations.json), not by count, and every file runs in
// exactly one shard, whatever the table says.

/** A deterministic spread of files: most short, a few long, some serial. */
function files(count: number, seed: number): TimedFile[] {
	let state = seed;
	const next = (): number => {
		state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
		return state / 2_147_483_648;
	};
	return Array.from({ length: count }, (_, index) => ({
		key: `apps/x/test/f${index}.test.ts`,
		seconds: Math.round(next() ** 3 * 150 * 10) / 10,
		serial: next() < 0.05,
	}));
}

const keys = (shards: readonly (readonly TimedFile[])[]): string[][] =>
	shards.map((shard) => shard.map((file) => file.key).sort());

describe("the split by time", () => {
	it("puts every file in exactly one shard, for 1 to 12 shards", () => {
		const failures: string[] = [];
		for (const seed of [1, 7, 393]) {
			const all = files(200, seed);
			for (let count = 1; count <= 12; count++) {
				const shards = splitShards(all, count, 3);
				const placed = shards.flat().map((file) => file.key);
				if (shards.length !== count)
					failures.push(`seed ${seed}, ${count}: ${shards.length} shards`);
				if (placed.length !== all.length || new Set(placed).size !== all.length)
					failures.push(`seed ${seed}, ${count}: ${placed.length} placed of ${all.length}`);
			}
		}
		expect(failures).toEqual([]);
	});

	it("gives the same shards whatever order the files come in", () => {
		const all = files(120, 5);
		const reversed = [...all].reverse();
		expect(keys(splitShards(reversed, 7, 3))).toEqual(keys(splitShards(all, 7, 3)));
	});

	it("balances the shards' time, not their count", () => {
		const all = files(300, 11);
		const shards = splitShards(all, 10, 3);
		const ends = shards.map((shard) => shardEstimate(shard, 3));
		const ideal = Math.max(
			shardEstimate(all, 3) / 10,
			...all.map((file) => (file.serial ? 0 : file.seconds)),
		);
		expect(Math.max(...ends)).toBeLessThan(ideal * 1.15);
	});

	it("counts a serial file's whole time, and a parallel one's shared by the workers", () => {
		const serial = { key: "a/test/watch.test.ts", seconds: 90, serial: true };
		const parallel = Array.from({ length: 9 }, (_, index) => ({
			key: `a/test/p${index}.test.ts`,
			seconds: 30,
			serial: false,
		}));
		expect(keys(splitShards([serial, ...parallel], 2, 3))).toEqual([
			[serial.key],
			parallel.map((file) => file.key).sort(),
		]);
	});

	it("never estimates a shard shorter than its longest file", () => {
		expect(shardEstimate([{ key: "a", seconds: 100, serial: false }], 3)).toBe(100);
		expect(
			shardEstimate(
				[
					{ key: "a", seconds: 30, serial: false },
					{ key: "b", seconds: 30, serial: false },
					{ key: "c", seconds: 20, serial: true },
				],
				2,
			),
		).toBe(50);
	});
});

describe("the table", () => {
	it("reads the running platform's times, and none from a missing or odd one", () => {
		const json = { linux: { "a.test.ts": 3, "b.test.ts": "x", "c.test.ts": -1 }, windows: null };
		expect([...durationsOf(json, "linux")]).toEqual([["a.test.ts", 3]]);
		expect(durationsOf(json, "windows").size).toBe(0);
		expect(durationsOf(json, "macos").size).toBe(0);
		expect(durationsOf({ constructor: { "a.test.ts": 1 } }, "linux").size).toBe(0);
		expect(durationPlatform("win32")).toBe("windows");
		expect(durationPlatform("darwin")).toBe("macos");
		expect(durationPlatform("linux")).toBe("linux");
	});

	it("guesses the median for a file it doesn't know", () => {
		expect(median([5, 1, 3])).toBe(3);
		expect(median([4, 1, 3, 2])).toBe(2.5);
		expect(median([])).toBe(1);
	});

	it("is the committed test/durations.json, with times for each platform's files", () => {
		const json: unknown = JSON.parse(
			readFileSync(new URL("../../../test/durations.json", import.meta.url), "utf8"),
		);
		for (const platform of ["linux", "windows", "macos"] as const)
			expect(durationsOf(json, platform).size, platform).toBeGreaterThan(50);
	});
});

/** A test specification as the sequencer reads it. */
function spec(moduleId: string, group = 0): TestSpecification {
	return {
		moduleId,
		project: {
			config: {
				sequence: { groupOrder: group },
				isolate: true,
				maxWorkers: group > 0 ? 1 : 3,
			},
		},
	} as unknown as TestSpecification;
}

/** The sequencer over a fake Vitest at /repo, for `--shard=<index>/<count>`, on a machine with `workers` workers. */
function sequencer(index: number, count: number, workers = 3): TimedSequencer {
	return new TimedSequencer({
		config: { root: "/repo", shard: { index, count }, maxWorkers: workers },
	} as unknown as ConstructorParameters<typeof TimedSequencer>[0]);
}

describe("the sequencer", () => {
	it("runs every file in exactly one of the shards, as Vitest's --shard asks", async () => {
		const specs = Array.from({ length: 40 }, (_, index) =>
			spec(`/repo/packages/x/test/f${index}.test.ts`, index % 7 === 0 ? 1 : 0),
		);
		const shards = await Promise.all(
			[1, 2, 3, 4].map((index) => sequencer(index, 4).shard([...specs])),
		);
		const placed = shards.flat().map((one) => one.moduleId);
		expect(placed.sort()).toEqual(specs.map((one) => one.moduleId).sort());
		expect(shards.every((shard) => shard.length > 0)).toBe(true);
	});

	it("splits the same way on every machine, whatever its workers", async () => {
		// Two runners of one run can have different cores (macOS's did): each shard must still get its own files.
		const table = durationsOf(
			JSON.parse(readFileSync(new URL("../../../test/durations.json", import.meta.url), "utf8")),
			"linux",
		);
		const specs = [...table.keys()].map((path) => spec(`/repo/${path}`));
		const split = async (workers: number): Promise<string[][]> =>
			Promise.all(
				[1, 2, 3].map(async (index) =>
					(await sequencer(index, 3, workers).shard([...specs])).map((one) => one.moduleId),
				),
			);
		expect(await split(1)).toEqual(await split(3));
		expect(await split(2)).toEqual(await split(3));
	});

	it("runs the longest known file first within its group, and the file-event group last", async () => {
		const sorted = await sequencer(1, 1).sort([
			spec("/repo/packages/store/test/watch.test.ts", 1),
			spec("/repo/packages/contracts/test/a-new-one.test.ts"),
			spec("/repo/apps/shipfr/test/mcp.test.ts"),
		]);
		expect(sorted.map((one) => one.moduleId)).toEqual([
			"/repo/apps/shipfr/test/mcp.test.ts",
			"/repo/packages/contracts/test/a-new-one.test.ts",
			"/repo/packages/store/test/watch.test.ts",
		]);
	});
});
