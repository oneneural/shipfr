import { describe, expect, it } from "vitest";
import { cpuOf } from "../../../test/cpu.ts";
import { numbers } from "../../../test/random.ts";
import { isWithin } from "../src/doc-paths.ts";
import { readMounts } from "../src/mounts.ts";

/** The warning about an overlap `readMounts` gave by asking every mount before, before SHIP-707. */
function firstOverlap(paths: readonly string[], index: number): number {
	const path = paths[index] ?? "";
	return paths.slice(0, index).findIndex((other) => isWithin(other, path) || isWithin(path, other));
}

describe("many mounts", () => {
	it("give the warnings they did, in the same order", () => {
		const next = numbers(6);
		for (let round = 0; round < 400; round += 1) {
			const given = Array.from({ length: 12 }, (_, i) => ({
				key: `m${next(8) === 0 ? 1 : i}`,
				path:
					next(20) === 0
						? "."
						: Array.from({ length: 1 + next(4) }, () => "abc"[next(3)]).join("/"),
			}));
			const kept: { key: string; path: string }[] = [];
			const want: string[] = [];
			given.forEach((mount, i) => {
				const name = `Mount ${i + 1} of \`documentation\``;
				if (kept.some((other) => other.key === mount.key)) {
					want.push(`${name} uses the key \`${mount.key}\` of an earlier mount, so it is skipped.`);
					return;
				}
				const same = kept.find((other) => other.path === mount.path);
				if (same !== undefined) {
					want.push(`${name} mounts \`${mount.path}\`, as \`${same.key}\` does, so it is skipped.`);
					return;
				}
				kept.push(mount);
				const other =
					kept[
						firstOverlap(
							kept.map((one) => one.path),
							kept.length - 1,
						)
					];
				if (other !== undefined) {
					want.push(
						`Mount \`${mount.key}\` (${mount.path}) overlaps mount \`${other.key}\` (${other.path}); a document under both is listed under \`${other.key}\`.`,
					);
				}
			});
			const read = readMounts(given, undefined);
			const got = read.diagnostics.map((diagnostic) => diagnostic.message);
			if (JSON.stringify(got) !== JSON.stringify(want)) expect(got).toStrictEqual(want);
			if (read.mounts.length !== kept.length) expect(read.mounts).toHaveLength(kept.length);
		}
	});

	it("take time in proportion to their number", () => {
		const mounts = Array.from({ length: 12_000 }, (_, i) => ({ key: `m${i}`, path: `docs/d${i}` }));
		const one = {
			key: "docs",
			path: "docs",
			exclude: mounts.map((mount) => `${mount.path}/${mount.key}`),
		};
		const plain = cpuOf(() => readMounts([one], undefined));
		expect(readMounts(mounts, undefined).mounts).toHaveLength(12_000);
		expect(cpuOf(() => readMounts(mounts, undefined), 1)).toBeLessThan(plain * 20 + 30);
	});
});
