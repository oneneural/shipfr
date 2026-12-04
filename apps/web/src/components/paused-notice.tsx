import type { ProjectSummary } from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import type { ReactElement } from "react";
import { pauseQuery } from "../api.ts";
import { resumeCommand } from "../paused.ts";
import { projectName } from "../state.ts";
import { CopyCommand } from "./copy-command.tsx";

/**
 * The notice over a paused project's screens (SHIP-289.8, ADR 0008): its registered checkout is off the home branch,
 * so what shows is that branch's files and ShipFR's writes and claims are refused. It names the registered path, the
 * branch it is on and the home branch (the service's sentence), and gives the command that resumes. It comes and goes
 * live, with the polite region announcing it.
 */
export function PausedNotice({ project }: { project: ProjectSummary }): ReactElement {
	const { data: pause } = useQuery(pauseQuery(project));
	const resume = pause?.code === "project.branch_switched" ? resumeCommand(project) : null;
	return (
		<div aria-live="polite" className="shrink-0">
			{pause === undefined || pause === null ? null : (
				<section
					aria-label={`${projectName(project)} is paused`}
					data-paused={pause.code}
					className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b bg-status-progress/10 px-6 py-2.5 text-sm animate-in fade-in duration-200"
				>
					<div className="flex min-w-0 flex-1 basis-96 gap-2">
						<AlertTriangle
							className="mt-0.5 size-4 shrink-0 text-status-progress"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
						<p className="min-w-0 wrap-anywhere">
							<span className="font-medium">{projectName(project)} is paused. </span>
							<span data-paused-message="">{pause.message}</span>
						</p>
					</div>
					{resume === null ? null : (
						<>
							<div className="flex shrink-0 items-center gap-2" data-paused-resume="">
								<span className="text-muted-foreground">To resume</span>
								<CopyCommand command={resume} />
							</div>
							<p className="basis-full pl-6 text-muted-foreground text-xs">
								To keep the branch it is on as the home branch instead, run{" "}
								<code className="font-mono">shipfr project relocate</code> in that checkout.
							</p>
						</>
					)}
				</section>
			)}
		</div>
	);
}
