import {
	type IssueListItem,
	PRIORITIES,
	PRIORITY_LABEL,
	type Priority,
	type WorkflowState,
} from "@shipfr/contracts";
import { ArrowDownUp, ListFilter, X } from "lucide-react";
import {
	type ReactElement,
	type ReactNode,
	useCallback,
	useLayoutEffect,
	useMemo,
	useRef,
} from "react";
import { chooseIssueView, type IssueView, useIssueView } from "../issue-view.ts";
import {
	CURRENT_CYCLE,
	type CurrentCycle,
	countByStatus,
	currentCycleText,
	hasValue,
	type IssueFilter,
	isFiltered,
	type MilestoneName,
	NO_FILTER,
	namesIt,
	toggleState,
	toggleValue,
	type ValueField,
	valueCounts,
} from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { statusLabel } from "../statuses.ts";
import {
	directionLabel,
	type IssueSort,
	SORT_KEYS,
	SORT_LABEL,
	type SortDirection,
	type SortKey,
	sortOn,
} from "../view.ts";
import { PriorityIcon } from "./priority-icon.tsx";
import { StatusIcon } from "./status-icon.tsx";
import { Kbd } from "./ui/kbd.tsx";
import {
	Menu,
	MenuCheckboxItem,
	MenuContent,
	MenuLabel,
	MenuRadioGroup,
	MenuRadioItem,
	MenuSeparator,
	MenuSubmenu,
	MenuSubmenuTrigger,
	MenuTrigger,
} from "./ui/menu.tsx";

/** The fields that are on, off or either: blocked, and a live claim (SHIP-299.5). */
type Flag = "blocked" | "claimed";
type FlagChoice<F extends Flag = Flag> = "any" | F | `not_${F}`;

const FLAG: Readonly<
	Record<Flag, { label: string; on: string; off: string; choices: readonly FlagChoice[] }>
> = {
	blocked: {
		label: "Blocked",
		on: "Blocked",
		off: "Not blocked",
		choices: ["any", "blocked", "not_blocked"],
	},
	claimed: {
		label: "Claimed",
		on: "Claimed",
		off: "Not claimed",
		choices: ["any", "claimed", "not_claimed"],
	},
};

function choiceText(flag: Flag, choice: FlagChoice): string {
	const { label, on, off } = FLAG[flag];
	return choice === "any" ? `${label} or not` : choice === flag ? on : off;
}

function choiceOf(flag: Flag, value: boolean | null): FlagChoice {
	return value === null ? "any" : value ? flag : `not_${flag}`;
}

function flagOf(flag: Flag, choice: FlagChoice): boolean | null {
	return choice === "any" ? null : choice === flag;
}

/** A field as the menu and its chip name it, and its "none" choice. */
const FIELD: Readonly<Record<ValueField, { label: string; none: string }>> = {
	labels: { label: "Label", none: "No label" },
	priorities: { label: "Priority", none: "No priority" },
	types: { label: "Type", none: "No type" },
	assignees: { label: "Assignee", none: "Unassigned" },
	milestones: { label: "Milestone", none: "No milestone" },
	epics: { label: "Epic", none: "No epic" },
	cycles: { label: "Cycle", none: "No cycle" },
	releases: { label: "Release", none: "No release" },
	parents: { label: "Parent", none: "Top-level" },
	delegates: { label: "Delegate", none: "No delegate" },
};

/** A milestone, an epic, a cycle or a release the filter can offer: its ID, UID and title (a release's version). */
export interface MilestoneChoice extends MilestoneName {
	readonly title: string | null;
}

export const FILTER_TRIGGER =
	"flex h-7 items-center gap-1.5 rounded-md border px-2 text-muted-foreground text-xs outline-none transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:outline-offset-2 data-popup-open:bg-muted data-popup-open:text-foreground";

/**
 * The filter (F, SHIP-289.5): a menu of fields (State, Blocked, Claimed, Label, Priority, Type, Assignee, Milestone, and
 * Epic, Cycle and Release once the project has one, ADR 0031), each
 * opening its values with their counts (→ or Enter, or hover; type a letter to jump). Values of one field add up;
 * fields narrow each other. What is on shows beside it as chips that each take one field away, and Clear takes all.
 */
export function IssueFilterMenu({
	states,
	issues,
	milestones,
	epics = [],
	cycles = [],
	releases = [],
	current = null,
	filter,
	onChange,
	open,
	onOpenChange,
	blockedField = true,
}: {
	/** The states the State field offers, in workflow order: the project's, or the Backlog view's. */
	states: readonly WorkflowState[];
	/** Every issue of the view (the project's on Issues), for the values each field offers and their counts. */
	issues: readonly IssueListItem[];
	milestones: readonly MilestoneChoice[];
	/** The project's epics; with none, the menu has no Epic field. */
	epics?: readonly MilestoneChoice[];
	/** The project's cycles, current first; with none, the menu has no Cycle field (they are optional). */
	cycles?: readonly MilestoneChoice[];
	/** The project's releases; with none, the menu has no Release field (they are optional). */
	releases?: readonly MilestoneChoice[];
	/** What `current` names among `cycles`, for its chip; null while the cycles are read. */
	current?: CurrentCycle | null;
	filter: IssueFilter;
	onChange: (filter: IssueFilter) => void;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** Whether Blocked is a field: not in the Blocked view, whose condition it is (SHIP-289.6). */
	blockedField?: boolean;
}): ReactElement {
	const on = isFiltered(filter);
	const counts = useMemo(() => countByStatus(issues), [issues]);
	const labels = useMemo(
		() => valueCounts(issues, "labels", filter.labels),
		[issues, filter.labels],
	);
	const types = useMemo(() => valueCounts(issues, "types", filter.types), [issues, filter.types]);
	const assignees = useMemo(
		() => valueCounts(issues, "assignees", filter.assignees),
		[issues, filter.assignees],
	);
	const priorities = useMemo(() => {
		const count = (value: Priority | null): number =>
			issues.filter((issue) => issue.priority === value).length;
		return [...PRIORITIES, null].map((value) => ({ value, count: count(value) }));
	}, [issues]);
	const milestoneCounts = useMemo(() => {
		const count = (uid: string | null): number =>
			issues.filter((issue) => (issue.milestone_uid ?? null) === uid).length;
		return [
			{ value: null, count: count(null), title: null },
			...milestones.map((each) => ({ value: each.id, count: count(each.uid), title: each.title })),
		];
	}, [issues, milestones]);
	const epicCounts = useMemo(() => {
		const count = (uid: string | null): number =>
			issues.filter((issue) => (issue.epic_uid ?? null) === uid).length;
		return [
			{ value: null, count: count(null), title: null },
			...epics.map((each) => ({ value: each.id, count: count(each.uid), title: each.title })),
		];
	}, [issues, epics]);
	const cycleCounts = useMemo(() => {
		const count = (uid: string | null): number =>
			issues.filter((issue) => (issue.cycle_uid ?? null) === uid).length;
		// `current` is IssueQuery's name for the cycle running today (ADR 0031): offered while one is.
		const running = cycles.find((each) => namesIt(each, CURRENT_CYCLE));
		return [
			{ value: null, count: count(null), title: null },
			...(running === undefined
				? []
				: [{ value: CURRENT_CYCLE, count: count(running.uid), title: "Current cycle" }]),
			...cycles.map((each) => ({ value: each.id, count: count(each.uid), title: each.title })),
		];
	}, [issues, cycles]);
	const releaseCounts = useMemo(() => {
		const count = (uid: string | null): number =>
			issues.filter((issue) => (issue.release_uid ?? null) === uid).length;
		return [
			{ value: null, count: count(null), title: null },
			...releases.map((each) => ({ value: each.id, count: count(each.uid), title: each.title })),
		];
	}, [issues, releases]);
	const titleIn = (choices: readonly MilestoneChoice[], id: string): string => {
		const found = choices.find((each) => namesIt(each, id));
		return found?.title == null ? id : `${found.id} ${found.title}`;
	};
	const valueText = (field: ValueField, value: string | null): string =>
		value === null
			? FIELD[field].none
			: field === "priorities"
				? (PRIORITY_LABEL[value as Priority] ?? value)
				: field === "milestones"
					? titleIn(milestones, value)
					: field === "epics"
						? titleIn(epics, value)
						: field === "cycles"
							? value.toLowerCase() === CURRENT_CYCLE
								? current === null
									? "Current cycle"
									: currentCycleText(current)
								: titleIn(cycles, value)
							: field === "releases"
								? titleIn(releases, value)
								: value;

	/** One chip per field that is on, in the menu's order, each with what removing it clears. */
	const chips: readonly { key: string; label: string; cleared: Partial<IssueFilter> }[] = [
		...(filter.states.length === 0
			? []
			: [
					{
						key: "state",
						label: `State: ${filter.states.map((slug) => statusLabel(slug, states)).join(", ")}`,
						cleared: { states: [] },
					},
				]),
		...(["blocked", "claimed"] as const).flatMap((flag) => {
			const value = filter[flag];
			return value === null
				? []
				: [
						{
							key: flag,
							label: value ? FLAG[flag].on : FLAG[flag].off,
							cleared: { [flag]: null },
						},
					];
		}),
		...(
			[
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
			] as const
		).flatMap((field) =>
			filter[field].length === 0
				? []
				: [
						{
							key: field,
							label: `${FIELD[field].label}: ${filter[field].map((value) => valueText(field, value)).join(", ")}`,
							cleared: { [field]: [] },
						},
					],
		),
	];

	// A removed chip (or Clear) takes its focused button with it: once it is gone, focus goes where `afterRemoval` said,
	// so the keyboard never drops to the page (SHIP-289.5 review).
	const bar = useRef<HTMLDivElement>(null);
	const pending = useRef<{ removed: string; focus: string | null } | null>(null);
	const afterRemoval = useCallback((removed: string, focus: string | null): void => {
		pending.current = { removed, focus };
	}, []);
	useLayoutEffect(() => {
		const wanted = pending.current;
		const root = bar.current;
		if (wanted === null || root === null) return;
		const gone =
			wanted.removed === "clear"
				? root.querySelector("[data-filter-clear]") === null
				: root.querySelector(`[data-filter-chip="${wanted.removed}"]`) === null;
		if (!gone) return;
		pending.current = null;
		const target =
			(wanted.focus === null
				? null
				: root.querySelector<HTMLElement>(`[data-filter-chip="${wanted.focus}"] button`)) ??
			root.querySelector<HTMLElement>("[data-issue-filter]");
		target?.focus();
	});

	return (
		<div ref={bar} className="flex flex-wrap items-center gap-2 @max-[560px]/header:contents">
			<Menu open={open} onOpenChange={onOpenChange}>
				<MenuTrigger data-issue-filter="" aria-keyshortcuts="F" className={FILTER_TRIGGER}>
					<ListFilter className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
					Filter
					<Kbd className="@max-[640px]/header:hidden">F</Kbd>
				</MenuTrigger>
				<MenuContent className="min-w-44">
					<FieldMenu field="state" label="State">
						{states.map((state) => (
							<MenuCheckboxItem
								key={state.slug}
								data-filter-state={state.slug}
								checked={filter.states.includes(state.slug)}
								onCheckedChange={() => onChange(toggleState(filter, state.slug))}
							>
								<StatusIcon status={state.slug} />
								<span className="flex-1">{state.label}</span>
								<Count n={counts.get(state.slug) ?? 0} />
							</MenuCheckboxItem>
						))}
					</FieldMenu>
					{(blockedField ? (["blocked", "claimed"] as const) : (["claimed"] as const)).map(
						(flag) => (
							<FieldMenu key={flag} field={flag} label={FLAG[flag].label}>
								<MenuRadioGroup
									value={choiceOf(flag, filter[flag])}
									onValueChange={(value: FlagChoice) =>
										onChange({ ...filter, [flag]: flagOf(flag, value) })
									}
								>
									{FLAG[flag].choices.map((choice) => (
										<MenuRadioItem
											key={choice}
											value={choice}
											closeOnClick={false}
											{...{ [`data-filter-${flag}`]: choice }}
										>
											{choiceText(flag, choice)}
										</MenuRadioItem>
									))}
								</MenuRadioGroup>
							</FieldMenu>
						),
					)}
					<MenuSeparator />
					<FieldMenu field="labels" label="Label">
						<Values
							field="labels"
							values={labels}
							chosen={filter.labels}
							text={(value) => valueText("labels", value)}
							onToggle={(value) => onChange(toggleValue(filter, "labels", value))}
						/>
					</FieldMenu>
					<FieldMenu field="priorities" label="Priority">
						<Values
							field="priorities"
							values={priorities}
							chosen={filter.priorities}
							text={(value) => valueText("priorities", value)}
							icon={(value) => <PriorityIcon priority={value as Priority | null} />}
							onToggle={(value) =>
								onChange(toggleValue(filter, "priorities", value as Priority | null))
							}
						/>
					</FieldMenu>
					<FieldMenu field="types" label="Type">
						<Values
							field="types"
							values={types}
							chosen={filter.types}
							text={(value) => valueText("types", value)}
							onToggle={(value) => onChange(toggleValue(filter, "types", value))}
						/>
					</FieldMenu>
					<FieldMenu field="assignees" label="Assignee">
						<Values
							field="assignees"
							values={assignees}
							chosen={filter.assignees}
							text={(value) => valueText("assignees", value)}
							onToggle={(value) => onChange(toggleValue(filter, "assignees", value))}
						/>
					</FieldMenu>
					<FieldMenu field="milestones" label="Milestone">
						<Values
							field="milestones"
							values={milestoneCounts}
							chosen={filter.milestones}
							text={(value) => valueText("milestones", value)}
							onToggle={(value) => onChange(toggleValue(filter, "milestones", value))}
						/>
					</FieldMenu>
					{epics.length === 0 && filter.epics.length === 0 ? null : (
						<FieldMenu field="epics" label="Epic">
							<Values
								field="epics"
								values={epicCounts}
								chosen={filter.epics}
								text={(value) => valueText("epics", value)}
								onToggle={(value) => onChange(toggleValue(filter, "epics", value))}
							/>
						</FieldMenu>
					)}
					{cycles.length === 0 && filter.cycles.length === 0 ? null : (
						<FieldMenu field="cycles" label="Cycle">
							<Values
								field="cycles"
								values={cycleCounts}
								chosen={filter.cycles}
								text={(value) => valueText("cycles", value)}
								onToggle={(value) => onChange(toggleValue(filter, "cycles", value))}
							/>
						</FieldMenu>
					)}
					{releases.length === 0 && filter.releases.length === 0 ? null : (
						<FieldMenu field="releases" label="Release">
							<Values
								field="releases"
								values={releaseCounts}
								chosen={filter.releases}
								text={(value) => valueText("releases", value)}
								onToggle={(value) => onChange(toggleValue(filter, "releases", value))}
							/>
						</FieldMenu>
					)}
				</MenuContent>
			</Menu>
			{/* On one line with the rest until the header folds; then on a line of their own, under it. */}
			<div
				data-filter-chips=""
				className={cn(
					"contents @max-[560px]/header:order-last @max-[560px]/header:w-full @max-[560px]/header:flex-wrap @max-[560px]/header:items-center @max-[560px]/header:gap-2",
					on ? "@max-[560px]/header:flex" : "@max-[560px]/header:hidden",
				)}
			>
				{chips.map((chip, index) => (
					<Chip
						key={chip.key}
						field={chip.key}
						label={chip.label}
						onRemove={() => {
							// Focus goes to the next chip's ×, else the previous one's, else the Filter button.
							const next = chips[index + 1] ?? chips[index - 1];
							afterRemoval(chip.key, next?.key ?? null);
							onChange({ ...filter, ...chip.cleared });
						}}
					/>
				))}
				{on ? (
					<button
						type="button"
						data-filter-clear=""
						onClick={() => {
							afterRemoval("clear", null);
							onChange(NO_FILTER);
						}}
						className="rounded-sm px-1 text-muted-foreground text-xs underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
					>
						Clear
					</button>
				) : null}
			</div>
		</div>
	);
}

/** One field of the filter: its item in the first menu, opening its values beside it. */
export function FieldMenu({
	field,
	label,
	children,
}: {
	field: string;
	label: string;
	children: ReactNode;
}): ReactElement {
	return (
		// Esc closes the whole filter, ← only this field's values.
		<MenuSubmenu closeParentOnEsc>
			<MenuSubmenuTrigger data-filter-field={field}>{label}</MenuSubmenuTrigger>
			<MenuContent
				side="inline-end"
				align="start"
				sideOffset={2}
				className="max-h-80 min-w-52 overflow-y-auto"
			>
				{children}
			</MenuContent>
		</MenuSubmenu>
	);
}

/** A field's values, each a checkbox with its count; "none" first. Empty when no issue has one and none is chosen. */
function Values({
	field,
	values,
	chosen,
	text,
	icon,
	onToggle,
}: {
	field: ValueField;
	values: readonly { readonly value: string | null; readonly count: number }[];
	chosen: readonly (string | null)[];
	text: (value: string | null) => string;
	icon?: (value: string | null) => ReactNode;
	onToggle: (value: string | null) => void;
}): ReactElement {
	if (values.length === 0) return <MenuLabel>Nothing to filter by</MenuLabel>;
	return (
		<>
			{values.map(({ value, count }) => (
				<MenuCheckboxItem
					key={value ?? ""}
					data-filter-value={`${field}:${value ?? "none"}`}
					checked={hasValue(chosen, value)}
					onCheckedChange={() => onToggle(value)}
				>
					{icon?.(value)}
					<span className={value === null ? "flex-1 text-muted-foreground" : "flex-1 truncate"}>
						{text(value)}
					</span>
					<Count n={count} />
				</MenuCheckboxItem>
			))}
		</>
	);
}

export function Count({ n }: { n: number }): ReactElement {
	return <span className="text-muted-foreground text-xs tabular-nums">{n}</span>;
}

/** A filter that is on, with a button that takes it away. */
export function Chip({
	field,
	label,
	onRemove,
}: {
	field: string;
	label: string;
	onRemove: () => void;
}): ReactElement {
	return (
		<span
			data-filter-chip={field}
			className="flex h-7 min-w-0 items-center gap-1 rounded-md bg-muted pr-0.5 pl-2 text-xs"
		>
			<span className="max-w-64 truncate" title={label}>
				{label}
			</span>
			<button
				type="button"
				onClick={onRemove}
				aria-label={`Remove the filter ${label}`}
				className="flex size-6 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
			>
				<X className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
			</button>
		</span>
	);
}

/** A field's two directions, its first one first. */
function directionsOf(key: SortKey): readonly SortDirection[] {
	const first = sortOn(key).direction;
	return [first, first === "asc" ? "desc" : "asc"];
}

/** How an opened issue shows (SHIP-289.8): the full page, the default (decision-23), first. */
const ISSUE_VIEWS: readonly { readonly view: IssueView; readonly label: string }[] = [
	{ view: "page", label: "Full page" },
	{ view: "pane", label: "Pane beside the list" },
];

/**
 * Display (wireframes 01 and 02, SHIP-289.5): what the issues are sorted by, the manual order or a field, and which
 * way. Under any sort but the manual order the issues can't be moved in the order, and the menu says so. Below, how an
 * issue opens, as a full page or in a pane beside the list (SHIP-289.8): this browser's choice for every project, kept
 * in its cookie (`issue-view.ts`), where the sort is the URL's. Choosing one closes the menu: with an issue open in the
 * pane, the full page takes the list's place, menu and all.
 */
export function IssueSortMenu({
	sort,
	onChange,
	writable,
}: {
	sort: IssueSort;
	onChange: (sort: IssueSort) => void;
	/** Whether the project's order could be changed here: the menu then says that a sort turns it off. */
	writable: boolean;
}): ReactElement {
	return (
		<Menu>
			<MenuTrigger data-issue-sort="" className={cn(FILTER_TRIGGER, "@max-[560px]/header:hidden")}>
				<ArrowDownUp className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
				{sort.key === "manual" ? "Display" : `${SORT_LABEL[sort.key]}`}
			</MenuTrigger>
			<MenuContent className="min-w-56" align="end">
				<DisplayChoices sort={sort} onChange={onChange} writable={writable} />
			</MenuContent>
		</Menu>
	);
}

/** Display's choices, as its menu and the header's "..." menu hold them: the order, its direction, how issues open. */
export function DisplayChoices({
	sort,
	onChange,
	writable,
}: {
	sort: IssueSort;
	onChange: (sort: IssueSort) => void;
	writable: boolean;
}): ReactElement {
	const manual = sort.key === "manual";
	const issueView = useIssueView();
	return (
		<>
			<MenuLabel>Order by</MenuLabel>
			<MenuRadioGroup
				value={sort.key}
				onValueChange={(key: SortKey) => onChange(key === sort.key ? sort : sortOn(key))}
			>
				{SORT_KEYS.map((key) => (
					<MenuRadioItem key={key} value={key} closeOnClick={false} data-sort={key}>
						{SORT_LABEL[key]}
					</MenuRadioItem>
				))}
			</MenuRadioGroup>
			{manual ? null : (
				<>
					<MenuSeparator />
					<MenuLabel>Direction</MenuLabel>
					<MenuRadioGroup
						value={sort.direction}
						onValueChange={(direction: SortDirection) => onChange({ ...sort, direction })}
					>
						{directionsOf(sort.key).map((direction) => (
							<MenuRadioItem
								key={direction}
								value={direction}
								closeOnClick={false}
								data-sort-direction={direction}
							>
								{directionLabel(sort.key, direction)}
							</MenuRadioItem>
						))}
					</MenuRadioGroup>
					{writable ? (
						<p className="max-w-56 px-2 pt-2 pb-1 text-muted-foreground text-xs">
							Reordering is off while sorted by {SORT_LABEL[sort.key]}.
						</p>
					) : null}
				</>
			)}
			<MenuSeparator />
			<MenuLabel>Open issues</MenuLabel>
			<MenuRadioGroup value={issueView} onValueChange={(view: IssueView) => chooseIssueView(view)}>
				{ISSUE_VIEWS.map(({ view, label }) => (
					<MenuRadioItem key={view} value={view} data-issue-view={view}>
						{label}
					</MenuRadioItem>
				))}
			</MenuRadioGroup>
		</>
	);
}
