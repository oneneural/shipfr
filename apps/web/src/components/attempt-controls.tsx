import { Dialog } from "@base-ui/react/dialog";
import { answerLost } from "@shipfr/client";
import type {
	ControlCreate,
	ControlKind,
	ControlView,
	ExecutionShow,
	Outcome,
} from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { RotateCcw, Square, X } from "lucide-react";
import { type FormEvent, type ReactElement, useEffect, useId, useState } from "react";
import { NO_FOLDER, service } from "../api.ts";
import {
	attemptControls,
	CONTROL_KIND_LABEL,
	controlAuthorText,
	controlStateText,
	type IssueGate,
	missingAnswerText,
	missingText,
	nextControlChange,
	unverifiedText,
	withdrawable,
} from "../controls.ts";
import { newKey } from "../edits.ts";
import { fullTime, relativeTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { beginProjectSave } from "../saves.ts";
import { controlForm } from "../shortcuts.ts";
import { typedIn, useAnyUnsaved, useUnsaved } from "../unsaved.ts";
import { EXECUTION_STATE_LABEL } from "./agent-parts.tsx";
import { Button } from "./ui/button.tsx";

/**
 * A person's controls of the attempt in an issue's Agent work (ADR 0030): Cancel and Retry, each asking the attempt's
 * runner with an optional reason (the service writes it as the local user, from the web); a line saying why one can't
 * be asked when the runner doesn't take it or the issue would block a retry at once; the attempt's controls with their states, who asked and the runner's
 * acknowledgement, and Withdraw on one the runner hasn't answered; and the attempts chain once there was a retry. The
 * palette's Cancel and Retry open the same form. Live under the project's key, so an acknowledgement and its end show
 * without a reload; a state that changes with time alone (`runner_unseen`, `stalled`) is read again when it may.
 */
export function AttemptControls({
	projectUid,
	project,
	show,
	writable,
	issue,
	now,
}: {
	projectUid: string;
	/** The project's ref in URLs. */
	project: string;
	show: ExecutionShow;
	/** Whether the page may write controls (`controlsWritable`). */
	writable: boolean;
	/** What a retry waits on in the issue, from its read; null when not read (the record page). */
	issue: IssueGate | null;
	now: number;
}): ReactElement | null {
	const queryClient = useQueryClient();
	const { execution, attempts } = show;
	const controls = show.controls ?? [];
	const abilities = attemptControls(show, writable, issue);
	const [form, setForm] = useState<ControlKind | null>(null);
	const asked = controlForm.use();

	// The palette's Cancel or Retry of this attempt opens the form here; one that no longer applies says why.
	useEffect(() => {
		if (asked === null || asked.projectUid !== projectUid || asked.execution !== execution.id)
			return;
		controlForm.set(null);
		const ability = abilities[asked.kind];
		if (ability.ok) setForm(asked.kind);
		else beginProjectSave().failed(`Can't ${asked.kind} ${execution.id}: ${ability.why}`);
	}, [asked, projectUid, execution.id, abilities]);

	// A pending control turns blocked, or an accepted one stalled, a lease on, with no write to say so: read it again then.
	const changeAt = nextControlChange(show, issue?.claim ?? null, Date.now());
	useEffect(() => {
		if (changeAt === null) return;
		const timer = setTimeout(
			() => {
				void queryClient.invalidateQueries({
					queryKey: ["project", projectUid, "issue-execution"],
				});
				void queryClient.invalidateQueries({ queryKey: ["project", projectUid, "execution"] });
			},
			Math.max(0, changeAt - Date.now()),
		);
		return () => clearTimeout(timer);
	}, [changeAt, projectUid, queryClient]);

	const live = execution.state === "running" || execution.state === "waiting";
	// Why a control can't be asked, when its runner stands in the way; a read-only page, an ended attempt's cancel and an
	// open control (listed below) say nothing more.
	const unable: string[] = [];
	if (writable && execution.runner === null) {
		unable.push(
			live
				? "No runner started it, so nothing would act on a cancel or a retry."
				: "No runner started it, so nothing would act on a retry.",
		);
	} else {
		for (const kind of ["cancel", "retry"] as const) {
			const ability = abilities[kind];
			// The issue's word too, once it is read: a retry it would block at once.
			if (
				ability.ok ||
				(ability.cause !== "runner" && !(ability.cause === "issue" && issue !== null))
			)
				continue;
			if (kind === "cancel" && !live) continue;
			unable.push(ability.why);
		}
	}
	const buttons = (["cancel", "retry"] as const).filter((kind) => abilities[kind].ok);
	if (buttons.length === 0 && unable.length === 0 && controls.length === 0 && attempts.length < 2) {
		return null;
	}

	return (
		<div className="flex flex-col gap-2" data-attempt-controls="">
			{buttons.length === 0 ? null : (
				<div className="flex flex-wrap items-center gap-2">
					{buttons.map((kind) => (
						<Button
							key={kind}
							variant="outline"
							size="sm"
							data-control-button={kind}
							onClick={() => setForm(kind)}
						>
							{kind === "cancel" ? (
								<Square strokeWidth={1.5} aria-hidden="true" />
							) : (
								<RotateCcw strokeWidth={1.5} aria-hidden="true" />
							)}
							{kind === "cancel" ? "Cancel attempt" : "Retry"}
						</Button>
					))}
				</div>
			)}
			{unable.map((line) => (
				<p key={line} className="text-muted-foreground text-xs" data-control-unable="">
					{line}
				</p>
			))}
			{controls.length === 0 ? null : (
				<ul aria-label="Controls" className="flex flex-col gap-1.5" data-controls="">
					{controls.map((control) => (
						<ControlRow
							key={control.id}
							projectUid={projectUid}
							project={project}
							control={control}
							writable={writable}
							now={now}
						/>
					))}
				</ul>
			)}
			{attempts.length < 2 ? null : <AttemptsChain project={project} show={show} />}
			<ControlDialog
				projectUid={projectUid}
				show={show}
				kind={form}
				onClose={() => setForm(null)}
			/>
		</div>
	);
}

/** One control: its kind and state, who asked and when, its reason, the runner's answer, and Withdraw while unanswered. */
function ControlRow({
	projectUid,
	project,
	control,
	writable,
	now,
}: {
	projectUid: string;
	project: string;
	control: ControlView;
	writable: boolean;
	now: number;
}): ReactElement {
	const queryClient = useQueryClient();
	const [sending, setSending] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const ack = control.ack;

	const withdraw = async (): Promise<void> => {
		setSending(true);
		setProblem(null);
		const input = {
			scope: { cwd: NO_FOLDER, project: projectUid },
			id: control.uid ?? control.id,
			outcome: "withdrawn" as const,
			idempotency_key: newKey(),
		};
		let outcome = await service.ackControl(input);
		// The answer was lost, so it may have landed: the same key and input are safe to send once more.
		if (answerLost(outcome)) outcome = await service.ackControl(input);
		setSending(false);
		void queryClient.invalidateQueries({ queryKey: ["project", projectUid] });
		if (!outcome.ok) setProblem(outcome.error.message);
	};

	return (
		<li
			className="flex flex-col gap-1 rounded-sm border px-3 py-2"
			data-control={control.id}
			data-control-kind={control.kind ?? ""}
			data-control-state={control.state}
		>
			<div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
				<span className="font-medium">
					{control.kind === null ? "Control" : CONTROL_KIND_LABEL[control.kind]}
				</span>
				<span
					className={cn(
						"text-xs",
						control.state === "done" ? "text-foreground" : "text-muted-foreground",
					)}
					data-control-state-text=""
				>
					{controlStateText(control)}
				</span>
				{writable && withdrawable(control) ? (
					<Button
						variant="ghost"
						size="sm"
						className="ml-auto"
						disabled={sending}
						data-control-withdraw=""
						onClick={() => void withdraw()}
					>
						{control.unverified !== null
							? sending
								? "Dismissing…"
								: "Dismiss"
							: sending
								? "Withdrawing…"
								: "Withdraw"}
					</Button>
				) : null}
			</div>
			{control.unverified === null ? (
				<p className="text-muted-foreground text-xs" title={fullTime(control.created_at)}>
					Asked by {controlAuthorText(control)}
					{control.created_at === null ? "" : `, ${relativeTime(control.created_at, now)}`}
				</p>
			) : (
				<p className="text-muted-foreground text-xs" data-control-unverified={control.unverified}>
					{unverifiedText(control.unverified, control.kind, control.over)}
				</p>
			)}
			{control.missing === undefined || control.over ? null : (
				<p className="text-xs" data-control-missing={control.missing}>
					{missingText(control.missing, control)}
				</p>
			)}
			<FileText text={control.from_file?.text ?? null} />
			{control.reason === null || control.reason.trim() === "" ? null : (
				<p data-control-reason="">{control.reason}</p>
			)}
			{ack === null || (ack.unverified !== null && control.over) ? null : ack.unverified !==
				null ? (
				<>
					<p className="text-muted-foreground text-xs" data-control-ack-unverified={ack.unverified}>
						A file in the project says {ack.outcome ?? "acknowledged"}. ShipFR can't tell who wrote
						it, so it doesn't count.
					</p>
					<FileText text={ack.from_file?.text ?? null} />
				</>
			) : (
				<p className="text-muted-foreground text-xs" data-control-ack={ack.outcome ?? ""}>
					{ack.outcome === "withdrawn"
						? "Withdrawn"
						: ack.outcome === "refused"
							? "Refused"
							: "Acknowledged"}{" "}
					by{" "}
					{ack.runner === null
						? controlAuthorText(ack)
						: `${ack.runner} (${controlAuthorText(ack)})`}
					{ack.created_at === null ? "" : `, ${relativeTime(ack.created_at, now)}`}
					{ack.body === null || ack.body.trim() === "" ? "" : `: ${ack.body.trim()}`}
					{ack.missing === undefined ? "" : `. ${missingAnswerText(ack.missing)}`}
					{ack.counts ? "" : ". It doesn't count: it doesn't follow the format."}
				</p>
			)}
			{control.retried_by === null ? null : (
				<p className="text-xs">
					Started again as{" "}
					<Link
						to="/projects/$ref/executions/$execution"
						params={{ ref: project, execution: control.retried_by }}
						className="inline-flex h-6 items-center rounded-sm font-mono underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
					>
						{control.retried_by}
					</Link>
				</p>
			)}
			{problem === null ? null : (
				<p role="alert" className="text-destructive text-xs" data-control-problem="">
					{problem}
				</p>
			)}
		</li>
	);
}

/** The text of a file ShipFR can't verify, set apart and named as the file's; nothing when it has none. */
function FileText({ text }: { text: string | null }): ReactElement | null {
	if (text === null || text.trim() === "") return null;
	return (
		<figure className="flex flex-col gap-0.5 border-l-2 pl-2" data-control-file-text="">
			<figcaption className="text-muted-foreground text-xs">The file's text</figcaption>
			<blockquote className="whitespace-pre-wrap break-words text-muted-foreground">
				{text.trim()}
			</blockquote>
		</figure>
	);
}

/** The attempts chain (ADR 0030): each attempt, oldest first, what it retries, how it ended, and the one in view. */
function AttemptsChain({ project, show }: { project: string; show: ExecutionShow }): ReactElement {
	return (
		<div className="flex flex-col gap-1" data-attempts="">
			<h3 className="text-muted-foreground text-xs">Attempts</h3>
			<ol className="flex flex-col">
				{show.attempts.map((attempt) => {
					const current = attempt.id === show.execution.id;
					return (
						<li
							key={attempt.id}
							data-attempt={attempt.id}
							data-attempt-retry-of={attempt.retry_of ?? ""}
							className="flex flex-wrap items-center gap-x-2 text-xs"
						>
							<Link
								to="/projects/$ref/executions/$execution"
								params={{ ref: project, execution: attempt.id }}
								aria-current={current ? "true" : undefined}
								className={cn(
									// 24 px tall, the least a target should be (WCAG 2.5.8).
									"inline-flex h-6 items-center rounded-sm font-mono underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid",
									current && "font-medium",
								)}
							>
								{attempt.id}
							</Link>
							<span className="text-muted-foreground">{EXECUTION_STATE_LABEL[attempt.state]}</span>
							{attempt.retry_of === null ? null : (
								<span className="text-muted-foreground">retry of {attempt.retry_of}</span>
							)}
							{current ? <span className="text-muted-foreground">(this one)</span> : null}
						</li>
					);
				})}
			</ol>
		</div>
	);
}

/**
 * The form for a cancel or retry: what it asks of whom, and an optional reason. A refusal shows here, with nothing
 * written; once made, it closes and the control shows in the panel.
 */
function ControlDialog({
	projectUid,
	show,
	kind,
	onClose,
}: {
	projectUid: string;
	show: ExecutionShow;
	kind: ControlKind | null;
	onClose: () => void;
}): ReactElement {
	// The kind stays while the dialog closes, so its words don't change on the way out.
	const [shown, setShown] = useState<ControlKind>("cancel");
	useEffect(() => {
		if (kind !== null) setShown(kind);
	}, [kind]);
	const which = kind ?? shown;
	// The attempt it was opened for, whatever attempt the page shows since (SHIP-566): the one named is the one asked.
	const [attempt, setAttempt] = useState(show.execution);
	const [wasOpen, setWasOpen] = useState(false);
	if ((kind !== null) !== wasOpen) {
		setWasOpen(kind !== null);
		if (kind !== null) setAttempt(show.execution);
	}
	const unsaved = useAnyUnsaved();
	return (
		<Dialog.Root
			open={kind !== null}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
			disablePointerDismissal={unsaved}
		>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-50 bg-black/20 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
				<Dialog.Popup
					data-control-dialog={which}
					className={cn(
						"fixed top-[14vh] left-1/2 z-50 flex w-[28rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground text-sm shadow-popover outline-none",
						"transition-[opacity,scale] duration-150 ease-out-expo data-ending-style:duration-100 data-ending-style:ease-in",
						"data-ending-style:scale-[0.98] data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:opacity-0",
					)}
				>
					<div className="flex h-12 shrink-0 items-center gap-3 border-b px-5">
						<Dialog.Title className="flex-1 font-medium text-sm">
							{which === "cancel" ? "Cancel" : "Retry"} {attempt.id}
						</Dialog.Title>
						<Dialog.Close
							aria-label="Close (Escape)"
							className="flex size-7 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
						>
							<X className="size-4" strokeWidth={1.5} aria-hidden="true" />
						</Dialog.Close>
					</div>
					<div className="px-5 py-4">
						{kind === null ? null : (
							<ControlForm
								projectUid={projectUid}
								execution={attempt}
								now={show.execution.id}
								kind={kind}
								onDone={onClose}
							/>
						)}
					</div>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

const FIELD =
	"min-h-20 w-full rounded-sm border border-field bg-background px-2.5 py-1.5 text-sm outline-none transition-colors duration-100 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring/40";

function ControlForm({
	projectUid,
	execution,
	now,
	kind,
	onDone,
}: {
	projectUid: string;
	/** The attempt the form was opened for. */
	execution: ExecutionShow["execution"];
	/** The attempt the page shows now: another one means nothing is asked of the first any more. */
	now: string;
	kind: ControlKind;
	onDone: () => void;
}): ReactElement {
	const queryClient = useQueryClient();
	const id = useId();
	const [reason, setReason] = useState("");
	const [problem, setProblem] = useState<string | null>(null);
	const [sending, setSending] = useState(false);
	const moved = now !== execution.id && !sending;
	const runner = execution.runner?.name ?? "its runner";
	const issue = execution.issue.id ?? "the issue";
	useUnsaved(typedIn(`Reason to ${kind} ${execution.id}`, reason));

	const submit = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (sending || moved) return;
		setSending(true);
		setProblem(null);
		const why = reason.trim();
		const input = {
			scope: { cwd: NO_FOLDER, project: projectUid },
			ref: execution.uid ?? execution.id,
			...(why === "" ? {} : { reason: why }),
			idempotency_key: newKey(),
		};
		const write = (): Promise<Outcome<ControlCreate>> =>
			kind === "cancel" ? service.cancelExecution(input) : service.retryExecution(input);
		let outcome = await write();
		// The answer was lost, so it may have landed: the same key and input are safe to send once more.
		if (answerLost(outcome)) outcome = await write();
		setSending(false);
		void queryClient.invalidateQueries({ queryKey: ["project", projectUid] });
		if (!outcome.ok) {
			setProblem(outcome.error.message);
			return;
		}
		onDone();
	};

	return (
		<form
			noValidate
			onSubmit={(event) => void submit(event)}
			data-control-form={kind}
			className="flex flex-col gap-4"
		>
			<p className="text-muted-foreground">
				{kind === "cancel"
					? `Asks ${runner} to stop ${execution.id}. The runner acknowledges, then stops it; ShipFR never stops an agent itself.`
					: `Asks ${runner} to start ${issue} again. ${execution.id} is kept, and the new attempt is recorded as its retry.`}
			</p>
			<div className="flex flex-col gap-1.5">
				<label htmlFor={`${id}-reason`} className="font-medium text-sm">
					Reason
				</label>
				<textarea
					id={`${id}-reason`}
					name="reason"
					value={reason}
					// biome-ignore lint/a11y/noAutofocus: the dialog's one field, opened by a person to type in it
					autoFocus
					placeholder={kind === "cancel" ? "Wrong approach" : "Try again with the new fixture"}
					aria-describedby={`${id}-hint ${id}-problem`}
					onChange={(event) => {
						setReason(event.target.value);
						setProblem(null);
					}}
					onKeyDown={(event) => {
						// ⌘ or Ctrl Enter sends, as a comment's box does.
						if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
							event.preventDefault();
							event.currentTarget.form?.requestSubmit();
						}
					}}
					className={FIELD}
				/>
				<p id={`${id}-hint`} className="text-muted-foreground text-xs">
					Optional. The runner sees it.
				</p>
			</div>
			<div id={`${id}-problem`}>
				{moved ? (
					<p role="alert" data-control-form-problem="moved" className="text-destructive text-sm">
						{now} started since you opened this, so nothing was asked of {execution.id}. Close this
						and look at {now} first.
					</p>
				) : problem === null ? null : (
					<p role="alert" data-control-form-problem="" className="text-destructive text-sm">
						{problem}
					</p>
				)}
			</div>
			<div className="flex items-center justify-end gap-2">
				<Button variant="ghost" onClick={onDone}>
					Close
				</Button>
				<Button type="submit" disabled={sending || moved} data-control-submit="">
					{sending ? "Asking…" : kind === "cancel" ? "Ask to cancel" : "Ask to retry"}
				</Button>
			</div>
		</form>
	);
}
