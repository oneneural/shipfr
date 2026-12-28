import { answerLost } from "@shipfr/client";
import type {
	AnswerRequestInput,
	InboxExecution,
	Outcome,
	ProjectListItem,
	RequestResolve,
	RequestView,
	WithdrawRequestInput,
} from "@shipfr/contracts";
import { visibleText } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, CircleHelp, Ellipsis, ListChecks } from "lucide-react";
import { type KeyboardEvent, type ReactElement, useEffect, useId, useRef, useState } from "react";
import { NO_FOLDER, service } from "../api.ts";
import { newKey } from "../edits.ts";
import { useHeldSubject } from "../form-revision.ts";
import {
	answeredBy,
	askedBy,
	changedSince,
	EXECUTION_LABEL,
	preview,
	type RequestProblem,
	requestProblem,
	viaLabel,
} from "../inbox.ts";
import { fullTime, relativeTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useStable } from "../lib/hooks.ts";
import { type RowProps, SELECTED_CARD } from "../list-keys.ts";
import { useShortcuts } from "../shortcuts.ts";
import { projectRef } from "../state.ts";
import { everywhere, holdUnsaved, typedIn } from "../unsaved.ts";
import { CodedText, Hint } from "./hint.tsx";
import { Button } from "./ui/button.tsx";
import { Kbd } from "./ui/kbd.tsx";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "./ui/menu.tsx";

const FIELD =
	"rounded-sm border border-field bg-background px-2 py-1 text-sm focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid";

/** What the card is doing: nothing, a decision's option chosen (Send shows), or a withdrawal being written. */
type Step =
	| { readonly kind: "idle" }
	| { readonly kind: "chosen"; readonly option: string }
	| { readonly kind: "withdrawing" };

/** Said when the request changed after it was read: nothing was sent. */
const REQUEST_CHANGED = requestProblem({ code: "conflict.stale_revision", message: "" });

/** Typed answers not yet sent, by project and request, for as long as the page is open. */
const drafts = new Map<string, string>();
/** The request each typed answer was typed for: its revision then. */
const draftsOf = new Map<string, string>();

/** A field's text, kept in `drafts` and held as unsaved until it is sent or emptied: no screen change drops it. */
function useDraft(key: string, what: string): [string, (text: string) => void] {
	const [text, setText] = useState(() => drafts.get(key) ?? "");
	const change = (next: string): void => {
		setText(next);
		if (next === "") drafts.delete(key);
		else drafts.set(key, next);
		const typed = typedIn(what, next);
		holdUnsaved(key, typed === null ? null : { ...typed, staysAt: everywhere });
	};
	return [text, change];
}

/**
 * One request to a person (ADR 0029), as the inbox and an issue's Requests panel show it: its kind, title and the
 * first lines of its context, its issue, who asked and since when, who it is for and where the asker is now. A pending
 * one is answered here: a decision's options are buttons, choosing one shows Send, and Enter sends it; a question has a
 * text box that grows with the answer; Withdraw, in the menu, takes a reason. The service writes it as the local user,
 * from the web, and the first answer wins. A resolved one says who answered, how and when.
 */
export function RequestCard({
	project,
	request,
	execution,
	now,
	writable,
	showIssue,
	numbered = false,
	onRefused,
	onHeld,
	onSent,
	keys,
}: {
	project: ProjectListItem;
	request: RequestView;
	execution: InboxExecution | null;
	now: number;
	/** Whether the page may answer (an archived project's requests are read, never written). */
	writable: boolean;
	/** Whether to name the request's issue and project: the inbox does, the issue's own panel doesn't. */
	showIssue: boolean;
	/**
	 * Told when someone else answered or withdrew it first: the card then leaves its list, so the list can keep saying
	 * why the answer wasn't recorded.
	 */
	onRefused?: (message: string) => void;
	/** Whether the keys 1 to 9 choose its options while it is on screen (SHIP-433.2): one card in a view at most. */
	numbered?: boolean;
	/** Told whether something chosen or typed waits to be sent, so its list can say when that came to nothing. */
	onHeld?: (held: boolean) => void;
	/** Told when what was sent from here landed: the card then leaves its list. */
	onSent?: (said: string) => void;
	/** Its part in the inbox's keys: J and K select the card, and Enter opens its issue, nothing else. */
	keys?: RowProps;
}): ReactElement {
	const queryClient = useQueryClient();
	const [step, setStep] = useState<Step>({ kind: "idle" });
	const draftKey = `${project.uid} ${request.uid ?? request.id}`;
	// What a person answers is what the request holds: whatever can't be seen in its texts shows as an escape.
	const title = visibleText(request.title ?? request.id);
	const context = visibleText(request.body ?? "").trim();
	const [answer, setAnswer] = useDraft(draftKey, `Answer to ${title}`);
	const [reason, setReason] = useDraft(`${draftKey} withdraw`, `Reason to withdraw ${title}`);
	const [sending, setSending] = useState(false);
	const [problem, setProblem] = useState<RequestProblem | null>(null);
	const send = useRef<HTMLButtonElement>(null);
	const reasonField = useRef<HTMLInputElement>(null);
	const titleId = useId();
	const answerId = useId();
	const reasonId = useId();
	const pending = request.state === "pending";
	const answerable = pending && writable && request.valid && request.revision !== null;
	const ref = request.uid ?? request.id;
	// What an answer is about (SHIP-566): the request as it was read when an option was chosen or the typing began.
	const subject = useHeldSubject(
		request.revision,
		answer === "" ? null : (draftsOf.get(draftKey) ?? null),
	);
	const change = (next: string): void => {
		if (next === "") {
			subject.release();
			draftsOf.delete(draftKey);
		} else if (subject.held === null) {
			subject.hold();
			if (request.revision !== null) draftsOf.set(draftKey, request.revision);
		}
		setAnswer(next);
	};
	const card = useRef<HTMLElement>(null);
	/** Whether focus is in the card: what had it may go with a dropped choice. */
	const focused = useRef(false);
	if (pending && subject.moved && !sending && step.kind !== "idle") {
		// It changed under the choice: what was chosen may say something else now, so nothing is sent.
		subject.release();
		setStep({ kind: "idle" });
		setProblem(REQUEST_CHANGED);
	}
	// Send went with the choice and took focus along: the card keeps it, so the keyboard goes on from here.
	useEffect(() => {
		if (problem !== REQUEST_CHANGED || !focused.current) return;
		if (document.activeElement === document.body) card.current?.focus({ preventScroll: true });
	}, [problem]);
	const said = problem ?? (pending && subject.moved && !sending ? REQUEST_CHANGED : null);

	const resolve = async (
		write: (input: {
			scope: AnswerRequestInput["scope"];
			id: string;
			request_revision: string;
			idempotency_key: string;
		}) => Promise<Outcome<RequestResolve>>,
	): Promise<void> => {
		// A typed answer goes only with the request it was typed for: this press says that it changed, the next sends.
		const revision = subject.held ?? request.revision;
		if (request.revision === null || revision === null || sending) return;
		if (revision !== request.revision) {
			subject.hold();
			draftsOf.set(draftKey, request.revision);
			setProblem(REQUEST_CHANGED);
			return;
		}
		setSending(true);
		setProblem(null);
		const base = {
			scope: { cwd: NO_FOLDER, project: project.uid },
			id: ref,
			request_revision: revision,
			idempotency_key: newKey(),
		};
		let outcome = await write(base);
		// The answer was lost, so it may have landed: the same key and input are safe to send once more.
		if (answerLost(outcome)) outcome = await write(base);
		setSending(false);
		void queryClient.invalidateQueries({ queryKey: ["project", project.uid] });
		void queryClient.invalidateQueries({ queryKey: ["requests", project.uid] });
		if (!outcome.ok) {
			const refused = requestProblem(outcome.error);
			setProblem(refused);
			if (outcome.error.code === "conflict.stale_revision") {
				subject.release();
				setStep({ kind: "idle" });
			}
			if (refused.lost) onRefused?.(refused.text);
			return;
		}
		onHeld?.(false);
		onSent?.(outcome.value.request.state === "withdrawn" ? "Withdrawn" : "Answered");
		subject.release();
		setStep({ kind: "idle" });
		draftsOf.delete(draftKey);
		setAnswer("");
		setReason("");
	};

	const sendAnswer = (option: string | null): void => {
		const body = answer.trim();
		void resolve((base) => {
			const input: AnswerRequestInput = {
				...base,
				...(option === null ? {} : { option }),
				...(body === "" ? {} : { body }),
			};
			return service.answerRequest(input);
		});
	};

	const sendWithdraw = (): void => {
		const why = reason.trim();
		void resolve((base) => {
			const input: WithdrawRequestInput = { ...base, ...(why === "" ? {} : { reason: why }) };
			return service.withdrawRequest(input);
		});
	};

	const choose = (option: string, focusSend = true): void => {
		if (sending) return;
		subject.hold();
		setStep({ kind: "chosen", option });
		setProblem(null);
		// Send takes the focus, so Enter confirms the choice.
		if (focusSend) requestAnimationFrame(() => send.current?.focus());
	};
	const drop = (): void => {
		const option = step.kind === "chosen" ? step.option : null;
		const inside = card.current?.contains(document.activeElement) === true;
		subject.release();
		setStep({ kind: "idle" });
		setProblem(null);
		if (!inside || option === null) return;
		// Send goes with the choice: focus returns to what was chosen.
		requestAnimationFrame(() => {
			if (document.activeElement !== document.body) return;
			card.current
				?.querySelector<HTMLElement>(`[data-request-option="${CSS.escape(option)}"]`)
				?.focus({ preventScroll: true });
		});
	};
	useShortcuts({
		"question.choose": (event) => {
			const element = card.current;
			const option = request.options[Number(event.key) - 1];
			if (!numbered || !answerable || request.kind !== "decision" || element === null) return false;
			if (option === undefined || !onScreen(element)) return false;
			// A key only chooses. Beside the list, focus stays where it is unless it is in the pane: Enter there opens a
			// row, and must never send what a mistaken digit chose.
			const view = element.closest("[data-open-issue]");
			choose(
				option.key,
				view?.matches("[data-issue-page]") === true ||
					view?.contains(document.activeElement) === true,
			);
			return true;
		},
	});
	const holding = step.kind !== "idle" || answer.trim() !== "";
	const tellHeld = useStable((held: boolean) => onHeld?.(held));
	useEffect(() => tellHeld(holding), [holding, tellHeld]);

	const cancelOnEscape = (event: KeyboardEvent): void => {
		if (event.key !== "Escape") return;
		if (step.kind === "idle") {
			// A typed answer is never dropped by Escape: it leaves the field and stops here, so the pane stays open.
			if (answer.trim() === "") return;
			event.stopPropagation();
			if (event.target instanceof HTMLElement) event.target.blur();
			return;
		}
		event.stopPropagation();
		if (step.kind === "withdrawing") setReason("");
		drop();
	};

	const chosen = step.kind === "chosen" ? step.option : null;
	const chosenOption = request.options.find((option) => option.key === chosen);
	const chosenLabel = visibleText(chosenOption?.label ?? chosen ?? "");
	// The inbox shows a request's first lines until its answer begins, then all it says.
	const whole = !showIssue || chosen !== null || answer.trim() !== "";
	/** On the issue's own page, waiting: a card under the title (SHIP-433.2). */
	const asks = pending && !showIssue;
	const indent = asks ? "" : "ml-7";
	const Icon = request.kind === "decision" ? ListChecks : CircleHelp;
	const time = pending ? request.created_at : (request.resolution?.created_at ?? null);

	return (
		<li className={cn(!asks && "border-b border-border/60 last:border-b-0")}>
			<article
				aria-labelledby={titleId}
				data-request={request.id}
				data-request-state={request.state}
				data-request-kind={request.kind ?? ""}
				ref={(element) => {
					card.current = element;
					keys?.ref(element);
				}}
				tabIndex={-1}
				data-selected={keys?.["data-selected"]}
				onFocus={() => {
					focused.current = true;
					keys?.onFocus();
				}}
				onBlur={() => {
					focused.current = false;
				}}
				onKeyDown={cancelOnEscape}
				// The inbox's rows reach the page's edges; the issue page's sit in its column.
				className={cn(
					"flex flex-col gap-2 text-sm outline-none",
					asks ? "rounded-md border border-status-progress bg-card px-4 py-3.5" : "py-3",
					showIssue && "px-6",
					keys !== undefined && SELECTED_CARD,
				)}
			>
				<div className="flex items-start gap-3">
					{asks ? null : (
						<Icon
							className="mt-0.5 size-4 shrink-0 text-muted-foreground"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
					)}
					<div className="flex min-w-0 flex-1 flex-col gap-1">
						{asks ? (
							<p
								data-request-meta=""
								className="flex min-h-7 flex-wrap items-center gap-x-1.5 text-muted-foreground text-xs"
							>
								<AlertTriangle
									className="mr-0.5 size-3.5 shrink-0 text-status-progress"
									strokeWidth={1.5}
									aria-hidden="true"
								/>
								<span className="font-semibold text-foreground">
									<span data-request-asker="">{askedBy(request)}</span> waits for you
								</span>
								<span>
									{time === null ? null : (
										<time dateTime={time} title={fullTime(time)}>
											{relativeTime(time, now)}
										</time>
									)}
									{request.to === null ? null : (
										<>
											{time === null ? "" : ", "}
											<span data-request-to="">for {request.to}</span>
										</>
									)}
								</span>
								{execution === null ? null : (
									<>
										<span aria-hidden="true">·</span>
										<span data-request-execution={execution}>{EXECUTION_LABEL[execution]}</span>
									</>
								)}
							</p>
						) : null}
						<p className={cn("text-muted-foreground text-xs", asks && "sr-only")}>
							{request.kind === "decision"
								? "Decision"
								: request.kind === "question"
									? "Question"
									: "Request"}
							{pending ? null : (
								<span data-request-outcome="" className="ml-2">
									{request.state === "answered" ? "Answered" : "Withdrawn"}
								</span>
							)}
						</p>
						<h3 id={titleId} className={asks ? "font-semibold" : "font-medium"}>
							{title}
						</h3>
						{context === "" ? null : (
							<p
								data-request-preview=""
								className={cn(
									"text-muted-foreground",
									whole ? "whitespace-pre-wrap break-words" : "line-clamp-2",
								)}
								title={whole ? undefined : context}
							>
								{whole ? context : preview(context)}
							</p>
						)}
						{asks ? null : (
							<p
								data-request-meta=""
								className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground text-xs"
							>
								{showIssue ? (
									<>
										<Link
											to="/projects/$ref/issues/$issue"
											params={{
												ref: projectRef(project),
												issue: request.issue.id ?? request.issue.uid ?? "",
											}}
											data-request-issue=""
											data-row-open=""
											className="rounded-sm font-mono text-foreground/85 hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
										>
											{project.key ?? project.name} / {request.issue.id ?? request.issue.uid}
										</Link>
										<span aria-hidden="true">·</span>
									</>
								) : null}
								<span data-request-asker="">{askedBy(request)}</span>
								{time === null ? null : (
									<>
										<span aria-hidden="true">·</span>
										<time dateTime={time} title={fullTime(time)}>
											{relativeTime(time, now)}
										</time>
									</>
								)}
								{request.to === null ? null : (
									<>
										<span aria-hidden="true">·</span>
										<span data-request-to="">for {request.to}</span>
									</>
								)}
								{execution === null ? null : (
									<>
										<span aria-hidden="true">·</span>
										<span data-request-execution={execution}>{EXECUTION_LABEL[execution]}</span>
									</>
								)}
							</p>
						)}
					</div>
					{answerable ? (
						<Menu>
							<MenuTrigger
								data-request-menu=""
								aria-label={`More actions for ${title}`}
								className="flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
							>
								<Ellipsis className="size-4" strokeWidth={1.5} aria-hidden="true" />
							</MenuTrigger>
							<MenuContent align="end" className="min-w-40">
								<MenuItem
									data-request-withdraw=""
									onClick={() => {
										subject.hold();
										setStep({ kind: "withdrawing" });
										setProblem(null);
										requestAnimationFrame(() => reasonField.current?.focus());
									}}
								>
									Withdraw…
								</MenuItem>
							</MenuContent>
						</Menu>
					) : null}
				</div>
				{pending ? null : <Resolution request={request} now={now} />}
				{pending && !request.valid ? (
					<p className={cn("text-muted-foreground text-xs", indent)}>
						This request can't be answered until its file is fixed ({request.file}).
					</p>
				) : null}
				{answerable && step.kind === "withdrawing" ? (
					<form
						data-request-withdrawing=""
						className={cn("flex flex-wrap items-end gap-2", indent)}
						onSubmit={(event) => {
							event.preventDefault();
							sendWithdraw();
						}}
					>
						<label htmlFor={reasonId} className="flex min-w-48 flex-1 flex-col gap-1">
							<span className="text-muted-foreground text-xs">Why withdraw it</span>
							<input
								ref={reasonField}
								id={reasonId}
								data-request-reason=""
								value={reason}
								onChange={(event) => setReason(event.target.value)}
								className={cn(FIELD, "h-8")}
							/>
						</label>
						<Button size="sm" type="submit" data-request-withdraw-send="" disabled={sending}>
							Withdraw
						</Button>
						<Button
							size="sm"
							variant="ghost"
							type="button"
							onClick={() => {
								subject.release();
								setReason("");
								setStep({ kind: "idle" });
							}}
						>
							Cancel
						</Button>
					</form>
				) : answerable && request.kind === "decision" ? (
					<div className={cn("flex flex-wrap items-center gap-2", indent)}>
						{chosen === null ? null : <EscapeDrops onEscape={drop} />}
						<span role="status" className="sr-only">
							{chosen === null ? "" : `${chosenLabel} chosen, not sent yet`}
						</span>
						<fieldset className="flex flex-wrap gap-2">
							<legend className="sr-only">Options</legend>
							{request.options.map((option, index) => (
								<Button
									key={option.key}
									size="sm"
									variant={chosen === option.key ? "default" : "outline"}
									aria-pressed={chosen === option.key}
									data-request-option={option.key}
									title={option.description === null ? undefined : visibleText(option.description)}
									disabled={sending}
									onClick={() => choose(option.key)}
								>
									{visibleText(option.label)}
									{numbered && index < 9 ? <Kbd aria-hidden="true">{index + 1}</Kbd> : null}
								</Button>
							))}
						</fieldset>
						{chosenOption?.description == null ? null : (
							<p
								data-request-option-description=""
								className="basis-full whitespace-pre-wrap break-words text-muted-foreground"
							>
								{visibleText(chosenOption.description)}
							</p>
						)}
						{chosen === null ? null : (
							<>
								<Button
									ref={send}
									size="sm"
									data-request-send=""
									disabled={sending}
									onClick={() => sendAnswer(chosen)}
								>
									Send: {chosenLabel}
								</Button>
								<Button size="sm" variant="ghost" onClick={drop}>
									Cancel
								</Button>
							</>
						)}
					</div>
				) : answerable && request.kind === "question" ? (
					<form
						className={cn("flex items-end gap-2", indent)}
						onSubmit={(event) => {
							event.preventDefault();
							if (answer.trim() !== "") sendAnswer(null);
						}}
					>
						<label htmlFor={answerId} className="sr-only">
							Answer {title}
						</label>
						<textarea
							id={answerId}
							data-request-answer=""
							rows={1}
							value={answer}
							placeholder="Write an answer"
							onChange={(event) => change(event.target.value)}
							onKeyDown={(event) => {
								// ⌘ Enter or Ctrl Enter sends; Enter alone starts a new line.
								if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
									event.preventDefault();
									if (answer.trim() !== "") sendAnswer(null);
								}
							}}
							className={cn(
								FIELD,
								"field-sizing-content max-h-64 min-h-8 min-w-0 flex-1 resize-none",
							)}
						/>
						<Button
							size="sm"
							type="submit"
							data-request-send=""
							disabled={sending || answer.trim() === ""}
						>
							Send
						</Button>
					</form>
				) : null}
				{said === null ? null : (
					<div
						role="alert"
						data-request-problem=""
						className={cn("flex items-start gap-2 rounded-sm border px-3 py-2", indent)}
					>
						<AlertTriangle
							className="mt-0.5 size-4 shrink-0 text-destructive"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
						<div className="flex min-w-0 flex-1 flex-col gap-0.5">
							<p>
								<CodedText text={said.text} />
							</p>
							{said.hint === null ? null : <Hint text={said.hint} />}
						</div>
					</div>
				)}
			</article>
		</li>
	);
}

/** While an option is chosen, Escape drops it first, wherever focus is; only the next one leaves the page or pane. */
function EscapeDrops({ onEscape }: { onEscape: () => void }): null {
	useShortcuts({
		"list.close": () => {
			onEscape();
			return true;
		},
	});
	return null;
}

/** Whether any of an element is in view: in the window, and in each box around it that scrolls. */
function onScreen(element: HTMLElement): boolean {
	const own = element.getBoundingClientRect();
	let top = Math.max(own.top, 0);
	let bottom = Math.min(own.bottom, window.innerHeight);
	for (let box = element.parentElement; box !== null; box = box.parentElement) {
		if (getComputedStyle(box).overflowY === "visible") continue;
		const around = box.getBoundingClientRect();
		top = Math.max(top, around.top);
		bottom = Math.min(bottom, around.bottom);
	}
	return bottom > top;
}

/** Who answered or withdrew it, how and when, and the answer, the chosen option or the reason. */
function Resolution({ request, now }: { request: RequestView; now: number }): ReactElement | null {
	const resolution = request.resolution;
	if (resolution === null) return null;
	const who = answeredBy(request);
	const how = viaLabel(resolution.via);
	const chosen =
		resolution.request_changed && resolution.option !== null
			? `${resolution.option}, as it read then`
			: (resolution.option_label ?? resolution.option);
	const what = request.state === "answered" ? (chosen ?? resolution.body) : resolution.body;
	return (
		<div data-request-resolution="" className="ml-7 flex flex-col gap-1">
			<p className="text-muted-foreground text-xs">
				{request.state === "answered" ? "Answered" : "Withdrawn"} by {who}
				{how === "" ? "" : ` ${how}`}
				{resolution.created_at === null ? null : (
					<>
						{", "}
						<time dateTime={resolution.created_at} title={fullTime(resolution.created_at)}>
							{relativeTime(resolution.created_at, now)}
						</time>
					</>
				)}
			</p>
			{what === null || what === "" ? null : (
				<p data-request-answered="" className="whitespace-pre-wrap">
					{visibleText(what)}
				</p>
			)}
			{request.state === "answered" && resolution.option !== null && resolution.body !== null ? (
				<p className="whitespace-pre-wrap text-muted-foreground">{visibleText(resolution.body)}</p>
			) : null}
			{resolution.request_changed ? (
				<p data-request-changed="" className="text-xs">
					{changedSince(request)}
				</p>
			) : null}
		</div>
	);
}
