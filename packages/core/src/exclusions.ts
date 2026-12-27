import { checkPathForm, segmentsOf } from "./doc-paths.ts";

// What a mount leaves out (ADR 0010, Exclusions). Core matches patterns itself, in plain TypeScript, because it
// imports nothing from `node:*`.

/**
 * The default exclusions, which apply to every mount and to a mount's own path: `.shipfr/`, any segment starting
 * with `.` (hidden files and folders, `.git/` included), and any `node_modules` segment.
 */
export function isDefaultExcluded(path: string): boolean {
	return segmentsOf(path).some((segment) => segment.startsWith(".") || segment === "node_modules");
}

/**
 * Why an exclusion pattern is refused, or null: it must follow the path form rules, and `**` must be a whole
 * segment.
 */
export function patternProblem(pattern: string): string | null {
	const form = checkPathForm(pattern);
	if (!form.ok) return form.why;
	for (const segment of form.path.split("/")) {
		if (segment.includes("**") && segment !== "**") return "`**` must be a whole segment";
	}
	return null;
}

/** Decides whether a path relative to its mount is excluded. */
export interface Exclusions {
	/**
	 * True when the path, or a folder above it, is excluded: by the defaults or by a pattern. A pattern that matches a
	 * folder excludes everything under it, so a walk never needs to enter an excluded folder.
	 */
	excludes(path: string): boolean;
}

/**
 * The exclusions of one mount: the defaults and its patterns. In a pattern, `*` matches any characters within one
 * segment, `?` one character within a segment, and `**` as a whole segment any number of segments. Matching is
 * case-sensitive, on NFC paths; there is no negation. Callers pass patterns `patternProblem` accepted.
 */
export function exclusionsOf(patterns: readonly string[]): Exclusions {
	const compiled = patterns.map(compile);
	return {
		excludes(path) {
			if (isDefaultExcluded(path)) return true;
			const segments = segmentsOf(path.normalize("NFC"));
			// One segment's characters, split once and only when a pattern with a wildcard asks.
			const split: (readonly string[])[] = [];
			const matches = (part: Segment, at: number): boolean => {
				const segment = segments[at];
				if (segment === undefined) return false;
				if (typeof part === "string") return part === segment;
				split[at] ??= Array.from(segment);
				return matchesSegment(part, split[at]);
			};
			return compiled.some((pattern) => matchesPrefix(pattern, segments.length, matches));
		},
	};
}

/** A pattern's segment: its text when it has no wildcard, else its characters (code points, as `?` counts them). */
type Segment = string | readonly string[];
/** A pattern as the runs of segments between its `**`s; the first starts at the path's start, any other anywhere. */
type Compiled = readonly (readonly Segment[])[];

function compile(pattern: string): Compiled {
	const runs: Segment[][] = [[]];
	for (const segment of pattern.normalize("NFC").split("/")) {
		if (segment === "**") runs.push([]);
		else runs.at(-1)?.push(/[*?]/.test(segment) ? Array.from(segment) : segment);
	}
	return runs;
}

/**
 * True when the pattern matches the whole path or a folder of it. Each run between two `**` takes the first place it
 * fits after the run before: a later one leaves less for the rest, so no other place needs a try.
 */
function matchesPrefix(
	pattern: Compiled,
	length: number,
	matches: (part: Segment, at: number) => boolean,
): boolean {
	let from = 0;
	for (const [index, run] of pattern.entries()) {
		const last = index === 0 ? 0 : length - run.length;
		while (from <= last && !run.every((part, i) => matches(part, from + i))) from += 1;
		if (from > last) return false;
		from += run.length;
	}
	return true;
}

/**
 * Whether a segment's characters match a pattern's: `*` any run of them, `?` any one. When a character doesn't fit, only
 * the last `*` takes one more: an earlier one could take nothing that the last can't.
 */
function matchesSegment(pattern: readonly string[], segment: readonly string[]): boolean {
	let p = 0;
	let star = -1;
	let taken = 0;
	for (let s = 0; s < segment.length; ) {
		if (pattern[p] === "*") {
			star = p;
			taken = s;
			p += 1;
		} else if (p < pattern.length && (pattern[p] === "?" || pattern[p] === segment[s])) {
			p += 1;
			s += 1;
		} else if (star !== -1) {
			p = star + 1;
			taken += 1;
			s = taken;
		} else {
			return false;
		}
	}
	while (pattern[p] === "*") p += 1;
	return p === pattern.length;
}
