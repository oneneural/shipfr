import { answerLost } from "@shipfr/client";
import type {
	AddEvidenceInput,
	CriterionEvidence,
	EvidenceOutcome,
	EvidenceStaleReason,
	EvidenceSummary,
	IssueEvidence,
} from "@shipfr/contracts";
import { visibleText } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { type ReactElement, useId, useState } from "react";
import { issueQuery, NO_FOLDER, service } from "../api.ts";
import { newKey } from "../edits.ts";
import { fullTime, shortTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { fieldsText, typedIn, useUnsaved } from "../unsaved.ts";
import { Button } from "./ui/button.tsx";

/** Why a record went stale, as the page says it (ADR 0026). */
const REASON_LABEL: Readonly<Record<EvidenceStaleReason, string>> = {
	plan_changed: "the plan changed",
	criterion_changed: "the criterion changed",
	reopened: "the issue was reopened",
};

/** The place of a criterion's evidence on the page. */
export function evidenceAnchor(criterion: string): string {
	return `evidence-${criterion}`;
}

const FIELD =
	"rounded-sm border border-field bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid";

/**
 * Each acceptance criterion's evidence on the issue page (ADR 0026): the record that stands for it (passed or failed,
 * self-reported or observed, and its source), the stale ones with why, and the older ones as history. The box stays a
 * separate, self-reported fact. A person records their own observation here: the service makes it theirs, from the web,
 * and ShipFR derives its provenance. Live through the issue's read, which any change in the project reads again.
 */
export function IssueEvidencePanel({
	projectUid,
	issueRef,
	evidence,
	plan,
	unreadable,
	writable,
}: {
	projectUid: string;
	/** The issue as the URL names it: the key its reads are cached under. */
	issueRef: string;
	evidence: IssueEvidence;
	/** The plan's revision, which a record is bound to; null without a plan. */
	plan: string | null;
	/** Why `.shipfr/evidence/` can't be read, when it can't. */
	unreadable: string | undefined;
	/** Whether the page may write (a project that is paused or archived may not). */
	writable: boolean;
}): ReactElement {
	const criteria = evidence.criteria;
	const live = criteria.filter((criterion) => !criterion.removed && criterion.text !== null);
	const passed = live.filter((criterion) => criterion.current?.outcome === "passed").length;
	const [observing, setObserving] = useState(false);
	return (
		<section
			id="evidence"
			tabIndex={-1}
			aria-label="Evidence"
			data-evidence=""
			className="flex scroll-mt-4 flex-col gap-2 outline-none"
		>
			{live.length === 0 ? null : (
				<p data-evidence-summary="" className="text-muted-foreground text-xs">
					{passed} of {live.length} passed
				</p>
			)}
			{unreadable === undefined ? null : <Notice>The evidence can't be read: {unreadable}</Notice>}
			{criteria.length === 0 ? (
				<p className="py-1 text-muted-foreground text-sm">
					No acceptance criteria to show evidence for.
				</p>
			) : (
				<ol data-evidence-criteria="" className="flex flex-col">
					{criteria.map((criterion) => (
						<CriterionRow key={criterion.id} criterion={criterion} />
					))}
				</ol>
			)}
			{criteria.length > 0 ? (
				<p className="text-muted-foreground text-xs">
					A checked box is self-reported. Evidence says who or what produced it.
				</p>
			) : null}
			{writable && live.length > 0 ? (
				observing ? (
					<ObservationForm
						projectUid={projectUid}
						issueRef={issueRef}
						criteria={live}
						plan={plan}
						onDone={() => setObserving(false)}
					/>
				) : (
					<div>
						<Button
							size="sm"
							variant="outline"
							data-evidence-observe=""
							onClick={() => setObserving(true)}
						>
							Record an observation
						</Button>
					</div>
				)
			) : null}
		</section>
	);
}

/** One criterion: its ID and text, its box, the evidence that stands for it, then the stale records and the older ones. */
function CriterionRow({ criterion }: { criterion: CriterionEvidence }): ReactElement {
	const { current } = criterion;
	return (
		<li
			id={evidenceAnchor(criterion.id)}
			tabIndex={-1}
			data-evidence-criterion={criterion.id}
			data-evidence-current={current?.id ?? ""}
			className="flex scroll-mt-4 flex-col outline-none focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid gap-1 border-b py-2 text-sm last:border-b-0"
		>
			<span className="flex flex-wrap items-baseline gap-x-2">
				<span className="font-mono text-[12px] text-muted-foreground">{criterion.id}</span>
				{criterion.text === null ? (
					<span className="text-muted-foreground italic">Gone from the issue</span>
				) : (
					<span
						className={cn(
							"min-w-0 break-words",
							criterion.removed && "text-muted-foreground line-through",
						)}
					>
						{visibleText(criterion.text)}
					</span>
				)}
				{criterion.text === null ? null : (
					<span className="text-muted-foreground text-xs">
						{criterion.checked ? "Checked" : "Not checked"}
					</span>
				)}
			</span>
			{current === null ? (
				<span className="text-muted-foreground">No current evidence</span>
			) : (
				<RecordLine record={current} />
			)}
			{current?.commit_check === undefined ? null : (
				<span
					data-evidence-commit={current.commit_check.link}
					className="min-w-0 break-words text-muted-foreground text-xs"
				>
					{sentence(current.commit_check.text)}
				</span>
			)}
			{criterion.stale.map((stale) => (
				<span
					key={stale.id}
					data-evidence-stale={stale.id}
					className="flex flex-wrap items-baseline gap-x-2 text-muted-foreground"
				>
					<span className="text-status-progress">Stale</span>
					<span>
						{stale.id}, {outcomeWord(stale.outcome)}, {provenanceWord(stale).toLowerCase()}:{" "}
						{reasonsText(stale.reasons)}
					</span>
				</span>
			))}
			{criterion.history.length === 0 ? null : (
				<span data-evidence-history="" className="text-muted-foreground text-xs">
					Earlier:{" "}
					{criterion.history
						.map((older) => `${older.id} (${outcomeWord(older.outcome)})`)
						.join(", ")}
				</span>
			)}
		</li>
	);
}

/** "made at 4f1e2ab; ..." as a sentence starts: "Made at 4f1e2ab; ...". */
function sentence(text: string): string {
	return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** The record that stands for a criterion: what it showed, who produced it and how, its source and when. */
function RecordLine({ record }: { record: EvidenceSummary }): ReactElement {
	return (
		<span
			data-evidence-record={record.id}
			data-evidence-outcome={record.outcome ?? ""}
			data-evidence-provenance={record.provenance ?? ""}
			className="flex flex-wrap items-baseline gap-x-2"
		>
			<span
				className={cn(
					"font-medium",
					record.outcome === "passed" && "text-status-done",
					record.outcome === "failed" && "text-destructive",
				)}
			>
				{record.outcome === "passed"
					? "Passed"
					: record.outcome === "failed"
						? "Failed"
						: "Unknown"}
			</span>
			<span>{provenanceWord(record)}</span>
			<span className="text-muted-foreground">{record.actor ?? "unknown"}</span>
			{record.source === null ? null : (
				<span className="min-w-0 break-words">{visibleText(record.source)}</span>
			)}
			{record.created_at === null ? null : (
				<time
					dateTime={record.created_at}
					title={fullTime(record.created_at)}
					className="text-muted-foreground"
				>
					{shortTime(record.created_at)}
				</time>
			)}
			<span className="font-mono text-[12px] text-muted-foreground">{record.id}</span>
		</span>
	);
}

/**
 * A person's own observation (ADR 0026): which criteria, whether it passed, and what they looked at. The service
 * records it as the local user, from the web; ShipFR derives whether it is observed or self-reported.
 */
function ObservationForm({
	projectUid,
	issueRef,
	criteria,
	plan,
	onDone,
}: {
	projectUid: string;
	issueRef: string;
	criteria: readonly CriterionEvidence[];
	plan: string | null;
	onDone: () => void;
}): ReactElement {
	const queryClient = useQueryClient();
	/** The criteria picked, each with its words as they were read when it was picked. */
	const [picked, setPicked] = useState<ReadonlyMap<string, string>>(new Map());
	const [seenPlan, setSeenPlan] = useState(plan);
	const [outcome, setOutcome] = useState<EvidenceOutcome>("passed");
	const [source, setSource] = useState("");
	const [notes, setNotes] = useState("");
	const [sending, setSending] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const id = useId();
	useUnsaved(typedIn("Observation", fieldsText({ "What you looked at": source, Notes: notes })));

	const chosen = [...picked.keys()];
	/**
	 * Drops the picks that `now` no longer says as they were read, and says so (SHIP-566); true when there were any. A
	 * record is bound to the plan too, so another plan drops them all.
	 */
	const dropMoved = (now: readonly CriterionEvidence[], planNow: string | null): boolean => {
		const words = new Map(now.map((criterion) => [criterion.id, criterion.text]));
		const kept =
			planNow === seenPlan ? [...picked].filter(([id, text]) => words.get(id) === text) : [];
		const plansDiffer = planNow !== seenPlan;
		if (plansDiffer) setSeenPlan(planNow);
		if (kept.length === picked.size) return false;
		const gone = chosen.filter((id) => !kept.some(([keep]) => keep === id));
		setPicked(new Map(kept));
		setProblem(
			`${plansDiffer ? "The plan" : gone.join(", ")} changed since you opened this, so nothing was recorded. Read ${plansDiffer ? "it" : "what it asks"} now, then pick the criteria you checked again.`,
		);
		return true;
	};
	if (!sending) dropMoved(criteria, plan);

	const send = async (): Promise<void> => {
		setSending(true);
		setProblem(null);
		// The service takes no revision for a record, so the issue is read once more: only what was read is recorded.
		const now = await queryClient
			.fetchQuery({ ...issueQuery(projectUid, issueRef), staleTime: 0 })
			.catch(() => null);
		if (now === null) {
			setSending(false);
			setProblem("ShipFR couldn't read the issue again, so nothing was recorded. Try again.");
			return;
		}
		const asked = (now.evidence?.criteria ?? []).filter((criterion) => !criterion.removed);
		if (dropMoved(asked, now.issue.plan?.revision ?? null)) {
			setSending(false);
			return;
		}
		const input: AddEvidenceInput = {
			scope: { cwd: NO_FOLDER, project: projectUid },
			ref: issueRef,
			criteria: chosen,
			outcome,
			source: source.trim(),
			...(notes.trim() === "" ? {} : { body: notes }),
			idempotency_key: newKey(),
		};
		let answer = await service.addEvidence(input);
		// The answer was lost, so it may have landed: the same key and input are safe to send once more.
		if (answerLost(answer)) answer = await service.addEvidence(input);
		setSending(false);
		void queryClient.invalidateQueries({ queryKey: issueQuery(projectUid, issueRef).queryKey });
		if (!answer.ok) {
			setProblem(
				answer.error.code === "not_found.criterion"
					? `${answer.error.message} Read the issue as it is now, then record it again.`
					: answer.error.message,
			);
			return;
		}
		onDone();
	};

	return (
		<form
			data-evidence-form=""
			className="flex flex-col gap-3 rounded-sm border p-3 text-sm"
			onSubmit={(event) => {
				event.preventDefault();
				void send();
			}}
		>
			<fieldset className="flex flex-col gap-1">
				<legend className="mb-1 text-muted-foreground">Criteria you checked</legend>
				{criteria.map((criterion) => (
					<label key={criterion.id} className="flex items-baseline gap-2">
						<input
							type="checkbox"
							data-evidence-pick={criterion.id}
							checked={picked.has(criterion.id)}
							onChange={(event) => {
								const on = event.currentTarget.checked;
								setPicked((now) => {
									const next = new Map(now);
									if (on) next.set(criterion.id, criterion.text ?? "");
									else next.delete(criterion.id);
									return next;
								});
							}}
							className="translate-y-0.5 accent-status-done"
						/>
						<span className="font-mono text-[12px] text-muted-foreground">{criterion.id}</span>
						<span className="min-w-0 break-words">{visibleText(criterion.text ?? "")}</span>
					</label>
				))}
			</fieldset>
			<fieldset className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
				<legend className="mb-1 text-muted-foreground">What you saw</legend>
				{(["passed", "failed"] as const).map((value) => (
					<label key={value} className="flex items-baseline gap-2">
						<input
							type="radio"
							name={`${id}-outcome`}
							data-evidence-outcome-pick={value}
							checked={outcome === value}
							onChange={() => setOutcome(value)}
							className="translate-y-0.5 accent-status-done"
						/>
						{value === "passed" ? "It works: passed" : "It doesn't: failed"}
					</label>
				))}
			</fieldset>
			<label htmlFor={`${id}-source`} className="flex flex-col gap-1">
				<span className="text-muted-foreground">What you looked at</span>
				<input
					id={`${id}-source`}
					data-evidence-source=""
					required
					value={source}
					placeholder="Opened the share link signed out on staging"
					onChange={(event) => setSource(event.target.value.replace(/[\r\n]+/g, " "))}
					className={cn("h-8", FIELD)}
				/>
			</label>
			<label htmlFor={`${id}-notes`} className="flex flex-col gap-1">
				<span className="text-muted-foreground">Notes (optional)</span>
				<textarea
					id={`${id}-notes`}
					data-evidence-notes=""
					rows={3}
					value={notes}
					onChange={(event) => setNotes(event.target.value)}
					className={cn("py-1", FIELD)}
				/>
			</label>
			{problem === null ? null : <Notice data="problem">{problem}</Notice>}
			<div className="flex gap-2">
				<Button
					size="sm"
					type="submit"
					data-evidence-send=""
					disabled={sending || chosen.length === 0 || source.trim() === ""}
				>
					Record observation
				</Button>
				<Button size="sm" variant="ghost" type="button" onClick={onDone}>
					Cancel
				</Button>
			</div>
		</form>
	);
}

function outcomeWord(outcome: EvidenceOutcome | null): string {
	return outcome ?? "unknown";
}

function provenanceWord(record: Pick<EvidenceSummary, "provenance">): string {
	return record.provenance === "observed"
		? "Observed"
		: record.provenance === "self_reported"
			? "Self-reported"
			: "Unknown provenance";
}

function reasonsText(reasons: readonly EvidenceStaleReason[]): string {
	return reasons.map((reason) => REASON_LABEL[reason]).join(", ");
}

function Notice({ children, data }: { children: React.ReactNode; data?: string }): ReactElement {
	return (
		<div
			role="status"
			data-evidence-notice={data ?? ""}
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
