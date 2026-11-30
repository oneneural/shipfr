import type { Diagnostic, ProjectSummary } from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { projectQuery } from "../api.ts";
import { ViewHeader } from "../components/view-header.tsx";
import { issueCountLabel, projectName, projectRef, STATE_LABEL } from "../state.ts";

/** A project's overview: what it is and where it lives. The issue list and detail take this place next. */
export function ProjectPage({ project }: { project: ProjectSummary }): ReactElement {
	const detail = useQuery(projectQuery(projectRef(project)));
	const name = projectName(project);
	const description = detail.data?.description ?? null;
	const state = STATE_LABEL[project.state];
	const diagnostics: readonly Diagnostic[] = detail.data?.diagnostics ?? project.diagnostics;
	return (
		<>
			<ViewHeader
				trail={[name, "Overview"]}
				title={
					<span className="flex items-center gap-2">
						{name}
						{project.key === null ? null : (
							<span className="rounded-sm border px-1.5 font-mono font-normal text-muted-foreground text-xs leading-5">
								{project.key}
							</span>
						)}
					</span>
				}
			/>
			<div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
				<div className="flex max-w-2xl flex-col gap-6 animate-in fade-in duration-150">
					{description === null ? null : (
						<p className="max-w-[72ch] text-base text-foreground/90">{description}</p>
					)}
					<dl className="grid grid-cols-[8rem_1fr] gap-x-4 gap-y-2.5 text-sm">
						<Property label="Issues">
							<span className="tabular-nums">{issueCountLabel(project.issue_count)}</span>
						</Property>
						<Property label="Folder">
							<span className="break-all font-mono text-[13px]">{project.path}</span>
						</Property>
						<Property label="Key">
							<span className="font-mono text-[13px]">{project.key ?? "None"}</span>
						</Property>
						<Property label="State">
							{state === null ? (
								"Ready"
							) : (
								<span className="flex items-center gap-1.5 text-destructive">
									<AlertTriangle className="size-4" strokeWidth={1.5} aria-hidden="true" />
									{state}
								</span>
							)}
						</Property>
						<Property label="Added">
							<time dateTime={project.added_at} className="tabular-nums">
								{new Date(project.added_at).toLocaleDateString(undefined, {
									year: "numeric",
									month: "short",
									day: "numeric",
								})}
							</time>
						</Property>
					</dl>
					{diagnostics.length === 0 ? null : (
						<section aria-labelledby="problems" className="flex flex-col gap-2">
							<h2 id="problems" className="font-semibold text-sm">
								Problems
							</h2>
							<ul className="flex flex-col gap-1.5">
								{diagnostics.map((d) => (
									<li key={`${d.code}:${d.line ?? ""}:${d.message}`} className="flex gap-2 text-sm">
										<AlertTriangle
											className={
												d.severity === "error"
													? "mt-0.5 size-4 shrink-0 text-destructive"
													: "mt-0.5 size-4 shrink-0 text-status-progress"
											}
											strokeWidth={1.5}
											aria-label={d.severity}
										/>
										<span>{d.message}</span>
									</li>
								))}
							</ul>
						</section>
					)}
				</div>
			</div>
		</>
	);
}

function Property({ label, children }: { label: string; children: ReactNode }): ReactElement {
	return (
		<>
			<dt className="text-muted-foreground">{label}</dt>
			<dd className="min-w-0">{children}</dd>
		</>
	);
}
