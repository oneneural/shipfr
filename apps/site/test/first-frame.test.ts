import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FIRST_FRAME_MS, watchFirstFrame } from "../src/lib/first-frame.ts";

// The hero video's watch for its first frame: a started video that shows nothing in FIRST_FRAME_MS fails, once, and
// one that shows a frame, or whose watch is ended, doesn't.

/** A stand-in for the video element: its ready state, and the events it sends. */
class FakeVideo extends EventTarget {
	readyState = 0;
	readonly networkState = 2;

	/** The first frame arrives: HAVE_CURRENT_DATA, then `loadeddata`, as a browser sends them. */
	frame(): void {
		this.readyState = 2;
		this.dispatchEvent(new Event("loadeddata"));
	}
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

test("fails a video that shows no frame in time, once", () => {
	const video = new FakeVideo();
	const fail = vi.fn();
	watchFirstFrame(video, fail);
	vi.advanceTimersByTime(FIRST_FRAME_MS - 1);
	expect(fail).not.toHaveBeenCalled();
	vi.advanceTimersByTime(1);
	expect(fail).toHaveBeenCalledTimes(1);
	// A frame after the deadline changes nothing: the page has already given up on it.
	video.frame();
	vi.advanceTimersByTime(FIRST_FRAME_MS);
	expect(fail).toHaveBeenCalledTimes(1);
});

test("leaves a video alone once its first frame arrives", () => {
	const video = new FakeVideo();
	const fail = vi.fn();
	watchFirstFrame(video, fail);
	vi.advanceTimersByTime(FIRST_FRAME_MS / 2);
	video.frame();
	vi.advanceTimersByTime(FIRST_FRAME_MS);
	expect(fail).not.toHaveBeenCalled();
});

test("doesn't watch a video that already has a frame", () => {
	const video = new FakeVideo();
	video.readyState = 4;
	const fail = vi.fn();
	watchFirstFrame(video, fail);
	vi.advanceTimersByTime(FIRST_FRAME_MS * 2);
	expect(fail).not.toHaveBeenCalled();
});

test("stops watching when told to", () => {
	const video = new FakeVideo();
	const fail = vi.fn();
	const stop = watchFirstFrame(video, fail);
	vi.advanceTimersByTime(FIRST_FRAME_MS - 1);
	stop();
	vi.advanceTimersByTime(FIRST_FRAME_MS);
	expect(fail).not.toHaveBeenCalled();
	// Stopping twice, or after the frame, is harmless.
	stop();
	video.frame();
	expect(fail).not.toHaveBeenCalled();
});
