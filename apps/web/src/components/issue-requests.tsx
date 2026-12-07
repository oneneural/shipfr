import { byInboxTime } from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { issueRequestsQuery, liveExecutionsQuery, projectsQuery } from "../api.ts";
import { askerExecution, liveStates } from "../inbox.ts";
import { useNow } from "../lib/hooks.ts";
import { RequestCard } from "./request-card.tsx";

/** How often the panel's relative times move on. */
const TICK_MS = 60_000;

/**
 * The issue's requests to people (ADR 0029, SHIP-333.3), on its page under Agent work: the pending ones first, then
 * those answered or withdrawn, each with the inbox's actions. Under the issue's key, so a request asked or answered
 * anywhere reads them again. Nothing shows when the issue has none.
 */
export function IssueRequests({
	projectUid,
	issueRef,
	writable,
}: {
	projectUid: string;
	/** The issue as the URL names it: the key its reads are cached under. */
	issueRef: string;
	/** Whether the page may answer (an archived project's requests are read, never written). */
	writable: boolean;
}): ReactElement | null {
	const requests = useQuery(issueRequestsQuery(projectUid, issueRef));
	const list = requests.data?.requests ?? [];
	// Where each pending request's asker is, as the inbox shows it; read only when one names an execution.
	const live = useQuery({
		...liveExecutionsQuery(projectUid),
		enabled: list.some((request) => request.state === "pending" && request.execution !== null),
	}).data?.executions;
	const states = live === undefined ? undefined : liveStates(live);
	const project = useQuery(projectsQuery).data?.projects.find((each) => each.uid === projectUid);
	const now = useNow(TICK_MS);
	if (project === undefined) return null;
	if (requests.isError) {
		return (
			<section
				aria-labelledby="requests"
				data-issue-requests=""
				className="mt-4 flex flex-col gap-2"
			>
				<h2 id="requests" className="flex h-8 items-center border-b font-medium text-sm">
					Requests
				</h2>
				<p role="status" className="text-muted-foreground text-sm">
					The requests can't be read: {requests.error.message}
				</p>
			</section>
		);
	}
	if (list.length === 0) return null;
	const rows = list.map((request) => ({ request }));
	const pending = rows.filter(({ request }) => request.state === "pending").sort(byInboxTime);
	const resolved = rows.filter(({ request }) => request.state !== "pending").sort(byInboxTime);
	return (
		<section aria-labelledby="requests" data-issue-requests="" className="mt-4 flex flex-col">
			<h2 id="requests" className="flex h-8 items-center gap-2 border-b font-medium text-sm">
				Requests
				{pending.length === 0 ? null : (
					<span data-issue-requests-pending="" className="font-normal text-muted-foreground">
						{pending.length} waiting
					</span>
				)}
			</h2>
			<ul>
				{[...pending, ...resolved].map(({ request }) => (
					<RequestCard
						key={request.uid ?? request.id}
						project={project}
						request={request}
						execution={askerExecution(request, states)}
						now={now}
						writable={writable}
						showIssue={false}
					/>
				))}
			</ul>
		</section>
	);
}
