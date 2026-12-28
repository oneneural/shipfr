import type { IssueComments as Comments, CommentView } from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { AlertTriangle, Bot } from "lucide-react";
import { memo, type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import { commentsQuery } from "../api.ts";
import {
	commentAnchor,
	commentAuthor,
	commentByAgent,
	commentNotice,
	commentVia,
	earlierCount,
	shownComments,
} from "../comments.ts";
import { entryKey, useEntryDraft } from "../entry-draft.ts";
import { useSendComment } from "../entry-send.ts";
import { useIssueRefs } from "../issue-refs.ts";
import { fullTime, shortTime } from "../issues.ts";
import { EntryField } from "./entry-field.tsx";
import { Markdown } from "./markdown.tsx";
import { Problems } from "./problems.tsx";
import { Button } from "./ui/button.tsx";

/**
 * An issue's comments (ADR 0021, SHIP-300.5) under its body on the page and in the pane: oldest first, each with its
 * author, how it came and when, and its Markdown rendered as the body is, safely, then the field that adds one
 * (SHIP-428). They follow the files live through the issue's read. The latest `COMMENTS_SHOWN` come with it; the
 * earlier ones are read when asked for.
 */
export function IssueComments({
	projectUid,
	issueRef,
	issueUid,
	name,
	comments,
	unreadable,
	writable,
	removed,
}: {
	projectUid: string;
	/** The issue as the URL names it: the key its read is cached under. */
	issueRef: string;
	/** Its UID, which a comment names; null when its file has none. */
	issueUid: string | null;
	/** What it goes by: its ID, else its UID. */
	name: string;
	comments: Comments;
	/** Why `.shipfr/comments/` can't be read, when it can't. */
	unreadable: string | undefined;
	/** Whether the page may write in the project now. */
	writable: boolean;
	/** The issue is gone from the project. */
	removed: boolean;
}): ReactElement {
	const typed = useEntryDraft(issueUid === null ? null : entryKey("comment", projectUid, issueUid));
	const send = useSendComment(issueRef);
	const [wantsEarlier, setWantsEarlier] = useState(false);
	const earlier = useQuery({ ...commentsQuery(projectUid, issueRef), enabled: wantsEarlier });
	const all = wantsEarlier ? earlier.data : undefined;
	const shown = shownComments(comments.latest, all);
	const hidden = earlierCount(comments, all);
	useCommentTarget(shown, hidden, setWantsEarlier);
	return (
		<section
			aria-labelledby="comments"
			data-toc="Comments"
			data-toc-count={comments.total === 0 ? undefined : comments.total}
			data-comments=""
			className="flex flex-col gap-1"
		>
			<div className="flex min-h-7 items-center gap-2">
				<h2 id="comments" className="scroll-mt-4 font-semibold text-[13px] leading-5">
					Comments
				</h2>
				{comments.total === 0 ? null : (
					<span
						data-comments-count=""
						className="font-mono text-muted-foreground text-xs tabular-nums"
					>
						{comments.total}
					</span>
				)}
			</div>
			{unreadable !== undefined ? (
				<Notice data="folder">The comments can't be read: {unreadable}</Notice>
			) : comments.total === 0 ? null : (
				<>
					{hidden === 0 ? null : (
						<div className="py-1">
							<Button
								variant="ghost"
								size="sm"
								data-comments-earlier=""
								disabled={wantsEarlier && earlier.isFetching}
								onClick={() => setWantsEarlier(true)}
								className="text-muted-foreground"
							>
								{wantsEarlier && earlier.isFetching
									? "Reading earlier comments…"
									: `Show ${hidden} earlier ${hidden === 1 ? "comment" : "comments"}`}
							</Button>
							{earlier.isError ? (
								<Notice data="earlier">
									ShipFR couldn't read the earlier comments: {earlier.error.message}
								</Notice>
							) : null}
						</div>
					)}
					<ol className="flex flex-col divide-y divide-border/60">
						{shown.map((comment) => (
							<Comment key={comment.file} comment={comment} projectUid={projectUid} />
						))}
					</ol>
				</>
			)}
			{/* What is typed stays, also where nothing can be written any more: sending then says why. */}
			{issueUid === null ||
			((!writable || unreadable !== undefined) && typed.text.trim() === "") ? null : (
				<EntryField
					kind="comment"
					projectUid={projectUid}
					issueUid={issueUid}
					name={name}
					removed={removed}
					send={send}
				/>
			)}
		</section>
	);
}

/**
 * A URL naming a comment (`#comment-<id>`, from search) scrolls to it once it shows, reading the earlier comments when
 * it is one of them; once per URL, so a live update never scrolls the page again.
 */
function useCommentTarget(
	shown: readonly CommentView[],
	hidden: number,
	readEarlier: (read: true) => void,
): void {
	const hash = useLocation({ select: (location) => location.hash });
	const done = useRef<string | null>(null);
	useEffect(() => {
		if (!hash.startsWith("comment-") || done.current === hash) return;
		if (!shown.some((comment) => commentAnchor(comment.id) === hash)) {
			if (hidden > 0) readEarlier(true);
			return;
		}
		done.current = hash;
		document.getElementById(hash)?.scrollIntoView({ block: "start" });
	}, [hash, shown, hidden, readEarlier]);
}

/** A comment's text, parsed and drawn again only when it changes. */
const CommentText = memo(Markdown);

/** One comment: who, how and when on one line, as wireframe 03's activity rows, then its text. */
function Comment({
	comment,
	projectUid,
}: {
	comment: CommentView;
	projectUid: string;
}): ReactElement {
	const via = commentVia(comment);
	const notice = commentNotice(comment);
	const issueRefs = useIssueRefs(comment.body ?? "", projectUid);
	const at = comment.created_at;
	return (
		<li
			id={commentAnchor(comment.id)}
			data-comment={comment.id}
			className="flex scroll-mt-4 flex-col gap-1 py-3"
		>
			<div className="flex items-baseline justify-between gap-3 text-sm">
				<p className="min-w-0 truncate">
					<span data-comment-author="" className="font-semibold">
						{commentAuthor(comment)}
					</span>
					{commentByAgent(comment) ? (
						<Bot
							role="img"
							aria-label="Agent"
							className="ml-1.5 inline size-3.5 align-[-2px] text-muted-foreground"
							strokeWidth={1.5}
						/>
					) : null}
					{via === null ? null : (
						<span data-comment-via="" className="text-muted-foreground">
							{" "}
							· {via}
						</span>
					)}
					{comment.reply_to === null ? null : (
						<span className="text-muted-foreground">
							{" "}
							· in reply to <span className="font-mono text-[13px]">{comment.reply_to}</span>
						</span>
					)}
				</p>
				{at === null || Number.isNaN(Date.parse(at)) ? null : (
					<time
						dateTime={at}
						title={fullTime(at)}
						data-comment-time=""
						className="shrink-0 text-muted-foreground text-xs tabular-nums"
					>
						{shortTime(at)}
					</time>
				)}
			</div>
			{notice !== null ? (
				<Notice data="comment">{notice}</Notice>
			) : (
				<>
					{comment.diagnostics.length === 0 ? null : <Problems diagnostics={comment.diagnostics} />}
					<div data-comment-body="">
						<CommentText text={comment.body ?? ""} issueRefs={issueRefs} />
					</div>
				</>
			)}
		</li>
	);
}

/** A quiet notice in place of what can't be shown. */
function Notice({ data, children }: { data: string; children: ReactNode }): ReactElement {
	return (
		<div
			role="status"
			data-comments-notice={data}
			className="flex items-start gap-2 rounded-sm border px-3 py-2 text-sm"
		>
			<AlertTriangle
				className="mt-0.5 size-4 shrink-0 text-muted-foreground"
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<span className="min-w-0 flex-1">{children}</span>
		</div>
	);
}
