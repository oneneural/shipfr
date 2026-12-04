import type { ProjectSummary } from "@shipfr/contracts";
import { useIsFetching, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Check, Circle, UserRound, X } from "lucide-react";
import { type ReactElement, useEffect, useState } from "react";
import { indexStatusQuery, issuesQuery } from "../api.ts";
import { agentsLabel, fullTime, heldIssues, holderVia, issueRef, shortTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useNow } from "../lib/hooks.ts";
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
import { ResetClaimsDialog } from "./reset-claims.tsx";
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
 * the project in view, the search index's state, whether the browser's own writes saved and any conflict waiting, and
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
				"flex h-7 shrink-0 items-center gap-4 border-t px-4 text-muted-foreground text-xs transition-colors duration-200",
				connection === "reconnecting" && "bg-status-progress/10",
			)}
		>
			<span className="flex items-center gap-1.5">
				<Circle className="size-3" strokeWidth={1.5} aria-hidden="true" />
				Local
			</span>
			<Divider />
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
			{current === undefined ? null : (
				<>
					<Divider />
					<Agents project={current} connection={connection} />
				</>
			)}
			<Divider />
			<IndexState />
			<Divider />
			<SaveState connection={connection} />
			<Conflicts projects={projects} />
			{projects === undefined ? null : (
				<>
					<Divider />
					<span className="tabular-nums">
						{projects.length === 1 ? "1 project" : `${projects.length} projects`}
					</span>
				</>
			)}
		</footer>
	);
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
 * All saved; Not saved with the reason when one fails; and, while the page isn't connected, how many changes wait. A
 * screen reader hears each change once, politely.
 */
function SaveState({ connection }: { connection: Connection }): ReactElement {
	const saves = useSaves();
	const now = useSavedClock(saves.savedAt);
	const shown = saveShown(saves, connection, now);
	const failed = shown.kind === "failed" || shown.kind === "lost";
	return (
		<span className="flex min-w-0 items-center gap-1.5">
			<span role="status" className="sr-only">
				{saveAnnouncement(shown, saves)}
			</span>
			<span
				data-save-state={shown.kind}
				aria-hidden="true"
				title={failed ? shown.message : undefined}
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
						{shown.message}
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
	return (
		<li data-conflict-item={conflict.issue} className="flex items-start gap-2">
			<p className="min-w-0 flex-1 text-muted-foreground">
				{conflict.message}
				{conflict.field === null ? null : " Keep yours or take theirs on the issue."}
			</p>
			<Link
				to="/projects/$ref/issues/$issue"
				params={{ ref, issue: conflict.issue }}
				onClick={onOpen}
				data-conflict-open=""
				className="shrink-0 rounded-sm px-1.5 py-0.5 font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
			>
				Open {conflict.issue}
			</Link>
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
 * Who works in the project in view (wireframe 04's "2 agents active"): the holders of its live claims, from the list
 * the issues view reads too, so it comes and goes live with the claim events, and a lease that ends goes by this
 * browser's clock. It opens a list of who holds which issue until when, with Reset claims… beside its title, its
 * first control, which a keyboard opening focuses (SHIP-289.9).
 */
function Agents({
	project,
	connection,
}: {
	project: ProjectSummary;
	connection: Connection;
}): ReactElement {
	const issues = useQuery(issuesQuery(project.uid)).data?.issues;
	const now = useNow(15_000);
	const [open, setOpen] = useState(false);
	const [resetting, setResetting] = useState(false);
	const held = heldIssues(issues ?? [], now);
	const ref = projectRef(project);
	const live = connection === "live";
	return (
		<>
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger data-agents={held.length} className={BAR_BUTTON}>
					<UserRound className="size-3" strokeWidth={1.5} aria-hidden="true" />
					{issues === undefined ? "Agents…" : agentsLabel(held)}
				</PopoverTrigger>
				<PopoverContent
					side="top"
					align="start"
					className="w-[32rem] max-w-[calc(100vw-2rem)]"
					data-agent-list=""
				>
					<div className="mb-2 flex items-center gap-2">
						<PopoverTitle className="flex-1 font-medium text-sm">Claims in {ref}</PopoverTitle>
						<button
							type="button"
							data-reset-claims-open=""
							disabled={!live}
							title={
								live
									? `End every live claim in ${ref}, as \`shipfr project reset-claims\` does`
									: "Not connected to ShipFR"
							}
							onClick={() => {
								setOpen(false);
								setResetting(true);
							}}
							className={cn(BAR_BUTTON, "mx-0 disabled:opacity-50 disabled:hover:bg-transparent")}
						>
							Reset claims…
						</button>
					</div>
					{held.length === 0 ? (
						<p className="text-muted-foreground">
							No one holds a claim. An agent's claim shows here as it takes one.
						</p>
					) : (
						<ul className="flex flex-col gap-1">
							{held.map(({ issue, claim }) => (
								<li
									key={issue.file}
									data-held={issueRef(issue)}
									className="flex items-center gap-2"
									title={`${claim.actor} (${holderVia(claim)}) holds ${issueRef(issue)} until ${fullTime(claim.expires_at)}`}
								>
									<span className="w-24 shrink-0 truncate font-medium">{claim.actor}</span>
									<Link
										to="/projects/$ref/issues/$issue"
										params={{ ref, issue: issueRef(issue) }}
										onClick={() => setOpen(false)}
										className="flex min-w-0 flex-1 items-baseline gap-1.5 rounded-sm outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
									>
										<span className="shrink-0 font-mono text-muted-foreground text-xs">
											{issueRef(issue)}
										</span>
										<span className="truncate">{issue.title}</span>
									</Link>
									<span className="shrink-0 text-muted-foreground text-xs tabular-nums">
										until {shortTime(claim.expires_at)}
									</span>
								</li>
							))}
						</ul>
					)}
				</PopoverContent>
			</Popover>
			<ResetClaimsDialog project={project} open={resetting} onOpenChange={setResetting} />
		</>
	);
}
