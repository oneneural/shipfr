import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { service } from "./api.ts";
import { noteChange } from "./changes.ts";
import { invalidationsFor } from "./issues.ts";
import type { Connection } from "./state.ts";

/** Why the live connection ended for good: the service stopped, went away, or turned this page away. */
export type LiveEnd = "stopped" | "refused" | "unreachable" | null;

/**
 * Follows the service's changes while the app is open: a project change refreshes the project list, and any change
 * in a project refreshes what is shown of it, its issues and any open issue (`invalidationsFor`). After a `resync`
 * (missed changes), everything is read again.
 */
export function useLive(): { connection: Connection; ended: LiveEnd } {
	const queryClient = useQueryClient();
	const [connection, setConnection] = useState<Connection>("connecting");
	const [ended, setEnded] = useState<LiveEnd>(null);

	useEffect(() => {
		const controller = new AbortController();
		void service
			.subscribe({
				signal: controller.signal,
				onDrop: () => setConnection("reconnecting"),
				onEvent: (event) => {
					// A `resync` takes the place of `ready` on a connect whose cursor can't be served, so it means live too.
					if (event.type === "ready" || event.type === "resync") setConnection("live");
					noteChange(event);
					const stale = invalidationsFor(event);
					if (stale === "all") void queryClient.invalidateQueries();
					else for (const queryKey of stale) void queryClient.invalidateQueries({ queryKey });
				},
			})
			.then((end) => {
				if (end.reason === "aborted") return;
				setConnection("stopped");
				setEnded(
					end.reason === "stopped"
						? "stopped"
						: end.reason === "refused"
							? "refused"
							: "unreachable",
				);
			});
		return () => controller.abort();
	}, [queryClient]);

	return { connection, ended };
}
