/**
 * Where the hero video's timeline stands at a moment of the loop (scripts/timeline.ts): the chapter it is in, and how
 * far into that chapter, so its bar fills as the video plays.
 */
import type { Chapter } from "../data/hero.ts";

/** The index of the chapter that time `t` (seconds) falls in: the last one that starts at or before it. */
export function chapterAt(t: number, chapters: readonly Chapter[]): number {
	let index = 0;
	for (const [at, chapter] of chapters.entries()) {
		if (t >= chapter.at) index = at;
	}
	return index;
}

/**
 * How far time `t` is through chapter `index`, from 0 to 1. A chapter ends where the next starts, and the last one at
 * `duration`, the length of the loop.
 */
export function chapterProgress(
	t: number,
	index: number,
	chapters: readonly Chapter[],
	duration: number,
): number {
	const start = chapters[index]?.at ?? 0;
	const end = chapters[index + 1]?.at ?? duration;
	if (end <= start) return 1;
	return Math.min(1, Math.max(0, (t - start) / (end - start)));
}
