import type { IssueStatus, WorkflowState } from "@shipfr/contracts";
import { ListFilter, X } from "lucide-react";
import type { ReactElement } from "react";
import { type IssueFilter, isFiltered, NO_FILTER, toggleState } from "../issues.ts";
import { statusLabel } from "../statuses.ts";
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
	MenuTrigger,
} from "./ui/menu.tsx";

type BlockedChoice = "any" | "blocked" | "not_blocked";

const BLOCKED_CHOICES: readonly { value: BlockedChoice; label: string }[] = [
	{ value: "any", label: "Blocked or not" },
	{ value: "blocked", label: "Blocked" },
	{ value: "not_blocked", label: "Not blocked" },
];

function choiceOf(blocked: boolean | null): BlockedChoice {
	return blocked === null ? "any" : blocked ? "blocked" : "not_blocked";
}

function blockedOf(choice: BlockedChoice): boolean | null {
	return choice === "any" ? null : choice === "blocked";
}

/**
 * The list's filter (F): the project's states in workflow order, each with its count, and blocked or not. What is on
 * shows beside it as chips that each take one part away, and Clear takes all.
 */
export function IssueFilterMenu({
	states,
	counts,
	filter,
	onChange,
	open,
	onOpenChange,
}: {
	/** The project's states, in workflow order. */
	states: readonly WorkflowState[];
	counts: ReadonlyMap<IssueStatus, number>;
	filter: IssueFilter;
	onChange: (filter: IssueFilter) => void;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement {
	const on = isFiltered(filter);
	return (
		<div className="flex min-w-0 flex-wrap items-center gap-2">
			<Menu open={open} onOpenChange={onOpenChange}>
				<MenuTrigger
					data-issue-filter=""
					aria-keyshortcuts="F"
					className="flex h-7 items-center gap-1.5 rounded-md border px-2 text-muted-foreground text-xs outline-none transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:outline-offset-2 data-popup-open:bg-muted data-popup-open:text-foreground"
				>
					<ListFilter className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
					Filter
					<Kbd>F</Kbd>
				</MenuTrigger>
				<MenuContent className="min-w-56">
					<MenuLabel>State</MenuLabel>
					{states.map((state) => (
						<MenuCheckboxItem
							key={state.slug}
							data-filter-state={state.slug}
							checked={filter.states.includes(state.slug)}
							onCheckedChange={() => onChange(toggleState(filter, state.slug))}
						>
							<StatusIcon status={state.slug} />
							<span className="flex-1">{state.label}</span>
							<span className="text-muted-foreground text-xs tabular-nums">
								{counts.get(state.slug) ?? 0}
							</span>
						</MenuCheckboxItem>
					))}
					<MenuSeparator />
					<MenuLabel>Blocked</MenuLabel>
					<MenuRadioGroup
						value={choiceOf(filter.blocked)}
						onValueChange={(value: BlockedChoice) =>
							onChange({ ...filter, blocked: blockedOf(value) })
						}
					>
						{BLOCKED_CHOICES.map((choice) => (
							<MenuRadioItem
								key={choice.value}
								value={choice.value}
								closeOnClick={false}
								data-filter-blocked={choice.value}
							>
								{choice.label}
							</MenuRadioItem>
						))}
					</MenuRadioGroup>
				</MenuContent>
			</Menu>
			{filter.states.length === 0 ? null : (
				<Chip
					label={`State: ${filter.states.map((slug) => statusLabel(slug, states)).join(", ")}`}
					onRemove={() => onChange({ ...filter, states: [] })}
				/>
			)}
			{filter.blocked === null ? null : (
				<Chip
					label={filter.blocked ? "Blocked" : "Not blocked"}
					onRemove={() => onChange({ ...filter, blocked: null })}
				/>
			)}
			{on ? (
				<button
					type="button"
					onClick={() => onChange(NO_FILTER)}
					className="rounded-sm px-1 text-muted-foreground text-xs underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
				>
					Clear
				</button>
			) : null}
		</div>
	);
}

function Chip({ label, onRemove }: { label: string; onRemove: () => void }): ReactElement {
	return (
		<span
			data-filter-chip=""
			className="flex h-7 min-w-0 items-center gap-1 rounded-md bg-muted pr-0.5 pl-2 text-xs"
		>
			<span className="truncate">{label}</span>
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
