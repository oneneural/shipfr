import { answerLost } from "@shipfr/client";
import type { DocShow, DocWriteResult, Outcome } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { Copy, FileText } from "lucide-react";
import { type ReactElement, useCallback, useEffect, useRef, useState } from "react";
import { docQuery, NO_FOLDER, service } from "../api.ts";
import type { CodeEditor } from "../code-editor.ts";
import {
	type DocVersion,
	type Draft,
	draftStep,
	isDirty,
	lineDiff,
	openDraft,
	previewText,
	versionOf,
} from "../doc-editing.ts";
import { newKey } from "../edits.ts";
import type { ImageSource } from "../images.ts";
import { cn } from "../lib/cn.ts";
import { beginProjectSave } from "../saves.ts";
import { type DocLinks, type IssueRefs, Markdown } from "./markdown.tsx";
import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogTitle,
} from "./ui/alert-dialog.tsx";
import { Button } from "./ui/button.tsx";
import { Kbd } from "./ui/kbd.tsx";

const mac = (): boolean => /Mac|iPhone|iPad/.test(navigator.platform);

/** A dialog that is open (the discard question, the palette, the reference): it takes Escape, not the editor. */
const OPEN_LAYER =
	'[role="dialog"]:not([data-ending-style]), [role="alertdialog"]:not([data-ending-style])';

/** Errors that mean the document can't be written here any more: its mount, or its project, became read-only. */
const READ_ONLY_CODES = new Set([
	"project.archived",
	"project.unavailable",
	"schema.unsupported",
	"validation.failed",
]);

/**
 * A document's source in an editor (SHIP-305.5, ADR 0020): its frontmatter and body as they are on disk, saved
 * through `updateDoc` with the revision it was opened at. A change on disk never replaces unsaved text (AC-5); a save
 * refused because the file changed shows theirs beside the person's text, to keep one or the other. Mod+S saves,
 * Escape leaves, and leaving with unsaved text asks first.
 */
export function DocEditor({
	projectUid,
	shown,
	removed,
	onClose,
	docLinks,
	issueRefs,
	images,
}: {
	projectUid: string;
	shown: DocShow;
	/** The file was removed or moved: the watcher saw it, and the document no longer reads. */
	removed: boolean;
	onClose: () => void;
	docLinks: DocLinks;
	issueRefs: IssueRefs | undefined;
	images: ImageSource;
}): ReactElement {
	const queryClient = useQueryClient();
	const path = shown.document.path;
	const [draft, setDraft] = useState<Draft>(() => openDraft(versionOf(shown.document)));
	const current = useRef(draft);
	const update = useCallback((step: (draft: Draft) => Draft): Draft => {
		const next = step(current.current);
		current.current = next;
		setDraft(next);
		return next;
	}, []);
	const [preview, setPreview] = useState(false);
	const [comparing, setComparing] = useState(false);
	const [asking, setAsking] = useState(false);
	const [loadFailed, setLoadFailed] = useState(false);
	const host = useRef<HTMLDivElement>(null);
	const editor = useRef<CodeEditor | null>(null);
	const dirty = isDirty(draft);

	// A read of the document (a live event refetches it) is offered, never put over unsaved text (AC-5).
	const read = shown.document;
	useEffect(() => {
		update((each) => draftStep.read(each, versionOf(read)));
	}, [read, update]);

	useEffect(() => {
		if (removed) update((each) => draftStep.refused(each, { kind: "gone" }));
	}, [removed, update]);

	const scope = { cwd: NO_FOLDER, project: projectUid };
	const readAgain = async (): Promise<DocVersion | "gone" | null> => {
		const again = await service.showDoc({ scope, path });
		if (again.ok) {
			queryClient.setQueryData(docQuery(projectUid, path).queryKey, again.value);
			return versionOf(again.value.document);
		}
		return again.error.code === "not_found.document" ? "gone" : null;
	};

	const save = async (): Promise<void> => {
		const draft = current.current;
		if (!isDirty(draft)) return;
		if (draft.phase.kind === "saving" || draft.phase.kind === "gone") return;
		if (draft.phase.kind === "read_only") return;
		const sent = draft.text;
		const input = {
			scope,
			path,
			expected_revision: draft.base.revision,
			source: sent,
			idempotency_key: newKey(),
		};
		update(draftStep.saving);
		const status = beginProjectSave();
		const landed = (result: DocWriteResult): void => {
			update((each) => draftStep.saved(each, versionOf(result.document), Date.now()));
			queryClient.setQueryData(docQuery(projectUid, path).queryKey, (shownBefore) =>
				shownBefore === undefined ? shownBefore : { ...shownBefore, document: result.document },
			);
			void queryClient.invalidateQueries({ queryKey: ["project", projectUid, "docs"] });
			status.saved();
		};
		let outcome: Outcome<DocWriteResult> = await service.updateDoc(input);
		// The answer was lost: the same save once more, with the same key, so it lands once.
		if (answerLost(outcome)) outcome = await service.updateDoc(input);
		if (outcome.ok) {
			landed(outcome.value);
			return;
		}
		const { error } = outcome;
		if (answerLost(outcome) || error.code === "conflict.idempotency_pending") {
			const now = await readAgain();
			if (now !== null && now !== "gone" && now.source === sent) {
				update((each) => draftStep.saved(each, now, Date.now()));
				status.saved();
				return;
			}
			const message = "ShipFR didn't answer, so this may not have been saved. Your text is kept.";
			update((each) => draftStep.refused(each, { kind: "failed", message, lost: true }));
			status.failed(message, true);
			return;
		}
		if (error.code === "conflict.stale_revision") {
			const now = await readAgain();
			if (now === "gone") {
				update((each) => draftStep.refused(each, { kind: "gone" }));
				status.failed(`${path} was removed or moved, so it wasn't saved.`);
				return;
			}
			if (now !== null) {
				update((each) => draftStep.refused(each, { kind: "conflict", theirs: now }));
				setComparing(true);
				status.failed(`${path} changed since you opened it, so it wasn't saved.`);
				return;
			}
		}
		if (error.code === "not_found.document") {
			update((each) => draftStep.refused(each, { kind: "gone" }));
			status.failed(`${path} was removed or moved, so it wasn't saved.`);
			return;
		}
		if (
			READ_ONLY_CODES.has(error.code) ||
			(error.code === "invalid_input" && error.details?.reason === "read_only")
		) {
			update((each) => draftStep.refused(each, { kind: "read_only", message: error.message }));
			status.failed(error.message);
			return;
		}
		update((each) =>
			draftStep.refused(each, { kind: "failed", message: error.message, lost: false }),
		);
		status.failed(error.message);
	};
	const saveRef = useRef(save);
	saveRef.current = save;

	const leave = (): void => {
		// After the key that asked has finished: the dialog would otherwise take that same Escape as its own and close.
		if (isDirty(current.current)) window.setTimeout(() => setAsking(true), 0);
		else onClose();
	};
	const leaveRef = useRef(leave);
	leaveRef.current = leave;

	// The editor loads on demand: CodeMirror is its own chunk, fetched the first time a document is edited.
	useEffect(() => {
		let cancelled = false;
		let mounted: CodeEditor | null = null;
		import("../code-editor.ts").then(
			({ mountCodeEditor }) => {
				if (cancelled || host.current === null) return;
				mounted = mountCodeEditor(host.current, {
					text: current.current.text,
					label: `Source of ${path}`,
					onChange: (text) => update((each) => draftStep.edit(each, text)),
					onSave: () => void saveRef.current(),
					onLeave: () => leaveRef.current(),
				});
				editor.current = mounted;
				mounted.focus();
			},
			() => {
				if (!cancelled) setLoadFailed(true);
			},
		);
		return () => {
			cancelled = true;
			mounted?.destroy();
			editor.current = null;
		};
	}, [path, update]);

	// Text that changed outside the editor (Take theirs) goes into it, as one change the person can undo.
	useEffect(() => {
		editor.current?.setText(draft.text);
	}, [draft.text]);

	// Mod+S and Escape anywhere on the page while editing: the editor takes them itself when it has focus, and a dialog
	// that is open takes Escape.
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			if (event.defaultPrevented || event.isComposing) return;
			if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "s") {
				event.preventDefault();
				void saveRef.current();
				return;
			}
			if (event.key === "Escape" && document.querySelector(OPEN_LAYER) === null) {
				event.preventDefault();
				leaveRef.current();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);

	// Leaving the page (a link, Back, the palette, closing the tab) with unsaved text asks first.
	const blocker = useBlocker({
		shouldBlockFn: () => isDirty(current.current),
		enableBeforeUnload: () => isDirty(current.current),
		withResolver: true,
	});

	const theirs = draft.theirs;
	const conflict = draft.phase.kind === "conflict";
	const showCompare = theirs !== null && (conflict || comparing);
	const keepMine = (): void => {
		update(draftStep.keepMine);
		setComparing(false);
		editor.current?.focus();
		if (conflict) void save();
	};
	const takeTheirs = (): void => {
		update(draftStep.takeTheirs);
		setComparing(false);
		editor.current?.focus();
	};
	const canSave =
		dirty &&
		draft.phase.kind !== "saving" &&
		draft.phase.kind !== "gone" &&
		draft.phase.kind !== "read_only" &&
		!conflict;

	return (
		<section
			aria-label={`Editing ${path}`}
			data-doc-editing={path}
			className="flex min-h-0 flex-1 flex-col"
		>
			<div className="flex h-11 shrink-0 items-center gap-3 border-b px-6">
				<FileText
					className="size-4 shrink-0 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
				<span data-doc-path="" className="min-w-0 truncate font-mono text-[13px]" title={path}>
					{path}
				</span>
				{dirty ? (
					<span
						data-doc-unsaved=""
						className="flex shrink-0 items-center gap-1.5 text-muted-foreground text-xs"
					>
						<span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />
						Unsaved changes
					</span>
				) : null}
				<span
					data-doc-save-state={draft.phase.kind}
					aria-live="polite"
					className={cn(
						"min-w-0 flex-1 truncate text-xs",
						draft.phase.kind === "failed" ||
							draft.phase.kind === "conflict" ||
							draft.phase.kind === "gone" ||
							draft.phase.kind === "read_only"
							? "text-destructive"
							: "text-muted-foreground",
					)}
				>
					{saveStateText(draft)}
				</span>
				<fieldset aria-label="View" className="m-0 flex shrink-0 rounded-md border p-0">
					<button
						type="button"
						aria-pressed={!preview}
						data-doc-write=""
						className={cn(
							"h-7 rounded-l-md px-2.5 text-xs",
							!preview ? "bg-muted text-foreground" : "text-muted-foreground",
						)}
						onClick={() => {
							setPreview(false);
							editor.current?.focus();
						}}
					>
						Write
					</button>
					<button
						type="button"
						aria-pressed={preview}
						data-doc-preview=""
						className={cn(
							"h-7 rounded-r-md border-l px-2.5 text-xs",
							preview ? "bg-muted text-foreground" : "text-muted-foreground",
						)}
						onClick={() => setPreview(true)}
					>
						Preview
					</button>
				</fieldset>
				<Button variant="outline" size="sm" data-doc-cancel="" onClick={leave}>
					{dirty ? "Cancel" : "Done"}
				</Button>
				<Button
					size="sm"
					data-doc-save=""
					disabled={!canSave}
					onClick={() => void save()}
					className="gap-2"
				>
					{draft.phase.kind === "saving" ? "Saving…" : "Save"}
					<Kbd className="border-primary-foreground/30 bg-transparent text-primary-foreground">
						{mac() ? "⌘S" : "Ctrl S"}
					</Kbd>
				</Button>
			</div>
			{theirs !== null && !showCompare ? (
				<div
					role="status"
					data-doc-changed-on-disk=""
					className="flex shrink-0 items-center gap-3 border-b bg-muted/60 px-6 py-2 text-sm"
				>
					<span className="min-w-0 flex-1">
						This file changed on disk since you opened it. Your text is kept.
					</span>
					<Button variant="outline" size="sm" onClick={() => setComparing(true)}>
						Compare
					</Button>
					<Button variant="outline" size="sm" data-doc-take-theirs="" onClick={takeTheirs}>
						Take theirs
					</Button>
					<Button variant="outline" size="sm" data-doc-keep-mine="" onClick={keepMine}>
						Keep mine
					</Button>
				</div>
			) : null}
			{draft.phase.kind === "gone" ? (
				<div
					role="alert"
					data-doc-gone=""
					className="flex shrink-0 items-center gap-3 border-b bg-muted/60 px-6 py-2 text-sm"
				>
					<span className="min-w-0 flex-1">
						<span className="font-mono">{path}</span> was removed or moved while you edited it. Your
						text is still here: copy it before you leave.
					</span>
					<Button
						variant="outline"
						size="sm"
						className="gap-1.5"
						onClick={() => void navigator.clipboard.writeText(current.current.text)}
					>
						<Copy className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
						Copy text
					</Button>
				</div>
			) : null}
			{draft.phase.kind === "read_only" ? (
				<div
					role="alert"
					className="shrink-0 border-b bg-muted/60 px-6 py-2 text-sm"
					data-doc-now-read-only=""
				>
					{draft.phase.message} Your text is still here: copy it before you leave.
				</div>
			) : null}
			<div className={cn("flex min-h-0 flex-1", showCompare && "grid grid-cols-2")}>
				<div className={cn("doc-source relative min-h-0 min-w-0 flex-1", preview && "hidden")}>
					{loadFailed ? (
						<p role="alert" className="px-8 py-6 text-muted-foreground">
							The editor couldn't load. Reload the page to try again.
						</p>
					) : null}
					<div ref={host} className="absolute inset-0" />
				</div>
				{preview ? (
					<article
						data-doc-preview-body=""
						className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto px-8 pt-6 pb-12"
					>
						{previewText(draft.text).trim() === "" ? (
							<p className="text-muted-foreground">Nothing to preview.</p>
						) : (
							<Markdown
								text={previewText(draft.text)}
								variant="document"
								docLinks={docLinks}
								issueRefs={issueRefs}
								images={images}
							/>
						)}
					</article>
				) : null}
				{showCompare && theirs !== null ? (
					<Compare
						theirs={theirs}
						mine={draft.text}
						conflict={conflict}
						onKeepMine={keepMine}
						onTakeTheirs={takeTheirs}
						onClose={conflict ? null : () => setComparing(false)}
					/>
				) : null}
			</div>
			<AlertDialog open={asking} onOpenChange={setAsking}>
				<DiscardDialog
					onDiscard={() => {
						setAsking(false);
						onClose();
					}}
				/>
			</AlertDialog>
			<AlertDialog
				open={blocker.status === "blocked"}
				onOpenChange={(open) => {
					if (!open && blocker.status === "blocked") blocker.reset();
				}}
			>
				<DiscardDialog
					onDiscard={() => {
						if (blocker.status === "blocked") blocker.proceed();
					}}
				/>
			</AlertDialog>
		</section>
	);
}

function saveStateText(draft: Draft): string {
	switch (draft.phase.kind) {
		case "editing":
			return "";
		case "saving":
			return "Saving…";
		case "saved":
			return `Saved ${new Date(draft.phase.at).toLocaleTimeString([], {
				hour: "2-digit",
				minute: "2-digit",
			})}`;
		case "failed":
			return `Not saved: ${draft.phase.message}`;
		case "conflict":
			return "Not saved: the file changed on disk since you opened it.";
		case "gone":
			return "Not saved: the file was removed or moved.";
		case "read_only":
			return `Not saved: ${draft.phase.message}`;
	}
}

/** "Discard changes?", with Keep editing focused, so a stray Enter discards nothing. */
function DiscardDialog({ onDiscard }: { onDiscard: () => void }): ReactElement {
	const keep = useRef<HTMLButtonElement>(null);
	return (
		<AlertDialogContent initialFocus={keep} data-doc-discard="">
			<AlertDialogTitle className="mb-2 font-medium text-base">Discard changes?</AlertDialogTitle>
			<AlertDialogDescription className="text-muted-foreground">
				Your edits to this document haven't been saved. Leaving drops them.
			</AlertDialogDescription>
			<div className="mt-4 flex justify-end gap-2">
				<AlertDialogClose
					ref={keep}
					data-doc-keep-editing=""
					render={<Button variant="outline" size="sm" />}
				>
					Keep editing
				</AlertDialogClose>
				<Button
					variant="outline"
					size="sm"
					// A filled destructive button falls below 4.5:1 in dark: the word carries the colour.
					className="text-destructive"
					data-doc-discard-confirm=""
					onClick={onDiscard}
				>
					Discard
				</Button>
			</div>
		</AlertDialogContent>
	);
}

/**
 * Their text beside the person's: the lines only theirs has and only the person's has, marked, with Keep mine and Take
 * theirs. Nothing is written over text this hasn't shown.
 */
function Compare({
	theirs,
	mine,
	conflict,
	onKeepMine,
	onTakeTheirs,
	onClose,
}: {
	theirs: DocVersion;
	mine: string;
	conflict: boolean;
	onKeepMine: () => void;
	onTakeTheirs: () => void;
	onClose: (() => void) | null;
}): ReactElement {
	const lines = lineDiff(theirs.source, mine);
	return (
		<aside
			aria-label="Changed on disk"
			data-doc-compare={conflict ? "conflict" : "changed"}
			className="flex min-h-0 min-w-0 flex-col border-l"
		>
			<div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2 text-sm">
				<span className="min-w-0 flex-1 font-medium">
					{conflict ? "Not saved: changed since you opened it" : "Changed on disk"}
				</span>
				<Button variant="outline" size="sm" data-doc-take-theirs="" onClick={onTakeTheirs}>
					Take theirs
				</Button>
				<Button size="sm" data-doc-keep-mine="" onClick={onKeepMine}>
					Keep mine
				</Button>
				{onClose === null ? null : (
					<Button variant="ghost" size="sm" onClick={onClose}>
						Close
					</Button>
				)}
			</div>
			<p className="shrink-0 px-4 pt-2 text-muted-foreground text-xs">
				Another client or an editor changed the file. Lines marked − are only in theirs, + only in
				yours.
			</p>
			<pre
				data-doc-theirs=""
				className="min-h-0 flex-1 overflow-auto px-4 py-2 font-mono text-[13px] leading-5"
			>
				{lines.map((line, index) => (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: the lines are redrawn whole on each change.
						key={index}
						data-diff={line.kind}
						className={cn(
							"whitespace-pre-wrap break-words pl-5 -indent-4",
							line.kind === "theirs" && "bg-diff-theirs",
							line.kind === "mine" && "bg-diff-mine",
						)}
					>
						<span aria-hidden="true" className="inline-block w-4 text-muted-foreground">
							{line.kind === "theirs" ? "−" : line.kind === "mine" ? "+" : " "}
						</span>
						<span className="sr-only">
							{line.kind === "theirs"
								? "Theirs only: "
								: line.kind === "mine"
									? "Yours only: "
									: ""}
						</span>
						{line.text === "" ? "​" : line.text}
					</div>
				))}
			</pre>
		</aside>
	);
}
