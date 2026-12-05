import type { SearchFacet, SearchKind, SearchResult } from "@shipfr/contracts";
import { ListFilter } from "lucide-react";
import { type ReactElement, useRef } from "react";
import {
	type FilterParam,
	filtersOf,
	hasFilters,
	type SearchParams,
	withFilter,
} from "../search.ts";
import { Chip, Count, FILTER_TRIGGER, FieldMenu } from "./issue-filter.tsx";
import { StatusIcon } from "./status-icon.tsx";
import {
	Menu,
	MenuCheckboxItem,
	MenuContent,
	MenuLabel,
	MenuSeparator,
	MenuTrigger,
} from "./ui/menu.tsx";

const KIND_LABEL: Readonly<Record<SearchKind, string>> = {
	issue: "Issues",
	document: "Documents",
	comment: "Comments",
};

const FIELD_LABEL: Readonly<Record<FilterParam, string>> = {
	kind: "Kind",
	status: "State",
	type: "Type",
	label: "Label",
	assignee: "Assignee",
	claimed_by: "Claimed by",
};

/**
 * The search view's filter (SHIP-311.2), the issue list's menu and chips: Kind with the matches of each kind, then
 * State, Type, Label, Assignee and Claimed by with the values the matches have and their counts. Each choice changes
 * the URL (`onChange`), so a reload, Back or a shared link gives the same results. Labels add up (all must match);
 * the other fields hold one value, and choosing another replaces it.
 */
export function SearchFilterMenu({
	params,
	result,
	onChange,
}: {
	params: SearchParams;
	/** The last answer, for the counts and values; undefined before the first. */
	result: SearchResult | undefined;
	onChange: (params: SearchParams) => void;
}): ReactElement {
	const filters = filtersOf(params);
	const facets = result?.facets;
	const trigger = useRef<HTMLButtonElement>(null);
	const statusText = (slug: string): string =>
		facets?.status.find((each) => each.value === slug)?.label ?? slug;
	const chips: readonly { key: FilterParam; label: string }[] = [
		...(filters.kind === undefined
			? []
			: [
					{
						key: "kind" as const,
						label: `${FIELD_LABEL.kind}: ${filters.kind.map((kind) => KIND_LABEL[kind]).join(", ")}`,
					},
				]),
		...(filters.status === undefined
			? []
			: [
					{ key: "status" as const, label: `${FIELD_LABEL.status}: ${statusText(filters.status)}` },
				]),
		...(["type", "label", "assignee", "claimed_by"] as const).flatMap((key) => {
			const value = filters[key];
			if (value === undefined) return [];
			return [
				{
					key,
					label: `${FIELD_LABEL[key]}: ${Array.isArray(value) ? value.join(", ") : value}`,
				},
			];
		}),
	];
	const toggle = (key: FilterParam, value: string): void =>
		onChange(withFilter(params, key, value));
	const chosen = (key: FilterParam, value: string): boolean => {
		const on = filters[key];
		if (on === undefined) return false;
		const values: readonly string[] = Array.isArray(on) ? on : [on as string];
		return values.some((each) => each.toLowerCase() === value.toLowerCase());
	};
	const values = (key: Exclude<FilterParam, "kind" | "status">, list: readonly SearchFacet[]) => {
		// What is on stays offered, even when no match has it now, so it can be taken off here too.
		const on = filters[key];
		const extra = (on === undefined ? [] : Array.isArray(on) ? on : [on as string]).filter(
			(value) => !list.some((each) => each.value.toLowerCase() === value.toLowerCase()),
		);
		const all = [...list, ...extra.map((value) => ({ value, count: 0 }))];
		if (all.length === 0) return <MenuLabel>Nothing to filter by</MenuLabel>;
		return all.map(({ value, count }) => (
			<MenuCheckboxItem
				key={value}
				data-filter-value={`${key}:${value}`}
				checked={chosen(key, value)}
				onCheckedChange={() => toggle(key, value)}
			>
				<span className="flex-1 truncate">{value}</span>
				<Count n={count} />
			</MenuCheckboxItem>
		));
	};

	return (
		<div className="flex flex-wrap items-center gap-2" data-search-filters="">
			<Menu>
				<MenuTrigger ref={trigger} data-search-filter="" className={FILTER_TRIGGER}>
					<ListFilter className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
					Filter
				</MenuTrigger>
				<MenuContent className="min-w-44">
					<FieldMenu field="kind" label={FIELD_LABEL.kind}>
						{(["issue", "document", "comment"] as const).map((kind) => (
							<MenuCheckboxItem
								key={kind}
								data-filter-value={`kind:${kind}`}
								checked={chosen("kind", kind)}
								onCheckedChange={() => toggle("kind", kind)}
							>
								<span className="flex-1">{KIND_LABEL[kind]}</span>
								<Count n={result?.kinds?.[kind] ?? 0} />
							</MenuCheckboxItem>
						))}
					</FieldMenu>
					<MenuSeparator />
					<FieldMenu field="status" label={FIELD_LABEL.status}>
						{(facets?.status ?? []).length === 0 && filters.status === undefined ? (
							<MenuLabel>Nothing to filter by</MenuLabel>
						) : (
							[
								...(facets?.status ?? []),
								...(filters.status === undefined ||
								(facets?.status ?? []).some(
									(each) => each.value.toLowerCase() === filters.status?.toLowerCase(),
								)
									? []
									: [{ value: filters.status, count: 0, label: null, category: null }]),
							].map((each) => (
								<MenuCheckboxItem
									key={each.value}
									data-filter-value={`status:${each.value}`}
									checked={chosen("status", each.value)}
									onCheckedChange={() => toggle("status", each.value)}
								>
									<StatusIcon
										status={each.value}
										state={
											each.label === null || each.category === null
												? null
												: { label: each.label, category: each.category }
										}
									/>
									<span className="flex-1 truncate">{each.label ?? each.value}</span>
									<Count n={each.count} />
								</MenuCheckboxItem>
							))
						)}
					</FieldMenu>
					<FieldMenu field="type" label={FIELD_LABEL.type}>
						{values("type", facets?.type ?? [])}
					</FieldMenu>
					<FieldMenu field="label" label={FIELD_LABEL.label}>
						{values("label", facets?.label ?? [])}
					</FieldMenu>
					<FieldMenu field="assignee" label={FIELD_LABEL.assignee}>
						{values("assignee", facets?.assignee ?? [])}
					</FieldMenu>
					<FieldMenu field="claimed_by" label={FIELD_LABEL.claimed_by}>
						{values("claimed_by", facets?.claimed_by ?? [])}
					</FieldMenu>
				</MenuContent>
			</Menu>
			{chips.map((chip) => (
				<Chip
					key={chip.key}
					field={chip.key}
					label={chip.label}
					onRemove={() => {
						onChange(withFilter(params, chip.key, null));
						trigger.current?.focus();
					}}
				/>
			))}
			{hasFilters(params) ? (
				<button
					type="button"
					data-filter-clear=""
					onClick={() => {
						let next = params;
						for (const chip of chips) next = withFilter(next, chip.key, null);
						onChange(next);
						trigger.current?.focus();
					}}
					className="rounded-sm px-1 text-muted-foreground text-xs underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
				>
					Clear
				</button>
			) : null}
		</div>
	);
}
