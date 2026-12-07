import type { PlanDiffLine } from "@shipfr/contracts";

// The line diff shown before a plan's re-approval (ADR 0026) and before release notes are regenerated (ADR 0031).

/** The most cells of the comparison table `diffLines` fills before it gives up on finding common lines. */
const MAX_CELLS = 1_000_000;

/**
 * A line diff by the longest common subsequence: removed lines before added ones at each change. Past `MAX_CELLS`
 * (two texts of about a thousand lines each) it gives every line removed, then every line added, rather than take
 * the memory and time a table that size needs.
 */
export function diffLines(before: readonly string[], after: readonly string[]): PlanDiffLine[] {
	const n = before.length;
	const m = after.length;
	if (n * m > MAX_CELLS) {
		return [
			...before.map((text) => ({ op: "-" as const, text })),
			...after.map((text) => ({ op: "+" as const, text })),
		];
	}
	// lcs[i][j]: the longest common subsequence of before[i..] and after[j..].
	const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
	for (let i = n - 1; i >= 0; i -= 1) {
		const row = lcs[i] as number[];
		const below = lcs[i + 1] as number[];
		for (let j = m - 1; j >= 0; j -= 1) {
			row[j] =
				before[i] === after[j]
					? (below[j + 1] as number) + 1
					: Math.max(below[j] as number, row[j + 1] as number);
		}
	}
	const lines: PlanDiffLine[] = [];
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (before[i] === after[j]) {
			lines.push({ op: " ", text: before[i] as string });
			i += 1;
			j += 1;
		} else if ((lcs[i + 1]?.[j] ?? 0) >= (lcs[i]?.[j + 1] ?? 0)) {
			lines.push({ op: "-", text: before[i] as string });
			i += 1;
		} else {
			lines.push({ op: "+", text: after[j] as string });
			j += 1;
		}
	}
	for (; i < n; i += 1) lines.push({ op: "-", text: before[i] as string });
	for (; j < m; j += 1) lines.push({ op: "+", text: after[j] as string });
	return lines;
}
