import type { MilestoneSummary } from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { type ReactElement, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { docsQuery, issuesQuery, projectsQuery } from "../api.ts";
import {
	type Found,
	type FoundList,
	findDocuments,
	findIssues,
	findMilestones,
	otherProjectOf,
} from "../finding.ts";
import { projectName } from "../state.ts";
import { type Arriving, PickerPopover, useSeenAtOpen } from "./edit-fields.tsx";
import { StatusIcon } from "./status-icon.tsx";

/** What every picker here needs, whatever it finds. */
interface PickerProps {
	/** What it edits, as `data-edit` and `data-picker` name it. */
	readonly field: string;
	/** The trigger's accessible name: the field and the value it shows. */
	readonly name: string;
	/** The search field's accessible name. */
	readonly label: string;
	readonly placeholder: string;
	readonly trigger: ReactNode;
	/** Its value is a link: the picker is a small button beside it. */
	readonly beside?: boolean;
	readonly arriving?: Arriving | undefined;
}

/**
 * A picker that finds one of many by what is typed (SHIP-430.1): an issue, a milestone or a document. Focus stays in the
 * field; the arrow keys move the mark, Enter takes the marked one, and nothing is marked until something is typed or an
 * arrow is pressed, so Enter alone changes nothing.
 */
function FindPicker({
	found,
	query,
	onQuery,
	current = null,
	none,
	onPick,
	onOpenChange,
	...picker
}: PickerProps & {
	readonly found: FoundList;
	readonly query: string;
	readonly onQuery: (query: string) => void;
	/** The value set now, marked where it is listed. */
	readonly current?: string | null;
	/** What clears it says, for a field that can be cleared here and has a value. */
	readonly none?: string | undefined;
	/** The choice's key; null clears. */
	readonly onPick: (key: string | null) => void;
	readonly onOpenChange: (open: boolean) => void;
}): ReactElement {
	const id = useId();
	const list = useRef<HTMLDivElement>(null);
	const [marked, setMarked] = useState<string | null>(null);
	const typed = query.trim() !== "";
	const rows: readonly { readonly key: string; readonly option: Found | null }[] = [
		...(none === undefined || typed ? [] : [{ key: "", option: null }]),
		...found.options.map((option) => ({ key: option.key, option })),
	];
	const at = rows.findIndex(({ key }) => key === marked);
	const active = at === -1 ? (typed ? rows[0] : undefined) : rows[at];
	const rowId = (key: string): string => `${id}-${rows.findIndex((row) => row.key === key)}`;
	const activeId = active === undefined ? undefined : rowId(active.key);
	useEffect(() => {
		if (activeId === undefined) return;
		list.current?.querySelector(`[id="${activeId}"]`)?.scrollIntoView({ block: "nearest" });
	}, [activeId]);
	const step = (by: 1 | -1): void => {
		if (rows.length === 0) return;
		const from = active === undefined ? (by === 1 ? -1 : rows.length) : rows.indexOf(active);
		setMarked(rows[(from + by + rows.length) % rows.length]?.key ?? null);
	};
	const more = found.total - found.options.length;
	const said =
		found.note ??
		(rows.length === 0 ? "Nothing matches." : more > 0 ? `${more} more: type to find one.` : null);
	return (
		<PickerPopover
			{...picker}
			wide
			query={query}
			onQuery={(next) => {
				setMarked(null);
				onQuery(next);
			}}
			onOpenChange={(open) => {
				setMarked(null);
				onOpenChange(open);
			}}
			combobox={{
				listId: `${id}-list`,
				activeId,
				onKey: (key) => {
					if (key !== "ArrowDown" && key !== "ArrowUp") return false;
					step(key === "ArrowDown" ? 1 : -1);
					return true;
				},
			}}
			onEnter={() => {
				if (active === undefined) return false;
				onPick(active.option?.key ?? null);
				return true;
			}}
		>
			{(close) => (
				<>
					<div ref={list} id={`${id}-list`} role="listbox" aria-label={picker.label}>
						{rows.map(({ key, option }) => (
							// biome-ignore lint/a11y/useFocusableInteractive: the field keeps focus and names the marked choice (aria-activedescendant), as a combobox does.
							// biome-ignore lint/a11y/useKeyWithClickEvents: the field's keys choose it (Enter); the click is for the pointer.
							<div
								key={key}
								id={rowId(key)}
								role="option"
								aria-selected={active?.key === key}
								data-option={option?.id ?? key}
								data-current={option !== null && key === current ? "" : undefined}
								title={option?.detail == null ? undefined : `${option.title} (${option.detail})`}
								// Focus stays in the field, so the keys go on working after a press that slid off.
								onMouseDown={(event) => event.preventDefault()}
								onPointerMove={active?.key === key ? undefined : () => setMarked(key)}
								onClick={() => {
									close();
									onPick(option?.key ?? null);
								}}
								className="flex min-h-8 cursor-default items-center gap-2 rounded-sm px-2 text-sm aria-selected:item-highlight"
							>
								{option === null ? (
									<span className="text-muted-foreground">{none}</span>
								) : (
									<Choice option={option} current={key === current} />
								)}
							</div>
						))}
					</div>
					{said === null ? null : (
						<p role="status" className="px-2 py-1.5 text-muted-foreground text-xs">
							{said}
						</p>
					)}
				</>
			)}
		</PickerPopover>
	);
}

function Choice({ option, current }: { option: Found; current: boolean }): ReactElement {
	const { id, title, detail, status } = option;
	return (
		<>
			{status === null ? null : <StatusIcon status={status.slug} state={status} />}
			{id === null ? null : (
				<span className="shrink-0 font-mono text-muted-foreground text-xs">{id}</span>
			)}
			<span className="min-w-0 flex-1 truncate">{title}</span>
			{detail === null ? null : (
				<span className="max-w-[40%] shrink-0 truncate text-muted-foreground text-xs">
					{detail}
				</span>
			)}
			{current ? (
				<Check className="size-4 shrink-0" strokeWidth={1.5} role="img" aria-label="Set now" />
			) : null}
		</>
	);
}

/**
 * Finds an issue by its ID or words of its title. With `across`, another registered project's too, once its key is
 * typed (`WEB-`): core takes a parent only from the issue's own project.
 */
export function IssuePicker({
	projectUid,
	value = null,
	none,
	left,
	across = false,
	onPick,
	...picker
}: PickerProps & {
	readonly projectUid: string;
	/** The UID of the issue it is set to, for a field that holds one. */
	readonly value?: string | null;
	readonly none?: string;
	/** The UIDs of issues it doesn't offer: the issue itself, and those named already. */
	readonly left: readonly string[];
	readonly across?: boolean;
	/** The issue picked, by UID or ID (null clears), and what the field was set to when the picker opened. */
	readonly onPick: (ref: string | null, seen: string | null) => void;
}): ReactElement {
	const [open, setOpen] = useState(picker.arriving !== undefined);
	const [query, setQuery] = useState("");
	const opened = useSeenAtOpen(value);
	const projects = useQuery(projectsQuery).data?.projects ?? [];
	const other = open && across ? otherProjectOf(query, projects, projectUid) : null;
	const list = useQuery({ ...issuesQuery(other?.uid ?? projectUid), enabled: open }).data;
	return (
		<FindPicker
			{...picker}
			found={
				open
					? findIssues(list, query, left, other === null ? null : projectName(other))
					: { options: [], total: 0, note: null }
			}
			query={query}
			onQuery={setQuery}
			current={value}
			none={value === null ? undefined : none}
			onOpenChange={(next) => {
				opened.onOpenChange(next);
				setOpen(next);
			}}
			onPick={(ref) => {
				if (ref !== opened.seen()) onPick(ref, opened.seen());
			}}
		/>
	);
}

/** Finds a milestone of the project by its ID or words of its title, open ones first. */
export function MilestonePicker({
	milestones,
	value,
	onPick,
	...picker
}: PickerProps & {
	readonly milestones: readonly MilestoneSummary[] | undefined;
	readonly value: string | null;
	/** The milestone's UID picked (null clears), and the one the person saw when the picker opened. */
	readonly onPick: (uid: string | null, seen: string | null) => void;
}): ReactElement {
	const [query, setQuery] = useState("");
	const opened = useSeenAtOpen(value);
	return (
		<FindPicker
			{...picker}
			found={findMilestones(milestones, query)}
			query={query}
			onQuery={setQuery}
			current={value}
			none={value === null ? undefined : "No milestone"}
			onOpenChange={opened.onOpenChange}
			onPick={(uid) => {
				if (uid !== opened.seen()) onPick(uid, opened.seen());
			}}
		/>
	);
}

/** Finds a document of the project by its title, record ID or path. The project's documents are read as it opens. */
export function DocumentPicker({
	projectUid,
	left,
	onPick,
	...picker
}: PickerProps & {
	readonly projectUid: string;
	/** The paths it doesn't offer: those linked already. */
	readonly left: readonly string[];
	readonly onPick: (path: string) => void;
}): ReactElement {
	const [open, setOpen] = useState(picker.arriving !== undefined);
	const [query, setQuery] = useState("");
	const docs = useQuery({ ...docsQuery(projectUid), enabled: open });
	return (
		<FindPicker
			{...picker}
			found={
				open
					? findDocuments(docs.data, query, left, docs.isError)
					: { options: [], total: 0, note: null }
			}
			query={query}
			onQuery={setQuery}
			onOpenChange={setOpen}
			onPick={(path) => {
				if (path !== null) onPick(path);
			}}
		/>
	);
}
