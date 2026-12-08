import { expect, test } from "vitest";
import { CHAPTERS, HERO, LOOP_SECONDS } from "../src/data/hero.ts";
import { chapterAt, chapterProgress } from "../src/lib/chapters.ts";

// The hero video's timeline: which chapter a moment of the loop is in, and how far into it.

test("finds the chapter for a time", () => {
	expect([0, 7.99, 8, 19.5].map((t) => chapterAt(t, CHAPTERS))).toEqual([0, 0, 1, 3]);
});

test("measures progress inside a chapter", () => {
	expect(chapterProgress(10, 1, CHAPTERS, 20)).toBeCloseTo(0.5);
	expect(chapterProgress(18, 3, CHAPTERS, 20)).toBeCloseTo(0.5);
	expect(chapterProgress(30, 3, CHAPTERS, 20)).toBe(1);
	expect(chapterProgress(2, 1, CHAPTERS, 20)).toBe(0);
});

test("tells the approved story in one loop", () => {
	expect(CHAPTERS.map(({ at, label }) => [at, label])).toEqual([
		[0, "Issues are Markdown files"],
		[8, "Agents claim work"],
		[12, "Work hands off, never lost"],
		[16, "You review"],
	]);
	expect(LOOP_SECONDS).toBe(20);
	expect(HERO.wide).toEqual({ src: "/video/hero-wide.mp4", poster: "/video/hero-wide.webp" });
	expect(HERO.portrait).toEqual({
		src: "/video/hero-portrait.mp4",
		poster: "/video/hero-portrait.webp",
	});
});
