import { CHANGELOG_MARKER, type ProjectListItem } from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { type ReactElement, useEffect, useState } from "react";
import { changelogQuery } from "../api.ts";
import { CopyCommand } from "../components/copy-command.tsx";
import { EmptyState } from "../components/empty-state.tsx";
import { Markdown } from "../components/markdown.tsx";
import { Button } from "../components/ui/button.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import { useIssueRefs } from "../issue-refs.ts";
import { useDelayed } from "../lib/hooks.ts";
import { projectName, projectRef } from "../state.ts";

/**
 * A project's changelog (ADR 0031): each released and rolled-back release newest first, with its notes, as the CLI's
 * `release changelog` prints it, and a button that copies its Markdown. Reads only; live, as any release change reads it
 * again. Shipping and rolling back stay in the CLI and MCP for now.
 */
export function ProjectChangelog({ project }: { project: ProjectListItem }): ReactElement {
	const name = projectName(project);
	const query = useQuery(changelogQuery(project.uid));
	const slow = useDelayed(query.isPending, 150);
	const changelog = query.data;
	// The marker line is for `--output`: a reader sees the changelog from its heading.
	const shown = (changelog?.markdown ?? "")
		.replace(`${CHANGELOG_MARKER}\n`, "")
		.replace(/^\n+/, "");
	const issueRefs = useIssueRefs(shown, project.uid);
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<ViewHeader trail={[name, "Changelog"]} title="Changelog">
				{changelog === undefined ? null : (
					<span className="text-muted-foreground text-sm">
						{changelog.releases.length === 1
							? "1 release"
							: `${changelog.releases.length} releases`}
					</span>
				)}
				<div className="ml-auto">
					{changelog === undefined || changelog.releases.length === 0 ? null : (
						<CopyMarkdown markdown={changelog.markdown} />
					)}
				</div>
			</ViewHeader>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex max-w-[880px] flex-col gap-6 px-8 pt-6 pb-12">
					{query.isError ? (
						<p role="alert" className="text-destructive text-sm">
							The changelog can't be read: {query.error.message}
						</p>
					) : changelog === undefined ? (
						slow ? (
							<p className="text-muted-foreground text-sm">Reading the changelog…</p>
						) : null
					) : changelog.releases.length === 0 ? (
						<EmptyState
							name="changelog"
							data-changelog="empty"
							variant="section"
							title="No release has shipped yet"
							sentence="Each release you ship shows here, newest first, with notes written from its issues."
						>
							<CopyCommand
								command={`shipfr release ship <version> --project ${projectRef(project)}`}
							/>
						</EmptyState>
					) : (
						<article data-changelog="releases" aria-label={`${name} changelog`}>
							<Markdown text={shown} variant="document" issueRefs={issueRefs} />
						</article>
					)}
				</div>
			</div>
		</div>
	);
}

/** Copies the changelog's Markdown, marker line and all, as `release changelog --output` writes it. */
function CopyMarkdown({ markdown }: { markdown: string }): ReactElement {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 1000);
		return () => clearTimeout(timer);
	}, [copied]);
	return (
		<Button
			variant="outline"
			size="sm"
			onClick={() => {
				void navigator.clipboard?.writeText(markdown).then(() => setCopied(true));
			}}
		>
			{copied ? <Check className="text-primary" aria-hidden="true" /> : <Copy aria-hidden="true" />}
			{copied ? "Copied" : "Copy Markdown"}
		</Button>
	);
}
