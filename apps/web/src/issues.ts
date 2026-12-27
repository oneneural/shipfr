import type {
	ClaimView,
	CriteriaProgress,
	IssueList,
	IssueListItem,
	IssueStatus,
	IssueSummary,
	LiveClaimList,
	Priority,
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

/**
 * What the list and the board keep (SHIP-289.5): issues in any of `states` (all when empty), blocked ones, others, or
 * both (null), those with a live claim, without one, or both (null, SHIP-299.5), and for each other field any of its
 * values (all when empty). `null` in a field's values is "none": no
 * label, no priority, no type, unassigned, no milestone, no epic, no cycle, no release, top-level (no parent), no
 * delegate. The fields combine: an issue is kept when every one keeps it. Labels, types, assignees and delegates compare
 * ignoring case, as `issue list` does; milestones, epics, cycles and releases are named by ID (`m-2`, `epic-1`,
 * `cycle-3`, `release-4`), and parents by readable ID or UID (`ATL-3`). Parents and delegates have no menu yet: they
 * come from a saved view or the URL (ADR 0031).
 */
export interface IssueFilter {
	readonly states: readonly IssueStatus[];
	readonly blocked: boolean | null;
	readonly claimed: boolean | null;
	readonly labels: readonly (string | null)[];
	readonly priorities: readonly (Priority | null)[];
	readonly types: readonly (string | null)[];
	readonly assignees: readonly (string | null)[];
	readonly milestones: readonly (string | null)[];
	readonly epics: readonly (string | null)[];
	readonly cycles: readonly (string | null)[];
	readonly releases: readonly (string | null)[];
	readonly parents: readonly (string | null)[];
	readonly delegates: readonly (string | null)[];
}

export const NO_FILTER: IssueFilter = {
	states: [],
	blocked: null,
	claimed: null,
	labels: [],
	priorities: [],
	types: [],
	assignees: [],
	milestones: [],
	epics: [],
	cycles: [],
	releases: [],
	parents: [],
	delegates: [],
};

/** The fields that hold a list of values, each with what the filter's chips and menus call it. */
export type ValueField =
	| "labels"
	| "priorities"
	| "types"
	| "assignees"
	| "milestones"
	| "epics"
	| "cycles"
	| "releases"
	| "parents"
	| "delegates";

const VALUE_FIELDS: readonly ValueField[] = [
	"labels",
	"priorities",
	"types",
	"assignees",
	"milestones",
	"epics",
	"cycles",
	"releases",
	"parents",
	"delegates",
];

export function isFiltered(filter: IssueFilter): boolean {
	return (
		filter.states.length > 0 ||
		filter.blocked !== null ||
		filter.claimed !== null ||
		VALUE_FIELDS.some((field) => filter[field].length > 0)
	);
}

/** What `filterIssues` reads of an issue. */
export type FilteredIssue = Pick<
	IssueListItem,
	"status" | "blocked" | "labels" | "priority" | "assignee" | "diagnostics" | "revision" | "claim"
> &
	Pick<IssueListItem, "type" | "milestone_uid" | "epic_uid" | "cycle_uid" | "release_uid"> &
	Partial<Pick<IssueListItem, "id" | "uid" | "parent_uid" | "delegate">>;

/**
 * A milestone as the filter names it (its ID) and as an issue stores it (its UID). `names` are the other values that
 * name it in a filter: a release's UID and version (ADR 0031, "One issue query").
 */
export interface MilestoneName {
	readonly id: string;
	readonly uid: string;
	readonly names?: readonly (string | null)[];
}

/** Whether `value` names `each`: its ID, or one of its other names, ignoring case. */
export function namesIt(each: MilestoneName, value: string): boolean {
	const wanted = value.toLowerCase();
	return (
		each.id.toLowerCase() === wanted ||
		(each.names ?? []).some((name) => name !== null && name.toLowerCase() === wanted)
	);
}

/** The cycle filter's value for the cycle running today, as IssueQuery names it (ADR 0031). */
export const CURRENT_CYCLE = "current";

/** What `current` names among a project's cycles: one cycle's ID, or none and the cycles that overlap today. */
export interface CurrentCycle {
	readonly id: string | null;
	/** With no ID: the cycles whose dates both hold today (two or more), or none when no cycle does. */
	readonly overlap: readonly string[];
}

/**
 * The cycle `current` names, as core's cycleWhen resolves `issue list --cycle current`: the one cycle holding today.
 * None (`not_found.cycle`) or two whose dates overlap (`cycle.overlap`) name no cycle, and the filter keeps nothing.
 */
export function currentCycle(
	cycles: readonly { readonly id: string; readonly current: boolean }[],
): CurrentCycle {
	const holding = cycles.filter((each) => each.current).map((each) => each.id);
	return holding.length === 1
		? { id: holding[0] ?? null, overlap: [] }
		: { id: null, overlap: holding.length > 1 ? holding : [] };
}

/** The cycle filter's value for the first cycle starting after today (ADR 0031). */
export const NEXT_CYCLE = "next";

/**
 * The cycle `next` names, as core's cycleWhen resolves `issue list --cycle next`: the first cycle starting after today,
 * by its start date; null when none is upcoming. An ID that is empty (a file without a readable one) names no cycle,
 * so the filter keeps nothing for it, as core refuses such a file.
 */
export function nextCycle(
	cycles: readonly {
		readonly id: string;
		readonly upcoming: boolean;
		readonly starts: string | null;
	}[],
): string | null {
	const [next] = cycles
		.filter((each) => each.upcoming && each.starts !== null)
		.sort((a, b) => ((a.starts ?? "") < (b.starts ?? "") ? -1 : 1));
	return next?.id ?? null;
}

/** Why `current` names no cycle, in a sentence; null when it names one. */
export function currentCycleProblem(current: CurrentCycle): string | null {
	if (current.id !== null) return null;
	return current.overlap.length === 0
		? "No cycle is current: none holds today."
		: `No cycle is current: ${andList(current.overlap)} both hold today, as their dates overlap.`;
}

/** The filter chip's words for `current`: the overlap named, so a chip never claims a cycle the list doesn't keep. */
export function currentCycleText(current: CurrentCycle): string {
	if (current.id !== null) return "Current cycle";
	return current.overlap.length === 0
		? "Current cycle (none today)"
		: `Current cycle (${andList(current.overlap)} overlap)`;
}

/** `a`, `a and b`, `a, b and c`. */
function andList(items: readonly string[]): string {
	return items.length < 2
		? (items[0] ?? "")
		: `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * The issues a filter keeps, in their order. As `issue list` does, a file whose value can't be read is kept by that
 * field's filter (a status, or a key with a problem, or a file that can't be parsed), so a broken file never hides
 * behind one. `milestones`, `epics`, `cycles` and `releases` map the filter's IDs (a release's UID or version too) to the UIDs
 * issues store; a value they lack matches nothing.
 * A claim counts while its lease runs by `now`, as the claim badges show it. An epic_uid that names no epic is no
 * reason to keep an issue under every epic: only a value that can't be read is.
 */
export function filterIssues<T extends FilteredIssue>(
	issues: readonly T[],
	filter: IssueFilter,
	milestones: readonly MilestoneName[] = [],
	now: number = Date.now(),
	epics: readonly MilestoneName[] = [],
	cycles: readonly MilestoneName[] = [],
	releases: readonly MilestoneName[] = [],
	/**
	 * A saved view's query (ADR 0031): run leniently, as `issue list --view` runs it, so `current` or `next` naming no
	 * cycle keeps nothing for that value alone, and the filter's other cycles still apply.
	 */
	lenient = false,
): readonly T[] {
	if (!isFiltered(filter)) return issues;
	// `current` or `next` naming no cycle (none holds today, two overlap, or none is upcoming) keeps nothing, as
	// `issue list --cycle current` (or `next`) fails.
	if (
		!lenient &&
		[CURRENT_CYCLE, NEXT_CYCLE].some(
			(word) =>
				filter.cycles.some((value) => value?.toLowerCase() === word) &&
				!cycles.some((each) => namesIt(each, word)),
		)
	) {
		return [];
	}
	const uidsOf = (ids: readonly (string | null)[], names: readonly MilestoneName[]) =>
		new Set(
			ids.map((id) =>
				id === null ? null : (names.find((each) => namesIt(each, id))?.uid ?? `?${id}`),
			),
		);
	const wantedMilestones = uidsOf(filter.milestones, milestones);
	const wantedEpics = uidsOf(filter.epics, epics);
	const wantedCycles = uidsOf(filter.cycles, cycles);
	const wantedReleases = uidsOf(filter.releases, releases);
	// A parent goes by an issue's readable ID or UID; one no issue has matches nothing (`parent_uid` is additive, so an
	// issue without it is top-level here).
	const wantedParents = new Set(
		filter.parents.map((wanted) => {
			if (wanted === null) return null;
			const lower = wanted.toLowerCase();
			const found = issues.find(
				(each) => each.id?.toLowerCase() === lower || each.uid?.toLowerCase() === lower,
			);
			return found?.uid ?? `?${wanted}`;
		}),
	);
	return issues.filter(
		(issue) =>
			(filter.states.length === 0 ||
				issue.status === null ||
				filter.states.includes(issue.status)) &&
			(filter.blocked === null || issue.blocked === filter.blocked) &&
			(filter.claimed === null || (liveClaim(issue, now) !== null) === filter.claimed) &&
			keeps(filter.labels, issue.labels, unreadable(issue, "labels")) &&
			keeps(filter.priorities, [issue.priority], unreadable(issue, "priority")) &&
			keeps(filter.types, [issue.type ?? null], unreadable(issue, "type")) &&
			keeps(filter.assignees, [issue.assignee], unreadable(issue, "assignee")) &&
			(filter.milestones.length === 0 ||
				unreadable(issue, "milestone_uid") ||
				wantedMilestones.has(issue.milestone_uid ?? null)) &&
			(filter.epics.length === 0 ||
				unreadable(issue, "epic_uid", "link.epic_unresolved") ||
				wantedEpics.has(issue.epic_uid ?? null)) &&
			(filter.cycles.length === 0 ||
				unreadable(issue, "cycle_uid", "link.cycle_unresolved") ||
				wantedCycles.has(issue.cycle_uid ?? null)) &&
			(filter.releases.length === 0 ||
				unreadable(issue, "release_uid", "link.release_unresolved") ||
				wantedReleases.has(issue.release_uid ?? null)) &&
			(filter.parents.length === 0 ||
				unreadable(issue, "parent_uid") ||
				wantedParents.has(issue.parent_uid ?? null)) &&
			keeps(filter.delegates, [issue.delegate ?? null], unreadable(issue, "delegate")),
	);
}

/** Whether an issue's values (none: `[]` or `[null]`) hold any wanted one, ignoring case. */
function keeps(
	wanted: readonly (string | null)[],
	values: readonly (string | null)[],
	unknown: boolean,
): boolean {
	if (wanted.length === 0 || unknown) return true;
	const held = values.filter((value) => value !== null).map((value) => value.toLowerCase());
	return wanted.some((value) =>
		value === null ? held.length === 0 : held.includes(value.toLowerCase()),
	);
}

/** The file can't be read or parsed, or its `key` breaks its rule: a filter on that key keeps it. */
function unreadable(issue: FilteredIssue, key: string, notCode?: string): boolean {
	return (
		issue.revision === null ||
		issue.diagnostics.some(
			(d) =>
				(d.key === key && d.code !== notCode) ||
				d.code.startsWith("malformed.") ||
				d.code === "refused.no_frontmatter",
		)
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

/** The filter with a field's value added, or taken away when it is there (ignoring case). */
export function toggleValue<F extends ValueField>(
	filter: IssueFilter,
	field: F,
	value: IssueFilter[F][number],
): IssueFilter {
	const values = filter[field] as readonly (string | null)[];
	const same = (each: string | null): boolean =>
		each === null || value === null ? each === value : each.toLowerCase() === value.toLowerCase();
	return {
		...filter,
		[field]: values.some(same) ? values.filter((each) => !same(each)) : [...values, value],
	};
}

/** Whether a field's values hold `value` (ignoring case). */
export function hasValue(values: readonly (string | null)[], value: string | null): boolean {
	return values.some((each) =>
		each === null || value === null ? each === value : each.toLowerCase() === value.toLowerCase(),
	);
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * The values a field's menu offers, each with how many issues have it: the ones the project's issues hold (ignoring
 * case, keeping the first spelling met) and those the filter has that no issue does, so each can still be taken away,
 * in alphabetical order; `null` ("none") first when an issue has none or it is chosen.
 */
export function valueCounts(
	issues: readonly FilteredIssue[],
	field: "labels" | "types" | "assignees",
	chosen: readonly (string | null)[] = [],
): readonly { readonly value: string | null; readonly count: number }[] {
	const counts = new Map<string, { value: string; count: number }>();
	let none = 0;
	for (const issue of issues) {
		const values =
			field === "labels"
				? issue.labels
				: field === "types"
					? issue.type == null
						? []
						: [issue.type]
					: issue.assignee === null
						? []
						: [issue.assignee];
		if (values.length === 0) none += 1;
		for (const value of new Set(values.map((each) => each.toLowerCase()))) {
			const original = values.find((each) => each.toLowerCase() === value) ?? value;
			const entry = counts.get(value) ?? { value: original, count: 0 };
			entry.count += 1;
			counts.set(value, entry);
		}
	}
	for (const value of chosen) {
		if (value !== null && !counts.has(value.toLowerCase()))
			counts.set(value.toLowerCase(), { value, count: 0 });
	}
	const values = [...counts.values()].sort((a, b) => byName.compare(a.value, b.value));
	return [...(none > 0 || chosen.includes(null) ? [{ value: null, count: none }] : []), ...values];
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

/** How a claim's holder reaches ShipFR, as the CLI words it: `mcp claude-code, agent agent-1`; the profile when it has one. */
export function holderVia(claim: Pick<ClaimView, "via" | "agent">): string {
	return claim.agent == null ? claim.via : `${claim.via}, agent ${claim.agent}`;
}

/** Made once: making a formatter costs far more than using it, and a list has one of these times a row (SHIP-410.1). */
const FULL_TIME = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** A time in full, for a tooltip: the local date and time. */
export function fullTime(iso: string | null): string {
	if (iso === null) return "";
	const at = new Date(iso);
	return Number.isNaN(at.getTime()) ? "" : FULL_TIME.format(at);
}

/**
 * A row's claim while its lease runs by this browser's clock (SHIP-260): the service's list says who held it when it
 * was read, and a lease that ends between updates goes without one.
 */
export function liveClaim(issue: Pick<IssueListItem, "claim">, now: number): ClaimView | null {
	const { claim } = issue;
	return claim !== null && Date.parse(claim.expires_at) > now ? claim : null;
}

/**
 * What a row and a card say of the prerequisites still open (SHIP-433.3): the one issue by its ID, or how many there
 * are, and every ID in words for its title. An issue that has no ID here (gone, or in a project that can't be read) is
 * counted. Null when it waits on nothing, or when an older service doesn't say.
 */
export function waitsText(
	waits: IssueListItem["waits_on"],
): { readonly text: string; readonly all: string } | null {
	const count = waits?.length ?? 0;
	if (waits === undefined || count === 0) return null;
	const ids = waits.flatMap(({ id }) => (id === null ? [] : [id]));
	const unnamed = count - ids.length;
	const rest =
		unnamed === 0
			? []
			: [unnamed === 1 ? "1 issue not found here" : `${unnamed} issues not found here`];
	const one = count === 1 ? ids[0] : undefined;
	return {
		text: `Waits on ${one ?? (count === 1 ? "1 issue" : `${count} issues`)}`,
		all: `Waits on ${[...ids, ...rest].join(", ")}`,
	};
}

/** The events that can finish, reopen or rename an issue that another project's issue waits on, or hide its project. */
const MOVES_WAITS = /^(issue\.(edited|created|renamed|deleted)|project\.)/;

/**
 * The projects whose cached issue list names an open prerequisite in the project that changed: their marks may be out of
 * date, though nothing in them changed.
 */
export function waitingOnProject(
	event: ServiceEvent,
	lists: readonly (readonly [project: string, list: Pick<IssueList, "issues"> | undefined])[],
): readonly string[] {
	if (event.type !== "change" || event.project === null || !MOVES_WAITS.test(event.kind)) return [];
	const changed = event.project.uid;
	return lists.flatMap(([project, list]) =>
		project !== changed &&
		list?.issues.some((issue) => issue.waits_on?.some((wait) => wait.project_uid === changed))
			? [project]
			: [],
	);
}

/** One live claim in a project, with the issue it holds. */
export interface HeldIssue {
	readonly issue: IssueListItem;
	readonly claim: ClaimView;
}

/**
 * The project's live claims for the status bar (SHIP-289.7): every row whose lease still runs by this browser's clock,
 * by holder and then by the lease's end.
 */
export function heldIssues(issues: readonly IssueListItem[], now: number): readonly HeldIssue[] {
	const held: HeldIssue[] = [];
	for (const issue of issues) {
		const claim = liveClaim(issue, now);
		if (claim !== null) held.push({ issue, claim });
	}
	return held.sort(
		(a, b) =>
			a.claim.actor.localeCompare(b.claim.actor) ||
			Date.parse(a.claim.expires_at) - Date.parse(b.claim.expires_at),
	);
}

/** How many holders work in the project, in words (wireframe 04's "2 agents active"). */
export function agentsLabel(held: readonly HeldIssue[]): string {
	return activeLabel(new Set(held.map(({ claim }) => claim.actor)).size);
}

/**
 * The distinct holders of the live claims across the projects (ADR 0031), by this browser's clock, so a lease that ends
 * leaves the count without a new read: the status bar's count outside a project.
 */
export function activeHolders(list: LiveClaimList, now: number): number {
	const holders = new Set<string>();
	for (const { claims } of list.projects) {
		for (const { claim } of claims) {
			if (Date.parse(claim.expires_at) > now) holders.add(claim.actor);
		}
	}
	return holders.size;
}

/** A number of active agents, in words. */
export function activeLabel(holders: number): string {
	if (holders === 0) return "No agents active";
	return holders === 1 ? "1 agent active" : `${holders} agents active`;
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
 * every search, the index state and the Activity pages; a project change, the project list as well; a `resync`,
 * everything. The project's link report (`["doc-links", uid]`) only for a change that can move a link: a document,
 * the project (its mounts), an issue made, renamed or deleted, and an issue edit of anything but its `status` or
 * `title` (or one made outside ShipFR, whose fields aren't known): a frontmatter key added or removed moves the body's
 * lines. The project's requests (`["requests", uid]`, read by the sidebar on every page) only for a request's event, a
 * project change, an issue made, renamed or deleted, and an issue file edited outside ShipFR, whose `id` may have
 * changed (a request names its issue by ID). A change to the registry or where a project lives (`REGISTRY_KINDS`) also
 * makes the settings screen's machine reads stale (`["health"]`, `["home"]`, `["workspace"]`); every other project
 * change (a milestone, a view, a mount) leaves them, since health runs `doctor --all` and agents write often. A
 * setting's change (`settings.changed`, ADR 0034) makes only the settings stale (`["settings"]`).
 */
export function invalidationsFor(event: ServiceEvent): readonly QueryPrefix[] | "all" {
	if (event.type === "resync") return "all";
	if (event.type !== "change") return [];
	if (event.kind === "settings.changed") return [["settings"]];
	const project = ["project", event.project.uid];
	// A renewal or a progress report makes no activity entry (ADR 0024): the Activity pages aren't read again for it.
	const derived = [
		["search"],
		["index"],
		...(event.kind === "issue.claim_renewed" || event.kind === "execution.updated"
			? []
			: [["activity"]]),
	];
	const links = movesLinks(event) ? [["doc-links", event.project.uid]] : [];
	const requests =
		touchesRequests(event.kind) || (event.kind === "issue.edited" && event.origin === "external")
			? [["requests", event.project.uid]]
			: [];
	const claims = touchesClaims(event.kind) ? [["live-claims"]] : [];
	return event.kind.startsWith("project.")
		? [
				["projects"],
				project,
				...requests,
				...claims,
				...links,
				...derived,
				...(REGISTRY_KINDS.has(event.kind) ? MACHINE_READS : []),
			]
		: [project, ...requests, ...claims, ...links, ...derived];
}

/** The settings screen's reads of this machine (ADR 0034): health, the home and the data folder. */
const MACHINE_READS: readonly QueryPrefix[] = [["health"], ["home"], ["workspace"]];

/** The project changes that move the registry or where a project lives, after which `MACHINE_READS` read again. */
const REGISTRY_KINDS: ReadonlySet<string> = new Set([
	"project.added",
	"project.restored",
	"project.relocated",
	"project.checkouts_changed",
	"project.archived",
	"project.unarchived",
	"project.unregistered",
]);

/** A change after which the live claims across the projects may read differently: a claim's, an execution's or a project's. */
function touchesClaims(kind: string): boolean {
	return (
		kind.startsWith("issue.claim") || kind.startsWith("execution.") || kind.startsWith("project.")
	);
}

/** A change after which a project's requests may read differently: one of theirs, the project's, or an issue's ID. */
function touchesRequests(kind: string): boolean {
	return (
		kind.startsWith("request.") ||
		kind.startsWith("project.") ||
		kind === "issue.created" ||
		kind === "issue.renamed" ||
		kind === "issue.deleted"
	);
}

/** Changes that never touch a body, a `documents` list, a document or a mount. */
const NO_LINKS: ReadonlySet<string> = new Set([
	"issue.claimed",
	"issue.claim_renewed",
	"issue.claim_released",
	"issue.claim_revoked",
	"project.claims_reset",
	"execution.started",
	"execution.updated",
	"execution.ended",
	"comment.added",
	"comment.changed",
	"git_link.added",
	"git_link.changed",
	"review.added",
	"review.changed",
	"evidence.added",
	"evidence.changed",
	"evidence.removed",
	"execution.removed",
	"request.created",
	"request.resolved",
	"request.changed",
	"control.created",
	"control.acknowledged",
	"control.changed",
]);

/**
 * The issue keys an edit can change without moving the body: always there, always one line. Any other key can be added
 * or removed, or grow by lines (`labels`, `documents`), which moves the body's links to other lines of the file.
 */
const SAME_LINES: ReadonlySet<string> = new Set(["status", "title"]);

/**
 * Whether a change can add, drop, redirect or move a link to a document (`invalidationsFor`; the report shows each
 * link at its line in the file): an issue edit unless it changed only `status` or `title`, or when its fields aren't
 * known; none of `NO_LINKS`; any other kind, a newer one too.
 */
function movesLinks(event: Extract<ServiceEvent, { type: "change" }>): boolean {
	if (NO_LINKS.has(event.kind)) return false;
	if (event.kind !== "issue.edited" || event.fields === null) return true;
	return event.fields.some((field) => !SAME_LINES.has(field));
}

/** The list never gets narrower than this beside the detail panel (wireframe 01's question). */
export const MIN_LIST_WIDTH = 480;
/** Nor does the panel. */
export const MIN_PANEL_WIDTH = 360;
/** Below this main-view width the two don't fit side by side, and the panel covers the list. */
const SHEET_BELOW = MIN_LIST_WIDTH + MIN_PANEL_WIDTH;
/** The panel's share of the main view until someone drags it: about wireframe 01's 524 px at 1440. */
const DEFAULT_SHARE = 0.44;
/**
 * Where the detail panel goes in a main view `area` pixels wide, and how wide it is: beside the list at the width
 * asked for (or 44 %), kept between the two minimums; or, when both minimums don't fit, a sheet over the whole list
 * (SHIP-299.6), never a narrow one over rows it cuts off. The list stays mounted under it.
 */
export function panelLayout(
	area: number,
	wanted: number | null,
): { mode: "beside" | "sheet"; width: number } {
	if (area < SHEET_BELOW) return { mode: "sheet", width: area };
	const width = wanted ?? Math.round(area * DEFAULT_SHARE);
	return {
		mode: "beside",
		width: Math.min(Math.max(width, MIN_PANEL_WIDTH), area - MIN_LIST_WIDTH),
	};
}
