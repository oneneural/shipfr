import type { IssueListItem, ProjectListItem, ReadyIssue } from "@shipfr/contracts";
import { Link, useRouter } from "@tanstack/react-router";
import { AlertTriangle } from "lucide-react";
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import { fullTime, relativeTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { keepFocus, useShortcuts } from "../shortcuts.ts";
import { isHiddenPath, projectRef } from "../state.ts";
import { EmptyState } from "./empty-state.tsx";

/**
 * The rows of Home and My work (SHIP-299.4): one list across the page's sections, whatever project each row is in. J
 * and K (or ↓ and ↑), Home and End move the selection, Enter opens it, a click opens any. The selection is kept for
 * the page, so coming back to it (B, or the browser's Back) finds the same row selected and focused.
 */

/** Where a row goes: an issue's full page, or the projects page for a project ShipFR can't read. */
export type RowTarget =
	| { readonly kind: "issue"; readonly project: ProjectListItem; readonly ref: string }
	| { readonly kind: "projects" };

/** The ref a row opens an issue by: its readable ID, else its UID. */
export function issueTarget(
	project: ProjectListItem,
	issue: Pick<IssueListItem | ReadyIssue, "id" | "uid">,
): RowTarget {
	return { kind: "issue", project, ref: issue.id ?? issue.uid ?? "" };
}

/** The selection each page left, by its key, so coming back selects the same row. */
const remembered = new Map<string, string>();

/** The selection over a page's rows, by their keys, and the keys that move and open it. */
export function useRowSelection(
	page: string,
	keys: readonly string[],
	targets: readonly RowTarget[],
): {
	readonly selected: string | null;
	readonly rowProps: (key: string) => {
		readonly selected: boolean;
		readonly rowRef: (element: HTMLAnchorElement | null) => void;
		readonly onFocus: () => void;
	};
} {
	const router = useRouter();
	const [selected, setSelectedState] = useState<string | null>(() => remembered.get(page) ?? null);
	// The selection as the last key left it: keys pressed faster than React renders each move from the one before.
	const at = useRef(selected);
	const rows = useRef(new Map<string, HTMLAnchorElement>());
	const latest = useRef({ keys, targets });
	latest.current = { keys, targets };

	const setSelected = (key: string): void => {
		at.current = key;
		remembered.set(page, key);
		setSelectedState(key);
	};
	const select = (index: number): boolean => {
		const all = latest.current.keys;
		if (all.length === 0) return false;
		const key = all[Math.max(0, Math.min(all.length - 1, index))] as string;
		setSelected(key);
		const row = rows.current.get(key);
		row?.focus();
		row?.scrollIntoView({ block: "nearest" });
		return true;
	};
	const index = (): number => (at.current === null ? -1 : latest.current.keys.indexOf(at.current));

	// Back on the page: the row left selected takes focus again when focus fell to the page.
	const restored = useRef(false);
	const present = selected !== null && keys.includes(selected);
	useEffect(() => {
		if (restored.current || !present || selected === null) return;
		restored.current = true;
		const active = document.activeElement;
		if (active === null || active === document.body || active.tagName === "MAIN") {
			rows.current.get(selected)?.focus({ preventScroll: false });
		}
	}, [present, selected]);

	useShortcuts({
		"list.down": () => select(index() + 1),
		"list.up": () => select(index() === -1 ? 0 : index() - 1),
		"list.first": () => select(0),
		"list.last": () => select(latest.current.keys.length - 1),
		"list.open": () => {
			const i = index();
			const target = i === -1 ? undefined : latest.current.targets[i];
			if (target === undefined) return false;
			void router.navigate(targetLink(target)).then(keepFocus);
			return true;
		},
	});

	return {
		selected,
		rowProps: (key) => ({
			// With nothing selected yet, the first row is the one Tab reaches.
			selected: key === selected,
			rowRef: (element) => {
				if (element === null) rows.current.delete(key);
				else rows.current.set(key, element);
			},
			onFocus: () => setSelected(key),
		}),
	};
}

function targetLink(target: RowTarget) {
	return target.kind === "projects"
		? ({ to: "/projects" } as const)
		: ({
				to: "/projects/$ref/issues/$issue",
				params: { ref: projectRef(target.project), issue: target.ref },
			} as const);
}

/** One row: what it is (icon, ID, title), where (its project), why it is here, and when. */
export function WorkRow({
	target,
	selected,
	tabbable,
	rowRef,
	onFocus,
	icon,
	id,
	title,
	project,
	detail,
	time,
	now,
	extra,
	data,
}: {
	target: RowTarget;
	selected: boolean;
	/** Whether Tab reaches it: the selected row, else the page's first. */
	tabbable: boolean;
	rowRef: (element: HTMLAnchorElement | null) => void;
	onFocus: () => void;
	icon: ReactNode;
	id: string | null;
	title: string;
	project: ProjectListItem;
	detail?: ReactNode;
	time: string | null;
	now: number;
	/** What the row shows before its project: priority, claim. */
	extra?: ReactNode;
	data?: Readonly<Record<`data-${string}`, string>>;
}): ReactElement {
	return (
		<li className="border-b border-border/60">
			<Link
				{...targetLink(target)}
				ref={rowRef}
				tabIndex={tabbable ? 0 : -1}
				data-selected={selected ? "" : undefined}
				data-row={id ?? title}
				onFocus={onFocus}
				{...data}
				className={cn(
					"flex h-10 items-center gap-3 px-6 text-sm outline-none transition-colors duration-100 ease-out",
					"hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring",
					selected && "bg-muted",
				)}
			>
				<span className="flex w-4 shrink-0 justify-center">{icon}</span>
				{id === null ? null : (
					<span className="w-20 shrink-0 truncate font-mono text-muted-foreground text-xs tabular-nums">
						{id}
					</span>
				)}
				<span className="min-w-0 shrink truncate">{title}</span>
				{detail === undefined ? null : (
					<span
						data-row-detail=""
						className="min-w-0 flex-1 truncate text-muted-foreground text-xs"
					>
						{detail}
					</span>
				)}
				{detail === undefined ? <span className="flex-1" /> : null}
				{extra}
				<span
					data-row-project=""
					className="w-14 shrink-0 truncate text-right font-mono text-muted-foreground text-xs"
					title={project.name ?? undefined}
				>
					{project.key ?? project.name}
				</span>
				<span className="w-12 shrink-0 text-right text-muted-foreground text-xs tabular-nums">
					{time === null ? null : (
						<time dateTime={time} title={fullTime(time)}>
							{relativeTime(time, now)}
						</time>
					)}
				</span>
			</Link>
		</li>
	);
}

/** A section of rows under its heading, with its count; what would appear, and how, when it has none. */
export function WorkSection({
	id,
	title,
	count,
	empty,
	emptyTitle,
	emptyAction,
	more,
	failed = [],
	children,
}: {
	id: string;
	title: string;
	/** How many it holds in all; null while unknown. */
	count: number | null;
	/** Said when it holds none: one sentence on what shows here (ADR 0034), under `emptyTitle`. */
	empty: ReactNode;
	/** With `empty`: what is missing, in a few words, such as "Nothing needs you". */
	emptyTitle?: string;
	/** With `empty`: the next step, a link or a command. */
	emptyAction?: ReactNode;
	/** Said under the rows when there are more than shown. */
	more?: ReactNode;
	/** Reads that failed for this section, each with its project: said first, so a failure never reads as empty. */
	failed?: readonly { readonly project: ProjectListItem; readonly message: string }[];
	children: ReactNode;
}): ReactElement {
	const headingId = `section-${id}`;
	return (
		<section aria-labelledby={headingId} data-section={id} className="pb-6">
			<h2
				id={headingId}
				className="flex h-9 items-center gap-2 border-b px-6 font-medium text-muted-foreground text-xs"
			>
				{title}
				{count === null ? null : (
					<span data-section-count="" className="tabular-nums">
						{count}
					</span>
				)}
			</h2>
			{failed.length === 0 ? null : (
				<ul data-section-failed="" className="px-6 pt-3 text-sm">
					{failed.map(({ project, message }) => (
						<li key={project.uid} className="flex items-start gap-2 text-destructive">
							<AlertTriangle
								className="mt-0.5 size-3.5 shrink-0"
								strokeWidth={1.5}
								aria-hidden="true"
							/>
							<span>
								{project.name ??
									project.key ??
									(isHiddenPath(project.path) ? project.uid : project.path)}{" "}
								can't be read here: {message}
							</span>
						</li>
					))}
				</ul>
			)}
			{count === 0 && failed.length === 0 ? (
				<div data-section-empty="" className="px-6 py-4">
					<EmptyState
						name={`section-${id}`}
						variant="section"
						{...(emptyTitle === undefined ? {} : { title: emptyTitle })}
						sentence={empty}
					>
						{emptyAction}
					</EmptyState>
				</div>
			) : (
				<ul aria-labelledby={headingId}>{children}</ul>
			)}
			{more === undefined ? null : (
				<p className="px-6 pt-2 text-muted-foreground text-xs">{more}</p>
			)}
		</section>
	);
}
