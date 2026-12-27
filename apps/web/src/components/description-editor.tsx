import type { IssueShow } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus } from "lucide-react";
import {
	type ReactElement,
	type RefObject,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { issueQuery, NO_FOLDER, service } from "../api.ts";
import type { ImageSource } from "../images.ts";
import { asTyped, descriptionOf, issueParts } from "../issue-sections.ts";
import { cn } from "../lib/cn.ts";
import { beginSave } from "../saves.ts";
import type { Shown } from "../screens/issue-detail.tsx";
import { keepFocus, useShortcuts } from "../shortcuts.ts";
import type { TextVersion } from "../text-draft.ts";
import { placeInSource } from "../text-place.ts";
import type { TextFile } from "../text-saving.ts";
import { enqueueWrite } from "../write-queue.ts";
import {
	SAVE_KEYS,
	saveStateText,
	saveWentWrong,
	TextCompare,
	TextNotices,
	useTextEditing,
} from "./text-editing.tsx";
import { Button } from "./ui/button.tsx";
import { Kbd } from "./ui/kbd.tsx";

type FullShown = Extract<Shown, { kind: "full" }>;

/** Editing an issue's description where it stands (SHIP-427): whether it is open, and what starts it. */
export interface DescriptionEditing {
	/** Open, with where the cursor starts in the text; null while the description is read. */
	readonly open: { readonly at: number } | null;
	/** Whether it may be edited now: a whole read of a valid file in a project that is written. */
	readonly can: boolean;
	readonly start: (at?: number) => void;
	readonly close: () => void;
	/**
	 * The issue as it was read last, while the editor is open: an issue that is gone, or a service that stopped, never
	 * takes the text off the page.
	 */
	readonly kept: FullShown | null;
}

/** The page's and the pane's one description: E, the button and a click in the text all start it here. */
export function useDescriptionEditing(shown: Shown | null, editable: boolean): DescriptionEditing {
	const [open, setOpen] = useState<{ readonly at: number } | null>(null);
	const full = shown?.kind === "full" ? shown : null;
	const last = useRef(full);
	if (full !== null) last.current = full;
	const can = editable && full !== null && full.issue.body !== null;
	const start = useCallback((at = 0): void => setOpen((now) => now ?? { at }), []);
	const close = useCallback((): void => setOpen(null), []);
	useShortcuts({
		"text.edit": () => {
			if (!can || open !== null) return false;
			start();
			return true;
		},
	});
	// Reading goes on from the description, so the next key and a screen reader start there.
	const was = useRef(open);
	useEffect(() => {
		if (was.current !== null && open === null) {
			document.getElementById("description")?.focus({ preventScroll: true });
			keepFocus();
		}
		was.current = open;
	}, [open]);
	return { open, can, start, close, kept: open === null ? null : last.current };
}

/** Edit, at the end of the title's row, with its key; only its icon where there is no room. */
export function EditDescriptionButton({
	description,
}: {
	description: DescriptionEditing;
}): ReactElement | null {
	if (!description.can || description.open !== null) return null;
	return (
		<Button
			size="sm"
			variant="ghost"
			data-description-edit=""
			aria-keyshortcuts="E"
			onClick={() => description.start()}
			className="shrink-0 gap-2 max-sm:px-1.5"
		>
			<Pencil className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
			<span className="max-sm:sr-only">
				Edit<span className="sr-only"> the description</span>
			</span>
			<Kbd aria-hidden="true" className="max-sm:hidden">
				E
			</Kbd>
		</Button>
	);
}

/** The place to start where an issue has no description. */
export function AddDescription({ onStart }: { onStart: () => void }): ReactElement {
	return (
		<button
			type="button"
			data-description-add=""
			onClick={onStart}
			className="-mx-1.5 flex h-7 items-center gap-1.5 self-start rounded-sm px-1.5 text-muted-foreground text-sm transition-colors duration-100 ease-out hover:bg-muted hover:text-foreground"
		>
			<Plus className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
			Add a description
		</button>
	);
}

/** What takes a click itself: a link, a box, a button, a fold, a picture or a diagram, and an ID the page explains. */
const OWN_CLICK =
	"a, button, input, label, select, textarea, summary, img, svg, figure, [role=img], [role=button], [data-diagram], [data-issue-ref], [data-record-ref], [data-wiki-broken], [data-image-chip]";

/** Two clicks this close are one double click, which selects a word; a press this long is a phone's selection. */
const DOUBLE_MS = 250;
const LONG_MS = 450;
/** How far the pointer moves before a press is a drag. */
const DRAG_PX = 4;

const selecting = (): boolean => window.getSelection()?.isCollapsed === false;

/** What is drawn in `root` before the point clicked, without what the page adds for a screen reader. */
function drawnBefore(root: HTMLElement, x: number, y: number): string {
	const caret = document.caretPositionFromPoint?.(x, y);
	const older = caret === undefined ? document.caretRangeFromPoint?.(x, y) : null;
	const node = caret?.offsetNode ?? older?.startContainer;
	if (node === undefined || !root.contains(node)) return "";
	const range = document.createRange();
	range.setStart(root, 0);
	range.setEnd(node, caret?.offset ?? older?.startOffset ?? 0);
	const drawn = range.cloneContents();
	for (const added of drawn.querySelectorAll(".sr-only, button, svg")) added.remove();
	// Two blocks stand apart in the source, and their words here would run together.
	for (const block of drawn.querySelectorAll("p, li, h1, h2, h3, h4, h5, h6, pre, td, th"))
		block.append("\n");
	return (drawn.textContent ?? "").replace(/\n$/, "");
}

/**
 * Starts editing at the word clicked, on a plain click in the text only: never on something that takes the click
 * itself, nor on a double click, a drag, a long press or a click that ends a selection.
 */
export function useClickToEdit(
	root: RefObject<HTMLElement | null>,
	source: string,
	start: ((at: number) => void) | null,
): void {
	const latest = useRef({ source, start });
	latest.current = { source, start };
	const on = start !== null;
	useEffect(() => {
		const element = root.current;
		if (element === null || !on) return;
		let pressed: { x: number; y: number; at: number; selected: boolean } | null = null;
		let waiting = 0;
		const down = (event: PointerEvent): void => {
			window.clearTimeout(waiting);
			const { clientX: x, clientY: y, timeStamp: at } = event;
			pressed = { x, y, at, selected: selecting() };
		};
		const click = (event: MouseEvent): void => {
			const from = pressed;
			pressed = null;
			window.clearTimeout(waiting);
			const { target, clientX: x, clientY: y } = event;
			if (from === null || event.button !== 0 || event.detail !== 1 || event.defaultPrevented)
				return;
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			if (from.selected || event.timeStamp - from.at > LONG_MS) return;
			if (Math.hypot(x - from.x, y - from.y) > DRAG_PX) return;
			if (!(target instanceof Element) || target.closest(OWN_CLICK) !== null) return;
			const at = placeInSource(latest.current.source, drawnBefore(element, x, y));
			waiting = window.setTimeout(() => {
				if (!selecting()) latest.current.start?.(at);
			}, DOUBLE_MS);
		};
		element.addEventListener("pointerdown", down);
		element.addEventListener("click", click);
		return () => {
			window.clearTimeout(waiting);
			element.removeEventListener("pointerdown", down);
			element.removeEventListener("click", click);
		};
	}, [root, on]);
}

/** Errors that mean the project isn't written any more. */
const READ_ONLY_CODES = new Set(["project.archived", "project.unavailable", "schema.unsupported"]);

/** The description's text in an issue as it was read, at that read's revision; null when it can't be read. */
function descriptionIn(show: IssueShow): TextVersion | null {
	const { body, revision } = show.issue;
	if (body === null || revision === null) return null;
	return { source: descriptionOf(issueParts(body)).text, revision };
}

/**
 * How an issue's description is read and sent: alone, in the issue's own queue of writes (ADR 0020). `sent` holds the
 * text as it was typed, whose outer blank lines the file doesn't take.
 */
function useDescriptionFile(
	projectUid: string,
	issueRef: string,
	name: string,
	sent: RefObject<string>,
): TextFile {
	const queryClient = useQueryClient();
	return useMemo((): TextFile => {
		const scope = { cwd: NO_FOLDER, project: projectUid };
		const { queryKey } = issueQuery(projectUid, issueRef);
		const read = async (): Promise<TextVersion | "gone" | null> => {
			const again = await service.showIssue({ scope, ref: issueRef });
			if (!again.ok) return again.error.code.startsWith("not_found") ? "gone" : null;
			await queryClient.cancelQueries({ queryKey });
			// What the page draws beside the issue (its comments' state) comes with its own read.
			queryClient.setQueryData<IssueShow>(queryKey, (before) => ({ ...before, ...again.value }));
			void queryClient.invalidateQueries({ queryKey });
			const now = descriptionIn(again.value);
			return now && { ...now, source: asTyped(now.source, sent.current) };
		};
		return {
			what: `${name}'s description`,
			record: name,
			begin: () => beginSave(projectUid, name),
			read,
			send: (base, text, idempotency_key) =>
				new Promise((resolve, reject) => {
					enqueueWrite(projectUid, issueRef, async () => {
						try {
							const outcome = await service.editIssue({
								scope,
								ref: issueRef,
								expected_revision: base.revision,
								description: text,
								idempotency_key,
							});
							if (outcome.ok) {
								sent.current = text;
								const { revision } = outcome.value;
								// Read before the queue goes on, so the next write knows the lines as they are now.
								await read();
								resolve({ ...outcome, value: { source: text, revision } });
								return;
							}
							const { error } = outcome;
							// Why the text itself was refused, with what to do instead.
							const told =
								error.details?.field === "description" && error.hint !== undefined
									? { ...error, message: `${error.message} ${error.hint}` }
									: error;
							resolve({ ...outcome, error: told });
						} catch (error) {
							reject(error);
						}
					});
				}),
			refusal: ({ code }) =>
				code.startsWith("not_found") ? "gone" : READ_ONLY_CODES.has(code) ? "read_only" : null,
		};
	}, [queryClient, projectUid, issueRef, name, sent]);
}

/**
 * The description in the documents' editor, where it stands (SHIP-427, decision-97's mockup): the text keeps its place
 * and size in a box a little wider than the column, with what happens to it and Save at its lower edge. Mod+S saves and
 * stays; Save saves and goes back to reading; Escape and Cancel leave, asking first when that drops text.
 */
export function DescriptionEditor({
	projectUid,
	issueRef,
	name,
	text,
	revision,
	removed,
	images,
	description,
}: {
	projectUid: string;
	issueRef: string;
	/** What the issue goes by: its ID, else its UID. */
	name: string;
	/** The description as the page read it last, and its file's revision; null when the body can't be read. */
	text: string | null;
	revision: string | null;
	/** The issue is gone from the project. */
	removed: boolean;
	images: ImageSource;
	description: DescriptionEditing;
}): ReactElement {
	const sent = useRef("");
	const read = useRef<TextVersion>({ source: "", revision: "" });
	const version = useMemo((): TextVersion => {
		if (text !== null && revision !== null) {
			read.current = { source: asTyped(text, sent.current), revision };
		}
		return read.current;
	}, [text, revision]);
	const foot = useRef<HTMLDivElement | null>(null);
	const editing = useTextEditing({
		file: useDescriptionFile(projectUid, issueRef, name, sent),
		version,
		removed,
		projectUid,
		images,
		label: `Description of ${name}`,
		attributes: { "data-description-editor": "" },
		finds: false,
		at: description.open?.at ?? 0,
		foot,
		onClose: description.close,
	});
	const { draft, dirty, comparing } = editing;
	// Escape outside the editor is the page's "close the issue": it leaves the editor first.
	useShortcuts({
		"list.close": () => {
			editing.leave();
			return true;
		},
	});
	const { kind } = draft.phase;
	const wrong = saveWentWrong(draft);
	const saved = kind === "saved" && !dirty;
	return (
		<section
			aria-label={`Editing ${name}'s description`}
			data-description-editing=""
			className="@container relative -mx-[17px] -my-[13px] rounded-lg border border-field bg-background max-sm:-mx-3"
		>
			<TextNotices
				editing={editing}
				record={name}
				subject="The description"
				className="rounded-t-lg border-b px-4 max-sm:px-3"
			/>
			<div className={cn(comparing && "grid @[640px]:grid-cols-2")}>
				<TextCompare
					editing={editing}
					className="max-h-[40vh] border-b @[640px]:order-last @[640px]:max-h-none @[640px]:border-b-0 @[640px]:border-l"
				/>
				<div className="lv-inline min-w-0 px-4 py-3 max-sm:px-[11px]">
					{editing.loadFailed ? (
						<p role="alert" className="text-muted-foreground">
							The editor couldn't load. Reload the page to try again.
						</p>
					) : null}
					<div ref={editing.host} />
				</div>
			</div>
			<div
				ref={foot}
				className="sticky bottom-0 z-10 rounded-b-lg border-t bg-background px-4 py-2.5 max-sm:px-3"
			>
				{wrong ? (
					<p
						role="alert"
						data-description-refused=""
						// Beside theirs, the comparison says it: here it is only read out.
						className={cn("mb-2 text-destructive text-sm", comparing && "sr-only")}
					>
						{saveStateText(draft)}
					</p>
				) : null}
				<div className="flex items-center gap-3 max-sm:gap-2">
					<p
						data-description-state={kind}
						role="status"
						className="min-w-0 flex-1 text-muted-foreground text-xs"
					>
						{wrong ? null : kind === "saving" || saved ? (
							saveStateText(draft)
						) : (
							<>
								{dirty ? "Unsaved" : null}
								<span className="max-sm:hidden">
									{dirty ? ". " : null}Only the lines you change are rewritten in the file.
								</span>
							</>
						)}
					</p>
					<Button
						variant="ghost"
						size="sm"
						data-description-cancel=""
						onClick={editing.leave}
						className="gap-2"
					>
						{saved ? "Done" : "Cancel"}
						<Kbd aria-hidden="true" className="max-sm:hidden">
							Esc
						</Kbd>
					</Button>
					<Button
						size="sm"
						data-description-save=""
						disabled={
							kind === "saving" || kind === "conflict" || kind === "gone" || kind === "read_only"
						}
						onClick={editing.done}
						className="gap-2"
					>
						{kind === "saving" ? "Saving…" : "Save"}
						<Kbd
							aria-hidden="true"
							className="border-primary-foreground/30 bg-transparent text-primary-foreground max-sm:hidden"
						>
							{SAVE_KEYS()}
						</Kbd>
					</Button>
				</div>
			</div>
			{editing.question}
		</section>
	);
}
