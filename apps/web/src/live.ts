import type { IssueList } from "@shipfr/contracts";
import { onlineManager, type QueryKey, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { issuesQuery, service } from "./api.ts";
import { noteChange } from "./changes.ts";
import {
	follow,
	isAway,
	onConnection,
	type ServiceConnection,
	useConnection,
} from "./connection.ts";
import { invalidationsFor, waitingOnProject } from "./issues.ts";

/** Whether a query is a project's issue list (`issuesQuery`). */
const isIssueList = (key: QueryKey): boolean =>
	key.length === 3 && key[0] === "project" && key[2] === "issues";

/**
 * Follows the service's changes while the app is open: a project change refreshes the project list, and any change
 * in a project refreshes what is shown of it, its issues and any open issue (`invalidationsFor`). After a `resync`
 * (missed changes), or once a service answers again after it was away, everything is read again.
 */
export function useLive(): ServiceConnection {
	const queryClient = useQueryClient();
	useEffect(() => {
		const controller = new AbortController();
		void follow(
			{
				subscribe: (options) => service.subscribe(options),
				webKey: () => service.webKey(),
				status: () => service.status(),
				onEvent: (event, again) => {
					noteChange(event);
					const stale = again ? "all" : invalidationsFor(event);
					if (stale === "all") void queryClient.invalidateQueries();
					else {
						for (const queryKey of stale) void queryClient.invalidateQueries({ queryKey });
						// Another project's rows may wait on an issue here (`waits_on`).
						const lists = queryClient
							.getQueriesData<IssueList>({ predicate: ({ queryKey }) => isIssueList(queryKey) })
							.map(([queryKey, list]) => [String(queryKey[1]), list] as const);
						for (const uid of waitingOnProject(event, lists)) {
							void queryClient.invalidateQueries({
								queryKey: issuesQuery(uid).queryKey,
								exact: true,
							});
						}
					}
				},
			},
			controller.signal,
		);
		return () => controller.abort();
	}, [queryClient]);
	return useConnection();
}

/**
 * Reads wait while the service is away, and go on when one answers: a read that failed instead would put an error in
 * the place of a screen, and of what was typed in it (SHIP-517). TanStack Query calls this being offline; the
 * browser's own idea of it says nothing about a service on this machine, so it isn't asked.
 */
export function pauseReadsWhileAway(): void {
	onlineManager.setEventListener((setOnline) => onConnection(() => setOnline(!isAway())));
}
