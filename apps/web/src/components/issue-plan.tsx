import { answerLost } from "@shipfr/client";
import type {
	IssuePlan,
	IssueReviews,
	MissingReview,
	PlanDecision,
	PlanState,
	ReviewPlanInput,
	ReviewView,
} from "@shipfr/contracts";
import { visibleText } from "@shipfr/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { type ReactElement, useId, useState } from "react";
import { issueQuery, NO_FOLDER, reviewsQuery, service } from "../api.ts";
import { newKey } from "../edits.ts";
import { useHeldSubject } from "../form-revision.ts";
import { fullTime, shortTime } from "../issues.ts";
import type { LeftOutLine, LeftOutWhy } from "../left-out.ts";
import { cn } from "../lib/cn.ts";
import { fixOf } from "../settings.ts";
import { statusLabel, useStates } from "../statuses.ts";
import { typedIn, useUnsaved } from "../unsaved.ts";
import { Button } from "./ui/button.tsx";

/** The plan's state as the page says it (ADR 0026). */
const PLAN_STATE_LABEL: Readonly<Record<PlanState, string>> = {
	no_plan: "No plan",
	unreviewed: "Unreviewed",
	approved: "Approved",
	changes_requested: "Changes requested",
	stale: "Stale",
};

const STATE_CLASS: Readonly<Record<PlanState, string>> = {
	no_plan: "text-muted-foreground",
	unreviewed: "text-muted-foreground",
	approved: "text-status-done",
	changes_requested: "text-status-progress",
	stale: "text-status-progress",
};

const UNVERIFIED_LABEL = {
	no_seal: "no seal: not written by ShipFR",
	bad_seal: "its seal doesn't match: edited or forged",
	no_key: "no key on this machine to check it",
} as const;

/** Said when the plan changed between reading it and sending the review: nothing was sent. */
const PLAN_CHANGED =
	"The plan changed since this page showed it, so nothing was written. Read the plan as it is now, then review it.";

/** The first 12 hex digits of a revision, as the page shows revisions. */
const short = (revision: string): string => revision.replace(/^sha256:/, "").slice(0, 12);

/**
 * The plan's review on the issue page (ADR 0026): its state, Approve and Request changes for the revision shown, what
 * changed since the last approval, and every review, each verified, unverified (with why) or stale. A review names the
 * exact revision on the page: one that changed meanwhile is refused, and the page says so. Live through the issue's
 * read, which any change in the project reads again.
 */
export function IssuePlanReview({
	projectUid,
	issueRef,
	plan,
	leftOut,
	bodyLine,
	reviews,
	unreadable,
	writable,
}: {
	projectUid: string;
	/** The issue as the URL names it: the key its reads are cached under. */
	issueRef: string;
	plan: IssuePlan | null;
	/** What the plan holds and the page above doesn't draw. */
	leftOut: readonly LeftOutLine[];
	/** The file's line the issue's body starts on. */
	bodyLine: number;
	reviews: IssueReviews;
	/** Why `.shipfr/reviews/` can't be read, when it can't. */
	unreadable: string | undefined;
	/** Whether the page may write (a project that is paused or archived may not). */
	writable: boolean;
}): ReactElement {
	const queryClient = useQueryClient();
	const [asking, setAsking] = useState<PlanDecision | null>(null);
	const [reason, setReason] = useState("");
	const [sending, setSending] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const [showDiff, setShowDiff] = useState(false);
	const reasonId = useId();
	// Held too once the plan changed under the form: what was typed is there when it opens again.
	useUnsaved(
		asking === "changes_requested" || problem === PLAN_CHANGED
			? typedIn("What to change in the plan", reason)
			: null,
	);
	const subject = useHeldSubject(plan?.revision ?? null);
	if (subject.moved && !sending) {
		// The plan changed under the open form: what was read isn't what would be sent.
		subject.release();
		setAsking(null);
		setProblem(PLAN_CHANGED);
	}
	const ask = (decision: PlanDecision): void => {
		subject.hold();
		setProblem(null);
		setAsking(decision);
	};
	const hasApproval = reviews.reviews.some(
		(review) =>
			review.decision === "approved" &&
			review.standing !== "unverified" &&
			review.standing !== "invalid",
	);
	const diff = useQuery({ ...reviewsQuery(projectUid, issueRef), enabled: showDiff });

	const send = async (decision: PlanDecision): Promise<void> => {
		const revision = subject.held;
		if (plan === null || revision === null || revision !== plan.revision) return;
		setSending(true);
		setProblem(null);
		const input: ReviewPlanInput = {
			scope: { cwd: NO_FOLDER, project: projectUid },
			ref: issueRef,
			decision,
			plan_revision: revision,
			...(decision === "changes_requested" ? { reason: reason.trim() } : {}),
			idempotency_key: newKey(),
		};
		let outcome = await service.reviewPlan(input);
		// The answer was lost, so it may have landed: the same key and input are safe to send once more.
		if (answerLost(outcome)) outcome = await service.reviewPlan(input);
		setSending(false);
		if (!outcome.ok) {
			const stale = outcome.error.code === "conflict.stale_revision";
			setProblem(stale ? PLAN_CHANGED : outcome.error.message);
			if (stale) {
				subject.release();
				setAsking(null);
			}
			void queryClient.invalidateQueries({ queryKey: issueQuery(projectUid, issueRef).queryKey });
			return;
		}
		subject.release();
		setAsking(null);
		setReason("");
		void queryClient.invalidateQueries({ queryKey: issueQuery(projectUid, issueRef).queryKey });
	};

	return (
		<section
			aria-labelledby="plan-review"
			data-plan-review=""
			data-plan-state={reviews.state}
			className="flex flex-col gap-2"
		>
			<h3
				id="plan-review"
				tabIndex={-1}
				className="flex h-8 scroll-mt-4 items-center gap-2 border-b font-medium text-sm outline-none"
			>
				Plan review
				<span data-plan-state-label="" className={cn("font-normal", STATE_CLASS[reviews.state])}>
					{PLAN_STATE_LABEL[reviews.state]}
				</span>
				{plan === null ? null : (
					<span
						className="font-mono font-normal text-[12px] text-muted-foreground"
						data-plan-revision={plan.revision}
						title={plan.revision}
					>
						{short(plan.revision)}
					</span>
				)}
			</h3>
			{unreadable === undefined ? null : <Notice>The reviews can't be read: {unreadable}</Notice>}
			{(reviews.missing ?? []).map((one) => (
				<Notice key={one.uid} data="missing">
					<Missing one={one} here={writable && plan !== null} />
				</Notice>
			))}
			{reviews.state === "stale" ? (
				<p className="text-sm text-status-progress">
					The plan changed since it was last reviewed: a review counts only for the revision it
					names.
				</p>
			) : null}
			{plan === null ? (
				<p className="py-1 text-muted-foreground text-sm">
					No plan to review. Write one in the issue's Plan section.
				</p>
			) : writable ? (
				<div className="flex flex-col gap-2">
					<LeftOut lines={leftOut} from={bodyLine} />
					{asking === null ? (
						<div className="flex flex-wrap items-center gap-2">
							<Button size="sm" data-plan-approve="" onClick={() => ask("approved")}>
								Approve
							</Button>
							<Button
								size="sm"
								variant="outline"
								data-plan-request-changes=""
								onClick={() => ask("changes_requested")}
							>
								Request changes
							</Button>
							{hasApproval ? (
								<Button
									size="sm"
									variant="ghost"
									data-plan-diff-toggle=""
									aria-expanded={showDiff}
									onClick={() => setShowDiff((shown) => !shown)}
								>
									{showDiff ? "Hide changes since approval" : "Changes since approval"}
								</Button>
							) : null}
						</div>
					) : (
						<form
							data-plan-confirm={asking}
							className="flex flex-col gap-2 rounded-sm border p-3 text-sm"
							onSubmit={(event) => {
								event.preventDefault();
								void send(asking);
							}}
						>
							<p>
								{asking === "approved" ? "Approve" : "Request changes to"} the plan as shown above,
								revision{" "}
								<span className="font-mono text-[12px]" title={plan.revision}>
									{short(plan.revision)}
								</span>
								?
							</p>
							{asking === "changes_requested" ? (
								<label htmlFor={reasonId} className="flex flex-col gap-1">
									<span className="text-muted-foreground">What to change</span>
									<input
										id={reasonId}
										data-plan-reason=""
										required
										value={reason}
										onChange={(event) => setReason(event.target.value.replace(/[\r\n]+/g, " "))}
										className="h-8 rounded-sm border border-field bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid"
									/>
								</label>
							) : null}
							<div className="flex gap-2">
								<Button
									size="sm"
									type="submit"
									data-plan-confirm-send=""
									disabled={sending || (asking === "changes_requested" && reason.trim() === "")}
								>
									{asking === "approved" ? "Approve this revision" : "Request changes"}
								</Button>
								<Button
									size="sm"
									variant="ghost"
									type="button"
									onClick={() => {
										subject.release();
										setAsking(null);
										setProblem(null);
									}}
								>
									Cancel
								</Button>
							</div>
						</form>
					)}
				</div>
			) : null}
			{problem === null ? null : <Notice data="problem">{problem}</Notice>}
			{showDiff && diff.data?.diff != null ? (
				<div data-plan-diff="" className="flex flex-col gap-1 text-sm">
					<p className="text-muted-foreground">
						Since {diff.data.diff.review} approved {short(diff.data.diff.from_revision)}
						{diff.data.diff.to_revision === null
							? ""
							: `, now ${short(diff.data.diff.to_revision)}`}
						:
					</p>
					{diff.data.diff.lines.every((line) => line.op === " ") ? (
						<p className="text-muted-foreground">No change.</p>
					) : (
						<pre className="overflow-x-auto rounded-sm border font-mono text-[12px] leading-5">
							{diff.data.diff.lines.map((line, index) => (
								<span
									// biome-ignore lint/suspicious/noArrayIndexKey: lines are positional and never reordered.
									key={index}
									data-diff-op={line.op === "+" ? "added" : line.op === "-" ? "removed" : "kept"}
									className={cn(
										"block px-2",
										line.op === "+" && "bg-diff-mine",
										line.op === "-" && "bg-diff-theirs",
									)}
								>
									<span aria-hidden="true">{line.op === " " ? "  " : `${line.op} `}</span>
									<span className="sr-only">
										{line.op === "+" ? "Added: " : line.op === "-" ? "Removed: " : ""}
									</span>
									{visibleText(line.text)}
								</span>
							))}
						</pre>
					)}
				</div>
			) : null}
			{reviews.reviews.length === 0 ? null : (
				<ol data-reviews="" className="flex flex-col">
					{reviews.reviews.map((review) => (
						<ReviewRow key={review.file} review={review} />
					))}
				</ol>
			)}
		</section>
	);
}

/** Why a line is listed, said beside it; one that isn't drawn is what the list's heading says. */
const LEFT_OUT_WHY: Readonly<Record<LeftOutWhy, string | null>> = {
	undrawn: null,
	unseen: "holds characters that can't be seen",
	folded: "starts a part that is folded above",
	diagram: "starts a diagram: its Source button shows its text",
};

/**
 * What the plan holds and the page doesn't draw, above the buttons that decide on it: each line as the file has it.
 * Nothing when the page draws it whole.
 */
function LeftOut({
	lines,
	from,
}: {
	lines: readonly LeftOutLine[];
	/** The file's line the body starts on. */
	from: number;
}): ReactElement | null {
	const id = useId();
	if (lines.length === 0) return null;
	return (
		<div
			data-plan-left-out=""
			className="flex flex-col gap-1.5 rounded-sm border px-3 py-2 text-sm"
		>
			<p id={id}>Not seen above, and part of this plan:</p>
			<ul aria-labelledby={id} className="flex flex-col gap-1">
				{lines.map(({ line, text, why }) => (
					<li key={line} data-left-out-line={from + line} className="flex items-baseline gap-3">
						<span className="shrink-0 text-muted-foreground text-xs tabular-nums">
							Line {from + line}
						</span>
						<span className="min-w-0">
							<code className="whitespace-pre-wrap break-words font-mono text-[12px]">{text}</code>
							{LEFT_OUT_WHY[why] === null ? null : (
								<span className="block text-muted-foreground text-xs">{LEFT_OUT_WHY[why]}</span>
							)}
						</span>
					</li>
				))}
			</ul>
		</div>
	);
}

/** A decision given on this computer whose file is missing or altered (ADR 0026): what happened, and what to do next. */
function Missing({
	one,
	here,
}: {
	one: MissingReview;
	/** Whether this page's own buttons decide on the plan again. */
	here: boolean;
}): ReactElement {
	if (here && one.decision !== "reopened") {
		return (
			<>
				{one.message} Decide again with Approve or Request changes. If the file comes back as it
				was, it counts again by itself.
			</>
		);
	}
	const next = fixOf(one.next);
	return (
		<>
			{one.message}{" "}
			{next.kind === "command"
				? next.command
				: next.parts.map((part, index) =>
						part.kind === "code" ? (
							// biome-ignore lint/suspicious/noArrayIndexKey: the parts of one sentence are positional.
							<code key={index} className="break-words font-mono text-[12px]">
								{part.text}
							</code>
						) : (
							part.text
						),
					)}
		</>
	);
}

/**
 * One review: its ID, decision, standing, who, how and when, and its reason. An override also says the move it made
 * and the reasons it skipped (ADR 0026).
 */
function ReviewRow({ review }: { review: ReviewView }): ReactElement {
	const states = useStates();
	const skipped = review.refused ?? [];
	return (
		<li
			data-review={review.id}
			data-review-standing={review.standing}
			className="flex flex-col gap-0.5 border-b py-2 text-sm last:border-b-0"
		>
			<span className="flex flex-wrap items-baseline gap-x-2">
				<span className="font-medium">{decisionText(review)}</span>
				{review.move === null ? null : (
					<span data-review-move="">
						{statusLabel(review.move.from, states)} to {statusLabel(review.move.to, states)}
					</span>
				)}
				<Standing review={review} />
				<span className="text-muted-foreground">
					{review.actor ?? "unknown"}
					{review.via === null ? "" : ` (${review.via})`}
				</span>
				{review.created_at === null ? null : (
					<time
						dateTime={review.created_at}
						title={fullTime(review.created_at)}
						className="text-muted-foreground"
					>
						{shortTime(review.created_at)}
					</time>
				)}
				<span className="font-mono text-[12px] text-muted-foreground">{review.id}</span>
			</span>
			{review.reason === null ? null : (
				<span className="break-words">{visibleText(review.reason)}</span>
			)}
			{skipped.length === 0 ? null : (
				<div data-review-skipped="" className="flex flex-col gap-0.5 text-muted-foreground">
					<span>Skipped</span>
					<ul className="flex list-disc flex-col gap-0.5 pl-5">
						{skipped.map((reason, index) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: the refusal's reasons are positional and never reordered.
							<li key={index} className="break-words">
								{reason.message}
							</li>
						))}
					</ul>
				</div>
			)}
		</li>
	);
}

function Standing({ review }: { review: ReviewView }): ReactElement {
	switch (review.standing) {
		case "verified":
			return <span className="text-status-done">Verified</span>;
		case "stale":
			return (
				<span className="text-status-progress" title={review.plan_revision ?? undefined}>
					Stale: of an earlier plan
				</span>
			);
		case "invalid":
			return <span className="text-destructive">Invalid: never counts</span>;
		default:
			return (
				<span className="text-status-progress">
					Unverified: {UNVERIFIED_LABEL[review.unverified ?? "no_seal"]}
				</span>
			);
	}
}

function decisionText(review: ReviewView): string {
	switch (review.decision) {
		case "approved":
			return "Approved";
		case "changes_requested":
			return "Changes requested";
		case "override":
			return "Override";
		case "reopened":
			return "Reopened";
		default:
			return "Review";
	}
}

function Notice({ children, data }: { children: React.ReactNode; data?: string }): ReactElement {
	return (
		<div
			role="status"
			data-plan-notice={data ?? ""}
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
