import { Popover } from "@base-ui/react/popover";
import {
	type IssueStatus,
	PRIORITIES,
	PRIORITY_LABEL,
	type Priority,
	type WorkflowState,
} from "@shipfr/contracts";
import {
	AlertTriangle,
	CalendarRange,
	Check,
	ChevronsUpDown,
	Info,
	Layers,
	Plus,
	Rocket,
	X,
} from "lucide-react";
import {
	type ElementType,
	Fragment,
	type ReactElement,
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { isAway } from "../connection.ts";
import type { CycleChoice } from "../cycles.ts";
import type { FieldNotice } from "../editing.ts";
import { allowedMoves, type EditField, FIELD_LABEL, type FieldValue, valueText } from "../edits.ts";
import type { EpicChoice } from "../epics.ts";
import { cn } from "../lib/cn.ts";
import type { ReleaseChoice } from "../releases.ts";
import type { FieldConflict } from "../saves.ts";
import { statusLabel } from "../statuses.ts";
import { typedIn, useUnsaved } from "../unsaved.ts";
import { KeptValue } from "./kept-value.tsx";
import { PriorityIcon } from "./priority-icon.tsx";
import { StatusIcon } from "./status-icon.tsx";
import { Button } from "./ui/button.tsx";
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "./ui/menu.tsx";

/** The look of a property that opens a picker: the value itself, which a hover and focus mark as a button. */
export const TRIGGER =
	"-mx-1.5 flex min-h-7 w-[calc(100%+0.75rem)] min-w-0 cursor-default items-center gap-1.5 rounded-sm px-1.5 text-left text-sm outline-none transition-colors duration-100 hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring data-popup-open:bg-muted";

/**
 * A title that edits in place: a click (or Enter while focused) turns it into a field; Enter or leaving it saves, Esc
 * puts it back. An empty title isn't saved, since a title is never cleared. The save carries the title as it was when
 * the field opened, so a change that lands while it is open is a conflict, not overwritten (ADR 0020). Enter and Esc
 * give focus back to the title, so the keyboard carries on from where it was (SHIP-149). While no service would get it,
 * the field stays open with what was typed, to save later (SHIP-517).
 */
export function EditableTitle({
	value,
	onSave,
	as: Tag,
	className,
}: {
	value: string;
	/** The new title, and the one the person saw when the field opened. */
	onSave: (title: string, seen: string) => void;
	as: ElementType;
	className: string;
}): ReactElement {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(value);
	const opened = useRef(value);
	/** Whether this opening of the field is still to be saved or put back: Enter, leaving or Esc ends it once. */
	const active = useRef(false);
	const input = useRef<HTMLInputElement>(null);
	const text = useRef<HTMLSpanElement>(null);
	/** Whether the field closed from the keyboard, so focus goes back to the title rather than the page. */
	const refocus = useRef(false);
	useUnsaved(editing && draft !== opened.current ? typedIn("Title", draft) : null);
	const open = (): void => {
		opened.current = value;
		active.current = true;
		setDraft(value);
		setEditing(true);
	};
	useEffect(() => {
		if (editing) input.current?.select();
		else if (refocus.current) {
			refocus.current = false;
			text.current?.focus();
		}
	}, [editing]);
	const save = (): void => {
		if (!active.current) return;
		const title = draft.replace(/\s+/g, " ").trim();
		const changed = title !== "" && title !== opened.current;
		if (changed && isAway()) {
			refocus.current = false;
			return;
		}
		active.current = false;
		setEditing(false);
		if (changed) onSave(title, opened.current);
	};
	if (editing) {
		return (
			<Tag className={className}>
				<input
					ref={input}
					data-edit-title=""
					aria-label="Title"
					value={draft}
					onChange={(event) => setDraft(event.target.value)}
					onBlur={save}
					onKeyDown={(event) => {
						if (event.key === "Enter") {
							event.preventDefault();
							refocus.current = true;
							save();
						} else if (event.key === "Escape") {
							event.preventDefault();
							event.stopPropagation();
							refocus.current = true;
							active.current = false;
							setEditing(false);
						}
					}}
					className="-mx-1.5 w-[calc(100%+0.75rem)] rounded-sm bg-transparent px-1.5 outline-2 outline-ring outline-solid"
				/>
			</Tag>
		);
	}
	return (
		<Tag className={className}>
			{/* biome-ignore lint/a11y/useSemanticElements: the heading stays a heading; the button inside it edits it. */}
			<span
				ref={text}
				role="button"
				tabIndex={0}
				data-edit-title-text=""
				title="Edit the title"
				onClick={open}
				onKeyDown={(event) => {
					if (event.key !== "Enter") return;
					event.preventDefault();
					open();
				}}
				className="-mx-1.5 cursor-text rounded-sm px-1.5 outline-none transition-colors duration-100 hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
			>
				{value}
			</span>
		</Tag>
	);
}

/**
 * The field's value when its picker last opened: what the person saw while choosing, kept even if a live update
 * changes the field under the open picker (ADR 0020). `onOpenChange` records it.
 */
export function useSeenAtOpen<T>(value: T): {
	readonly seen: () => T;
	readonly onOpenChange: (open: boolean) => void;
} {
	const opened = useRef(value);
	const current = useRef(value);
	current.current = value;
	return {
		seen: () => opened.current,
		onOpenChange: (open: boolean) => {
			if (open) opened.current = current.current;
		},
	};
}

/**
 * Gives a picker's button focus in the event that closes it, for Esc and a choice. Base UI waits until the picker has
 * faded out, and a Tab pressed before that was lost, or left the Properties popover (SHIP-433.2). A click elsewhere and
 * Tab past the last choice take focus where they go.
 */
export function useFocusBack(): {
	readonly trigger: RefObject<HTMLButtonElement | null>;
	readonly onOpenChange: (open: boolean, details: { readonly reason: string }) => void;
} {
	const trigger = useRef<HTMLButtonElement>(null);
	const onOpenChange = useCallback((open: boolean, { reason }: { readonly reason: string }) => {
		if (!open && (reason === "escape-key" || reason === "item-press")) {
			trigger.current?.focus({ preventScroll: true });
		}
	}, []);
	return { trigger, onOpenChange };
}

/** The status, as a menu of the moves the workflow allows from it (ADR 0020); the gates are checked by the write. */
export function StatusPicker({
	status,
	states,
	onPick,
}: {
	status: IssueStatus | null;
	states: readonly WorkflowState[];
	/** The status picked, and the one the person saw when the menu opened. */
	onPick: (status: string, seen: IssueStatus | null) => void;
}): ReactElement {
	const moves = allowedMoves(states, status);
	const opened = useSeenAtOpen(status);
	const back = useFocusBack();
	return (
		<Menu
			onOpenChange={(open, details) => {
				opened.onOpenChange(open);
				back.onOpenChange(open, details);
			}}
		>
			<MenuTrigger
				ref={back.trigger}
				data-edit="status"
				data-value={status ?? ""}
				aria-label={`Status: ${status === null ? "None" : statusLabel(status, states)}`}
				className={TRIGGER}
			>
				<StatusIcon status={status} />
				{status === null ? "None" : statusLabel(status, states)}
			</MenuTrigger>
			<MenuContent className="min-w-44">
				<MenuRadioGroup
					value={status ?? ""}
					onValueChange={(value: string) => {
						if (value !== opened.seen()) onPick(value, opened.seen());
					}}
				>
					{moves.map((state) => (
						<MenuRadioItem
							key={state.slug}
							value={state.slug}
							label={state.label}
							data-status-option={state.slug}
						>
							<StatusIcon status={state.slug} />
							{state.label}
						</MenuRadioItem>
					))}
				</MenuRadioGroup>
			</MenuContent>
		</Menu>
	);
}

/** The priority, as a menu of none and the four priorities. */
export function PriorityPicker({
	priority,
	onPick,
}: {
	priority: Priority | null;
	/** The priority picked, and the one the person saw when the menu opened. */
	onPick: (priority: Priority | null, seen: Priority | null) => void;
}): ReactElement {
	const opened = useSeenAtOpen(priority);
	const back = useFocusBack();
	return (
		<Menu
			onOpenChange={(open, details) => {
				opened.onOpenChange(open);
				back.onOpenChange(open, details);
			}}
		>
			<MenuTrigger
				ref={back.trigger}
				data-edit="priority"
				data-value={priority ?? ""}
				aria-label={`Priority: ${priority === null ? "None" : PRIORITY_LABEL[priority]}`}
				className={TRIGGER}
			>
				<PriorityIcon priority={priority} />
				{priority === null ? "None" : PRIORITY_LABEL[priority]}
			</MenuTrigger>
			<MenuContent className="min-w-40">
				<MenuRadioGroup
					value={priority ?? "none"}
					onValueChange={(value: string) => {
						const next = value === "none" ? null : (value as Priority);
						if (next !== opened.seen()) onPick(next, opened.seen());
					}}
				>
					<MenuRadioItem value="none" label="No priority" data-priority-option="none">
						<PriorityIcon priority={null} />
						No priority
					</MenuRadioItem>
					{PRIORITIES.map((p) => (
						<MenuRadioItem key={p} value={p} label={PRIORITY_LABEL[p]} data-priority-option={p}>
							<PriorityIcon priority={p} />
							{PRIORITY_LABEL[p]}
						</MenuRadioItem>
					))}
				</MenuRadioGroup>
			</MenuContent>
		</Menu>
	);
}

/** A picker shown by "Add property": it opens at once, and tells when it closed. */
export interface Arriving {
	readonly onClosed: () => void;
}

const menuArriving = (arriving: Arriving | undefined) =>
	arriving === undefined
		? {}
		: {
				defaultOpen: true,
				onOpenChangeComplete: (open: boolean): void => {
					if (!open) arriving.onClosed();
				},
			};

/** A picker beside the link that is its value. */
const SMALL_TRIGGER =
	"my-0.5 flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid";

/** An epic in words: its ID and title. */
const epicText = (epic: EpicChoice): string =>
	epic.title === null ? epic.id : `${epic.id} ${epic.title}`;

/**
 * The epic (ADR 0031), as a menu of no epic and the project's epics; an epic_uid that names none of them shows as such
 * and can be cleared.
 */
export function EpicPicker({
	epicUid,
	epics,
	onPick,
	arriving,
	beside,
}: {
	epicUid: string | null;
	epics: readonly EpicChoice[];
	/** The epic's UID picked (null for none), and the one the person saw when the menu opened. */
	onPick: (epicUid: string | null, seen: string | null) => void;
	/** Added from "Add property": it opens at once, and says when it closed. */
	arriving?: Arriving | undefined;
	/** What it is, when the page shows it as a link: the picker is then a small button beside it. */
	beside?: string | undefined;
}): ReactElement {
	const opened = useSeenAtOpen(epicUid);
	const back = useFocusBack();
	const current = epicUid === null ? undefined : epics.find((epic) => epic.uid === epicUid);
	const shown =
		beside ??
		(epicUid === null
			? "No epic"
			: current === undefined
				? "Not an epic of this project"
				: epicText(current));
	return (
		<Menu
			onOpenChange={(open, details) => {
				opened.onOpenChange(open);
				back.onOpenChange(open, details);
			}}
			{...menuArriving(arriving)}
		>
			<MenuTrigger
				ref={back.trigger}
				data-edit="epic"
				data-value={current?.id ?? epicUid ?? ""}
				aria-label={`Epic: ${shown}`}
				className={beside === undefined ? TRIGGER : SMALL_TRIGGER}
			>
				{beside !== undefined ? (
					<ChevronsUpDown className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
				) : (
					<>
						<Layers
							className="size-4 shrink-0 text-muted-foreground"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
						<span
							className={cn(
								"truncate",
								(epicUid === null || current === undefined) && "text-muted-foreground",
							)}
						>
							{shown}
						</span>
					</>
				)}
			</MenuTrigger>
			<MenuContent className="max-h-80 min-w-56 overflow-y-auto">
				<MenuRadioGroup
					value={epicUid ?? "none"}
					onValueChange={(value: string) => {
						const next = value === "none" ? null : value;
						if (next !== opened.seen()) onPick(next, opened.seen());
					}}
				>
					<MenuRadioItem value="none" label="No epic" data-epic-option="none">
						No epic
					</MenuRadioItem>
					{epics.map((epic) => (
						<MenuRadioItem
							key={epic.uid}
							value={epic.uid}
							label={epicText(epic)}
							data-epic-option={epic.id}
						>
							<span className="font-mono text-muted-foreground text-xs">{epic.id}</span>
							<span className="truncate">{epic.title ?? ""}</span>
						</MenuRadioItem>
					))}
				</MenuRadioGroup>
			</MenuContent>
		</Menu>
	);
}

/** A cycle in words: its ID and name. */
const cycleText = (cycle: CycleChoice): string =>
	cycle.title === null ? cycle.id : `${cycle.id} ${cycle.title}`;

/**
 * The cycle (ADR 0031), as a menu of no cycle and the project's cycles, current first; a cycle_uid that names none of
 * them shows as such and can be cleared.
 */
export function CyclePicker({
	cycleUid,
	cycles,
	onPick,
	arriving,
	beside,
}: {
	cycleUid: string | null;
	cycles: readonly CycleChoice[];
	/** The cycle's UID picked (null for none), and the one the person saw when the menu opened. */
	onPick: (cycleUid: string | null, seen: string | null) => void;
	/** Added from "Add property": it opens at once, and says when it closed. */
	arriving?: Arriving | undefined;
	/** What it is, when the page shows it as a link: the picker is then a small button beside it. */
	beside?: string | undefined;
}): ReactElement {
	const opened = useSeenAtOpen(cycleUid);
	const back = useFocusBack();
	const current = cycleUid === null ? undefined : cycles.find((cycle) => cycle.uid === cycleUid);
	const shown =
		beside ??
		(cycleUid === null
			? "No cycle"
			: current === undefined
				? "Not a cycle of this project"
				: cycleText(current));
	return (
		<Menu
			onOpenChange={(open, details) => {
				opened.onOpenChange(open);
				back.onOpenChange(open, details);
			}}
			{...menuArriving(arriving)}
		>
			<MenuTrigger
				ref={back.trigger}
				data-edit="cycle"
				data-value={current?.id ?? cycleUid ?? ""}
				aria-label={`Cycle: ${shown}`}
				className={beside === undefined ? TRIGGER : SMALL_TRIGGER}
			>
				{beside !== undefined ? (
					<ChevronsUpDown className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
				) : (
					<>
						<CalendarRange
							className="size-4 shrink-0 text-muted-foreground"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
						<span
							className={cn(
								"truncate",
								(cycleUid === null || current === undefined) && "text-muted-foreground",
							)}
						>
							{shown}
						</span>
					</>
				)}
			</MenuTrigger>
			<MenuContent className="max-h-80 min-w-56 overflow-y-auto">
				<MenuRadioGroup
					value={cycleUid ?? "none"}
					onValueChange={(value: string) => {
						const next = value === "none" ? null : value;
						if (next !== opened.seen()) onPick(next, opened.seen());
					}}
				>
					<MenuRadioItem value="none" label="No cycle" data-cycle-option="none">
						No cycle
					</MenuRadioItem>
					{cycles.map((cycle) => (
						<MenuRadioItem
							key={cycle.uid}
							value={cycle.uid}
							label={cycleText(cycle)}
							// A cycle the service would refuse is shown, with why, but can't be picked.
							disabled={cycle.unusable !== null && cycle.uid !== cycleUid}
							data-cycle-option={cycle.id}
							data-unusable={cycle.unusable === null ? undefined : ""}
							className="data-disabled:opacity-60"
						>
							<span className="font-mono text-muted-foreground text-xs">{cycle.id}</span>
							<span className="truncate">{cycle.title ?? ""}</span>
							{cycle.unusable !== null ? (
								<span className="text-muted-foreground text-xs">{cycle.unusable}</span>
							) : cycle.phase === "current" ? (
								<span className="text-muted-foreground text-xs">Current</span>
							) : null}
						</MenuRadioItem>
					))}
				</MenuRadioGroup>
			</MenuContent>
		</Menu>
	);
}

/** A release in words: its version (else its ID) and title. */
const releaseText = (release: ReleaseChoice): string =>
	release.title === null
		? (release.version ?? release.id)
		: `${release.version ?? release.id} ${release.title}`;

/**
 * The release an issue is planned for (ADR 0031), as a menu of no release and the project's releases. Only a planned
 * release takes issues: a released or rolled-back one is shown with its status and can't be picked, and a release_uid
 * that names none of them shows as such and can be cleared.
 */
export function ReleasePicker({
	releaseUid,
	releases,
	onPick,
	arriving,
	beside,
}: {
	releaseUid: string | null;
	releases: readonly ReleaseChoice[];
	/** The release's UID picked (null for none), and the one the person saw when the menu opened. */
	onPick: (releaseUid: string | null, seen: string | null) => void;
	/** Added from "Add property": it opens at once, and says when it closed. */
	arriving?: Arriving | undefined;
	/** What it is, when the page shows it as a link: the picker is then a small button beside it. */
	beside?: string | undefined;
}): ReactElement {
	const opened = useSeenAtOpen(releaseUid);
	const back = useFocusBack();
	const current =
		releaseUid === null ? undefined : releases.find((release) => release.uid === releaseUid);
	const shown =
		beside ??
		(releaseUid === null
			? "No release"
			: current === undefined
				? "Not a release of this project"
				: releaseText(current));
	return (
		<Menu
			onOpenChange={(open, details) => {
				opened.onOpenChange(open);
				back.onOpenChange(open, details);
			}}
			{...menuArriving(arriving)}
		>
			<MenuTrigger
				ref={back.trigger}
				data-edit="release"
				data-value={current?.id ?? releaseUid ?? ""}
				aria-label={`Release: ${shown}`}
				className={beside === undefined ? TRIGGER : SMALL_TRIGGER}
			>
				{beside !== undefined ? (
					<ChevronsUpDown className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
				) : (
					<>
						<Rocket
							className="size-4 shrink-0 text-muted-foreground"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
						<span
							className={cn(
								"truncate",
								(releaseUid === null || current === undefined) && "text-muted-foreground",
							)}
						>
							{shown}
						</span>
					</>
				)}
			</MenuTrigger>
			<MenuContent className="max-h-80 min-w-56 overflow-y-auto">
				<MenuRadioGroup
					value={releaseUid ?? "none"}
					onValueChange={(value: string) => {
						const next = value === "none" ? null : value;
						if (next !== opened.seen()) onPick(next, opened.seen());
					}}
				>
					<MenuRadioItem value="none" label="No release" data-release-option="none">
						No release
					</MenuRadioItem>
					{releases.map((release) => (
						<MenuRadioItem
							key={release.uid}
							value={release.uid}
							label={releaseText(release)}
							disabled={release.unusable !== null && release.uid !== releaseUid}
							data-release-option={release.id}
							data-unusable={release.unusable === null ? undefined : ""}
							className="data-disabled:opacity-60"
						>
							<span className="font-mono text-xs">{release.version ?? release.id}</span>
							<span className="truncate">{release.title ?? ""}</span>
							{release.unusable === null ? null : (
								<span className="text-muted-foreground text-xs">{release.unusable}</span>
							)}
						</MenuRadioItem>
					))}
				</MenuRadioGroup>
			</MenuContent>
		</Menu>
	);
}

/** The field of a picker whose arrow keys move through its choices, while focus stays in the field. */
export interface Combobox {
	readonly listId: string;
	/** The marked choice's element. */
	readonly activeId: string | undefined;
	/** A key in the field; answers whether it took it. */
	readonly onKey: (key: string) => boolean;
}

/** A popover with a field to type in and a list of choices under it: the shape of every picker that is typed in. */
export function PickerPopover({
	field,
	trigger,
	name,
	label,
	placeholder,
	children,
	onEnter,
	query,
	onQuery,
	onOpenChange,
	arriving,
	beside = false,
	combobox,
	wide = false,
}: {
	/** What it edits, as `data-edit` and `data-picker` name it. */
	field: string;
	trigger: ReactNode;
	/** The trigger's accessible name: the field and the value it shows, so the visible text is part of it. */
	name: string;
	/** The search field's accessible name. */
	label: string;
	placeholder: string;
	/** The choices, given a way to close the picker. */
	children: (close: () => void) => ReactNode;
	/** Enter in the field; answers whether the picker closes. */
	onEnter: () => boolean;
	query: string;
	onQuery: (query: string) => void;
	/** Opening or closing, to record what the person sees as it opens. */
	onOpenChange: (open: boolean) => void;
	arriving?: Arriving | undefined;
	/** Its value is a link: the picker is a small button beside it. */
	beside?: boolean;
	/** Its choices are a listbox the field moves through; left out, they are buttons Tab goes to. */
	combobox?: Combobox;
	/** Its choices are titles, which need the room. */
	wide?: boolean;
}): ReactElement {
	const [open, setOpen] = useState(arriving !== undefined);
	const id = useId();
	const back = useFocusBack();
	// The field takes focus in the event that opens the picker, as the command palette's does (SHIP-304), so a name typed
	// straight after Enter keeps its first letters: Base UI waits for the next frame. After a touch it is left to Base UI,
	// which keeps the screen's keyboard down.
	const input = useRef<HTMLInputElement | null>(null);
	const touched = useRef(false);
	const inputRef = useCallback((element: HTMLInputElement | null): void => {
		input.current = element;
		if (!touched.current) element?.focus({ preventScroll: true });
	}, []);
	useLayoutEffect(() => {
		// Opened again before it had gone, the field is there already.
		if (open && !touched.current) input.current?.focus({ preventScroll: true });
	}, [open]);
	const change = (next: boolean): void => {
		if (next !== open) onOpenChange(next);
		setOpen(next);
		if (!next) onQuery("");
	};
	const pick = (): void => {
		change(false);
		back.onOpenChange(false, { reason: "item-press" });
	};
	return (
		<Popover.Root
			open={open}
			onOpenChange={(next, details) => {
				touched.current = "pointerType" in details.event && details.event.pointerType === "touch";
				change(next);
				back.onOpenChange(next, details);
			}}
			onOpenChangeComplete={(now) => {
				if (!now) arriving?.onClosed();
			}}
		>
			<Popover.Trigger
				ref={back.trigger}
				data-edit={field}
				aria-label={name}
				className={beside ? SMALL_TRIGGER : TRIGGER}
			>
				{trigger}
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner
					className="z-50 outline-none"
					side="bottom"
					align="start"
					sideOffset={4}
				>
					<Popover.Popup
						data-picker={field}
						inert={!open}
						className={cn(
							"origin-(--transform-origin) rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-popover outline-none transition-[opacity,scale] duration-150 ease-out-expo data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0",
							wide ? "w-80 max-w-(--available-width)" : "w-60",
						)}
					>
						<input
							{...(combobox === undefined
								? {}
								: {
										role: "combobox",
										"aria-expanded": true,
										"aria-controls": combobox.listId,
										"aria-autocomplete": "list" as const,
										"aria-activedescendant": combobox.activeId,
										autoComplete: "off",
										spellCheck: false,
									})}
							ref={inputRef}
							id={id}
							aria-label={label}
							placeholder={placeholder}
							value={query}
							onChange={(event) => onQuery(event.target.value)}
							onKeyDown={(event) => {
								// A key that ends an input method's word isn't the picker's.
								if (event.nativeEvent.isComposing) return;
								if (combobox?.onKey(event.key) === true) event.preventDefault();
								if (event.key !== "Enter") return;
								event.preventDefault();
								// What was typed waits here while no service would get it.
								if (!isAway() && onEnter()) pick();
							}}
							className="mb-1 h-8 w-full rounded-sm border border-field bg-background px-2 text-sm outline-none focus-visible:border-ring"
						/>
						<div className="flex max-h-64 flex-col overflow-y-auto">{children(pick)}</div>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

function Choice({
	children,
	onClick,
	checked,
	...data
}: {
	children: ReactNode;
	onClick: () => void;
	checked?: boolean;
	[data: `data-${string}`]: string | undefined;
}): ReactElement {
	return (
		<button
			type="button"
			onClick={onClick}
			aria-pressed={checked}
			className="flex h-8 w-full shrink-0 cursor-default items-center gap-2 rounded-sm px-2 text-left text-sm outline-none hover:bg-muted focus-visible:bg-muted"
			{...data}
		>
			<span className="min-w-0 flex-1 truncate">{children}</span>
			{checked ? <Check className="size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" /> : null}
		</button>
	);
}

const matches = (value: string, query: string): boolean =>
	value.toLowerCase().includes(query.trim().toLowerCase());

/** What the assignee and delegate pickers say: the field's name, its empty value and how they offer a typed name. */
const PERSON_PICKER = {
	assignee: {
		name: "Assignee",
		none: "Unassigned",
		label: "Change the assignee",
		placeholder: "Assign to…",
		typed: "Assign to",
	},
	delegate: {
		name: "Delegate",
		none: "No delegate",
		label: "Change the delegate",
		placeholder: "Delegate to an agent profile…",
		typed: "Delegate to",
	},
} as const;

/** An agent profile's name (ADR 0014), as the server checks a delegate: a lowercase letter, then up to 31 more. */
const AGENT_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * The assignee: type a name, or pick one the project uses or an agent profile's; Unassigned clears it. With `field`
 * delegate, the agent profile the work is handed to (ADR 0029), the same way; No delegate clears it.
 */
export function AssigneePicker({
	field = "assignee",
	assignee,
	suggestions,
	onPick,
	arriving,
}: {
	field?: "assignee" | "delegate";
	assignee: string | null;
	suggestions: readonly string[];
	/** The value picked, and the one the person saw when the picker opened. */
	onPick: (assignee: string | null, seen: string | null) => void;
	arriving?: Arriving | undefined;
}): ReactElement {
	const [query, setQuery] = useState("");
	const opened = useSeenAtOpen(assignee);
	const words = PERSON_PICKER[field];
	const option = (value: string): Record<`data-${string}`, string> => ({
		[`data-${field}-option`]: value,
	});
	const typed = query.replace(/\s+/g, " ").trim();
	const shown = suggestions.filter((name) => matches(name, query));
	// A typed delegate is offered only when the server would take it; an assignee may be any name.
	const takes = (value: string): boolean => field !== "delegate" || AGENT_NAME.test(value);
	const pick = (value: string | null): void => {
		setQuery("");
		if (value !== opened.seen()) onPick(value, opened.seen());
	};
	return (
		<PickerPopover
			arriving={arriving}
			field={field}
			onOpenChange={opened.onOpenChange}
			name={`${words.name}: ${assignee ?? words.none}`}
			label={words.label}
			placeholder={words.placeholder}
			query={query}
			onQuery={setQuery}
			onEnter={() => {
				if (typed === "") return false;
				const known = shown.find((name) => name.toLowerCase() === typed.toLowerCase());
				if (known === undefined && !takes(typed)) return false;
				pick(known ?? typed);
				return true;
			}}
			trigger={
				assignee === null ? (
					<span className="text-muted-foreground">{words.none}</span>
				) : (
					<span className="truncate">{assignee}</span>
				)
			}
		>
			{(close) => (
				<>
					{assignee === null ? null : (
						<Choice
							onClick={() => {
								close();
								pick(null);
							}}
							{...option("")}
						>
							<span className="text-muted-foreground">{words.none}</span>
						</Choice>
					)}
					{assignee !== null && matches(assignee, query) ? (
						<Choice onClick={close} checked {...option(assignee)}>
							{assignee}
						</Choice>
					) : null}
					{shown.map((name) => (
						<Choice
							key={name}
							onClick={() => {
								close();
								pick(name);
							}}
							{...option(name)}
						>
							{name}
						</Choice>
					))}
					{typed === "" || shown.includes(typed) || typed === assignee ? null : takes(typed) ? (
						<Choice
							onClick={() => {
								close();
								pick(typed);
							}}
							{...option(typed)}
						>
							{words.typed} “{typed}”
						</Choice>
					) : (
						<p data-delegate-invalid="" className="px-2 py-1.5 text-muted-foreground text-xs">
							“{typed}” isn’t an agent profile name: a lowercase letter, then up to 31 lowercase
							letters, digits and hyphens.
						</p>
					)}
				</>
			)}
		</PickerPopover>
	);
}

/**
 * The labels: each one the issue has, checked, then those the project uses; a click adds or removes one at once (the
 * whole new list is written), and Enter adds what was typed.
 */
export function LabelsPicker({
	labels,
	suggestions,
	onChange,
	arriving,
}: {
	labels: readonly string[];
	suggestions: readonly string[];
	/**
	 * The whole new list, and the list the person saw before this change: the list when the picker opened, then each
	 * list they chose since while it stayed open.
	 */
	onChange: (labels: readonly string[], seen: readonly string[]) => void;
	arriving?: Arriving | undefined;
}): ReactElement {
	const [query, setQuery] = useState("");
	const opened = useSeenAtOpen(labels);
	/** The list the person has in front of them in the open picker, built from the one it opened with. */
	const mine = useRef(labels);
	const typed = query.replace(/\s+/g, " ").trim();
	const write = (next: readonly string[]): void => {
		const seen = mine.current;
		mine.current = next;
		onChange(next, seen);
	};
	const toggle = (label: string): void => {
		const now = mine.current;
		write(now.includes(label) ? now.filter((l) => l !== label) : [...now, label]);
	};
	const others = suggestions.filter((label) => matches(label, query));
	return (
		<PickerPopover
			arriving={arriving}
			field="labels"
			onOpenChange={(open) => {
				opened.onOpenChange(open);
				if (open) mine.current = opened.seen();
			}}
			name={`Labels: ${labels.length === 0 ? "None" : labels.join(", ")}`}
			label="Change the labels"
			placeholder="Add a label…"
			query={query}
			onQuery={setQuery}
			onEnter={() => {
				if (typed === "") return false;
				setQuery("");
				if (!mine.current.includes(typed)) write([...mine.current, typed]);
				return false;
			}}
			trigger={
				labels.length === 0 ? (
					<span className="text-muted-foreground">None</span>
				) : (
					<span className="flex flex-wrap gap-1 py-1">
						{labels.map((label) => (
							// The space between chips takes no room in the flex row, and keeps the names apart as text.
							<Fragment key={label}>
								<span className="rounded-sm border px-1.5 text-muted-foreground text-xs leading-5">
									{label}
								</span>{" "}
							</Fragment>
						))}
					</span>
				)
			}
		>
			{() => (
				<>
					{labels
						.filter((label) => matches(label, query))
						.map((label) => (
							<Choice key={label} onClick={() => toggle(label)} checked data-label-option={label}>
								{label}
							</Choice>
						))}
					{others.map((label) => (
						<Choice
							key={label}
							onClick={() => toggle(label)}
							checked={false}
							data-label-option={label}
						>
							{label}
						</Choice>
					))}
					{typed === "" || labels.includes(typed) || suggestions.includes(typed) ? null : (
						<Choice
							onClick={() => {
								setQuery("");
								write([...mine.current, typed]);
							}}
							data-label-option={typed}
						>
							<span className="flex items-center gap-1.5">
								<Plus className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
								New label “{typed}”
							</span>
						</Choice>
					)}
				</>
			)}
		</PickerPopover>
	);
}

/**
 * A one-line value to type or pick (a document's type, status, owner or successor, ADR 0027): the value set now, the
 * choices that match what is typed, with a hint beside each, and "None" to clear it. Enter takes the matching choice or
 * what was typed, unless only the choices are allowed (`fixed`, a decision's four statuses).
 */
export function TextPicker({
	field,
	label,
	value,
	choices,
	fixed = false,
	placeholder,
	onPick,
	arriving,
}: {
	field: string;
	/** The property's name, for the trigger's and the field's accessible names. */
	label: string;
	value: string | null;
	choices: readonly { readonly value: string; readonly hint: string | null }[];
	fixed?: boolean;
	placeholder: string;
	/** The value picked (null clears it), and the one the person saw when the picker opened. */
	onPick: (value: string | null, seen: string | null) => void;
	arriving?: Arriving | undefined;
}): ReactElement {
	const [query, setQuery] = useState("");
	const opened = useSeenAtOpen(value);
	const typed = query.replace(/\s+/g, " ").trim();
	const shown = choices.filter(
		(choice) =>
			choice.value !== value && (matches(choice.value, query) || matches(choice.hint ?? "", query)),
	);
	const exact = choices.find((choice) => choice.value.toLowerCase() === typed.toLowerCase());
	const pick = (next: string | null): void => {
		setQuery("");
		if (next !== opened.seen()) onPick(next, opened.seen());
	};
	return (
		<PickerPopover
			arriving={arriving}
			field={field}
			onOpenChange={opened.onOpenChange}
			name={`${label}: ${value ?? "None"}`}
			label={`Change the ${label.toLowerCase()}`}
			placeholder={placeholder}
			query={query}
			onQuery={setQuery}
			onEnter={() => {
				if (typed === "") return false;
				if (exact !== undefined) pick(exact.value);
				else if (fixed) return false;
				else pick(typed);
				return true;
			}}
			trigger={
				value === null ? (
					<span className="text-muted-foreground">None</span>
				) : (
					<span className="min-w-0 truncate">{value}</span>
				)
			}
		>
			{(close) => (
				<>
					{value === null ? null : (
						<Choice
							onClick={() => {
								close();
								pick(null);
							}}
							data-option=""
						>
							<span className="text-muted-foreground">None</span>
						</Choice>
					)}
					{value !== null && matches(value, query) ? (
						<Choice onClick={close} checked data-option={value}>
							{value}
						</Choice>
					) : null}
					{shown.map((choice) => (
						<Choice
							key={choice.value}
							onClick={() => {
								close();
								pick(choice.value);
							}}
							data-option={choice.value}
						>
							{choice.value}
							{choice.hint === null || choice.hint === choice.value ? null : (
								<span className="ml-2 text-muted-foreground">{choice.hint}</span>
							)}
						</Choice>
					))}
					{fixed || typed === "" || exact !== undefined || typed === value ? null : (
						<Choice
							onClick={() => {
								close();
								pick(typed);
							}}
							data-option={typed}
						>
							Set to “{typed}”
						</Choice>
					)}
				</>
			)}
		</PickerPopover>
	);
}

/**
 * Why the field's last edit didn't land: the message, and each reason a gate gave; or what a move that reopened the
 * issue did (ADR 0026), each consequence on a line.
 */
export function FieldNoticeView({
	notice,
	kept,
	onDismiss,
}: {
	notice: FieldNotice;
	/** The value the notice keeps, in words, and sending it again. */
	kept?: { readonly text: string; readonly onTryAgain: () => void } | undefined;
	onDismiss: () => void;
}): ReactElement {
	return (
		<div
			role="status"
			data-edit-notice={notice.kind}
			data-field={notice.field}
			className="mt-1 flex items-start gap-2 rounded-sm border px-2.5 py-2 text-[13px] animate-in fade-in [animation-duration:150ms]"
		>
			{notice.kind === "reopened" ? (
				<Info
					className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
			) : (
				<AlertTriangle
					className={cn(
						"mt-0.5 size-3.5 shrink-0",
						notice.kind === "failed" ? "text-destructive" : "text-muted-foreground",
					)}
					strokeWidth={1.5}
					aria-hidden="true"
				/>
			)}
			<span className="flex min-w-0 flex-1 flex-col gap-1">
				{/* A message can name a long path (a paused project's checkout): it breaks anywhere rather than overflow. */}
				<span className="wrap-anywhere">{notice.message}</span>
				{notice.reasons.length === 0 ? null : (
					<ul className="list-disc pl-4 text-muted-foreground">
						{notice.reasons.map((reason) => (
							<li key={reason}>{reason}</li>
						))}
					</ul>
				)}
				{notice.field === "status" && (notice.kind === "refused" || notice.kind === "claimed") ? (
					<span className="text-muted-foreground text-xs">
						Override from the CLI with{" "}
						<code className="font-mono">shipfr issue move --override</code>.
					</span>
				) : null}
				{kept === undefined ? null : <KeptValue what={FIELD_LABEL[notice.field]} {...kept} />}
			</span>
			<button
				type="button"
				onClick={onDismiss}
				aria-label="Dismiss"
				className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid"
			>
				<X className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
			</button>
		</div>
	);
}

/**
 * A field that changed in the file since the page showed it (ADR 0020): theirs, now in the file and shown in the field,
 * and yours, which isn't written until the person keeps it.
 */
export function ConflictView({
	conflict,
	theirs,
	by,
	states,
	name,
	onKeepMine,
	onTakeTheirs,
}: {
	conflict: FieldConflict;
	/** The value in the file now, as the page shows it. */
	theirs: FieldValue;
	by: string | null;
	states: readonly WorkflowState[];
	/** What the UID of a parent, a milestone, an epic, a cycle or a release stands for. */
	name?: ((uid: string) => string | null) | undefined;
	onKeepMine: () => void;
	onTakeTheirs: () => void;
}): ReactElement {
	const field: EditField = conflict.field;
	return (
		<div
			role="alert"
			data-conflict={field}
			className="mt-1 flex flex-col gap-2 rounded-sm border border-status-progress/50 bg-status-progress/5 px-2.5 py-2 text-[13px] animate-in fade-in [animation-duration:150ms]"
		>
			<span className="font-medium">
				{FIELD_LABEL[field]} changed since you opened it{by === null ? "" : `, by ${by}`}.
			</span>
			<dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5">
				<dt className="text-muted-foreground">Theirs</dt>
				<dd data-conflict-theirs="" className="wrap-anywhere">
					{valueText(field, theirs, states, name)}
				</dd>
				<dt className="text-muted-foreground">Yours</dt>
				<dd data-conflict-yours="" className="wrap-anywhere">
					{valueText(field, conflict.yours, states, name)}
				</dd>
			</dl>
			<span className="flex flex-wrap gap-2">
				<Button size="sm" onClick={onKeepMine} data-keep-mine="">
					Keep mine
				</Button>
				<Button size="sm" variant="outline" onClick={onTakeTheirs} data-take-theirs="">
					Take theirs
				</Button>
			</span>
		</div>
	);
}
