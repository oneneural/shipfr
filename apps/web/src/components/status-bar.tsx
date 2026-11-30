import { Circle } from "lucide-react";
import type { ReactElement } from "react";
import { cn } from "../lib/cn.ts";
import type { Connection } from "../state.ts";

const CONNECTION: Readonly<Record<Connection, { label: string; dot: string }>> = {
	connecting: { label: "Connecting…", dot: "bg-muted-foreground" },
	live: { label: "Live", dot: "bg-status-done" },
	reconnecting: { label: "Reconnecting…", dot: "bg-status-progress" },
	stopped: { label: "Service stopped", dot: "bg-destructive" },
};

/** The home of "is everything OK?": local mode, the live connection, and how many projects are registered. */
export function StatusBar({
	connection,
	projects,
}: {
	connection: Connection;
	projects: number | undefined;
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
			<span className="h-3 w-px bg-border" aria-hidden="true" />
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
			{projects === undefined ? null : (
				<>
					<span className="h-3 w-px bg-border" aria-hidden="true" />
					<span className="tabular-nums">
						{projects === 1 ? "1 project" : `${projects} projects`}
					</span>
				</>
			)}
		</footer>
	);
}
