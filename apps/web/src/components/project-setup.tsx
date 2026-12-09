import type { DocMount, ProjectListItem, ProjectRepository } from "@shipfr/contracts";
import { Link } from "@tanstack/react-router";
import { Link2Off } from "lucide-react";
import type { ReactElement } from "react";
import { cn } from "../lib/cn.ts";
import { isHiddenPath, projectRef } from "../state.ts";
import { CopyCommand } from "./copy-command.tsx";
import { EmptyButtons, EmptyState } from "./empty-state.tsx";
import { MachinePath } from "./machine-path.tsx";
import { MountAction, UnmountButton } from "./mount-docs.tsx";

// A project's repositories and doc mounts, as its overview and its settings show them (SHIP-282.11, ADR 0034).

/**
 * The code repositories the project binds (ADR 0016): each by its key, its remote and the folder it covers, with this
 * machine's checkout, or that this machine has none and how to bind one.
 */
export function Repositories({
	repositories,
	projectRef: ref,
}: {
	repositories: readonly ProjectRepository[];
	projectRef: string;
}): ReactElement {
	if (repositories.length === 0) {
		return (
			<EmptyState
				name="overview-repositories"
				variant="section"
				title="No repositories bound"
				sentence="Bind one from inside its checkout, so agents working there reach this project."
			>
				<CopyCommand command={`shipfr project bind --project ${ref}`} />
			</EmptyState>
		);
	}
	return (
		<ul data-repositories="" className="flex flex-col">
			{repositories.map((repository) => (
				<li
					key={repository.key}
					data-repository={repository.key}
					className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-6 gap-y-1 border-b border-border/60 py-3 text-sm last:border-b-0"
				>
					<span className="font-medium font-mono text-[13px]">{repository.key}</span>
					<span className="flex min-w-0 flex-col gap-1">
						<span
							className={cn("break-all", repository.remote === null && "text-muted-foreground")}
						>
							{repository.remote ?? "No remote recorded"}
							{repository.path_base === null ? null : (
								<span className="ml-2 font-mono text-[12px] text-muted-foreground">
									/{repository.path_base}
								</span>
							)}
						</span>
						{repository.local === null ? (
							<span
								data-repository-local=""
								className="flex items-center gap-1.5 text-muted-foreground text-xs"
							>
								<Link2Off className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
								Not bound on this machine
							</span>
						) : (
							<span
								data-repository-local={repository.local.path}
								className="break-all font-mono text-[12px] text-muted-foreground"
								title={
									isHiddenPath(repository.local.common_dir)
										? undefined
										: repository.local.common_dir
								}
							>
								<MachinePath path={repository.local.path} />
							</span>
						)}
					</span>
				</li>
			))}
		</ul>
	);
}

/**
 * The project's doc mounts, each with Unmount (on this machine, ADR 0034), and Mount a folder beneath them; with none,
 * an empty state whose step is mounting one.
 */
export function Mounts({
	mounts,
	project,
}: {
	mounts: readonly DocMount[];
	project: ProjectListItem;
}): ReactElement {
	const ref = projectRef(project);
	if (mounts.length === 0) {
		return (
			<EmptyState
				name="overview-mounts"
				variant="section"
				title="No docs mounted"
				sentence="Mount a folder to read its Markdown in Docs; nothing is copied or changed."
			>
				<EmptyButtons>
					<MountAction project={project} variant="outline" size="sm" />
				</EmptyButtons>
			</EmptyState>
		);
	}
	return (
		<div className="flex flex-col items-start gap-3">
			<ul data-mounts="" className="flex flex-col self-stretch text-sm">
				{mounts.map((mount) => (
					<li
						key={mount.key}
						className="grid grid-cols-[140px_minmax(0,1fr)_auto] items-center gap-x-6 border-b border-border/60 py-2 last:border-b-0"
					>
						<span className="font-mono text-[13px]">{mount.key}</span>
						<Link
							to="/projects/$ref/docs"
							params={{ ref }}
							className="truncate font-mono text-[13px] text-muted-foreground underline-offset-4 hover:underline"
						>
							{mount.path}
						</Link>
						<span className="flex items-center gap-2 text-muted-foreground text-xs">
							{mount.editable === false ? "Read-only" : "Writable"}
							<UnmountButton project={project} mount={mount} />
						</span>
					</li>
				))}
			</ul>
			<MountAction project={project} variant="outline" size="sm" />
		</div>
	);
}
