// Writes test/durations.json, how long each test file took in CI per platform, which CI's shards are split by
// (test/shards.ts, SHIP-393). Give it the folders of one or more CI runs' downloaded test reports:
//
//   gh run download <run-id> -p 'test-report-*' -D <folder>
//   pnpm test:durations <folder> [<folder> ...]
//
// Each report's platform comes from its artifact's folder, `test-report-Linux-<n>`, `-Windows-<n>` or `-macOS-<n>`. A
// platform with reports gets its times replaced, the mean of every report that ran the file; the others keep theirs.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import type { DurationPlatform } from "../../../test/shards.ts";

const PLATFORMS: ReadonlyMap<string, DurationPlatform> = new Map([
	["Linux", "linux"],
	["Windows", "windows"],
	["macOS", "macos"],
]);

/** The platform a report's path names through its artifact's folder, if any. */
export function reportPlatform(path: string): DurationPlatform | undefined {
	const match = /(?:^|[\\/])test-report-(Linux|Windows|macOS)(?:-\d+)?[\\/]/.exec(path);
	return match?.[1] === undefined ? undefined : PLATFORMS.get(match[1]);
}

/** A test file's path from the repository's root, from the absolute path a runner reported. */
export function repositoryPath(name: string): string | undefined {
	const match = /(?:^|\/)((?:apps|packages)\/[^/]+\/.+)$/.exec(name.replaceAll("\\", "/"));
	return match?.[1];
}

interface Report {
	readonly testResults?: readonly {
		readonly name: string;
		readonly startTime: number;
		readonly endTime: number;
	}[];
}

/** Each file's mean time in seconds over the reports, to a tenth, in path order. */
export function meanTimes(reports: readonly Report[]): Record<string, number> {
	const sums = new Map<string, { total: number; runs: number }>();
	for (const report of reports) {
		for (const result of report.testResults ?? []) {
			const path = repositoryPath(result.name);
			if (path === undefined) continue;
			const sum = sums.get(path) ?? { total: 0, runs: 0 };
			sum.total += Math.max(0, result.endTime - result.startTime) / 1000;
			sum.runs += 1;
			sums.set(path, sum);
		}
	}
	return Object.fromEntries(
		[...sums]
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([path, { total, runs }]) => [path, Math.round((total / runs) * 10) / 10]),
	);
}

function reportsUnder(folder: string): string[] {
	return readdirSync(folder, { recursive: true, encoding: "utf8" })
		.filter((path) => path.replaceAll("\\", "/").split("/").at(-1) === "vitest.json")
		.map((path) => join(folder, path));
}

if (import.meta.main) {
	const folders = process.argv.slice(2);
	if (folders.length === 0) {
		process.stderr.write("usage: pnpm test:durations <report folder> [<report folder> ...]\n");
		process.exit(2);
	}
	const byPlatform = new Map<DurationPlatform, Report[]>();
	for (const path of folders.flatMap(reportsUnder)) {
		const platform = reportPlatform(path);
		if (platform === undefined) {
			process.stderr.write(`skipped ${path}: not in a test-report-<platform> folder\n`);
			continue;
		}
		byPlatform.set(platform, [
			...(byPlatform.get(platform) ?? []),
			JSON.parse(readFileSync(path, "utf8")) as Report,
		]);
	}
	if (byPlatform.size === 0) {
		process.stderr.write("No vitest.json found in a test-report-<platform> folder.\n");
		process.exit(1);
	}
	const target = new URL("../../../test/durations.json", import.meta.url);
	let table: Record<string, unknown> = {};
	try {
		table = JSON.parse(readFileSync(target, "utf8")) as Record<string, unknown>;
	} catch {}
	const next: Record<string, unknown> = {};
	for (const platform of PLATFORMS.values()) {
		const reports = byPlatform.get(platform);
		if (reports !== undefined) next[platform] = meanTimes(reports);
		else if (Object.hasOwn(table, platform)) next[platform] = table[platform];
	}
	writeFileSync(target, `${JSON.stringify(next, null, "\t")}\n`);
	for (const [platform, reports] of byPlatform)
		process.stdout.write(`${platform}: ${reports.length} reports\n`);
}
