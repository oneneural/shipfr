import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Clock, Eye, UserRound } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { agentsQuery } from "../api.ts";
import { CopyCommand } from "../components/copy-command.tsx";
import { EMPTY_LINK } from "../components/empty-state.tsx";
import { PriorityIcon } from "../components/priority-icon.tsx";
import { StatusIcon } from "../components/status-icon.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import {
	issueTarget,
	type RowTarget,
	useRowSelection,
	WorkRow,
	WorkSection,
} from "../components/work-rows.tsx";
import {
	type AttentionItem,
	type IssueRow,
	needsAttention,
	nextReady,
	type ReadyRow,
	recentChanges,
	SECTION_ROWS,
} from "../home.ts";
import { isHiddenPath } from "../state.ts";
import { StatesContext } from "../statuses.ts";
import { useAcrossProjects, useHomeReads } from "../workspace-reads.ts";

/**
 * `/` (SHIP-299.4): what matters now across every project. Needs attention (projects ShipFR can't read, issues blocked
 * on a person, claims whose lease ran out, issues in review), the next ready work, and the issues that changed last.
 * Every row opens its issue, or the projects page for a project; the keys move one selection across the sections.
 * Live through the projects' own queries.
 */
export function Home(): ReactElement | null {
	const across = useAcrossProjects();
	const agents = useQuery(agentsQuery);
	const reads = useHomeReads(across.projects, across.leasesEnded);
	const attention = needsAttention({
		lists: across.lists,
		executions: reads.executions,
		unavailable: across.unavailable,
		agents: (agents.data?.agents ?? []).map((agent) => agent.name),
		now: across.now,
	});
	const ready = nextReady(reads.ready);
	const recent = recentChanges(across.lists);

	const shownAttention = attention.slice(0, SECTION_ROWS);
	const shownReady = ready.rows.slice(0, SECTION_ROWS);
	const shownRecent = recent.slice(0, SECTION_ROWS);
	const rows: { key: string; target: RowTarget }[] = [
		...shownAttention.map((item) => ({ key: attentionKey(item), target: attentionTarget(item) })),
		...shownReady.map((row) => ({
			key: `ready ${row.project.uid} ${row.issue.uid}`,
			target: issueTarget(row.project, row.issue),
		})),
		...shownRecent.map((row) => ({
			key: `recent ${row.project.uid} ${row.issue.uid ?? row.issue.file}`,
			target: issueTarget(row.project, row.issue),
		})),
	];
	const keys = rows.map((row) => row.key);
	const selection = useRowSelection(
		"home",
		keys,
		rows.map((row) => row.target),
	);
	const tabbable = (key: string): boolean =>
		selection.selected !== null && keys.includes(selection.selected)
			? key === selection.selected
			: key === keys[0];

	if (across.projects === undefined) return null;
	// Each project's reads arrive on their own; a section counts once every project has answered.
	const settled = across.pending === 0;
	const readsSettled = settled && reads.pending === 0;
	const rowOf = (key: string) => ({ ...selection.rowProps(key), tabbable: tabbable(key) });

	return (
		<>
			<ViewHeader trail={["Workspace", "Home"]} title={<span data-view-title="">Home</span>} />
			<div className="min-h-0 flex-1 overflow-y-auto pt-2" data-home="">
				<WorkSection
					id="attention"
					title="Needs attention"
					count={readsSettled ? attention.length : null}
					failed={reads.executionsFailed}
					emptyTitle="Nothing needs you"
					empty="Issues blocked on a person, expired claims, issues in review and projects ShipFR can't read show here."
					emptyAction={
						<Link to="/my-work" className={EMPTY_LINK}>
							Go to My work
						</Link>
					}
					more={moreText(attention.length)}
				>
					{shownAttention.map((item) => (
						<AttentionRow
							key={attentionKey(item)}
							item={item}
							now={across.now}
							{...rowOf(attentionKey(item))}
						/>
					))}
				</WorkSection>
				<WorkSection
					id="ready"
					title="Next ready"
					count={readsSettled && reads.readyFailed.length === 0 ? ready.total : null}
					failed={reads.readyFailed}
					emptyTitle="No ready work"
					empty="An issue is ready when it is in a To Do state, isn't blocked, waits on nothing unfinished and no one holds it."
					emptyAction={<CopyCommand command="shipfr issue ready" />}
					more={moreText(ready.total)}
				>
					{shownReady.map((row) => {
						const key = `ready ${row.project.uid} ${row.issue.uid}`;
						return <ReadyRowView key={key} row={row} now={across.now} {...rowOf(key)} />;
					})}
				</WorkSection>
				<WorkSection
					id="recent"
					title="Recent changes"
					count={settled ? recent.length : null}
					emptyTitle="No issues yet"
					empty="Each issue whose file changes, from the browser, the CLI, an agent or an editor, shows here."
					emptyAction={
						<Link to="/projects" className={EMPTY_LINK}>
							Go to Projects
						</Link>
					}
					more={moreText(recent.length)}
				>
					{shownRecent.map((row) => {
						const key = `recent ${row.project.uid} ${row.issue.uid ?? row.issue.file}`;
						return <RecentRow key={key} row={row} now={across.now} {...rowOf(key)} />;
					})}
				</WorkSection>
			</div>
		</>
	);
}

/** Under a section that holds more than it shows. */
function moreText(total: number): ReactNode | undefined {
	return total > SECTION_ROWS ? `and ${total - SECTION_ROWS} more` : undefined;
}

function attentionKey(item: AttentionItem): string {
	return item.kind === "unavailable"
		? `attention project ${item.project.uid}`
		: `attention ${item.project.uid} ${item.issue.uid ?? item.issue.file}`;
}

function attentionTarget(item: AttentionItem): RowTarget {
	return item.kind === "unavailable" ? { kind: "projects" } : issueTarget(item.project, item.issue);
}

type RowProps = {
	selected: boolean;
	tabbable: boolean;
	rowRef: (element: HTMLAnchorElement | null) => void;
	onFocus: () => void;
	now: number;
};

const KIND_ICON = {
	blocked: UserRound,
	expired: Clock,
	review: Eye,
} as const;

const KIND_LABEL = {
	blocked: "Blocked on a person",
	expired: "Claim ran out",
	review: "In review",
	unavailable: "Unavailable project",
} as const;

function AttentionRow({ item, ...row }: { item: AttentionItem } & RowProps): ReactElement {
	if (item.kind === "unavailable") {
		return (
			<WorkRow
				{...row}
				target={attentionTarget(item)}
				icon={
					<AlertTriangle
						className="size-3.5 text-destructive"
						strokeWidth={1.5}
						aria-label={KIND_LABEL.unavailable}
					/>
				}
				id={null}
				title={
					item.project.name ??
					item.project.key ??
					(isHiddenPath(item.project.path) ? item.project.uid : item.project.path)
				}
				project={item.project}
				detail={<span className="text-destructive">Unavailable: {item.detail}</span>}
				time={null}
				data={{ "data-attention": item.kind }}
			/>
		);
	}
	const Icon = KIND_ICON[item.kind];
	return (
		<StatesContext.Provider value={item.states}>
			<WorkRow
				{...row}
				target={attentionTarget(item)}
				icon={<StatusIcon status={item.issue.status} blocked={item.issue.blocked} />}
				id={item.issue.id}
				title={item.issue.title ?? item.issue.file}
				project={item.project}
				detail={
					<span className="inline-flex items-center gap-1.5">
						<Icon
							className="size-3.5 shrink-0"
							strokeWidth={1.5}
							aria-label={KIND_LABEL[item.kind]}
						/>
						{item.detail}
					</span>
				}
				time={item.at}
				data={{ "data-attention": item.kind }}
			/>
		</StatesContext.Provider>
	);
}

function ReadyRowView({ row, ...props }: { row: ReadyRow } & RowProps): ReactElement {
	return (
		<StatesContext.Provider value={row.states}>
			<WorkRow
				{...props}
				target={issueTarget(row.project, row.issue)}
				icon={<StatusIcon status={row.issue.status} />}
				id={row.issue.id}
				title={row.issue.title}
				project={row.project}
				extra={<PriorityIcon priority={row.issue.priority} />}
				time={null}
				data={{ "data-ready": row.issue.id }}
			/>
		</StatesContext.Provider>
	);
}

function RecentRow({ row, ...props }: { row: IssueRow } & RowProps): ReactElement {
	return (
		<StatesContext.Provider value={row.states}>
			<WorkRow
				{...props}
				target={issueTarget(row.project, row.issue)}
				icon={<StatusIcon status={row.issue.status} blocked={row.issue.blocked} />}
				id={row.issue.id}
				title={row.issue.title ?? row.issue.file}
				project={row.project}
				extra={<PriorityIcon priority={row.issue.priority} />}
				time={row.issue.updated_at}
				data={{ "data-recent": row.issue.id ?? row.issue.file }}
			/>
		</StatesContext.Provider>
	);
}
