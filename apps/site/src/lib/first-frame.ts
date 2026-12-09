/**
 * The hero video's watch for its first frame (scripts/hero.ts). A video that never loads and never errors sends the
 * page no signal: Safari, say, when the server answers its `Range` request with the whole file. Without this, the
 * terminal would type for a video that isn't moving, with a Pause button for it. With it, the page gives up on the
 * video in time and shows the fallback (the poster, a flat window and the terminal's last lines, still), as it does when a
 * cut fails outright.
 */

/** HTMLMediaElement.HAVE_CURRENT_DATA: the frame at the current time is decoded (the tests run without the DOM). */
const HAVE_CURRENT_DATA = 2;

/**
 * How long a started video has to show its first frame, in milliseconds. Each cut puts its index first, so its first
 * frame is its first 86 KB (wide) or 65 KB (portrait). The page gives up on a video for good, so the time must cover
 * every link the video would have played on: 20 s is that first frame at 40 kbit/s, with room for the round trips
 * (at 480 kbit/s it took 5 s, which left the old 8 s little room). Waiting costs nothing meanwhile: the poster shows,
 * the terminal waits at its prompt, and nothing moves when the time runs out.
 */
export const FIRST_FRAME_MS = 20_000;

/** What the watch reads of a video element. */
export interface WatchedVideo extends EventTarget {
	readonly readyState: number;
}

/**
 * Calls `fail` once if `video`, just started, shows no frame within FIRST_FRAME_MS. The watch ends on its first frame
 * (`loadeddata`), when it fails, and when the function it returns is called. A video that already has a frame isn't
 * watched.
 */
export function watchFirstFrame(video: WatchedVideo, fail: () => void): () => void {
	if (video.readyState >= HAVE_CURRENT_DATA) return () => {};
	const stop = (): void => {
		clearTimeout(timer);
		video.removeEventListener("loadeddata", stop);
	};
	const timer = setTimeout(() => {
		stop();
		if (video.readyState < HAVE_CURRENT_DATA) fail();
	}, FIRST_FRAME_MS);
	video.addEventListener("loadeddata", stop);
	return stop;
}
