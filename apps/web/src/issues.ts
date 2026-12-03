import type { IssueStatus, IssueSummary, ServiceEvent } from "@shipfr/contracts";
import { KNOWN_STATUSES, statusLabel } from "./statuses.ts";

/** One status's issues in the list, in the order the CLI lists them. `null` holds files whose status can't be read. */
export interface IssueGroup {
	readonly status: IssueStatus | null;
	readonly label: string;
	readonly issues: readonly IssueSummary[];
}

/**
 * The list's groups: the statuses in workflow order (the presets' states, then any other in the order met), then
 * "No status" for files whose status can't be read. Issues keep the order they came in (the CLI's: by readable
 * number). Empty groups are left out.
 */
export function groupIssues(issues: readonly IssueSummary[]): IssueGroup[] {
	const others = issues
		.map((issue) => issue.status)
		.filter((status): status is IssueStatus => status !== null && !KNOWN_STATUSES.includes(status));
	const order = [...KNOWN_STATUSES, ...new Set(others), null];
	const groups: IssueGroup[] = order.map((status) => ({
		status,
		label: status === null ? "No status" : statusLabel(status),
		issues: issues.filter((issue) => issue.status === status),
	}));
	return groups.filter((group) => group.issues.length > 0);
}

const FILE_PREFIX = "file:";

/** The name an issue goes by in a URL: its readable ID, else its UID, else `file:` and its file name. */
export function issueRef(issue: Pick<IssueSummary, "id" | "uid" | "file">): string {
	return issue.id ?? issue.uid ?? `${FILE_PREFIX}${fileName(issue.file)}`;
}

/** The issue a URL names: by readable ID in any case, by UID, or by `file:` and its file name. */
export function findIssue<T extends Pick<IssueSummary, "id" | "uid" | "file">>(
	issues: readonly T[],
	ref: string,
): T | undefined {
	if (ref.startsWith(FILE_PREFIX)) {
		const name = ref.slice(FILE_PREFIX.length);
		return name === "" ? undefined : issues.find((issue) => fileName(issue.file) === name);
	}
	const wanted = ref.toUpperCase();
	return issues.find((issue) => issue.uid === ref || issue.id?.toUpperCase() === wanted);
}

/** Whether `showIssue` can find the issue a ref names: only by ID or UID, not by file name. */
export function isFileRef(ref: string): boolean {
	return ref.startsWith(FILE_PREFIX);
}

/** The last part of a `/`-separated path. */
export function fileName(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

/** A row shows up to two labels, then how many more there are (design guide). */
export function visibleLabels(labels: readonly string[]): {
	shown: readonly string[];
	more: number;
} {
	return { shown: labels.slice(0, 2), more: Math.max(0, labels.length - 2) };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * How long ago a time was, as short as a row needs: `now`, `18 m`, `3 h`, `2 d`, then the date (with the year when it
 * isn't this year's). Empty when there is no time.
 */
export function relativeTime(iso: string | null, now: number, locale?: string): string {
	if (iso === null) return "";
	const at = Date.parse(iso);
	if (Number.isNaN(at)) return "";
	const ago = now - at;
	if (ago < MINUTE) return "now";
	if (ago < HOUR) return `${Math.floor(ago / MINUTE)} m`;
	if (ago < DAY) return `${Math.floor(ago / HOUR)} h`;
	if (ago < 30 * DAY) return `${Math.floor(ago / DAY)} d`;
	const date = new Date(at);
	const sameYear = date.getFullYear() === new Date(now).getFullYear();
	return date.toLocaleDateString(locale, {
		month: "short",
		day: "numeric",
		...(sameYear ? {} : { year: "numeric" }),
	});
}

/** A time in full, for a tooltip: the local date and time. */
export function fullTime(iso: string | null): string {
	if (iso === null) return "";
	const at = new Date(iso);
	return Number.isNaN(at.getTime())
		? ""
		: at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * Where a key moves the selection in a list of `count` rows, from `current` (-1 for none): the arrows and `J`/`K` one
 * row, `Home` and `End` to the ends, stopping there. Null for any other key, or an empty list.
 */
export function moveSelection(key: string, current: number, count: number): number | null {
	if (count === 0) return null;
	const last = count - 1;
	switch (key) {
		case "ArrowDown":
		case "j":
		case "J":
			return current < 0 ? 0 : Math.min(current + 1, last);
		case "ArrowUp":
		case "k":
		case "K":
			return current < 0 ? 0 : Math.max(current - 1, 0);
		case "Home":
			return 0;
		case "End":
			return last;
		default:
			return null;
	}
}

/** A query key prefix the app reads data under. */
export type QueryPrefix = readonly string[];

/**
 * What an event makes stale: any change in a project, its issue list and open issues (all under `["project", uid]`),
 * every search and the index state; a project change, the project list as well; a `resync`, everything.
 */
export function invalidationsFor(event: ServiceEvent): readonly QueryPrefix[] | "all" {
	if (event.type === "resync") return "all";
	if (event.type !== "change") return [];
	const project = ["project", event.project.uid];
	const derived = [["search"], ["index"]];
	return event.kind.startsWith("project.")
		? [["projects"], project, ...derived]
		: [project, ...derived];
}

/** The list never gets narrower than this beside the detail panel (wireframe 01's question). */
export const MIN_LIST_WIDTH = 480;
/** Nor does the panel. */
export const MIN_PANEL_WIDTH = 360;
/** Below this main-view width the two don't fit side by side, and the panel becomes a sheet over the list. */
const SHEET_BELOW = MIN_LIST_WIDTH + MIN_PANEL_WIDTH;
/** The panel's share of the main view until someone drags it: about wireframe 01's 524 px at 1440. */
const DEFAULT_SHARE = 0.44;
/** A sheet is no wider than this, so some of the list still shows behind it. */
const SHEET_WIDTH = 520;

/**
 * Where the detail panel goes in a main view `area` pixels wide, and how wide it is: beside the list at the width
 * asked for (or 44 %), kept between the two minimums; or, when both minimums don't fit, a sheet over the list.
 */
export function panelLayout(
	area: number,
	wanted: number | null,
): { mode: "beside" | "sheet"; width: number } {
	if (area < SHEET_BELOW) return { mode: "sheet", width: Math.min(area, SHEET_WIDTH) };
	const width = wanted ?? Math.round(area * DEFAULT_SHARE);
	return {
		mode: "beside",
		width: Math.min(Math.max(width, MIN_PANEL_WIDTH), area - MIN_LIST_WIDTH),
	};
}
