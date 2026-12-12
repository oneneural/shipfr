// CI splits the tests into shards by how long each file takes, not by how many files there are (SHIP-393). Vitest's own
// `--shard` cuts the files evenly by count, in the order of a hash of their paths, so one shard could take twice as long
// as another; this sequencer keeps `--shard=<i>/<n>` and fills the shards from test/durations.json, the time each file
// took in CI per platform (`pnpm test:durations` writes it from CI's reports). It also runs the longest files first, so
// a slow one never starts last. A file the table doesn't know counts the table's median; a stale table only unbalances
// the shards, never drops a file, since every shard computes the same split of the same files. So the split reads
// nothing of the machine it runs on: not its cores (two macOS runners of one run can differ), only the files, the table
// and the projects' group order.

import { readFileSync } from "node:fs";
import { relative } from "node:path";
import type { TestSpecification } from "vitest/node";
import { BaseSequencer } from "vitest/node";

/** A test file, as the split sees it. */
export interface TimedFile {
	/** Its path from the repository's root, with forward slashes: the table's key and the tie-break. */
	readonly key: string;
	/** Seconds it took in CI. */
	readonly seconds: number;
	/** It runs alone, after the rest (the file-event projects, vitest.config.ts), so it adds its whole time. */
	readonly serial: boolean;
}

/**
 * The workers the split assumes a shard runs at once: a 4-core CI runner's Vitest default. A fixed number, since every
 * shard must compute the same split whatever its machine.
 */
const SPLIT_WORKERS = 3;

/** The platforms the table keeps apart, since the same file takes very different times on each. */
export type DurationPlatform = "linux" | "windows" | "macos";

/** Which of the table's platforms a Node platform reads: Linux's for any but Windows and macOS. */
export function durationPlatform(platform: NodeJS.Platform): DurationPlatform {
	if (platform === "win32") return "windows";
	if (platform === "darwin") return "macos";
	return "linux";
}

/** One platform's times from the table's JSON, by file: empty when the table has none for it. */
export function durationsOf(json: unknown, platform: DurationPlatform): Map<string, number> {
	const times = new Map<string, number>();
	if (typeof json !== "object" || json === null || !Object.hasOwn(json, platform)) return times;
	const entries = (json as Record<string, unknown>)[platform];
	if (typeof entries !== "object" || entries === null) return times;
	for (const [key, seconds] of Object.entries(entries)) {
		if (typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0)
			times.set(key, seconds);
	}
	return times;
}

/** The middle of the times, the guess for a file the table doesn't know; 1 s for an empty table. */
export function median(times: Iterable<number>): number {
	const sorted = [...times].sort((a, b) => a - b);
	if (sorted.length === 0) return 1;
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1
		? (sorted[middle] as number)
		: ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/**
 * How long a shard of these files should take on `workers` workers: its parallel files spread over the workers but
 * never shorter than the longest of them, then its serial files one after another.
 */
export function shardEstimate(files: readonly TimedFile[], workers: number): number {
	let parallel = 0;
	let longest = 0;
	let serial = 0;
	for (const file of files) {
		if (file.serial) serial += file.seconds;
		else {
			parallel += file.seconds;
			longest = Math.max(longest, file.seconds);
		}
	}
	return Math.max(longest, parallel / Math.max(1, workers)) + serial;
}

/** What a file adds to its shard's time, the order the split places them in. */
const cost = (file: TimedFile, workers: number): number =>
	file.serial ? file.seconds : file.seconds / Math.max(1, workers);

const byKey = (a: TimedFile, b: TimedFile): number => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/**
 * The files in `count` shards, each file in exactly one, the longest placed first, each in the shard that would then
 * end soonest (the first such shard on a tie). The same files give the same shards whatever their order.
 */
export function splitShards(
	files: readonly TimedFile[],
	count: number,
	workers: number,
): TimedFile[][] {
	const shards: TimedFile[][] = Array.from({ length: Math.max(1, count) }, () => []);
	const ordered = [...files].sort(
		(a, b) => cost(b, workers) - cost(a, workers) || b.seconds - a.seconds || byKey(a, b),
	);
	for (const file of ordered) {
		let best = 0;
		let bestEnd = Number.POSITIVE_INFINITY;
		for (const [index, shard] of shards.entries()) {
			const end = shardEstimate([...shard, file], workers);
			if (end < bestEnd) {
				best = index;
				bestEnd = end;
			}
		}
		shards[best]?.push(file);
	}
	return shards;
}

/** The order to run files in: the longest first, a tie by path. */
function longestFirst(a: TimedFile, b: TimedFile): number {
	return b.seconds - a.seconds || byKey(a, b);
}

/** The table, next to this file. Missing or unreadable, every file counts the same and the split is by count. */
function readTable(): unknown {
	try {
		return JSON.parse(readFileSync(new URL("./durations.json", import.meta.url), "utf8"));
	} catch {
		return {};
	}
}

/**
 * Vitest's sequencer (`sequence.sequencer` in vitest.config.ts): `shard` splits by time, `sort` runs the longest
 * first within each group of projects that runs together, isolated files first as Vitest does.
 */
export class TimedSequencer extends BaseSequencer {
	#times: Map<string, number> | undefined;
	#fallback = 1;

	#timed(spec: TestSpecification): TimedFile {
		if (this.#times === undefined) {
			this.#times = durationsOf(readTable(), durationPlatform(process.platform));
			this.#fallback = median(this.#times.values());
		}
		const key = relative(this.ctx.config.root, spec.moduleId).replaceAll("\\", "/");
		return {
			key,
			seconds: this.#times.get(key) ?? this.#fallback,
			// The projects in a later group are the file-event ones, run after the rest one file at a time
			// (vitest.config.ts).
			serial: spec.project.config.sequence.groupOrder > 0,
		};
	}

	override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
		const { index, count } = this.ctx.config.shard ?? { index: 1, count: 1 };
		const timed = new Map(files.map((spec) => [this.#timed(spec), spec]));
		const shard = splitShards([...timed.keys()], count, SPLIT_WORKERS)[index - 1] ?? [];
		return shard.map((file) => timed.get(file) as TestSpecification);
	}

	override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
		const timed = new Map(files.map((spec) => [spec, this.#timed(spec)]));
		return [...files].sort((a, b) => {
			const order = a.project.config.sequence.groupOrder - b.project.config.sequence.groupOrder;
			if (order !== 0) return order;
			if (a.project.config.isolate !== b.project.config.isolate)
				return a.project.config.isolate ? -1 : 1;
			return longestFirst(timed.get(a) as TimedFile, timed.get(b) as TimedFile);
		});
	}
}
