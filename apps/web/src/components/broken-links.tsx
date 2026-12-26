import type { DocLink } from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, FileText, ListTodo, Unlink } from "lucide-react";
import { type ReactElement, useEffect } from "react";
import { docLinksQuery } from "../api.ts";
import { LINK_PROBLEM_TEXT, type LinkFile, linksByFile, writtenLink } from "../docs.ts";
import { cn } from "../lib/cn.ts";
import { useDelayed } from "../lib/hooks.ts";

const APP_TITLE = "ShipFR";

/**
 * The docs view's entry to the project's broken and ambiguous links (SHIP-330.3): a row above the tree with their
 * count, opening the list. It shows once the count is known, and stays when it is zero, so the list is always found.
 */
export function BrokenLinksEntry({
	projectRef: ref,
	projectUid,
	current,
}: {
	projectRef: string;
	projectUid: string;
	current: boolean;
}): ReactElement | null {
	const { data } = useQuery(docLinksQuery(projectUid));
	if (data === undefined) return null;
	const problems = data.checked.unresolved + data.checked.ambiguous;
	return (
		<Link
			to="/projects/$ref/docs/links"
			params={{ ref }}
			data-broken-links-entry={problems}
			aria-current={current ? "page" : undefined}
			className={cn(
				"mb-3 flex h-7 items-center gap-2 rounded-sm px-2 text-[13px] transition-colors duration-100 ease-out hover:bg-muted/70",
				current ? "item-highlight font-medium text-foreground" : "text-foreground/85",
			)}
		>
			<Unlink
				className="size-3.5 shrink-0 text-muted-foreground"
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<span className="flex-1">Broken links</span>
			<span
				className={cn(
					"tabular-nums text-xs",
					problems === 0 ? "text-muted-foreground" : "text-foreground",
				)}
			>
				{problems}
			</span>
		</Link>
	);
}

/**
 * Every broken and ambiguous link of the project's documents and issue bodies, by file and line (SHIP-330.3, ADR 0027):
 * each with what it names, and why it names no document, or the documents it may mean. Always current: the service
 * checks the links against the documents listed now, and any change in the project reads it again.
 */
export function BrokenLinks({
	projectRef: ref,
	projectUid,
}: {
	projectRef: string;
	projectUid: string;
}): ReactElement {
	const query = useQuery(docLinksQuery(projectUid));
	const slow = useDelayed(query.isPending, 150);

	useEffect(() => {
		document.title = `Broken links · ${APP_TITLE}`;
		return () => {
			document.title = APP_TITLE;
		};
	}, []);

	return (
		<div className="min-h-0 flex-1 overflow-y-auto">
			<section
				aria-labelledby="broken-links-heading"
				className="mx-auto flex max-w-3xl flex-col gap-4 px-8 py-6"
			>
				<header className="flex flex-col gap-1">
					<h2 id="broken-links-heading" className="font-semibold text-lg">
						Broken links
					</h2>
					{query.data === undefined ? null : <Summary checked={query.data.checked} />}
				</header>
				{query.isError ? (
					<div role="alert">
						<p className="font-medium">ShipFR couldn't check the links.</p>
						<p className="text-muted-foreground">{query.error.message}</p>
					</div>
				) : query.data === undefined ? (
					slow ? (
						<div className="flex flex-col gap-2" aria-hidden="true">
							<span className="h-3 w-48 rounded-sm bg-muted" />
							<span className="h-3 w-64 rounded-sm bg-muted" />
						</div>
					) : null
				) : query.data.links.length === 0 ? (
					<p className="text-muted-foreground">Every link to a document names one document.</p>
				) : (
					<ul className="flex flex-col gap-4">
						{linksByFile(query.data.links).map((file) => (
							<FileLinks key={file.file} file={file} projectRef={ref} />
						))}
					</ul>
				)}
			</section>
		</div>
	);
}

function Summary({
	checked,
}: {
	checked: {
		documents: number;
		issues: number;
		links: number;
		unresolved: number;
		ambiguous: number;
	};
}): ReactElement {
	const of = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;
	return (
		<p className="text-muted-foreground text-sm" data-broken-links-summary="">
			{of(checked.links, "link")} checked in {of(checked.documents, "document")} and{" "}
			{of(checked.issues, "issue")}: {checked.unresolved} broken, {checked.ambiguous} ambiguous.
		</p>
	);
}

/** One file's problems: the file, opening its document or issue, then each link by line. */
function FileLinks({
	file,
	projectRef: ref,
}: {
	file: LinkFile;
	projectRef: string;
}): ReactElement {
	const label = (
		<>
			{file.source === "issue" ? (
				<ListTodo
					className="size-3.5 shrink-0 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
			) : (
				<FileText
					className="size-3.5 shrink-0 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
			)}
			{file.issue === null ? null : (
				<span className="shrink-0 whitespace-nowrap font-medium">{file.issue}</span>
			)}
			<span className="min-w-0 break-all font-mono text-xs">{file.file}</span>
		</>
	);
	const heading = "flex items-center gap-1.5 text-sm";
	return (
		<li className="flex flex-col gap-1.5 rounded-sm border p-3" data-broken-links-file={file.file}>
			{file.source === "issue" && file.issue !== null ? (
				<Link
					to="/projects/$ref/issues/$issue"
					params={{ ref, issue: file.issue }}
					className={cn(heading, "hover:underline")}
				>
					{label}
				</Link>
			) : file.source === "document" ? (
				<Link
					to="/projects/$ref/docs/$"
					params={{ ref, _splat: file.file }}
					className={cn(heading, "hover:underline")}
				>
					{label}
				</Link>
			) : (
				<span className={heading}>{label}</span>
			)}
			<ul className="flex flex-col gap-1">
				{file.links.map((link) => (
					<LinkRow key={`${link.form}:${link.target}`} link={link} projectRef={ref} />
				))}
			</ul>
		</li>
	);
}

function LinkRow({ link, projectRef: ref }: { link: DocLink; projectRef: string }): ReactElement {
	return (
		<li
			className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-2 text-sm"
			data-broken-link={writtenLink(link)}
			data-link-state={link.state}
		>
			<span className="pt-px text-muted-foreground text-xs tabular-nums">
				{link.line === null ? "" : `line ${link.line}`}
			</span>
			<span className="flex min-w-0 flex-col gap-0.5">
				<span className="flex items-start gap-1.5">
					<AlertTriangle
						className="mt-0.5 size-3.5 shrink-0 text-status-progress"
						strokeWidth={1.5}
						role="img"
						aria-label={link.state === "ambiguous" ? "ambiguous" : "broken"}
					/>
					<code className="min-w-0 break-all font-mono text-[13px]">{writtenLink(link)}</code>
				</span>
				<span className="pl-5 text-muted-foreground">
					<Problem link={link} projectRef={ref} />
				</span>
			</span>
		</li>
	);
}

/** Why the link names no single document: the reason, with the listed path for a case mismatch; the candidates. */
function Problem({ link, projectRef: ref }: { link: DocLink; projectRef: string }): ReactElement {
	const open = (path: string): ReactElement => (
		<Link
			key={path}
			to="/projects/$ref/docs/$"
			params={{ ref, _splat: path }}
			className="font-mono text-foreground text-xs underline underline-offset-4"
		>
			{path}
		</Link>
	);
	if (link.state === "ambiguous") {
		return (
			<>
				Names more than one document:{" "}
				{link.candidates.map((path, i) => (
					<span key={path}>
						{i === 0 ? null : ", "}
						{open(path)}
					</span>
				))}
			</>
		);
	}
	if (link.reason === null) return <>Names no document</>;
	if (link.reason === "case_mismatch" && link.listed_path !== null) {
		return (
			<>
				{LINK_PROBLEM_TEXT.case_mismatch} {open(link.listed_path)}
			</>
		);
	}
	return <>{LINK_PROBLEM_TEXT[link.reason]}</>;
}
