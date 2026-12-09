import { expect, test } from "vitest";
import { CHAPTERS, LOOP_SECONDS } from "../src/data/hero.ts";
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

test("ends the last chapter with the loop, whatever its length", () => {
	expect(chapterProgress(19, 3, CHAPTERS, 22)).toBeCloseTo(0.5);
	expect(chapterProgress(16, 3, CHAPTERS, LOOP_SECONDS)).toBe(0);
	// A cut shorter than its last chapter's start: that chapter is full rather than past its end.
	expect(chapterProgress(17, 3, CHAPTERS, 15)).toBe(1);
	// Before the loop starts (a seek to a negative time), the first chapter is current and empty.
	expect(chapterAt(-1, CHAPTERS)).toBe(0);
	expect(chapterProgress(-1, 0, CHAPTERS, LOOP_SECONDS)).toBe(0);
});
