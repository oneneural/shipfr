import { useQueries } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, FileCheck } from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";
import { reviewsQuery } from "../api.ts";
import { EMPTY_LINK, EmptyState } from "../components/empty-state.tsx";
import { RequestCard } from "../components/request-card.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import type { UnavailableProject } from "../home.ts";
import {
	type InboxParams,
	type InboxScope,
	type InboxTab,
	inboxGaps,
	type ReviewCandidate,
	requestRows,
	reviewCandidates,
	waitsForReview,
} from "../inbox.ts";
import { fullTime, relativeTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { type RowProps, SELECTED_CARD, useListKeys } from "../list-keys.ts";
import { useMe } from "../me.ts";
import { projectName, projectRef } from "../state.ts";
import { useAcrossProjects, useRequestReads } from "../workspace-reads.ts";

/**
 * `/inbox` (SHIP-333.3, ADR 0029 call 9, wireframe 06): the requests to people across every project, the newest first,
 * each answered in place; and the plans in review that wait for a person, linking to their review. Pending or resolved
 * in the last 14 days; every request or those for you (`to` one of your names, `me.ts`). Live through the projects'
 * reads, which their change events read again; a project ShipFR can't read is named, never left out silently.
 */
export function InboxView({ params }: { params: InboxParams }): ReactElement | null {
	const across = useAcrossProjects();
	const me = useMe();
	const tab: InboxTab = params.tab ?? "pending";
	const scope: InboxScope = params.for === "me" ? "mine" : "all";
	const requests = useRequestReads(across.projects, true);
	// Answers someone else beat, kept until dismissed: their cards leave the list as the winning answer arrives.
	const [refused, setRefused] = useState<readonly Refused[]>([]);
	const rows = requestRows(requests.reads, tab, scope, me, across.now);
	const candidates = tab === "pending" ? reviewCandidates(across.lists, scope, me) : [];
	const reviews = useQueries({
		queries: candidates.map(({ project, issue }) =>
			reviewsQuery(project.uid, issue.id ?? issue.uid ?? ""),
		),
	});
	const waiting = candidates.filter((_, index) => waitsForReview(reviews[index]?.data?.state));
	const reviewState = (candidate: ReviewCandidate) =>
		reviews[candidates.indexOf(candidate)]?.data?.state;
	const noNames = scope === "mine" && me.length === 0;
	// Enter opens a card's issue: answering, approving and withdrawing stay with the card's own buttons.
	const list = useListKeys({
		page: "inbox",
		keys: noNames ? [] : [...waiting.map(reviewKey), ...rows.map(rowKey)],
		shownBy: `${tab} ${scope}`,
	});
	if (across.projects === undefined) return null;
	const settled = requests.pending === 0 && across.pending === 0;
	const gaps = inboxGaps(across.unavailable, requests.failed);
	const total = rows.length + waiting.length;

	return (
		<>
			<ViewHeader
				trail={["Workspace"]}
				title={
					<span data-view-title="">
						Inbox{" "}
						{settled ? (
							<span data-inbox-total="" className="font-normal text-muted-foreground tabular-nums">
								{total}
							</span>
						) : null}
					</span>
				}
			>
				<Choice
					label="Requests"
					items={[
						{ value: "pending", label: "Pending", search: withParams(params, { tab: null }) },
						{
							value: "resolved",
							label: "Resolved",
							search: withParams(params, { tab: "resolved" }),
						},
					]}
					current={tab}
					data="tab"
				/>
				<Choice
					label="Whose"
					items={[
						{ value: "all", label: "All", search: withParams(params, { for: null }) },
						{ value: "mine", label: "For you", search: withParams(params, { for: "me" }) },
					]}
					current={scope}
					data="for"
				/>
			</ViewHeader>
			<div className="min-h-0 flex-1 overflow-y-auto pt-2" data-inbox={tab}>
				{gaps.requests.length === 0 ? null : (
					<Unavailable projects={gaps.requests} what="requests" />
				)}
				{tab === "pending" && gaps.reviews.length > 0 ? (
					<Unavailable projects={gaps.reviews} what="reviews" />
				) : null}
				{noNames ? (
					<p data-inbox-empty="names" className="px-6 py-4 text-muted-foreground text-sm">
						You haven't said who you are yet, so ShipFR can't tell which requests are for you.
						Choose the names you go by on{" "}
						<Link to="/my-work" className="text-foreground underline-offset-2 hover:underline">
							My work
						</Link>
						, or{" "}
						<Link
							to="/inbox"
							search={withParams(params, { for: null })}
							data-inbox-show-all=""
							className="text-foreground underline-offset-2 hover:underline"
						>
							show all requests
						</Link>
						.
					</p>
				) : (
					<>
						{tab === "pending" && waiting.length > 0 ? (
							<Section id="reviews" title="Plans to review" count={waiting.length}>
								{waiting.map((candidate) => (
									<ReviewRow
										key={reviewKey(candidate)}
										candidate={candidate}
										stale={reviewState(candidate) === "stale"}
										now={across.now}
										keys={list.row(reviewKey(candidate))}
									/>
								))}
							</Section>
						) : null}
						<Section
							id="requests"
							title={tab === "pending" ? "Requests" : "Resolved in the last 14 days"}
							count={settled ? rows.length : null}
						>
							{refused
								.filter(({ key }) => !rows.some((row) => rowKey(row) === key))
								.map((each) => (
									<RefusedRow
										key={each.key}
										refused={each}
										onDismiss={() => setRefused((all) => all.filter(({ key }) => key !== each.key))}
									/>
								))}
							{rows.map(({ project, request, execution }) => (
								<RequestCard
									onRefused={(message) =>
										setRefused((all) => [
											...all.filter(({ key }) => key !== rowKey({ project, request })),
											{
												key: rowKey({ project, request }),
												id: request.id,
												title: request.title,
												message,
											},
										])
									}
									key={`${project.uid} ${request.uid ?? request.id}`}
									project={project}
									request={request}
									execution={execution}
									now={across.now}
									writable={project.state === "ok" && project.archived_at == null}
									showIssue
									keys={list.row(rowKey({ project, request }))}
								/>
							))}
						</Section>
						{settled && rows.length === 0 ? (
							<div className="px-6 py-2">
								<EmptyState
									name={`inbox-${tab}`}
									data-inbox-empty={tab}
									variant="section"
									title={
										tab === "pending"
											? scope === "mine"
												? `No requests for ${me.join(", ")} are waiting`
												: "No requests are waiting"
											: "Nothing resolved lately"
									}
									sentence={
										tab === "pending"
											? "An agent's question or decision shows here when it asks one."
											: "Requests answered or withdrawn in the last 14 days show here."
									}
								>
									<Link to="/my-work" className={EMPTY_LINK}>
										Go to My work
									</Link>
								</EmptyState>
							</div>
						) : null}
					</>
				)}
			</div>
		</>
	);
}

/** A choice of two, as links that keep the other choice: the current one marked. */
function Choice<T extends string>({
	label,
	items,
	current,
	data,
}: {
	label: string;
	items: readonly { value: T; label: string; search: InboxParams }[];
	current: T;
	data: string;
}): ReactElement {
	return (
		<nav aria-label={label} className="flex items-center rounded-sm border p-0.5">
			{items.map((item) => (
				<Link
					key={item.value}
					to="/inbox"
					search={item.search}
					aria-current={item.value === current ? "page" : undefined}
					data-inbox-choice={`${data}:${item.value}`}
					className={cn(
						"flex h-6 items-center rounded-[3px] px-2 text-sm outline-none transition-colors duration-100 ease-out",
						"text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
						item.value === current && "bg-muted font-medium text-foreground",
					)}
				>
					{item.label}
				</Link>
			))}
		</nav>
	);
}

/** The search values with one changed; null goes back to the default, which the URL leaves out. */
function withParams(
	params: InboxParams,
	change: { readonly tab?: "resolved" | null; readonly for?: "me" | null },
): InboxParams {
	const tab = change.tab === undefined ? params.tab : change.tab;
	const whose = change.for === undefined ? params.for : change.for;
	return {
		...(tab == null ? {} : { tab }),
		...(whose == null ? {} : { for: whose }),
	};
}

function Section({
	id,
	title,
	count,
	children,
}: {
	id: string;
	title: string;
	count: number | null;
	children: ReactNode;
}): ReactElement {
	const headingId = `inbox-${id}`;
	return (
		<section aria-labelledby={headingId} data-inbox-section={id} className="pb-4">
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
			<ul>{children}</ul>
		</section>
	);
}

/** An issue in review whose plan waits for a person: it links to the plan's review on the issue page. */
function ReviewRow({
	candidate,
	stale,
	now,
	keys,
}: {
	candidate: ReviewCandidate;
	stale: boolean;
	now: number;
	keys: RowProps;
}): ReactElement {
	const { project, issue } = candidate;
	const ref = issue.id ?? issue.uid ?? "";
	return (
		<li className="border-b border-border/60 last:border-b-0">
			<article
				data-inbox-review={ref}
				{...keys}
				tabIndex={-1}
				className={cn("flex items-start gap-3 px-6 py-3 text-sm outline-none", SELECTED_CARD)}
				aria-labelledby={`review-${project.uid}-${ref}`}
			>
				<FileCheck
					className="mt-0.5 size-4 shrink-0 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<p className="text-muted-foreground text-xs">
						Plan review{stale ? " · the plan changed since it was reviewed" : ""}
					</p>
					<h3 id={`review-${project.uid}-${ref}`} className="font-medium">
						{issue.title ?? issue.file}
					</h3>
					<p className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground text-xs">
						<span className="font-mono">
							{project.key ?? project.name} / {issue.id ?? issue.uid}
						</span>
						{issue.assignee === null ? null : (
							<>
								<span aria-hidden="true">·</span>
								<span>{issue.assignee}</span>
							</>
						)}
						{issue.updated_at === null ? null : (
							<>
								<span aria-hidden="true">·</span>
								<time dateTime={issue.updated_at} title={fullTime(issue.updated_at)}>
									{relativeTime(issue.updated_at, now)}
								</time>
							</>
						)}
					</p>
				</div>
				<Link
					to="/projects/$ref/issues/$issue"
					params={{ ref: projectRef(project), issue: ref }}
					hash="plan-review"
					data-inbox-review-open=""
					data-row-open=""
					className="flex h-7 shrink-0 items-center rounded-sm border px-2.5 font-medium text-sm outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
				>
					Review the plan
				</Link>
			</article>
		</li>
	);
}

function Unavailable({
	projects,
	what,
}: {
	projects: readonly UnavailableProject[];
	/** What is left out: every request of the project, or only its plans waiting for review (its issues failed). */
	what: "requests" | "reviews";
}): ReactElement {
	return (
		<div
			role="note"
			data-unavailable={what}
			className="mx-6 mb-4 flex items-start gap-2 rounded-md border border-destructive/40 px-3 py-2 text-sm"
		>
			<AlertTriangle
				className="mt-0.5 size-4 shrink-0 text-destructive"
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<div>
				<p>
					{what === "requests" ? (
						<>
							{projects.length === 1 ? "A project is" : `${projects.length} projects are`}{" "}
							unavailable, so any requests in {projects.length === 1 ? "it" : "them"} aren't listed:
						</>
					) : (
						<>
							{projects.length === 1 ? "A project's" : `${projects.length} projects'`} issues can't
							be read, so {projects.length === 1 ? "its" : "their"} requests are listed but plans
							waiting for review aren't:
						</>
					)}
				</p>
				<ul className="text-muted-foreground">
					{projects.map(({ project, message }) => (
						<li key={project.uid} data-unavailable-project={project.key ?? project.uid}>
							{projectName(project)}: {message}
						</li>
					))}
				</ul>
			</div>
		</div>
	);
}

/** An answer someone else beat: the request's ID and title, and who won. */
interface Refused {
	readonly key: string;
	readonly id: string;
	readonly title: string | null;
	readonly message: string;
}

const reviewKey = ({ project, issue }: ReviewCandidate): string =>
	`review ${project.uid} ${issue.uid ?? issue.id ?? issue.file}`;

function rowKey({
	project,
	request,
}: {
	project: { readonly uid: string };
	request: { readonly uid: string | null; readonly id: string };
}): string {
	return `${project.uid} ${request.uid ?? request.id}`;
}

/** Where a card was: why the answer typed there wasn't recorded, with the Resolved tab to read the one that was. */
function RefusedRow({
	refused,
	onDismiss,
}: {
	refused: Refused;
	onDismiss: () => void;
}): ReactElement {
	return (
		<li className="border-b border-border/60">
			<div
				role="alert"
				data-request-refused={refused.id}
				className="flex items-start gap-3 px-6 py-3 text-sm"
			>
				<AlertTriangle
					className="mt-0.5 size-4 shrink-0 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
				<p className="min-w-0 flex-1">
					<span className="font-medium">{refused.title ?? refused.id}</span>: {refused.message}{" "}
					<Link
						to="/inbox"
						search={{ tab: "resolved" }}
						className="underline-offset-2 hover:underline"
					>
						Read it in Resolved
					</Link>
				</p>
				<button
					type="button"
					data-request-refused-dismiss=""
					onClick={onDismiss}
					className="rounded-sm px-1.5 text-muted-foreground text-xs hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
				>
					Dismiss
				</button>
			</div>
		</li>
	);
}
