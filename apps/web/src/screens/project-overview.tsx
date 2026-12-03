import type { DocMount, ProjectListItem, ProjectRepository } from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { FolderGit2, House, Link2Off } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { projectQuery } from "../api.ts";
import { CopyCommand } from "../components/copy-command.tsx";
import { Markdown } from "../components/markdown.tsx";
import { Problems } from "../components/problems.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import { useIssueRefs } from "../issue-refs.ts";
import { fullTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useDelayed } from "../lib/hooks.ts";
import { issueCountLabel, LOCATION_LABEL, projectName, projectRef, STATE_LABEL } from "../state.ts";

/**
 * A project's overview (SHIP-282.11): where it lives (the home or its own folder, ADR 0016), the code repositories it
 * binds with this machine's checkout of each, its doc mounts, and its descriptor's text as Markdown. Live: a change to
 * the descriptor (a bind, a mount) reads it again.
 */
export function ProjectOverview({ project }: { project: ProjectListItem }): ReactElement {
	const name = projectName(project);
	const ref = projectRef(project);
	const query = useQuery(projectQuery(project.uid));
	const slow = useDelayed(query.isPending, 150);
	const detail = query.data;
	const issueRefs = useIssueRefs(detail?.overview ?? "", project.uid);
	const state = STATE_LABEL[project.state];
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<ViewHeader trail={[name, "Overview"]} title={name}>
				{project.key === null ? null : (
					<span className="font-mono text-muted-foreground text-sm">{project.key}</span>
				)}
				{state === null ? null : <span className="text-destructive text-sm">{state}</span>}
			</ViewHeader>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex max-w-[880px] flex-col gap-8 px-8 pt-6 pb-12">
					<Problems diagnostics={project.diagnostics} />
					{detail?.description == null ? null : (
						<p className="text-[15px] leading-6">{detail.description}</p>
					)}
					<Section title="Where it lives">
						<dl className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-6 gap-y-3 text-sm">
							<dt className="text-muted-foreground">Location</dt>
							<dd data-project-location={project.location} className="flex items-center gap-2">
								{project.location === "home" ? (
									<House
										className="size-4 text-muted-foreground"
										strokeWidth={1.5}
										aria-hidden="true"
									/>
								) : (
									<FolderGit2
										className="size-4 text-muted-foreground"
										strokeWidth={1.5}
										aria-hidden="true"
									/>
								)}
								{LOCATION_LABEL[project.location]}
							</dd>
							<dt className="text-muted-foreground">Folder</dt>
							<dd className="break-all font-mono text-[13px]">{project.path}</dd>
							{project.git === null ? null : (
								<>
									<dt className="text-muted-foreground">Branch</dt>
									<dd className="font-mono text-[13px]">
										{project.git.home_branch.replace(/^refs\/heads\//, "")}
									</dd>
								</>
							)}
							<dt className="text-muted-foreground">Issues</dt>
							<dd>
								<Link
									to="/projects/$ref"
									params={{ ref }}
									className="underline-offset-4 hover:underline"
								>
									{issueCountLabel(project.issue_count)}
								</Link>
							</dd>
							<dt className="text-muted-foreground">Added</dt>
							<dd>
								<time dateTime={project.added_at}>{fullTime(project.added_at)}</time>
							</dd>
						</dl>
					</Section>
					{query.isError ? (
						<div role="alert">
							<p className="font-medium">ShipFR couldn't read {name}'s descriptor.</p>
							<p className="text-muted-foreground">{query.error.message}</p>
						</div>
					) : detail === undefined ? (
						slow ? (
							<div className="flex flex-col gap-2" aria-hidden="true">
								<span className="h-3 w-3/4 rounded-sm bg-muted" />
								<span className="h-3 w-1/2 rounded-sm bg-muted" />
							</div>
						) : null
					) : (
						<>
							<Section title="Repositories" count={detail.repositories?.length ?? 0}>
								<Repositories repositories={detail.repositories ?? []} projectRef={ref} />
							</Section>
							<Section title="Doc mounts" count={detail.documentation.length}>
								<Mounts mounts={detail.documentation} projectRef={ref} />
							</Section>
							{detail.overview === null || detail.overview.trim() === "" ? null : (
								<Section title="About">
									<Markdown text={detail.overview} issueRefs={issueRefs} />
								</Section>
							)}
							<p className="text-muted-foreground text-xs">
								<span className="font-mono">{detail.descriptor.file}</span>
								{detail.descriptor.revision === null ? null : (
									<>
										{" · "}
										<span className="font-mono" title={detail.descriptor.revision}>
											{detail.descriptor.revision.replace(/^sha256:/, "").slice(0, 12)}
										</span>
									</>
								)}
							</p>
						</>
					)}
				</div>
			</div>
		</div>
	);
}

function Section({
	title,
	count,
	children,
}: {
	title: string;
	count?: number;
	children: ReactNode;
}): ReactElement {
	const id = `overview-${title.toLowerCase().replace(/[^a-z]+/g, "-")}`;
	return (
		<section aria-labelledby={id} className="flex flex-col gap-3">
			<h2 id={id} className="flex items-center gap-2 border-b pb-2 font-semibold text-sm">
				{title}
				{count === undefined ? null : (
					<span className="font-normal text-muted-foreground tabular-nums">{count}</span>
				)}
			</h2>
			{children}
		</section>
	);
}

/**
 * The code repositories the project binds (ADR 0016): each by its key, its remote and the folder it covers, with this
 * machine's checkout, or that this machine has none and how to bind one.
 */
function Repositories({
	repositories,
	projectRef: ref,
}: {
	repositories: readonly ProjectRepository[];
	projectRef: string;
}): ReactElement {
	if (repositories.length === 0) {
		return (
			<div className="flex max-w-xl flex-col gap-3 text-sm">
				<p className="text-muted-foreground">
					No code repositories are bound. Bind one, from inside its checkout, so agents working in
					it reach this project.
				</p>
				<CopyCommand command={`shipfr project bind --project ${ref}`} />
			</div>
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
								title={repository.local.common_dir}
							>
								{repository.local.path}
							</span>
						)}
					</span>
				</li>
			))}
		</ul>
	);
}

function Mounts({
	mounts,
	projectRef: ref,
}: {
	mounts: readonly DocMount[];
	projectRef: string;
}): ReactElement {
	if (mounts.length === 0) {
		return <p className="text-muted-foreground text-sm">No docs are mounted.</p>;
	}
	return (
		<ul className="flex flex-col text-sm">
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
					<span className="text-muted-foreground text-xs">
						{mount.editable === false ? "Read-only" : "Writable"}
					</span>
				</li>
			))}
		</ul>
	);
}
