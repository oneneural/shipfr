/**
 * The next and the previous issue of the list a person came from (SHIP-433.2). A project's own list is under the page,
 * so its order is read from there; any other list (Home, a milestone, search) leaves its order with the history entry,
 * as references only, which the browser keeps over a reload.
 */

/** One issue of a walk: its project's ref in URLs and its own. */
export interface WalkStep {
	readonly project: string;
	readonly issue: string;
}

/** What the router keeps with a history entry opened from a list that isn't the project's own. */
export interface Walked {
	readonly walk?: string;
}

/** The most issues a walk keeps: well over any list shown, and a history entry stays small (about 15 bytes each). */
const WALK_MAX = 5000;

/** A list's issues as one text, one a line, each once; undefined for a list of none. */
export function walkText(steps: readonly WalkStep[]): string | undefined {
	const lines = new Set<string>();
	for (const { project, issue } of steps) {
		if (issue === "" || lines.size === WALK_MAX) continue;
		lines.add(`${encodeURIComponent(project)}/${encodeURIComponent(issue)}`);
	}
	return lines.size === 0 ? undefined : [...lines].join("\n");
}

/** The walk through one project's issues, in the order shown; an issue without an ID goes by its UID. */
export function walkOf(
	project: string,
	issues: readonly { readonly id: string | null; readonly uid: string | null }[],
): string | undefined {
	return walkText(issues.map((issue) => ({ project, issue: issue.id ?? issue.uid ?? "" })));
}

/** A walk as a link keeps it with the entry it opens. */
export function walkState(walk: string | undefined): Walked {
	return walk === undefined ? {} : { walk };
}

/** The steps a history entry kept; none for anything that isn't a walk. */
export function walkSteps(text: unknown): readonly WalkStep[] {
	if (typeof text !== "string") return [];
	return text.split("\n").flatMap((line) => {
		const [project, issue, more] = line.split("/");
		if (project === undefined || issue === undefined || issue === "" || more !== undefined)
			return [];
		try {
			return [{ project: decodeURIComponent(project), issue: decodeURIComponent(issue) }];
		} catch {
			return [];
		}
	});
}

/**
 * The order a page walks as the list under it changes: the one it was opened with. An issue that left the project drops
 * out, one that only left the filter or moved keeps its place, and a new one joins after the issue it follows in the
 * list now.
 */
export function keptOrder(
	before: readonly string[],
	now: readonly string[],
	exists: (ref: string) => boolean,
): readonly string[] {
	const kept = before.filter(exists);
	const known = new Set(kept);
	const after = new Map<string | null, string[]>();
	let previous: string | null = null;
	for (const ref of now) {
		if (known.has(ref)) {
			previous = ref;
			continue;
		}
		const joined = after.get(previous) ?? [];
		joined.push(ref);
		after.set(previous, joined);
	}
	if (after.size === 0) return kept.length === before.length ? before : kept;
	return [...(after.get(null) ?? []), ...kept.flatMap((ref) => [ref, ...(after.get(ref) ?? [])])];
}

/** Where a page is in its list: its place from 0, and how many there are. */
export interface WalkPlace {
	readonly index: number;
	readonly total: number;
}

/** `31 of 48`. */
export function placeText(place: WalkPlace): string {
	return `${place.index + 1} of ${place.total}`;
}
