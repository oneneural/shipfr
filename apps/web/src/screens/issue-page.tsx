import type { IssueSummary } from "@shipfr/contracts";
import { Link } from "@tanstack/react-router";
import { type ReactElement, useEffect, useRef } from "react";
import { EditableTitle } from "../components/edit-fields.tsx";
import { IssueBody } from "../components/issue-body.tsx";
import { OpenInButton } from "../components/open-in-button.tsx";
import { Button } from "../components/ui/button.tsx";
import { Kbd } from "../components/ui/kbd.tsx";
import { fileName } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { type IssueScope, SCOPE_LABEL, SCOPE_LIST, VIEW_LIST } from "../view.ts";
import {
	FieldExtras,
	goneText,
	IssueStates,
	Properties,
	useEditing,
	useShownIssue,
} from "./issue-detail.tsx";

/** The page's title in the browser while an issue is open, and once it closes. */
const APP_TITLE = "ShipFR";

/**
 * Wireframe 03, as far as M1 goes: an issue as a full page over its project's list. A top bar with the breadcrumb and
 * Back to issues; then the ID, the title and the body in one column, and the properties rail beside it. The two scroll
 * apart, so the rail stays in view however long the body grows (wireframe 03's question). When the page is narrower
 * than both fit (840 px), the properties sit under the title as a compact grid and the page scrolls as one.
 * It follows the issue live and says when it is gone.
 */
export function IssuePage({
	projectUid,
	project,
	projectName,
	scope = "all",
	savedView,
	issueRef,
	row,
	listLoaded,
	wide,
	onBack,
}: {
	projectUid: string;
	/** The project's ref in URLs. */
	project: string;
	projectName: string;
	/** The view the page opened over (SHIP-289.6): the breadcrumb and Back return to it. */
	scope?: IssueScope;
	/** The saved view the page opened over (ADR 0031), by its ref in URLs and its name: the breadcrumb returns to it. */
	savedView?: { readonly ref: string; readonly name: string };
	/** The issue as the URL names it. */
	issueRef: string;
	/** The list's row for it, when the list has one. */
	row: IssueSummary | undefined;
	listLoaded: boolean;
	/** Whether the body and the properties rail fit side by side (840 px of main view and up). */
	wide: boolean;
	/** Back to the list (Esc does the same). */
	onBack: () => void;
}): ReactElement {
	const { shown, gone, error, heading, final, states } = useShownIssue(
		projectUid,
		issueRef,
		row,
		listLoaded,
	);
	const title = shown === null ? null : (shown.issue.title ?? null);
	const editing = useEditing(projectUid, issueRef, gone || error !== null ? null : shown, final);
	// A sub-issue's breadcrumb goes through its parent, as in Linear.
	const parent = shown?.kind === "full" ? shown.parent : null;

	// The keys scroll the page from the start: focus goes to its body, not left on the row that opened it.
	const body = useRef<HTMLDivElement>(null);
	useEffect(() => {
		body.current?.focus({ preventScroll: true });
	}, []);

	useEffect(() => {
		document.title = `${title === null ? heading : `${heading} ${title}`} · ${APP_TITLE}`;
	}, [heading, title]);
	useEffect(
		() => () => {
			document.title = APP_TITLE;
		},
		[],
	);

	// Beside the body when both fit; otherwise under the title, as a compact grid, scrolling with the body.
	const rail =
		gone || error !== null || shown === null ? null : (
			<section
				aria-label="Properties"
				className={wide ? "min-h-0 overflow-y-auto border-l" : "border-b pb-2"}
			>
				<h2 className={cn("font-semibold text-sm", wide && "px-4 pt-5")}>Properties</h2>
				<Properties
					shown={shown}
					project={project}
					editing={editing}
					className={wide ? "flex flex-col px-4 pt-1 pb-5" : "grid grid-cols-2 gap-x-6 pt-1"}
				/>
			</section>
		);

	return (
		<IssueStates states={states}>
			<section
				aria-label={`Issue ${heading}`}
				data-issue-page=""
				data-open-issue=""
				className="absolute inset-0 z-20 flex flex-col bg-background animate-in fade-in [animation-duration:150ms]"
			>
				<div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b px-6">
					{/* On a phone only the issue is named: Back goes to its list. */}
					<nav aria-label="Breadcrumb" className="min-w-0">
						<ol className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-sm">
							<li className="flex items-center gap-1.5 max-sm:hidden">
								<ListLink project={project} scope="all">
									{projectName}
								</ListLink>
							</li>
							<li className="flex items-center gap-1.5 max-sm:hidden">
								<span aria-hidden="true">/</span>
								{savedView === undefined ? (
									<ListLink project={project} scope={scope}>
										{SCOPE_LABEL[scope]}
									</ListLink>
								) : (
									<Link
										to={VIEW_LIST}
										params={{ ref: project, view: savedView.ref }}
										search
										className="rounded-sm transition-colors duration-100 ease-out hover:text-foreground"
									>
										{savedView.name}
									</Link>
								)}
							</li>
							{parent?.resolved && parent.id !== null ? (
								<li className="flex items-center gap-1.5 max-sm:hidden">
									<span aria-hidden="true">/</span>
									<Link
										to="/projects/$ref/issues/$issue"
										search
										params={{ ref: project, issue: parent.id }}
										title={parent.title ?? undefined}
										data-breadcrumb-parent=""
										className="rounded-sm font-mono text-[13px] transition-colors duration-100 ease-out hover:text-foreground"
									>
										{parent.id}
									</Link>
								</li>
							) : null}
							<li className="flex min-w-0 items-center gap-1.5">
								<span aria-hidden="true" className="max-sm:hidden">
									/
								</span>
								<span
									aria-current="page"
									className="truncate font-mono text-[13px] text-foreground"
								>
									{heading}
								</span>
							</li>
						</ol>
					</nav>
					<div className="flex shrink-0 items-center gap-2">
						{shown?.issue.id == null || gone ? null : (
							<OpenInButton project={project} issue={issueRef} name={heading} />
						)}
						<Button variant="outline" size="sm" onClick={onBack} aria-keyshortcuts="Escape">
							{savedView === undefined ? BACK_TEXT[scope] : "Back to view"}
							<Kbd className="max-sm:hidden">Esc</Kbd>
						</Button>
					</div>
				</div>
				<div
					className={cn(
						"min-h-0 flex-1",
						wide
							? "grid grid-cols-[minmax(0,1fr)_280px] grid-rows-[minmax(0,1fr)]"
							: "flex flex-col",
					)}
				>
					<div
						ref={body}
						tabIndex={-1}
						data-issue-page-body=""
						className="min-h-0 min-w-0 flex-1 overflow-y-auto outline-none"
					>
						<article className="mx-auto flex max-w-[760px] flex-col gap-4 px-8 pt-6 pb-12">
							<header className="flex flex-col gap-1 border-b pb-5">
								<span data-issue-id="" className="font-mono text-muted-foreground text-xs">
									{heading}
								</span>
								{editing !== null && title !== null ? (
									<EditableTitle
										as="h1"
										value={title}
										onSave={(next, seen) => editing.edit("title", next, seen)}
										className="font-semibold text-xl leading-7"
									/>
								) : (
									<h1
										className={cn(
											"font-semibold text-xl leading-7",
											title === null && "text-muted-foreground",
										)}
									>
										{title ?? (shown === null ? heading : fileName(shown.issue.file))}
									</h1>
								)}
								{shown === null ? null : (
									<FieldExtras editing={editing} field="title" issue={shown.issue} />
								)}
							</header>
							{wide || rail === null ? null : rail}
							{gone ? (
								<p className="text-muted-foreground">{goneText(heading, projectName)}</p>
							) : error !== null ? (
								<div role="alert">
									<p className="font-medium">ShipFR couldn't read {heading}.</p>
									<p className="text-muted-foreground">{error}</p>
								</div>
							) : shown === null ? null : (
								<IssueBody
									shown={shown}
									final={final}
									projectUid={projectUid}
									project={project}
									issueRef={issueRef}
								/>
							)}
						</article>
					</div>
					{wide && rail !== null ? rail : null}
				</div>
			</section>
		</IssueStates>
	);
}

const BACK_TEXT: Readonly<Record<IssueScope, string>> = {
	all: "Back to issues",
	backlog: "Back to backlog",
	blocked: "Back to blocked issues",
};

/** A link in the breadcrumb back to a list of the project's; a plain link, so a middle-click opens a tab. */
function ListLink({
	project,
	scope,
	children,
}: {
	project: string;
	scope: IssueScope;
	children: string;
}): ReactElement {
	return (
		<Link
			to={SCOPE_LIST[scope]}
			params={{ ref: project }}
			search
			className="rounded-sm transition-colors duration-100 ease-out hover:text-foreground"
		>
			{children}
		</Link>
	);
}
