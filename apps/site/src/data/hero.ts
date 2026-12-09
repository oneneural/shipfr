/**
 * The hero video: its two cuts, its chapters and what it says to a screen reader. A new cut changes this file with its
 * files in public/video/: the chapter times and labels, the loop's length, and nothing else. The hero's terminal
 * (data/terminal.ts) types one step in each chapter.
 */

/** A chapter of the loop: where it starts, in seconds, and what the video shows in it. */
export interface Chapter {
	readonly at: number;
	readonly label: string;
}

export const CHAPTERS: readonly Chapter[] = [
	{ at: 0, label: "Issues are Markdown files" },
	{ at: 8, label: "Agents claim work" },
	{ at: 12, label: "Work hands off, never lost" },
	{ at: 16, label: "You review" },
];

/** The loop's length in seconds: the terminal's last step ends before it. */
export const LOOP_SECONDS = 20;

/** The wide cut (16:9) plays from 768 px, the portrait cut (4:5) below, each with its poster. */
export const HERO = {
	wide: { src: "/video/hero-wide.mp4", poster: "/video/hero-wide.webp" },
	portrait: { src: "/video/hero-portrait.mp4", poster: "/video/hero-portrait.webp" },
	label:
		"A silent loop: an issue is a Markdown file, an agent claims it, the work hands off and you review it.",
} as const;
