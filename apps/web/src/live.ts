import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { service } from "./api.ts";
import type { Connection } from "./state.ts";

/** Why the live connection ended for good: the service stopped, or turned this browser away. */
export type LiveEnd = "stopped" | "signed-out" | "unreachable" | null;

/**
 * Follows the service's changes while the app is open: a project change refreshes the project list, and any change
 * in a project refreshes that project. After a `resync` (missed changes), everything is read again.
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
					if (event.type === "ready") setConnection("live");
					else if (event.type === "resync") void queryClient.invalidateQueries();
					else if (event.type === "change") {
						if (event.kind.startsWith("project.")) {
							void queryClient.invalidateQueries({ queryKey: ["projects"] });
						}
						for (const ref of [event.project.key, event.project.uid]) {
							if (ref !== null) void queryClient.invalidateQueries({ queryKey: ["project", ref] });
						}
					}
				},
			})
			.then((end) => {
				if (end.reason === "aborted") return;
				setConnection("stopped");
				setEnded(
					end.reason === "stopped"
						? "stopped"
						: end.reason === "refused"
							? "signed-out"
							: "unreachable",
				);
			});
		return () => controller.abort();
	}, [queryClient]);

	return { connection, ended };
}
