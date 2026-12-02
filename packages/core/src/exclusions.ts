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
	const compiled = patterns.map((pattern) =>
		pattern
			.normalize("NFC")
			.split("/")
			.map((segment) => (segment === "**" ? ANY_SEGMENTS : segmentPattern(segment))),
	);
	return {
		excludes(path) {
			if (isDefaultExcluded(path)) return true;
			const segments = segmentsOf(path.normalize("NFC"));
			return compiled.some((pattern) => matchesPrefix(pattern, 0, segments, 0));
		},
	};
}

const ANY_SEGMENTS = "**";
type Compiled = readonly (RegExp | typeof ANY_SEGMENTS)[];

function segmentPattern(segment: string): RegExp {
	let source = "";
	for (const char of segment) {
		if (char === "*") source += "[^/]*";
		else if (char === "?") source += "[^/]";
		else source += char.replace(/[\\^$.|+(){}[\]]/g, "\\$&");
	}
	return new RegExp(`^${source}$`, "u");
}

/** True when the pattern from `p` matches the segments from `s` up to some point: the whole path or a folder of it. */
function matchesPrefix(
	pattern: Compiled,
	p: number,
	segments: readonly string[],
	s: number,
): boolean {
	if (p === pattern.length) return true;
	const part = pattern[p];
	if (part === ANY_SEGMENTS) {
		// Zero segments, or one more and try again.
		for (let next = s; next <= segments.length; next += 1) {
			if (matchesPrefix(pattern, p + 1, segments, next)) return true;
		}
		return false;
	}
	const segment = segments[s];
	if (segment === undefined || part === undefined || !part.test(segment)) return false;
	return matchesPrefix(pattern, p + 1, segments, s + 1);
}
