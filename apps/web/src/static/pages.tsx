import type {
	SiteComment,
	SiteDocumentPage,
	SiteIndexPage,
	SiteIssueLink,
	SiteIssuePage,
	SiteLeftOutKind,
	SiteListed,
	SitePageLinks,
} from "@shipfr/contracts";
import { SITE_LEFT_OUT_TITLE } from "@shipfr/contracts";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { Markdown, type StaticRendering } from "../components/markdown.tsx";
import { bodyCriteria } from "../criteria.ts";

// The static site's pages (ADR 0034), as React elements rendered once to markup: an issue, a document and the index.
// Every link in them is relative and names a file; a record the site doesn't hold is text titled so.

/** Told of every record or image a page shows as text because the site doesn't hold it. */
export type LeftOutSink = (kind: SiteLeftOutKind, target: string) => void;

function rendering(links: SitePageLinks, leftOut: LeftOutSink): StaticRendering {
	return { links, leftOut };
}

/** A body: drawn as Markdown, or as the text core gives for one that can't be. */
function Body({
	text,
	links,
	leftOut,
	...drawn
}: {
	text: string;
	links: SitePageLinks;
	leftOut: LeftOutSink;
} & Pick<ComponentProps<typeof Markdown>, "variant" | "criteria">): ReactElement {
	if (links.undrawn === undefined) {
		return <Markdown text={text} {...drawn} site={rendering(links, leftOut)} />;
	}
	for (const { kind, target } of links.undrawn) leftOut(kind, target);
	return <div className="undrawn">{text}</div>;
}

/** The bar on every page: the site's title, linking to the index, where search is. */
function Top({ title, home }: { title: string; home: string }): ReactElement {
	return (
		<header className="top">
			<a href={home}>{title}</a>
			<span className="meta">Read-only snapshot · search on the index page</span>
		</header>
	);
}

function Foot(): ReactElement {
	return <footer className="foot">Written by shipfr export site. A read-only snapshot.</footer>;
}

function IssueLink({ link, leftOut }: { link: SiteIssueLink; leftOut: LeftOutSink }): ReactElement {
	const text = (
		<>
			<span className="id">{link.id}</span> {link.title ?? ""}
		</>
	);
	if (link.href === null) {
		leftOut("issue", link.id);
		return (
			<span className="left-out" title={SITE_LEFT_OUT_TITLE}>
				{text}
			</span>
		);
	}
	return <a href={link.href}>{text}</a>;
}

function Field({ name, children }: { name: string; children: ReactNode }): ReactElement {
	return (
		<>
			<dt>{name}</dt>
			<dd>{children}</dd>
		</>
	);
}

/** The index page's link back from a page in a folder: `../` for each folder it is in. */
function homeOf(path: string): string {
	return `${"../".repeat(path.split("/").length - 1)}index.html`;
}

export function IssuePage({
	page,
	site,
	leftOut,
}: {
	page: SiteIssuePage;
	site: string;
	leftOut: LeftOutSink;
}): ReactElement {
	const criteria = bodyCriteria(page.criteria, page.body_line);
	return (
		<>
			<Top title={site} home={homeOf(page.path)} />
			<main>
				<p className="id">{page.id}</p>
				<h1 className="title">{page.title}</h1>
				<dl className="fields">
					<Field name="Status">{page.status ?? "None"}</Field>
					{page.type === null ? null : <Field name="Type">{page.type}</Field>}
					{page.priority === null ? null : <Field name="Priority">{page.priority}</Field>}
					{page.labels.length === 0 ? null : <Field name="Labels">{page.labels.join(", ")}</Field>}
					{page.assignee === null ? null : <Field name="Assignee">{page.assignee}</Field>}
					{page.milestone === null ? null : <Field name="Milestone">{page.milestone}</Field>}
					{page.epic === null ? null : <Field name="Epic">{page.epic}</Field>}
					{page.parent === null ? null : (
						<Field name="Parent">
							<IssueLink link={page.parent} leftOut={leftOut} />
						</Field>
					)}
					{page.children.length === 0 ? null : (
						<Field name="Children">
							<ul>
								{page.children.map((child) => (
									<li key={child.id}>
										<IssueLink link={child} leftOut={leftOut} />
									</li>
								))}
							</ul>
						</Field>
					)}
					{page.blocked_by.length === 0 ? null : (
						<Field name="Blocked by">
							<ul>
								{page.blocked_by.map((blocker) => (
									<li key={blocker.id}>
										<IssueLink link={blocker} leftOut={leftOut} />
									</li>
								))}
							</ul>
						</Field>
					)}
					{criteria === null ? null : (
						<Field name="Criteria">
							{criteria.progress.acceptance_criteria.checked}/
							{criteria.progress.acceptance_criteria.total} acceptance criteria checked
						</Field>
					)}
				</dl>
				<div className="body">
					{page.body === null || page.body.trim() === "" ? (
						<p className="left-out">No description.</p>
					) : (
						<Body text={page.body} criteria={criteria} links={page.links} leftOut={leftOut} />
					)}
				</div>
				{page.comments === null ? null : <Comments comments={page.comments} leftOut={leftOut} />}
			</main>
			<Foot />
		</>
	);
}

function Comments({
	comments,
	leftOut,
}: {
	comments: readonly SiteComment[];
	leftOut: LeftOutSink;
}): ReactElement {
	return (
		<section className="part">
			<h2>Comments</h2>
			{comments.length === 0 ? <p className="left-out">No comments.</p> : null}
			{comments.map((comment, index) => (
				// Comments have no ID of their own that is safe to show: their order is the file's.
				// biome-ignore lint/suspicious/noArrayIndexKey: rendered once, never reordered
				<article className="comment" key={index}>
					<header>
						{comment.author ?? "Someone"}
						{comment.created_at === null ? "" : ` · ${comment.created_at}`}
					</header>
					<div className="body">
						<Body text={comment.body} links={comment.links} leftOut={leftOut} />
					</div>
				</article>
			))}
		</section>
	);
}

export function DocumentPage({
	page,
	site,
	leftOut,
}: {
	page: SiteDocumentPage;
	site: string;
	leftOut: LeftOutSink;
}): ReactElement {
	const facts = [page.id, page.status, page.date].filter((fact) => fact !== null);
	return (
		<>
			<Top title={site} home={homeOf(page.path)} />
			<main>
				<p className="id">{page.source}</p>
				<h1 className="title">{page.title}</h1>
				{facts.length === 0 ? null : <p className="subtitle">{facts.join(" · ")}</p>}
				<div className="body document">
					<Body text={page.body} variant="document" links={page.links} leftOut={leftOut} />
				</div>
			</main>
			<Foot />
		</>
	);
}

function Listed({ items }: { items: readonly SiteListed[] }): ReactElement {
	return (
		<ul className="list">
			{items.map((item) => (
				<li key={item.href}>
					{item.id === null ? null : <span className="id">{item.id}</span>}
					<a href={item.href}>{item.title}</a>
					{item.status === null ? null : <span className="status">{item.status}</span>}
				</li>
			))}
		</ul>
	);
}

export function IndexPage({ page }: { page: SiteIndexPage }): ReactElement {
	const name = [page.project.key, page.project.name].filter((part) => part !== null).join(" · ");
	return (
		<>
			<Top title={page.title} home="index.html" />
			<main>
				<h1 className="title">{page.title}</h1>
				{name === "" || name === page.title ? null : <p className="subtitle">{name}</p>}
				<ul className="selection">
					{page.selection.map((line) => (
						<li key={line}>{line}</li>
					))}
				</ul>
				<div className="search">
					<label className="sr-only" htmlFor="search">
						Search this snapshot
					</label>
					<input
						id="search"
						type="search"
						placeholder="Search issues and documents"
						autoComplete="off"
					/>
				</div>
				<p className="search-status" id="search-status" aria-live="polite" />
				<ul className="list" id="results" hidden />
				<div id="lists">
					{page.issues.length === 0 ? null : (
						<section className="part">
							<h2>Issues ({page.issues.length})</h2>
							<Listed items={page.issues} />
						</section>
					)}
					{page.documents.length === 0 ? null : (
						<section className="part">
							<h2>Documents ({page.documents.length})</h2>
							<Listed items={page.documents} />
						</section>
					)}
				</div>
			</main>
			<Foot />
		</>
	);
}
