import type { CriteriaSection, IssueShow, Outcome } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Copy, X } from "lucide-react";
import {
	type ReactElement,
	type ReactNode,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { issueQuery, NO_FOLDER, service } from "../api.ts";
import type { BodyCriterion } from "../criteria.ts";
import {
	type AddingTo,
	addItem,
	addingKey,
	dropAdding,
	dropFirst,
	holdAdding,
	type ItemSend,
	sendWaiting,
	typeItem,
	useAdding,
} from "../criteria-adding.ts";
import { removeCriterion } from "../criterion-removal.ts";
import { useBodyWrite } from "../entry-send.ts";
import { readIssueAgain } from "../issue-again.ts";
import { copyText } from "../lib/copy.ts";
import { useStable, useWhenLeft } from "../lib/hooks.ts";
import { beginSave } from "../saves.ts";
import { enqueueWrite } from "../write-queue.ts";
import { AddLine } from "./add-line.tsx";
import { CodedText, Hint } from "./hint.tsx";
import { Button } from "./ui/button.tsx";
import { Kbd } from "./ui/kbd.tsx";

/** How each section's items are spoken of. */
const WORDS: Readonly<
	Record<
		CriteriaSection,
		{ readonly add: string; readonly field: string; readonly placeholder: string }
	>
> = {
	acceptance_criteria: {
		add: "Add a criterion",
		field: "New acceptance criterion",
		placeholder: "What is true when this is done",
	},
	definition_of_done: {
		add: "Add a Definition of Done item",
		field: "New Definition of Done item",
		placeholder: "What is checked before this counts as done",
	},
};

/** Where one section's field is, and the way back to it once an item was removed. */
const fieldOf = (section: CriteriaSection): HTMLElement | null =>
	document.querySelector(`[data-criteria-add="${section}"] :is(input, button)`);

/** The button that starts a section's first item, or its next. */
export function AddCriterionLine({
	section,
	onStart,
}: {
	section: CriteriaSection;
	onStart: () => void;
}): ReactElement {
	return (
		<AddLine data-criterion-add={section} onClick={onStart}>
			{WORDS[section].add}
		</AddLine>
	);
}

/**
 * The end of a criteria section (SHIP-429): the way to add an item, or the field that adds one after another with
 * Enter. Core gives each its ID. What was entered and isn't in the file yet stands above the field until it is, and is
 * kept wherever the person goes (`criteria-adding.ts`).
 */
export function AddCriteria({
	projectUid,
	issueRef,
	issueUid,
	name,
	section,
	open,
	onOpen,
	writable,
	removed,
	beside,
}: {
	projectUid: string;
	issueRef: string;
	issueUid: string;
	/** What the issue goes by: its ID, else its UID. */
	name: string;
	section: CriteriaSection;
	/** Whether the field is open. */
	open: boolean;
	onOpen: (open: boolean) => void;
	/** Whether the page may write now; what was typed stays without it. */
	writable: boolean;
	/** The issue is gone from the project. */
	removed: boolean;
	/** What stands in the button's row. */
	beside?: ReactNode;
}): ReactElement | null {
	const to = useMemo(
		(): AddingTo => ({ projectUid, issueUid, name, section }),
		[projectUid, issueUid, name, section],
	);
	const now = useAdding(addingKey(section, projectUid, issueUid));
	const inTurn = useBodyWrite(projectUid, issueRef);
	const send: ItemSend = {
		write: async (text, idempotency_key): Promise<Outcome<string | null>> => {
			const outcome = await inTurn(() =>
				service.editIssue({
					scope: { cwd: NO_FOLDER, project: projectUid },
					ref: issueUid,
					criteria: { section, action: "add", texts: [text] },
					idempotency_key,
				}),
			);
			return outcome.ok
				? { ...outcome, value: outcome.value.criteria?.changed[0]?.id ?? null }
				: outcome;
		},
		begin: () => beginSave(projectUid, name),
	};
	const field = useRef<HTMLInputElement>(null);
	const problemId = useId();

	// No page shows the text again once its issue is gone: leaving asks first, and then drops it.
	// biome-ignore lint/correctness/useExhaustiveDependencies: held again whenever what is typed changes.
	useEffect(() => {
		holdAdding(to, removed);
	}, [to, now, removed]);
	useWhenLeft(removed, () => dropAdding(to));

	const { text, waiting, sending, problem, added } = now;
	const shown = open || text !== "";
	// Asked for by its button, the field has the focus as it opens; brought back with its text, it doesn't take it.
	const wasOpen = useRef(false);
	useEffect(() => {
		if (open && !wasOpen.current) field.current?.focus();
		wasOpen.current = open;
	}, [open]);
	const close = useStable((): void => {
		if (text !== "") {
			field.current?.blur();
			return;
		}
		onOpen(false);
		window.setTimeout(() => fieldOf(section)?.focus({ preventScroll: true }), 0);
	});
	if (!writable && !removed && text === "" && waiting.length === 0) return null;
	return (
		<div data-criteria-add={section} className="flex flex-col pt-1">
			{waiting.map((item) => (
				<p
					key={item.key}
					data-criterion-waiting=""
					className="border-b border-border/60 py-1.5 pl-[22px] text-muted-foreground text-sm leading-6"
				>
					<span className="sr-only">Not added yet: </span>
					{item.text}
				</p>
			))}
			{problem === null ? null : (
				<div
					id={problemId}
					role="alert"
					data-criterion-problem=""
					className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm"
				>
					<div className="min-w-0 flex-1 basis-60">
						<p className="text-destructive">
							<CodedText text={problem.message} />
						</p>
						{problem.hint === null ? null : <Hint text={problem.hint} />}
					</div>
					{waiting.length === 0 || sending ? null : (
						<span className="flex gap-2">
							<Button
								size="sm"
								variant="outline"
								data-criterion-again=""
								onClick={() => void sendWaiting(to, send)}
							>
								Try again
							</Button>
							<Button
								size="sm"
								variant="ghost"
								data-criterion-drop=""
								onClick={() => void dropFirst(to, send)}
							>
								Discard
							</Button>
						</span>
					)}
				</div>
			)}
			{removed && (text !== "" || waiting.length > 0) ? (
				<div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2 text-sm">
					<span className="min-w-0 flex-1 basis-60">
						<span className="font-mono text-[13px]">{name}</span> was removed or renamed while you
						wrote this. Your text is still here: copy it before you leave.
					</span>
					<Button
						variant="outline"
						size="sm"
						data-criterion-copy=""
						onClick={() =>
							void copyText([...waiting.map((item) => item.text), text].join("\n").trim())
						}
					>
						<Copy className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
						Copy text
					</Button>
				</div>
			) : null}
			{shown ? (
				<form
					data-criterion-form=""
					className="flex items-center gap-2 py-1"
					onSubmit={(event) => {
						event.preventDefault();
						void addItem(to, send);
						field.current?.focus();
					}}
				>
					<input
						ref={field}
						data-criterion-text=""
						value={text}
						aria-label={`${WORDS[section].field} of ${name}`}
						aria-describedby={problem === null ? undefined : problemId}
						placeholder={WORDS[section].placeholder}
						autoComplete="off"
						onChange={(event) => typeItem(to, event.target.value)}
						onKeyDown={(event) => {
							if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
							event.preventDefault();
							close();
						}}
						className="h-8 min-w-0 flex-1 rounded-sm border border-field bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid"
					/>
					<Button type="submit" variant="outline" data-criterion-send="" className="gap-2">
						Add
						<Kbd aria-hidden="true">↵</Kbd>
					</Button>
				</form>
			) : null}
			{shown && beside == null ? null : (
				<div className="flex flex-wrap items-center gap-x-5">
					{shown || !writable ? null : (
						<AddCriterionLine section={section} onStart={() => onOpen(true)} />
					)}
					{beside}
				</div>
			)}
			<p role="status" data-criterion-state="" className="sr-only">
				{sending ? "Adding…" : added === null ? "" : `${added} added`}
			</p>
		</div>
	);
}

/** Removes a criterion of an issue in the issue's own queue of writes; answers what went wrong, or null. */
export type RemoveCriterion = (item: BodyCriterion) => Promise<string | null>;

export function useRemoveCriterion(
	projectUid: string,
	issueRef: string,
	name: string,
): RemoveCriterion {
	const queryClient = useQueryClient();
	return useStable(
		({ section, id, text }) =>
			new Promise((resolve) => {
				if (id === null) {
					resolve("It has no ID, so it can't be named.");
					return;
				}
				enqueueWrite(projectUid, issueRef, async () => {
					const save = beginSave(projectUid, name);
					const told = await removeCriterion(
						{
							shown: () =>
								queryClient.getQueryData<IssueShow>(issueQuery(projectUid, issueRef).queryKey),
							read: () => readIssueAgain(queryClient, projectUid, issueRef),
							send: (expected_revision, idempotency_key) =>
								service.editIssue({
									scope: { cwd: NO_FOLDER, project: projectUid },
									ref: issueRef,
									expected_revision,
									criteria: { section, action: "remove", ids: [id] },
									idempotency_key,
								}),
						},
						section,
						id,
						text,
					).catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
					if (told === null) save.saved();
					else save.failed(told);
					resolve(told);
				});
			}),
	);
}

/**
 * A criterion's end: what stands for it, and Remove, seen when the row is pointed at or has the focus, and always where
 * nothing can point. It asks once in the row, since nothing puts an item back.
 */
export function CriterionEnd({
	item,
	remove,
	children,
}: {
	item: BodyCriterion;
	remove: RemoveCriterion | null;
	/** The criterion's evidence. */
	children?: ReactNode;
}): ReactElement {
	const [asking, setAsking] = useState(false);
	const [sending, setSending] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const button = useRef<HTMLButtonElement>(null);
	const what = item.id ?? "this item";
	const stop = (): void => {
		setAsking(false);
		window.setTimeout(() => button.current?.focus(), 0);
	};
	const send = async (): Promise<void> => {
		if (remove === null || sending) return;
		setSending(true);
		const told = await remove(item);
		setSending(false);
		setAsking(false);
		setProblem(told);
		// The row's own buttons went with the item.
		if (told === null) fieldOf(item.section)?.focus({ preventScroll: true });
	};
	if (asking && remove !== null) {
		return (
			<form
				data-criterion-remove-form=""
				className="flex flex-wrap items-center gap-2 text-sm"
				onSubmit={(event) => {
					event.preventDefault();
					void send();
				}}
				onKeyDown={(event) => {
					if (event.key !== "Escape") return;
					event.preventDefault();
					event.stopPropagation();
					stop();
				}}
			>
				<span className="text-muted-foreground">Remove {what}? It stays, struck through.</span>
				<Button
					size="sm"
					variant="outline"
					type="submit"
					data-criterion-remove-send=""
					// A filled destructive button falls below 4.5:1 in dark: the word carries the colour.
					className="text-destructive"
					autoFocus
					aria-disabled={sending || undefined}
				>
					Remove
				</Button>
				<Button size="sm" variant="ghost" onClick={stop}>
					Cancel
				</Button>
			</form>
		);
	}
	return (
		<span className="flex flex-wrap items-baseline gap-x-1">
			{problem === null ? null : (
				<span role="alert" data-criterion-remove-problem="" className="text-destructive text-sm">
					{problem}
				</span>
			)}
			{remove === null ? null : (
				<button
					ref={button}
					type="button"
					data-criterion-remove=""
					aria-label={`Remove ${what}`}
					title="Remove"
					onClick={() => {
						setProblem(null);
						setAsking(true);
					}}
					className="order-last inline-flex size-6 shrink-0 items-center justify-center self-center rounded-sm text-muted-foreground opacity-0 outline-none hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid group-hover/criterion:opacity-100 @min-[560px]:order-none [@media(hover:none)]:opacity-100"
				>
					<X className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
				</button>
			)}
			{children}
		</span>
	);
}
