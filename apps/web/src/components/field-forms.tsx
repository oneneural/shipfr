import { Popover } from "@base-ui/react/popover";
import {
	BLOCKED_TYPE_LABEL,
	BLOCKED_TYPES,
	type BlockedType,
	ESTIMATE_UNITS,
	type Estimate,
	type EstimateUnit,
} from "@shipfr/contracts";
import {
	type FormEvent,
	type ReactElement,
	type ReactNode,
	useCallback,
	useId,
	useRef,
	useState,
} from "react";
import { isAway } from "../connection.ts";
import type { Block } from "../edits.ts";
import { cn } from "../lib/cn.ts";
import { fieldsText, typedIn, useUnsaved } from "../unsaved.ts";
import { type Arriving, TRIGGER, useFocusBack } from "./edit-fields.tsx";
import { Button } from "./ui/button.tsx";
import { Field, INPUT } from "./ui/field.tsx";

/** What a form's trigger needs, whatever the form holds. */
interface FormTrigger {
	/** The trigger's accessible name: the field and the value it shows. */
	readonly name: string;
	readonly trigger: ReactNode;
	readonly arriving?: Arriving | undefined;
}

/** Whether a form in a popover, here or in one opened from it, has something typed that closing would drop. */
export function hasTyped(within: ParentNode = document): boolean {
	return within.querySelector("[data-field-form][data-typed]") !== null;
}

/**
 * A small form that opens from a property (SHIP-430.1), for a value that isn't picked from a list: a due date, an
 * estimate, a block. Its first field takes focus in the event that opens it, as a picker's does, and closing gives focus
 * back to the property. Esc and Cancel drop what is typed; a press elsewhere closes the form only while nothing is.
 */
function FormPopover({
	field,
	title,
	name,
	trigger,
	arriving,
	wide = false,
	children,
}: FormTrigger & {
	/** What it edits, as `data-edit` and `data-picker` name it. */
	readonly field: string;
	readonly title: string;
	readonly wide?: boolean;
	/** The form, made anew at each opening, given a way to close. */
	readonly children: (close: () => void) => ReactNode;
}): ReactElement {
	const [open, setOpen] = useState(arriving !== undefined);
	const [openings, setOpenings] = useState(0);
	const back = useFocusBack();
	const popup = useRef<HTMLDivElement | null>(null);
	const touched = useRef(false);
	// Left to Base UI after a touch, which keeps the screen's keyboard down.
	const first = useCallback((form: HTMLDivElement | null): void => {
		if (!touched.current) {
			form?.querySelector<HTMLElement>("[data-first]")?.focus({ preventScroll: true });
		}
	}, []);
	const close = (): void => {
		setOpen(false);
		back.onOpenChange(false, { reason: "item-press" });
	};
	return (
		<Popover.Root
			open={open}
			onOpenChange={(next, details) => {
				const left = details.reason === "outside-press" || details.reason === "focus-out";
				if (!next && left && popup.current !== null && hasTyped(popup.current)) {
					details.cancel();
					return;
				}
				touched.current = "pointerType" in details.event && details.event.pointerType === "touch";
				if (next) setOpenings((count) => count + 1);
				setOpen(next);
				back.onOpenChange(next, details);
			}}
			onOpenChangeComplete={(now) => {
				if (!now) arriving?.onClosed();
			}}
		>
			<Popover.Trigger ref={back.trigger} data-edit={field} aria-label={name} className={TRIGGER}>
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
						ref={popup}
						data-picker={field}
						aria-label={title}
						inert={!open}
						className={cn(
							"max-h-(--available-height) max-w-(--available-width) origin-(--transform-origin) overflow-y-auto rounded-md border border-border bg-popover p-3 text-popover-foreground text-sm shadow-popover outline-none transition-[opacity,scale] duration-150 ease-out-expo data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0",
							wide ? "w-80" : "w-64",
						)}
					>
						<div key={openings} ref={first}>
							{children(close)}
						</div>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

/** The form itself: its fields, Save, Cancel, and Clear for a value that is set. */
function FieldForm({
	typed,
	onSubmit,
	onCancel,
	onClear,
	children,
}: {
	/** Whether it holds something that isn't saved. */
	typed: boolean;
	onSubmit: () => void;
	onCancel: () => void;
	onClear?: (() => void) | undefined;
	children: ReactNode;
}): ReactElement {
	return (
		<form
			noValidate
			data-field-form=""
			data-typed={typed ? "" : undefined}
			className="flex flex-col gap-3"
			onSubmit={(event: FormEvent) => {
				event.preventDefault();
				// What was typed waits here while no service would get it.
				if (!isAway()) onSubmit();
			}}
		>
			{children}
			<div className="flex items-center gap-2">
				<Button type="submit" size="sm">
					Save
				</Button>
				<Button variant="ghost" size="sm" onClick={onCancel}>
					Cancel
				</Button>
				{onClear === undefined ? null : (
					<Button
						variant="ghost"
						size="sm"
						className="ml-auto"
						data-clear=""
						onClick={() => {
							if (!isAway()) onClear();
						}}
					>
						Clear
					</Button>
				)}
			</div>
		</form>
	);
}

/**
 * A due date, typed or picked in the browser's own date field: it is shown and typed in the order of the person's
 * language, and its value is `YYYY-MM-DD` in every one, as the file has it.
 */
export function DueEditor({
	value,
	onSave,
	...trigger
}: FormTrigger & {
	readonly value: string | null;
	/** The new date (null clears it), and the one the person saw as the form opened. */
	readonly onSave: (due: string | null, seen: string | null) => void;
}): ReactElement {
	return (
		<FormPopover {...trigger} field="due" title="Due date">
			{(close) => <DueForm value={value} onSave={onSave} close={close} />}
		</FormPopover>
	);
}

function DueForm({
	value,
	onSave,
	close,
}: {
	value: string | null;
	onSave: (due: string | null, seen: string | null) => void;
	close: () => void;
}): ReactElement {
	const id = useId();
	const [seen] = useState(value);
	const input = useRef<HTMLInputElement>(null);
	const [date, setDate] = useState(value ?? "");
	const [problem, setProblem] = useState<string | null>(null);
	const typed = date !== (seen ?? "");
	const settle = useUnsaved(typed ? typedIn("Due date", date) : null);
	const send = (due: string | null): void => {
		settle();
		close();
		if (due !== seen) onSave(due, seen);
	};
	return (
		<FieldForm
			typed={typed}
			onCancel={close}
			onClear={seen === null ? undefined : () => send(null)}
			onSubmit={() => {
				// Part of a date has no value, and isn't an empty field either.
				if (input.current?.validity.badInput === true) {
					setProblem("Give the day, the month and the year.");
				} else send(date === "" ? null : date);
			}}
		>
			<Field id={`${id}-due`} label="Due date" problem={problem} hint={null} note={null}>
				<input
					ref={input}
					id={`${id}-due`}
					type="date"
					data-first=""
					// Without it, the year takes six digits and swallows what is typed next.
					max="9999-12-31"
					defaultValue={value ?? ""}
					onChange={(event) => {
						setDate(event.target.value);
						setProblem(null);
					}}
					className={cn(INPUT, "font-mono")}
				/>
			</Field>
		</FieldForm>
	);
}

const UNIT_LABEL: Readonly<Record<EstimateUnit, string>> = {
	points: "Points",
	hours: "Hours",
	days: "Days",
};

/** An estimate: a number above 0, and points, hours or days. */
export function EstimateEditor({
	value,
	onSave,
	...trigger
}: FormTrigger & {
	readonly value: Estimate | null;
	/** The new estimate (null clears it), and the one the person saw as the form opened. */
	readonly onSave: (estimate: Estimate | null, seen: Estimate | null) => void;
}): ReactElement {
	return (
		<FormPopover {...trigger} field="estimate" title="Estimate">
			{(close) => <EstimateForm value={value} onSave={onSave} close={close} />}
		</FormPopover>
	);
}

function EstimateForm({
	value,
	onSave,
	close,
}: {
	value: Estimate | null;
	onSave: (estimate: Estimate | null, seen: Estimate | null) => void;
	close: () => void;
}): ReactElement {
	const id = useId();
	const [seen] = useState(value);
	const input = useRef<HTMLInputElement>(null);
	const [amount, setAmount] = useState(value === null ? "" : String(value.value));
	const [unit, setUnit] = useState<EstimateUnit>(value?.unit ?? "points");
	const [problem, setProblem] = useState<string | null>(null);
	const typed =
		amount !== (seen === null ? "" : String(seen.value)) || (seen !== null && unit !== seen.unit);
	const settle = useUnsaved(typed ? typedIn("Estimate", `${amount} ${unit}`) : null);
	const send = (estimate: Estimate | null): void => {
		settle();
		close();
		if (estimate?.value !== seen?.value || estimate?.unit !== seen?.unit) onSave(estimate, seen);
	};
	return (
		<FieldForm
			typed={typed}
			onCancel={close}
			onClear={seen === null ? undefined : () => send(null)}
			onSubmit={() => {
				const number = Number(amount);
				if (input.current?.validity.badInput === true || (amount !== "" && !(number > 0))) {
					setProblem("Give a number above 0.");
				} else send(amount === "" ? null : { value: number, unit });
			}}
		>
			<div className="flex items-start gap-2">
				<div className="min-w-0 flex-1">
					<Field id={`${id}-estimate`} label="Estimate" problem={problem} hint={null} note={null}>
						<input
							ref={input}
							id={`${id}-estimate`}
							type="number"
							data-first=""
							min="0"
							step="any"
							value={amount}
							onChange={(event) => {
								setAmount(event.target.value);
								setProblem(null);
							}}
							className={INPUT}
						/>
					</Field>
				</div>
				<div className="w-28">
					<Field id={`${id}-unit`} label="Unit" problem={null} hint={null} note={null}>
						<select
							id={`${id}-unit`}
							value={unit}
							onChange={(event) => setUnit(event.target.value as EstimateUnit)}
							className={INPUT}
						>
							{ESTIMATE_UNITS.map((each) => (
								<option key={each} value={each}>
									{UNIT_LABEL[each]}
								</option>
							))}
						</select>
					</Field>
				</div>
			</div>
		</FieldForm>
	);
}

/**
 * Why an issue is blocked, who acts next and what unblocks it (ADR 0012), in one form: blocking it, and changing any
 * part later. Its status isn't touched.
 */
export function BlockEditor({
	value,
	first = "type",
	onSave,
	...trigger
}: FormTrigger & {
	readonly value: Block | null;
	/** The part it opens at. */
	readonly first?: keyof Block;
	/** The block as it is to be, and the one the person saw as the form opened (null while it isn't blocked). */
	readonly onSave: (block: Block, seen: Block | null) => void;
}): ReactElement {
	return (
		<FormPopover {...trigger} field="blocked" title="Blocked" wide>
			{(close) => <BlockForm value={value} first={first} onSave={onSave} close={close} />}
		</FormPopover>
	);
}

type BlockText = Record<keyof Block, string>;

const BLOCK_LABEL: Readonly<Record<keyof Block, string>> = {
	type: "Type",
	reason: "Reason",
	next: "Next action",
	owner: "Next by",
};

const MISSING: Readonly<Record<Exclude<keyof Block, "owner">, string>> = {
	type: "Choose what kind of block it is.",
	reason: "Say why it is blocked.",
	next: "Say what unblocks it.",
};

function BlockForm({
	value,
	first,
	onSave,
	close,
}: {
	value: Block | null;
	first: keyof Block;
	onSave: (block: Block, seen: Block | null) => void;
	close: () => void;
}): ReactElement {
	const id = useId();
	const [seen] = useState(value);
	const before: BlockText = {
		type: seen?.type ?? "",
		reason: seen?.reason ?? "",
		owner: seen?.owner ?? "",
		next: seen?.next ?? "",
	};
	const [text, setText] = useState(before);
	const [asked, setAsked] = useState(false);
	const parts = Object.keys(before) as (keyof Block)[];
	const typed = parts.some((part) => text[part] !== before[part]);
	const settle = useUnsaved(
		typed
			? typedIn(
					"Blocked",
					fieldsText(Object.fromEntries(parts.map((part) => [BLOCK_LABEL[part], text[part]]))),
				)
			: null,
	);
	// A new block says what `issue block` asks for. One in the file without a part (ADR 0012 takes it) isn't held up by it.
	const missing = (part: keyof Block): string | null =>
		asked && part !== "owner" && text[part].trim() === "" && (seen === null || seen[part] !== null)
			? MISSING[part]
			: null;
	const save = (): void => {
		setAsked(true);
		const lacks = parts.some(
			(part) =>
				part !== "owner" && text[part].trim() === "" && (seen === null || seen[part] !== null),
		);
		if (lacks) return;
		/** A part as the file will hold it: one line, or as it was when nobody changed it. */
		const line = (part: "reason" | "owner" | "next"): string | null =>
			text[part] === before[part]
				? (seen?.[part] ?? null)
				: text[part].replace(/\s+/g, " ").trim() || null;
		settle();
		close();
		onSave(
			{
				type: text.type === "" ? null : (text.type as BlockedType),
				reason: line("reason"),
				owner: line("owner"),
				next: line("next"),
			},
			seen,
		);
	};
	const input = (part: "reason" | "owner" | "next", note: string): ReactElement => (
		<Field
			id={`${id}-${part}`}
			label={BLOCK_LABEL[part]}
			problem={missing(part)}
			hint={null}
			note={note}
		>
			<input
				id={`${id}-${part}`}
				type="text"
				data-first={first === part ? "" : undefined}
				value={text[part]}
				onChange={(event) => setText({ ...text, [part]: event.target.value })}
				className={INPUT}
			/>
		</Field>
	);
	return (
		<FieldForm typed={typed} onCancel={close} onSubmit={save}>
			<Field
				id={`${id}-type`}
				label={BLOCK_LABEL.type}
				problem={missing("type")}
				hint={null}
				note={null}
			>
				<select
					id={`${id}-type`}
					data-first={first === "type" ? "" : undefined}
					value={text.type}
					onChange={(event) => setText({ ...text, type: event.target.value })}
					className={INPUT}
				>
					{/* Never a choice to go back to: core clears a type only with the block. */}
					{seen?.type == null ? (
						<option value="">{seen === null ? "Choose one" : "Type unspecified"}</option>
					) : null}
					{BLOCKED_TYPES.map((type) => (
						<option key={type} value={type}>
							{BLOCKED_TYPE_LABEL[type]}
						</option>
					))}
				</select>
			</Field>
			{input("reason", "Why it is blocked")}
			{input("next", "What unblocks it")}
			{input("owner", "Who acts next, a person or an agent; optional")}
		</FieldForm>
	);
}
