import type { IssueSummary } from "@shipfr/contracts";
import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { type ReactElement, useEffect, useRef, useState } from "react";
import { EditDescriptionButton, useDescriptionEditing } from "../components/description-editor.tsx";
import { EditableTitle } from "../components/edit-fields.tsx";
import { IssueBody } from "../components/issue-body.tsx";
import { IssueMenu } from "../components/issue-menu.tsx";
import { IssueProperties, PropertyChips } from "../components/issue-properties.tsx";
import { IssueStepButtons, type IssueSteps, steppedByButton } from "../components/issue-steps.tsx";
import { IssueToc } from "../components/issue-toc.tsx";
import { OpenInButton } from "../components/open-in-button.tsx";
import { Button } from "../components/ui/button.tsx";
import { useTypedKept } from "../entry-send.ts";
import { fileName } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useRecordEditing } from "../record-editing.ts";
import { type IssueScope, SCOPE_LABEL, SCOPE_LIST, VIEW_LIST } from "../view.ts";
import { FieldExtras, goneText, IssueStates, useEditing, useShownIssue } from "./issue-detail.tsx";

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
	steps,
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
	/** The next and the previous issue of the list the person came from. */
	steps: IssueSteps;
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
	const description = useDescriptionEditing(
		gone || error !== null ? null : shown,
		editing !== null,
	);
	const read = gone || error !== null ? null : shown;
	const records = useRecordEditing(read);
	const typed = useTypedKept(projectUid, read);
	const drawn = description.kept ?? records.kept ?? read ?? typed;
	// A sub-issue's breadcrumb goes through its parent, as in Linear.
	const parent = shown?.kind === "full" ? shown.parent : null;

	// The keys scroll the page from the start: focus goes to its body, not left on the row that opened it.
	const body = useRef<HTMLDivElement>(null);
	// Asked before the buttons take focus, which ends it.
	const [byButton] = useState(steppedByButton);
	useEffect(() => {
		if (!byButton) body.current?.focus({ preventScroll: true });
	}, [byButton]);

	useEffect(() => {
		document.title = `${title === null ? heading : `${heading} ${title}`} · ${APP_TITLE}`;
	}, [heading, title]);
	useEffect(
		() => () => {
			document.title = APP_TITLE;
		},
		[],
	);

	const known = !gone && error === null;
	const backText = savedView === undefined ? BACK_TEXT[scope] : "Back to view";

	return (
		<IssueStates states={states}>
			<section
				aria-label={`Issue ${heading}`}
				data-issue-page=""
				data-open-issue=""
				className="absolute inset-0 z-20 flex flex-col bg-background animate-in fade-in [animation-duration:150ms]"
			>
				<div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b px-6 max-sm:px-3">
					{/* On a phone only the issue is named, after the way back to its list. */}
					<Button
						size="icon"
						variant="ghost"
						data-issue-back=""
						aria-label={backText}
						title={backText}
						onClick={onBack}
						className="-mr-2 size-7 sm:hidden"
					>
						<ArrowLeft strokeWidth={1.5} aria-hidden="true" />
					</Button>
					<nav aria-label="Breadcrumb" className="min-w-0 flex-1">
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
						<IssueStepButtons steps={steps} />
						{shown?.issue.id == null || gone ? null : (
							<OpenInButton project={project} issue={issueRef} name={heading} />
						)}
						<IssueMenu
							name={heading}
							id={shown?.issue.id ?? null}
							file={shown?.issue.file ?? null}
							backText={backText}
							onBack={onBack}
						/>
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
						className="relative min-h-0 min-w-0 flex-1 overflow-y-auto outline-none"
					>
						<article className="mx-auto flex max-w-[760px] flex-col gap-7 px-8 pt-6 pb-8 max-sm:px-6">
							<header className="flex flex-col gap-3">
								<div className="flex items-start gap-3">
									<div className="min-w-0 flex-1">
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
									</div>
									<EditDescriptionButton description={description} />
								</div>
								{shown === null ? null : (
									<FieldExtras editing={editing} field="title" issue={shown.issue} />
								)}
								{wide || !known ? null : (
									<PropertyChips shown={shown} project={project} final={final} editing={editing} />
								)}
							</header>
							{drawn !== null ? (
								<IssueBody
									shown={drawn}
									final={final}
									projectUid={projectUid}
									project={project}
									issueRef={issueRef}
									description={description}
									records={records}
									removed={gone}
								/>
							) : gone ? (
								<p className="text-muted-foreground">{goneText(heading, projectName)}</p>
							) : error !== null ? (
								<div role="alert">
									<p className="font-medium">ShipFR couldn't read {heading}.</p>
									<p className="text-muted-foreground">{error}</p>
								</div>
							) : null}
						</article>
					</div>
					{wide && known ? (
						<section
							aria-label="Properties"
							className="relative min-h-0 overflow-y-auto border-l px-4 py-2.5"
						>
							<IssueProperties shown={shown} project={project} final={final} editing={editing}>
								<IssueToc scroller={body} />
							</IssueProperties>
						</section>
					) : null}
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
