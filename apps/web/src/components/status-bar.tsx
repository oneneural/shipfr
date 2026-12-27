import type { ProjectSummary } from "@shipfr/contracts";
import { useIsFetching, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Check, Circle, UserRound, X } from "lucide-react";
import { type ReactElement, type ReactNode, useEffect, useState } from "react";
import { indexStatusQuery, issuesQuery, liveClaimsQuery } from "../api.ts";
import { AGENTS_HREF } from "../commands.ts";
import { activeHolders, activeLabel, agentsLabel, heldIssues } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useNow } from "../lib/hooks.ts";
import { stepText } from "../next-step.ts";
import { usePrivateMode } from "../private-cookies.ts";
import {
	dismissFailure,
	resolveConflict,
	SAVED_MS,
	type SaveConflict,
	saveAnnouncement,
	saveLabel,
	saveShown,
	useSaves,
} from "../saves.ts";
import { indexLabel } from "../search.ts";
import { type Connection, projectRef } from "../state.ts";
import { useAnyUnsaved } from "../unsaved.ts";
import { CodedText } from "./hint.tsx";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "./ui/popover.tsx";

const CONNECTION: Readonly<Record<Connection, { label: string; dot: string }>> = {
	connecting: { label: "Connecting…", dot: "bg-muted-foreground" },
	live: { label: "Live", dot: "bg-status-done" },
	reconnecting: { label: "Reconnecting…", dot: "bg-status-progress" },
	stopped: { label: "Service stopped", dot: "bg-destructive" },
};

/** A small button in the bar: at least 24 px tall, as every hit target (design guide). */
const BAR_BUTTON =
	"-mx-1.5 flex h-6 items-center gap-1.5 rounded-sm px-1.5 outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid data-popup-open:bg-muted";

/**
 * The home of "is everything OK?" (design guide, wireframe 04): local mode, the live connection, the agents working in
 * the project in view (or the workspace's agents outside one), the search index's state, whether the browser's own writes saved and any conflict waiting, and
 * how many projects are registered (SHIP-289.7).
 */
export function StatusBar({
	connection,
	projects,
	current,
}: {
	connection: Connection;
	projects: readonly ProjectSummary[] | undefined;
	/** The project in view, whose agents the bar shows; none outside a project. */
	current: ProjectSummary | undefined;
}): ReactElement {
	const { label, dot } = CONNECTION[connection];
	return (
		<footer
			className={cn(
				"flex h-7 shrink-0 items-center gap-4 border-t px-4 text-muted-foreground text-xs transition-colors duration-200 max-sm:gap-3 max-sm:overflow-x-clip max-sm:whitespace-nowrap",
				connection === "reconnecting" && "bg-status-progress/10",
			)}
		>
			<WideOnly>
				<span className="flex items-center gap-1.5">
					<Circle className="size-3" strokeWidth={1.5} aria-hidden="true" />
					Local
				</span>
				<Divider />
			</WideOnly>
			<span className="flex items-center gap-1.5" role="status">
				<span
					className={cn(
						"size-1.5 rounded-full",
						dot,
						connection === "live" && "motion-safe:animate-pulse [animation-duration:2s]",
					)}
					aria-hidden="true"
				/>
				{label}
			</span>
			<Divider />
			<Agents project={current} />
			<Divider />
			<WideOnly>
				<IndexState />
				<Divider />
			</WideOnly>
			<SaveState connection={connection} />
			<Conflicts projects={projects} />
			<PrivateMemoryOnly />
			{projects === undefined ? null : (
				<WideOnly>
					<Divider />
					<span className="tabular-nums">
						{projects.length === 1 ? "1 project" : `${projects.length} projects`}
					</span>
				</WideOnly>
			)}
		</footer>
	);
}

/**
 * Says, while it lasts, that the names you go by and your recent lists are kept for this page only: the browser key
 * couldn't be had, or this address can't seal cookies (ADR 0033). Nothing when they are sealed as usual.
 */
function PrivateMemoryOnly(): ReactElement | null {
	const mode = usePrivateMode();
	if (mode.kind !== "memory") return null;
	return (
		<>
			<Divider />
			<span
				data-private-memory=""
				title={mode.why}
				className={cn("flex items-center gap-1.5", TONE.warn)}
			>
				<AlertTriangle className="size-3" strokeWidth={1.5} aria-hidden="true" />
				Preferences kept for this page only
			</span>
		</>
	);
}

/** Parts a phone's width has no room for: the connection, the agents and the saves stay (SHIP-347.2). */
function WideOnly({ children }: { children: ReactNode }): ReactElement {
	return <span className="contents max-sm:hidden">{children}</span>;
}

function Divider(): ReactElement {
	return <span className="h-3 w-px shrink-0 bg-border" aria-hidden="true" />;
}

const TONE = { ok: "", warn: "text-status-progress", error: "text-destructive" } as const;

/** The index as wireframe 04 shows it ("Index up to date"), read from `indexStatus` and the searches running. */
function IndexState(): ReactElement {
	const status = useQuery(indexStatusQuery);
	const searching = useIsFetching({ queryKey: ["search"] }) > 0;
	if (status.data === undefined) {
		return (
			<span data-index-state="" title={status.isError ? status.error.message : undefined}>
				{status.isError ? "Index state unknown" : "Index…"}
			</span>
		);
	}
	const { label, detail, tone } = indexLabel(status.data, searching);
	return (
		<span
			data-index-state=""
			title={detail}
			className={cn("flex items-center gap-1.5", TONE[tone])}
		>
			{tone === "ok" ? null : (
				<AlertTriangle className="size-3" strokeWidth={1.5} aria-hidden="true" />
			)}
			{label}
		</span>
	);
}

/**
 * Whether the browser's writes saved (`saves.ts`): Saving… until ShipFR answers, then Saved with a check that rests as
 * All saved, or as Unsaved text while the page holds one that isn't; Not saved with the reason when one fails; and, while the page isn't connected, how many changes wait. A
 * screen reader hears each change once, politely.
 */
function SaveState({ connection }: { connection: Connection }): ReactElement {
	const saves = useSaves();
	const now = useSavedClock(saves.savedAt);
	const shown = saveShown(saves, connection, now, useAnyUnsaved());
	const failed = shown.kind === "failed" || shown.kind === "lost";
	return (
		<span className="flex min-w-0 items-center gap-1.5">
			<span role="status" className="sr-only">
				{saveAnnouncement(shown, saves)}
			</span>
			<span
				data-save-state={shown.kind}
				aria-hidden="true"
				title={failed ? stepText(shown.message) : undefined}
				className={cn(
					"flex min-w-0 items-center gap-1.5",
					failed && "text-destructive",
					shown.kind === "waiting" && "text-status-progress",
				)}
			>
				{shown.kind === "saved" ? (
					<Check
						className="size-3 shrink-0 motion-safe:animate-in motion-safe:fade-in"
						strokeWidth={2}
					/>
				) : failed || shown.kind === "waiting" ? (
					<AlertTriangle className="size-3 shrink-0" strokeWidth={1.5} />
				) : null}
				<span className="shrink-0">{saveLabel(shown)}</span>
				{failed ? (
					<span data-save-reason="" className="max-w-96 truncate">
						<CodedText text={shown.message} copy={false} />
					</span>
				) : null}
			</span>
			{failed ? (
				<button
					type="button"
					data-save-dismiss=""
					aria-label="Dismiss"
					onClick={dismissFailure}
					className="flex size-6 items-center justify-center rounded-sm outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
				>
					<X className="size-3" strokeWidth={1.5} aria-hidden="true" />
				</button>
			) : null}
		</span>
	);
}

/** The time now while "Saved" shows, and once more as it rests as "All saved". */
function useSavedClock(savedAt: number | null): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		setNow(Date.now());
		if (savedAt === null) return;
		const left = savedAt + SAVED_MS - Date.now();
		if (left <= 0) return;
		const timer = setTimeout(() => setNow(Date.now()), left);
		return () => clearTimeout(timer);
	}, [savedAt]);
	return now;
}

/**
 * The writes refused because their issue changed since the page read it (SHIP-289.7): one names its issue, more give
 * their count. Each leads to its issue and can be dismissed. A field's conflict also goes when it is settled on the
 * issue; a move's or a tick's goes when its issue is opened from here.
 */
function Conflicts({
	projects,
}: {
	projects: readonly ProjectSummary[] | undefined;
}): ReactElement | null {
	const { conflicts } = useSaves();
	const [open, setOpen] = useState(false);
	if (conflicts.length === 0) return null;
	const only = conflicts.length === 1 ? conflicts[0] : undefined;
	return (
		<>
			<Divider />
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger
					data-conflicts={conflicts.length}
					className={cn(BAR_BUTTON, "text-destructive hover:text-destructive")}
				>
					<AlertTriangle className="size-3" strokeWidth={1.5} aria-hidden="true" />
					{only === undefined ? `${conflicts.length} conflicts` : `Conflict · ${only.issue}`}
				</PopoverTrigger>
				<PopoverContent side="top" align="end" className="w-96" data-conflict-list="">
					<PopoverTitle className="mb-2 font-medium text-sm">
						Changed since this page read them
					</PopoverTitle>
					<ul className="flex flex-col gap-2">
						{conflicts.map((conflict) => (
							<ConflictItem
								key={conflict.key}
								conflict={conflict}
								projectRef={projectRefOf(projects, conflict.projectUid)}
								onOpen={() => {
									setOpen(false);
									if (conflict.field === null) resolveConflict(conflict.key);
								}}
							/>
						))}
					</ul>
				</PopoverContent>
			</Popover>
		</>
	);
}

function projectRefOf(projects: readonly ProjectSummary[] | undefined, uid: string): string {
	const project = projects?.find((each) => each.uid === uid);
	return project === undefined ? uid : projectRef(project);
}

function ConflictItem({
	conflict,
	projectRef: ref,
	onOpen,
}: {
	conflict: SaveConflict;
	projectRef: string;
	onOpen: () => void;
}): ReactElement {
	const open = {
		onClick: onOpen,
		"data-conflict-open": "",
		className:
			"shrink-0 rounded-sm px-1.5 py-0.5 font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid",
		children: `Open ${conflict.issue}`,
	};
	return (
		<li data-conflict-item={conflict.issue} className="flex items-start gap-2">
			<p className="min-w-0 flex-1 text-muted-foreground">
				{conflict.message}
				{conflict.field === null ? null : " Keep yours or take theirs on the issue."}
			</p>
			{conflict.record === "milestone" ? (
				<Link
					to="/projects/$ref/milestones/$milestone"
					params={{ ref, milestone: conflict.issue }}
					{...open}
				/>
			) : (
				<Link to="/projects/$ref/issues/$issue" params={{ ref, issue: conflict.issue }} {...open} />
			)}
			<button
				type="button"
				data-conflict-dismiss=""
				aria-label={`Dismiss ${conflict.issue}'s conflict`}
				title={conflict.field === null ? "Dismiss" : "Dismiss, keeping the file as it is"}
				onClick={() => resolveConflict(conflict.key)}
				className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
			>
				<X className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
			</button>
		</li>
	);
}

/**
 * Who works in the project in view (wireframe 04's "2 agents active"): the holders of its live claims, from the issue
 * list the views read too, so it comes and goes live with the claim events, and a lease that ends goes by this browser's
 * clock. Outside a project, the distinct holders of every registered project's live claims, from one read of the
 * runtime store that reads no issue file (`listLiveClaims`, ADR 0031), so the projects page still reads a row's issues
 * only once it comes near the view. A link to the agents view (SHIP-314.1), which lists who is active with their work and heartbeats, and holds
 * Reset claims…; it reads nothing more and writes nothing.
 */
function Agents({ project }: { project: ProjectSummary | undefined }): ReactElement {
	return project === undefined ? <WorkspaceAgents /> : <ProjectAgents project={project} />;
}

function ProjectAgents({ project }: { project: ProjectSummary }): ReactElement {
	const issues = useQuery(issuesQuery(project.uid)).data?.issues;
	const now = useNow(15_000);
	const held = heldIssues(issues ?? [], now);
	return (
		<Link
			to="/projects/$ref/agents"
			params={{ ref: projectRef(project) }}
			data-agents={held.length}
			title={`Open the agents of ${projectRef(project)}`}
			className={BAR_BUTTON}
		>
			<UserRound className="size-3" strokeWidth={1.5} aria-hidden="true" />
			{issues === undefined ? "Agents…" : agentsLabel(held)}
		</Link>
	);
}

function WorkspaceAgents(): ReactElement {
	const live = useQuery(liveClaimsQuery);
	const now = useNow(15_000);
	// Unknown when the read failed or the runtime store can't be read: the bar says "Agents", never "No agents active".
	const unavailable = live.data?.unavailable ?? null;
	const unknown = live.isError || unavailable !== null;
	const holders = live.data === undefined || unknown ? null : activeHolders(live.data, now);
	return (
		<Link
			to={AGENTS_HREF}
			data-agents={holders ?? ""}
			title={
				unavailable === null
					? "Open every project's agents"
					: `Who is active isn't known: ${unavailable}`
			}
			className={BAR_BUTTON}
		>
			<UserRound className="size-3" strokeWidth={1.5} aria-hidden="true" />
			{unknown ? "Agents" : holders === null ? "Agents…" : activeLabel(holders)}
		</Link>
	);
}
