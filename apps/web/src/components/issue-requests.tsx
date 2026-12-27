import {
	byInboxTime,
	type InboxExecution,
	type ProjectListItem,
	type RequestView,
} from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useEffect, useRef, useState } from "react";
import { issueRequestsQuery, liveExecutionsQuery, projectsQuery } from "../api.ts";
import { answeredBy, askerExecution, liveStates } from "../inbox.ts";
import { useNow } from "../lib/hooks.ts";
import { RequestCard } from "./request-card.tsx";
import { Button } from "./ui/button.tsx";

/** How often the cards' relative times move on. */
const TICK_MS = 60_000;

/** A request with its project and where its asker is now. */
interface RequestRow {
	readonly project: ProjectListItem;
	readonly request: RequestView;
	readonly execution: InboxExecution | null;
}

/** An issue's requests to people (ADR 0029, SHIP-333.3): those that wait, the oldest first, and those that are over. */
export interface IssueRequestsRead {
	readonly pending: readonly RequestRow[];
	readonly resolved: readonly RequestRow[];
	/** Why they can't be read, when they can't. */
	readonly unreadable: string | undefined;
	/** Whether what goes under the title is known: they are read, or can't be, and so is where each asker is. */
	readonly known: boolean;
}

/** Reads the issue's requests under the issue's key, so one asked or answered anywhere reads them again. */
export function useIssueRequests(
	projectUid: string,
	issueRef: string,
	enabled: boolean,
): IssueRequestsRead {
	const requests = useQuery({ ...issueRequestsQuery(projectUid, issueRef), enabled });
	const list = requests.data?.requests ?? [];
	// Where each pending request's asker is, as the inbox shows it; read only when one names an execution.
	const asked = list.some((request) => request.state === "pending" && request.execution !== null);
	const askers = useQuery({ ...liveExecutionsQuery(projectUid), enabled: asked });
	const live = askers.data?.executions;
	const states = live === undefined ? undefined : liveStates(live);
	const project = useQuery(projectsQuery).data?.projects.find((each) => each.uid === projectUid);
	const rows =
		project === undefined || requests.isError
			? []
			: list
					.map((request) => ({ project, request, execution: askerExecution(request, states) }))
					.sort(byInboxTime);
	return {
		// Latest first is the inbox's order; here the one that has waited longest is answered first.
		pending: rows.filter(({ request }) => request.state === "pending").reverse(),
		resolved: rows.filter(({ request }) => request.state !== "pending"),
		unreadable: requests.isError ? requests.error.message : undefined,
		known: !requests.isPending && !(asked && askers.isPending),
	};
}

/** What became of a request that left the list while the person was at it. */
interface Outcome {
	readonly text: string;
	/** Something chosen or typed here came to nothing. */
	readonly lost: boolean;
}

/** The requests that wait for a person, under the issue's title; nothing when none does. */
export function PendingRequests({
	requests,
	writable,
}: {
	requests: IssueRequestsRead;
	/** Whether the page may answer (an archived project's requests are read, never written). */
	writable: boolean;
}): ReactElement | null {
	const now = useNow(TICK_MS);
	const { pending, resolved } = requests;
	/** The requests with something chosen or typed and not sent, so one answered elsewhere meanwhile says so. */
	const held = useRef(new Set<string>());
	const [outcome, setOutcome] = useState<Outcome | null>(null);
	const section = useRef<HTMLElement>(null);
	const shown = useRef(pending.length);
	useEffect(() => {
		for (const { request } of resolved) {
			if (!held.current.delete(keyOf(request))) continue;
			const how = request.state === "answered" ? "answered" : "withdrawn";
			setOutcome({
				text: `${request.title ?? request.id} was ${how} by ${answeredBy(request)} first, so nothing was sent from here. It is under Questions.`,
				lost: true,
			});
		}
		const fewer = pending.length < shown.current;
		shown.current = pending.length;
		// The card had focus and went: the keys go on from what became of it.
		if (fewer && document.activeElement === document.body) {
			section.current?.focus({ preventScroll: true });
		}
	});
	if (pending.length === 0 && outcome === null) return null;
	// The keys 1 to 9 are for one question: the one that has waited longest.
	const numbered = pending.find(({ request }) => request.kind === "decision" && request.valid);
	return (
		<section
			ref={section}
			tabIndex={-1}
			aria-label="Waits for you"
			data-issue-requests=""
			className="flex flex-col gap-3 outline-none"
		>
			{outcome === null ? null : (
				<div
					role="status"
					data-request-notice={outcome.lost ? "lost" : "sent"}
					className="flex items-start gap-2 rounded-sm border px-3 py-2 text-sm"
				>
					<span className="min-w-0 flex-1">{outcome.text}</span>
					<Button size="sm" variant="ghost" onClick={() => setOutcome(null)}>
						Dismiss
					</Button>
				</div>
			)}
			{pending.length === 0 ? null : (
				<span data-issue-requests-pending="" className="sr-only">
					{pending.length} waiting
				</span>
			)}
			<ul className="flex flex-col gap-3">
				{pending.map((row) => (
					<RequestCard
						key={keyOf(row.request)}
						{...row}
						now={now}
						writable={writable}
						showIssue={false}
						numbered={writable && row === numbered}
						onHeld={(holds) => {
							if (holds) held.current.add(keyOf(row.request));
							else held.current.delete(keyOf(row.request));
						}}
						onSent={(said) =>
							setOutcome({
								text: `${said}: ${row.request.title ?? row.request.id} It is under Questions.`,
								lost: false,
							})
						}
					/>
				))}
			</ul>
		</section>
	);
}

const keyOf = (request: RequestView): string => request.uid ?? request.id;

/** The requests answered or withdrawn, with who did, how and when. */
export function ResolvedRequests({
	rows,
	unreadable,
}: {
	rows: readonly RequestRow[];
	unreadable: string | undefined;
}): ReactElement {
	const now = useNow(TICK_MS);
	return (
		<div id="requests" data-issue-requests-resolved="">
			{unreadable === undefined ? null : (
				<p role="status" className="text-muted-foreground text-sm">
					The requests can't be read: {unreadable}
				</p>
			)}
			<ul>
				{rows.map((row) => (
					<RequestCard
						key={row.request.uid ?? row.request.id}
						{...row}
						now={now}
						writable={false}
						showIssue={false}
					/>
				))}
			</ul>
		</div>
	);
}
