import type {
	ClaimView,
	CriteriaProgress,
	IssueListItem,
	IssueStatus,
	IssueSummary,
	ServiceEvent,
	WorkflowState,
} from "@shipfr/contracts";
import { PRESET_STATES, statusLabel } from "./statuses.ts";

/** One status's issues in the list, in the order the CLI lists them. `null` holds files whose status can't be read. */
export interface IssueGroup<T extends Pick<IssueSummary, "status"> = IssueListItem> {
	readonly status: IssueStatus | null;
	readonly label: string;
	readonly issues: readonly T[];
}

/**
 * The list's groups: the project's states in workflow order (`states`, the presets' when it gives none), then any
 * other status in the order met, then "No status" for files whose status can't be read. Issues keep the order they
 * came in (the CLI's: by readable number). Empty groups are left out.
 */
export function groupIssues<T extends Pick<IssueSummary, "status"> = IssueListItem>(
	issues: readonly T[],
	states: readonly WorkflowState[] = PRESET_STATES,
): IssueGroup<T>[] {
	const known = states.map((state) => state.slug);
	const others = issues
		.map((issue) => issue.status)
		.filter((status): status is IssueStatus => status !== null && !known.includes(status));
	const order = [...known, ...new Set(others), null];
	const groups: IssueGroup<T>[] = order.map((status) => ({
		status,
		label: status === null ? "No status" : statusLabel(status, states),
		issues: issues.filter((issue) => issue.status === status),
	}));
	return groups.filter((group) => group.issues.length > 0);
}

/** What the list keeps: issues in any of `states` (all when empty), and blocked ones, others, or both (null). */
export interface IssueFilter {
	readonly states: readonly IssueStatus[];
	readonly blocked: boolean | null;
}

export const NO_FILTER: IssueFilter = { states: [], blocked: null };

export function isFiltered(filter: IssueFilter): boolean {
	return filter.states.length > 0 || filter.blocked !== null;
}

/**
 * The issues a filter keeps, in their order. As `issue list --status` does, a file whose status can't be read is kept
 * by any status filter, so a broken file never hides behind one.
 */
export function filterIssues<T extends Pick<IssueSummary, "status" | "blocked">>(
	issues: readonly T[],
	filter: IssueFilter,
): readonly T[] {
	if (!isFiltered(filter)) return issues;
	return issues.filter(
		(issue) =>
			(filter.states.length === 0 ||
				issue.status === null ||
				filter.states.includes(issue.status)) &&
			(filter.blocked === null || issue.blocked === filter.blocked),
	);
}

/** The filter with a status added, or taken away when it is there. */
export function toggleState(filter: IssueFilter, status: IssueStatus): IssueFilter {
	return {
		...filter,
		states: filter.states.includes(status)
			? filter.states.filter((each) => each !== status)
			: [...filter.states, status],
	};
}

/** How many issues are in each status, for the filter menu. */
export function countByStatus(issues: readonly IssueSummary[]): ReadonlyMap<IssueStatus, number> {
	const counts = new Map<IssueStatus, number>();
	for (const issue of issues) {
		if (issue.status !== null) counts.set(issue.status, (counts.get(issue.status) ?? 0) + 1);
	}
	return counts;
}

/** A row's criteria progress: acceptance criteria and Definition of Done together, and each apart for its tooltip. */
export interface ProgressText {
	readonly checked: number;
	readonly total: number;
	/** `2/5`. */
	readonly short: string;
	/** `Acceptance criteria 1/3, Definition of Done 1/2`: only the sections that have items. */
	readonly full: string;
}

/** Null when the issue has no items to check (or its body can't be read). */
export function progressText(progress: CriteriaProgress | null): ProgressText | null {
	if (progress === null) return null;
	const { acceptance_criteria: ac, definition_of_done: dod } = progress;
	const total = ac.total + dod.total;
	if (total === 0) return null;
	const checked = ac.checked + dod.checked;
	const parts = [
		ac.total > 0 ? `Acceptance criteria ${ac.checked}/${ac.total}` : null,
		dod.total > 0 ? `Definition of Done ${dod.checked}/${dod.total}` : null,
	].filter((part) => part !== null);
	return { checked, total, short: `${checked}/${total}`, full: parts.join(", ") };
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

/** How a claim's holder reaches ShipFR, as the CLI words it: `mcp claude-code, agent ship-cl`; the profile when it has one. */
export function holderVia(claim: Pick<ClaimView, "via" | "agent">): string {
	return claim.agent == null ? claim.via : `${claim.via}, agent ${claim.agent}`;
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
 * A row's claim while its lease runs by this browser's clock (SHIP-260): the service's list says who held it when it
 * was read, and a lease that ends between updates goes without one.
 */
export function liveClaim(issue: Pick<IssueListItem, "claim">, now: number): ClaimView | null {
	const { claim } = issue;
	return claim !== null && Date.parse(claim.expires_at) > now ? claim : null;
}

/** A lease's end as the person reads it: the time today, else the date and time. */
export function shortTime(iso: string): string {
	const at = new Date(iso);
	const today = at.toDateString() === new Date().toDateString();
	return today
		? at.toLocaleTimeString(undefined, { timeStyle: "short" })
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
