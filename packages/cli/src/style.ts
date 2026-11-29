import { styleText } from "node:util";

type Format = Parameters<typeof styleText>[0];

/** Text styling that is a no-op unless colour is on (a TTY, no NO_COLOR, not --json). */
export interface Style {
	readonly bold: (text: string) => string;
	readonly dim: (text: string) => string;
	readonly error: (text: string) => string;
	readonly warning: (text: string) => string;
	readonly ok: (text: string) => string;
}

export function createStyle(colour: boolean): Style {
	const paint =
		(format: Format) =>
		(text: string): string =>
			colour ? styleText(format, text, { validateStream: false }) : text;
	return {
		bold: paint("bold"),
		dim: paint("dim"),
		error: paint("red"),
		warning: paint("yellow"),
		ok: paint("green"),
	};
}
