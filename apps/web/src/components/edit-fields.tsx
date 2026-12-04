import { Popover } from "@base-ui/react/popover";
import {
	type IssueStatus,
	PRIORITIES,
	PRIORITY_LABEL,
	type Priority,
	type WorkflowState,
} from "@shipfr/contracts";
import { AlertTriangle, Check, Plus, X } from "lucide-react";
import {
	type ElementType,
	type ReactElement,
	type ReactNode,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import type { FieldConflict, FieldNotice } from "../editing.ts";
import { allowedMoves, type EditField, FIELD_LABEL, valueText } from "../edits.ts";
import { cn } from "../lib/cn.ts";
import { statusLabel } from "../statuses.ts";
import { PriorityIcon } from "./priority-icon.tsx";
import { StatusIcon } from "./status-icon.tsx";
import { Button } from "./ui/button.tsx";
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "./ui/menu.tsx";

/** The look of a property that opens a picker: the value itself, which a hover and focus mark as a button. */
const TRIGGER =
	"-mx-1.5 flex min-h-7 w-[calc(100%+0.75rem)] min-w-0 cursor-default items-center gap-1.5 rounded-sm px-1.5 text-left text-sm outline-none transition-colors duration-100 hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring data-popup-open:bg-muted";

/**
 * A title that edits in place: a click (or Enter while focused) turns it into a field; Enter or leaving it saves, Esc
 * puts it back. An empty title isn't saved, since a title is never cleared.
 */
export function EditableTitle({
	value,
	onSave,
	as: Tag,
	className,
}: {
	value: string;
	onSave: (title: string) => void;
	as: ElementType;
	className: string;
}): ReactElement {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(value);
	const input = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (editing) input.current?.select();
	}, [editing]);
	const save = (): void => {
		setEditing(false);
		const title = draft.replace(/\s+/g, " ").trim();
		if (title !== "" && title !== value) onSave(title);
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
							save();
						} else if (event.key === "Escape") {
							event.preventDefault();
							event.stopPropagation();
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
				role="button"
				tabIndex={0}
				data-edit-title-text=""
				title="Edit the title"
				onClick={() => {
					setDraft(value);
					setEditing(true);
				}}
				onKeyDown={(event) => {
					if (event.key !== "Enter") return;
					event.preventDefault();
					setDraft(value);
					setEditing(true);
				}}
				className="-mx-1.5 cursor-text rounded-sm px-1.5 outline-none transition-colors duration-100 hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
			>
				{value}
			</span>
		</Tag>
	);
}

/** The status, as a menu of the moves the workflow allows from it (ADR 0020); the gates are checked by the write. */
export function StatusPicker({
	status,
	states,
	onPick,
}: {
	status: IssueStatus | null;
	states: readonly WorkflowState[];
	onPick: (status: string) => void;
}): ReactElement {
	const moves = allowedMoves(states, status);
	return (
		<Menu>
			<MenuTrigger
				data-edit="status"
				data-value={status ?? ""}
				aria-label="Change the status"
				className={TRIGGER}
			>
				<StatusIcon status={status} />
				{status === null ? "None" : statusLabel(status, states)}
			</MenuTrigger>
			<MenuContent className="min-w-44">
				<MenuRadioGroup
					value={status ?? ""}
					onValueChange={(value: string) => {
						if (value !== status) onPick(value);
					}}
				>
					{moves.map((state) => (
						<MenuRadioItem key={state.slug} value={state.slug} data-status-option={state.slug}>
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
	onPick: (priority: Priority | null) => void;
}): ReactElement {
	return (
		<Menu>
			<MenuTrigger
				data-edit="priority"
				data-value={priority ?? ""}
				aria-label="Change the priority"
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
						if (next !== priority) onPick(next);
					}}
				>
					<MenuRadioItem value="none" data-priority-option="none">
						<PriorityIcon priority={null} />
						No priority
					</MenuRadioItem>
					{PRIORITIES.map((p) => (
						<MenuRadioItem key={p} value={p} data-priority-option={p}>
							<PriorityIcon priority={p} />
							{PRIORITY_LABEL[p]}
						</MenuRadioItem>
					))}
				</MenuRadioGroup>
			</MenuContent>
		</Menu>
	);
}

/** A popover with a field to type in and a list of choices under it: the shape of the assignee and labels pickers. */
function PickerPopover({
	field,
	trigger,
	label,
	placeholder,
	children,
	onEnter,
	query,
	onQuery,
}: {
	field: "assignee" | "labels";
	trigger: ReactNode;
	label: string;
	placeholder: string;
	/** The choices, given a way to close the picker. */
	children: (close: () => void) => ReactNode;
	/** Enter in the field; answers whether the picker closes. */
	onEnter: () => boolean;
	query: string;
	onQuery: (query: string) => void;
}): ReactElement {
	const [open, setOpen] = useState(false);
	const id = useId();
	const change = (next: boolean): void => {
		setOpen(next);
		if (!next) onQuery("");
	};
	return (
		<Popover.Root open={open} onOpenChange={change}>
			<Popover.Trigger data-edit={field} aria-label={label} className={TRIGGER}>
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
						className="w-60 origin-(--transform-origin) rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-popover outline-none transition-[opacity,scale] duration-150 ease-out-expo data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0"
					>
						<input
							id={id}
							aria-label={label}
							placeholder={placeholder}
							value={query}
							onChange={(event) => onQuery(event.target.value)}
							onKeyDown={(event) => {
								if (event.key !== "Enter") return;
								event.preventDefault();
								if (onEnter()) change(false);
							}}
							className="mb-1 h-8 w-full rounded-sm border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring"
						/>
						<div className="flex max-h-64 flex-col overflow-y-auto">
							{children(() => change(false))}
						</div>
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

/** The assignee: type a name, or pick one the project uses or an agent profile's; Unassigned clears it. */
export function AssigneePicker({
	assignee,
	suggestions,
	onPick,
}: {
	assignee: string | null;
	suggestions: readonly string[];
	onPick: (assignee: string | null) => void;
}): ReactElement {
	const [query, setQuery] = useState("");
	const typed = query.replace(/\s+/g, " ").trim();
	const shown = suggestions.filter((name) => matches(name, query));
	const pick = (value: string | null): void => {
		setQuery("");
		if (value !== assignee) onPick(value);
	};
	return (
		<PickerPopover
			field="assignee"
			label="Change the assignee"
			placeholder="Assign to…"
			query={query}
			onQuery={setQuery}
			onEnter={() => {
				if (typed === "") return false;
				pick(shown.find((name) => name.toLowerCase() === typed.toLowerCase()) ?? typed);
				return true;
			}}
			trigger={
				assignee === null ? (
					<span className="text-muted-foreground">Unassigned</span>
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
							data-assignee-option=""
						>
							<span className="text-muted-foreground">Unassigned</span>
						</Choice>
					)}
					{assignee !== null && matches(assignee, query) ? (
						<Choice onClick={close} checked data-assignee-option={assignee}>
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
							data-assignee-option={name}
						>
							{name}
						</Choice>
					))}
					{typed === "" || shown.includes(typed) || typed === assignee ? null : (
						<Choice
							onClick={() => {
								close();
								pick(typed);
							}}
							data-assignee-option={typed}
						>
							Assign to “{typed}”
						</Choice>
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
}: {
	labels: readonly string[];
	suggestions: readonly string[];
	onChange: (labels: readonly string[]) => void;
}): ReactElement {
	const [query, setQuery] = useState("");
	const typed = query.replace(/\s+/g, " ").trim();
	const toggle = (label: string): void => {
		onChange(labels.includes(label) ? labels.filter((l) => l !== label) : [...labels, label]);
	};
	const others = suggestions.filter((label) => matches(label, query));
	return (
		<PickerPopover
			field="labels"
			label="Change the labels"
			placeholder="Add a label…"
			query={query}
			onQuery={setQuery}
			onEnter={() => {
				if (typed === "") return false;
				setQuery("");
				if (!labels.includes(typed)) onChange([...labels, typed]);
				return false;
			}}
			trigger={
				labels.length === 0 ? (
					<span className="text-muted-foreground">None</span>
				) : (
					<span className="flex flex-wrap gap-1 py-1">
						{labels.map((label) => (
							<span
								key={label}
								className="rounded-sm border px-1.5 text-muted-foreground text-xs leading-5"
							>
								{label}
							</span>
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
								onChange([...labels, typed]);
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

/** Why the field's last edit didn't land: the message, and each reason a gate gave. */
export function FieldNoticeView({
	notice,
	onDismiss,
}: {
	notice: FieldNotice;
	onDismiss: () => void;
}): ReactElement {
	return (
		<div
			role="status"
			data-edit-notice={notice.kind}
			data-field={notice.field}
			className="mt-1 flex items-start gap-2 rounded-sm border px-2.5 py-2 text-[13px] animate-in fade-in [animation-duration:150ms]"
		>
			<AlertTriangle
				className={cn(
					"mt-0.5 size-3.5 shrink-0",
					notice.kind === "failed" ? "text-destructive" : "text-muted-foreground",
				)}
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<span className="flex min-w-0 flex-1 flex-col gap-1">
				<span>{notice.message}</span>
				{notice.reasons.length === 0 ? null : (
					<ul className="list-disc pl-4 text-muted-foreground">
						{notice.reasons.map((reason) => (
							<li key={reason}>{reason}</li>
						))}
					</ul>
				)}
				{notice.kind === "refused" || notice.kind === "claimed" ? (
					<span className="text-muted-foreground text-xs">
						A person can override a move from the CLI:{" "}
						<code className="font-mono">shipfr issue move … --override --reason "…"</code>
					</span>
				) : null}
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
	onKeepMine,
	onTakeTheirs,
}: {
	conflict: FieldConflict;
	/** The value in the file now, as the page shows it. */
	theirs: string | null | readonly string[];
	by: string | null;
	states: readonly WorkflowState[];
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
				<dd data-conflict-theirs="" className="break-words">
					{valueText(field, theirs, states)}
				</dd>
				<dt className="text-muted-foreground">Yours</dt>
				<dd data-conflict-yours="" className="break-words">
					{valueText(field, conflict.yours, states)}
				</dd>
			</dl>
			<span className="flex gap-2">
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
