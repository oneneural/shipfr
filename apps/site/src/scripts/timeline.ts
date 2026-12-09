/**
 * The hero video's timeline and its play button (components/landing/HeroVideo.astro). The video has no `autoplay`:
 * this script starts it, muted and inline, unless motion is reduced, so without JavaScript nothing moves. While it
 * plays, the current chapter is marked (`aria-current`) and its bar fills; the play button pauses it (WCAG 2.2.2) and
 * plays it again. The timeline stays static, every chapter shown in full, under reduced motion and when the video can't
 * play: its files fail or break while playing (the poster stays and the button goes) or the browser refuses to play it
 * unasked (the button waits).
 */
import { CHAPTERS, LOOP_SECONDS } from "../data/hero.ts";
import { chapterAt, chapterProgress } from "../lib/chapters.ts";

const video = document.querySelector<HTMLVideoElement>("[data-hero-video]");
const timeline = document.querySelector<HTMLElement>("[data-timeline]");
const button = document.querySelector<HTMLButtonElement>("[data-hero-play]");
if (video !== null && timeline !== null && button !== null) follow(video, timeline, button);

function follow(video: HTMLVideoElement, timeline: HTMLElement, button: HTMLButtonElement): void {
	const chapters = [...timeline.querySelectorAll<HTMLElement>("[data-chapter]")];
	const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
	// Whether the video should be playing: yes unless motion is reduced, until the person or the browser says otherwise.
	let playing = !still;
	let failed = false;
	let refused = false;
	let frame = 0;

	function paint(): void {
		const t = video.currentTime;
		const duration =
			Number.isFinite(video.duration) && video.duration > 0 ? video.duration : LOOP_SECONDS;
		const current = chapterAt(t, CHAPTERS);
		for (const [index, chapter] of chapters.entries()) {
			const fill =
				index < current ? 1 : index > current ? 0 : chapterProgress(t, index, CHAPTERS, duration);
			const bar = chapter.querySelector<HTMLElement>("[data-bar]");
			if (bar !== null) bar.style.scale = `${fill} 1`;
			if (index === current) chapter.setAttribute("aria-current", "step");
			else chapter.removeAttribute("aria-current");
		}
	}

	// Smooth bars while the video plays; timeupdate alone moves them four times a second.
	function tick(): void {
		paint();
		frame = video.paused ? 0 : requestAnimationFrame(tick);
	}

	function show(): void {
		timeline.toggleAttribute("data-static", failed || still || refused);
		button.hidden = failed;
		button.dataset.state = playing ? "playing" : "paused";
		const label = playing ? "Pause the video" : "Play the video";
		button.setAttribute("aria-label", label);
		button.title = label;
	}

	function fail(): void {
		// The button goes with the video; if it had focus (Play pressed with no cut to load), the timeline under it takes
		// focus, so a keyboard user keeps their place instead of starting again from the top of the page.
		const focused = document.activeElement === button;
		failed = true;
		playing = false;
		cancelAnimationFrame(frame);
		show();
		if (focused) timeline.focus();
	}

	function start(): void {
		playing = true;
		refused = false;
		show();
		video.muted = true;
		video.playsInline = true;
		video.play().catch((error: unknown) => {
			// NotSupportedError: no source can play. Any other refusal (NotAllowedError: the browser won't play it
			// unasked; AbortError: a pause or a reload came first) leaves the button showing what the video really does.
			const name = error instanceof DOMException ? error.name : "";
			if (name === "NotSupportedError") {
				fail();
				return;
			}
			playing = !video.paused;
			refused = name === "NotAllowedError";
			show();
		});
	}

	// The last <source> is the one every screen falls back to: its error means no cut can play. HeroVideo.astro marks
	// the video `data-failed` when it comes, which may be before this script runs.
	video.querySelector("source:last-of-type")?.addEventListener("error", fail);
	// A cut that loads but breaks (a decoding error, the network gone mid-file) fails on the video itself.
	video.addEventListener("error", fail);
	video.addEventListener("timeupdate", paint);
	video.addEventListener("seeked", paint);
	video.addEventListener("playing", () => {
		cancelAnimationFrame(frame);
		frame = requestAnimationFrame(tick);
	});
	button.addEventListener("click", () => {
		if (playing) {
			playing = false;
			video.pause();
			show();
		} else start();
	});

	paint();
	show();
	if (video.dataset.failed !== undefined) fail();
	else if (playing) start();
}
