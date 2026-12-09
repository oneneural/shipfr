import type { ProjectSummary } from "@shipfr/contracts";
import { AlertTriangle, Archive } from "lucide-react";
import type { ReactElement } from "react";
import { fullTime } from "../issues.ts";
import { isArchived, isHiddenPath, projectName, projectRef } from "../state.ts";
import { CopyCommand } from "./copy-command.tsx";

/**
 * The notice over an archived project's screens (ADR 0013, SHIP-300.7): its issues are read as ever, but ShipFR
 * writes and claims nothing in it, and it offers no ready work. It gives the command that brings it back.
 */
export function ArchivedNotice({ project }: { project: ProjectSummary }): ReactElement | null {
	if (!isArchived(project) || project.archived_at === null) return null;
	return (
		<section
			aria-label={`${projectName(project)} is archived`}
			data-archived-notice=""
			className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-2 border-b bg-muted/50 px-6 py-2.5 text-sm"
		>
			<div className="flex min-w-0 flex-1 basis-96 gap-2">
				<Archive
					className="mt-0.5 size-4 shrink-0 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
				<p className="min-w-0 wrap-anywhere">
					<span className="font-medium">{projectName(project)} is archived </span>
					<span className="text-muted-foreground">
						(since <time dateTime={project.archived_at}>{fullTime(project.archived_at)}</time>). Its
						issues are shown as they are; ShipFR writes and claims nothing in it.
					</span>
				</p>
			</div>
			<div className="flex shrink-0 items-center gap-2" data-archived-undo="">
				<span className="text-muted-foreground">To bring it back</span>
				<CopyCommand command={`shipfr project unarchive ${projectRef(project)}`} />
			</div>
		</section>
	);
}

/**
 * What a project whose folder can't be read shows in place of its issues (SHIP-108, ADR 0013): that it is
 * unavailable, why, and the two ways out, never an empty board or "No issues yet".
 */
export function UnavailableProject({ project }: { project: ProjectSummary }): ReactElement {
	const reason =
		project.diagnostics.find((d) => d.severity === "error")?.message ??
		(isHiddenPath(project.path)
			? "ShipFR can't read the project's folder."
			: `ShipFR can't read the folder ${project.path}.`);
	return (
		<div
			role="alert"
			data-unavailable=""
			className="mx-auto flex w-full max-w-xl flex-col gap-4 px-6 py-12"
		>
			<div className="flex items-center gap-2">
				<AlertTriangle className="size-5 text-destructive" strokeWidth={1.5} aria-hidden="true" />
				<h2 className="font-semibold text-xl">{projectName(project)} is unavailable</h2>
			</div>
			<p className="wrap-anywhere text-muted-foreground">{reason}</p>
			<p className="text-muted-foreground">
				Its issues aren't shown because they can't be read, not because there are none. Nothing is
				written to it until its folder is back.
			</p>
			<div className="flex flex-col gap-1.5 text-sm">
				<span>If it moved, run this in its new folder:</span>
				<CopyCommand command="shipfr project relocate" />
			</div>
			<div className="flex flex-col gap-1.5 text-sm">
				<span>To forget it on this machine (no file is deleted):</span>
				<CopyCommand command={`shipfr project unregister ${project.uid}`} />
			</div>
		</div>
	);
}
