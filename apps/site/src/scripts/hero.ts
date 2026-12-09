/**
 * The hero video, its terminal and its play button (components/landing/HeroWindow.astro). The video has no `autoplay`:
 * this script starts it, muted and inline, unless motion is reduced, so without JavaScript nothing moves. While it
 * plays, the terminal types an agent's turn from the video's own time (lib/terminal.ts), so it keeps in step when the
 * video loops, stalls, is sought or paused; the play button pauses the video and the typing together (WCAG 2.2.2) and
 * plays them again. The terminal stays static, its whole text shown, under reduced motion. When the browser refuses to
 * play the video unasked (NotAllowedError), the button waits and the terminal keeps its typed copy at the turn's start,
 * the prompt and a resting cursor, so the hero keeps its height; Play starts the video and the typing from there. When
 * the video can't play (its files fail, break while playing or show no frame in time), the poster stays, the button goes
 * and the window straightens; the terminal, typing by then, keeps its place and size and shows the turn's last lines,
 * still, so the page doesn't move under the reader. A video that can't play is marked `data-failed`, the one signal the
 * page's styles and any other script read. Where this script will type, an inline script in HeroWindow.astro has already
 * taken `data-static` off before the first paint, so the hero keeps its height when this module runs late.
 */
import { CHAPTERS } from "../data/hero.ts";
import { TERMINAL } from "../data/terminal.ts";
import { watchFirstFrame } from "../lib/first-frame.ts";
import { terminalAt, terminalHtml } from "../lib/terminal.ts";

const visual = document.querySelector<HTMLElement>("[data-hero-visual]");
const video = visual?.querySelector<HTMLVideoElement>("[data-hero-video]");
const terminal = visual?.querySelector<HTMLElement>("[data-terminal]");
const live = visual?.querySelector<HTMLElement>("[data-terminal-live]");
const button = visual?.querySelector<HTMLButtonElement>("[data-hero-play]");
if (visual && video && terminal && live && button) follow(visual, video, terminal, live, button);

function follow(
	visual: HTMLElement,
	video: HTMLVideoElement,
	terminal: HTMLElement,
	live: HTMLElement,
	button: HTMLButtonElement,
): void {
	const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
	// Whether the video should be playing: yes unless motion is reduced, until the person or the browser says otherwise.
	let playing = !still;
	let failed = false;
	let frame = 0;
	// What the typed copy shows now, so a frame that changes nothing writes nothing.
	let shown = "";
	// The video failed once the typed copy was showing: that copy stays, at the turn's end, in place of the whole text.
	let ended = false;
	// Ends the watch for the first frame of the current start (lib/first-frame.ts).
	let unwatch = (): void => {};

	function paint(): void {
		if (visual.hasAttribute("data-static")) return;
		const t = ended ? Number.POSITIVE_INFINITY : video.currentTime;
		const lines = terminalAt(t, TERMINAL, CHAPTERS);
		const now = `${ended}:${lines.length}:${lines.at(-1)?.text.length ?? 0}`;
		if (now === shown) return;
		shown = now;
		// No cursor once the turn has ended with the video: nothing is going to type.
		live.innerHTML = terminalHtml(lines, !ended);
		live.scrollTop = live.scrollHeight;
	}

	// Typing at the screen's pace while the video plays; timeupdate alone moves it four times a second.
	function tick(): void {
		paint();
		frame = video.paused ? 0 : requestAnimationFrame(tick);
	}

	function show(): void {
		// The whole text, not typed, under reduced motion and when the video failed before the typing began. A refused
		// video keeps the typed copy, at the turn's start, so the hero keeps its height.
		const whole = (failed && !ended) || still;
		if (visual.hasAttribute("data-static") !== whole) {
			visual.toggleAttribute("data-static", whole);
			shown = "";
		}
		visual.toggleAttribute("data-failed", failed);
		visual.toggleAttribute("data-playing", playing);
		button.hidden = failed;
		button.dataset.state = playing ? "playing" : "paused";
		const label = playing ? "Pause the video" : "Play the video";
		button.setAttribute("aria-label", label);
		button.title = label;
		paint();
	}

	function fail(): void {
		if (failed) return;
		// The mark may already be there (HeroWindow.astro's last source). The video stops, so a frame that arrives late
		// can't start moving once the button that pauses it has gone.
		video.dataset.failed = "";
		// The button goes with the video; if it had focus (Play pressed with no cut to load), the terminal under it takes
		// focus, so a keyboard user keeps their place instead of starting again from the top of the page.
		const focused = document.activeElement === button;
		failed = true;
		ended = !visual.hasAttribute("data-static");
		playing = false;
		unwatch();
		video.pause();
		cancelAnimationFrame(frame);
		show();
		if (focused) terminal.focus();
	}

	function start(): void {
		playing = true;
		show();
		video.muted = true;
		video.playsInline = true;
		// A video that never loads and never errors sends no signal: without a frame in time, it has failed.
		unwatch();
		unwatch = watchFirstFrame(video, fail);
		video.play().catch((error: unknown) => {
			// NotSupportedError: no source can play. Any other refusal (NotAllowedError: the browser won't play it
			// unasked; AbortError: a pause or a reload came first) leaves the button showing what the video really does,
			// and a video that isn't playing isn't waited for. The typed copy stays at the video's time: the turn's start
			// when it never played.
			const name = error instanceof DOMException ? error.name : "";
			if (name === "NotSupportedError") {
				fail();
				return;
			}
			if (video.paused) unwatch();
			playing = !video.paused;
			show();
		});
	}

	// The last <source> is the one every screen falls back to: its error means no cut can play. HeroWindow.astro marks
	// the video `data-failed` when it comes, which may be before this script runs.
	video.querySelector("source:last-of-type")?.addEventListener("error", fail);
	// A cut that loads but breaks (a decoding error, the network gone mid-file) fails on the video itself.
	video.addEventListener("error", fail);
	// A video left with no source says so in its network state, which a browser may report without an error event.
	const noSource = (): void => {
		if (video.networkState === HTMLMediaElement.NETWORK_NO_SOURCE) fail();
	};
	video.addEventListener("stalled", noSource);
	video.addEventListener("emptied", noSource);
	video.addEventListener("timeupdate", paint);
	video.addEventListener("seeked", paint);
	video.addEventListener("playing", () => {
		cancelAnimationFrame(frame);
		frame = requestAnimationFrame(tick);
	});
	button.addEventListener("click", () => {
		if (playing) {
			// Paused before its first frame, the video may stop loading: that is the person's choice, not a failure.
			playing = false;
			unwatch();
			video.pause();
			show();
		} else start();
	});

	show();
	if (video.dataset.failed !== undefined) fail();
	else if (playing) start();
}
