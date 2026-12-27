import { Copy } from "lucide-react";
import {
	type ReactElement,
	type RefObject,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { whenKnown } from "../connection.ts";
import type { MarkdownEditor } from "../editor/markdown-editor.ts";
import type { ImageSource } from "../images.ts";
import { useIssueRefs } from "../issue-refs.ts";
import { cn } from "../lib/cn.ts";
import { copyText } from "../lib/copy.ts";
import { useShortcuts } from "../shortcuts.ts";
import {
	type Draft,
	draftStep,
	isDirty,
	lineDiff,
	openDraft,
	type TextVersion,
} from "../text-draft.ts";
import { canSave, type TextFile, textSaver } from "../text-saving.ts";
import { useUnsaved } from "../unsaved.ts";
import { useEditorLookups, useSettled } from "./editor-lookups.ts";
import type { IssueRefs } from "./markdown.tsx";
import { AlertDialog } from "./ui/alert-dialog.tsx";
import { Button } from "./ui/button.tsx";
import { DiscardContent } from "./unsaved.tsx";

/** A dialog that is open (the discard question, the palette, the reference): it takes Escape, not the editor. */
const OPEN_LAYER =
	'[role="dialog"]:not([data-ending-style]), [role="alertdialog"]:not([data-ending-style])';

/** ⌘S, or Ctrl S where there is no ⌘. */
export const SAVE_KEYS = (): string =>
	/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘S" : "Ctrl S";

/** A field beside the editor (a comment, a title): Escape there is that field's. */
const inAnotherField = (target: EventTarget | null): boolean =>
	target instanceof HTMLElement &&
	target.closest("input:not([type=checkbox]), textarea, select, [contenteditable=true]") !== null;

/** The editors open on the page (a description and a record, SHIP-429), the one that had the focus last first. */
let inFront: readonly object[] = [];

export interface TextEditing {
	readonly draft: Draft;
	readonly dirty: boolean;
	/** Whether Save has something to do now. */
	readonly savable: boolean;
	/** Theirs is shown beside the person's text: a conflict, or a change they asked to compare. */
	readonly comparing: boolean;
	readonly loadFailed: boolean;
	/** The issues and documents the text names, as it is written now. */
	readonly issueRefs: IssueRefs;
	/** The element the editor is put in. */
	readonly host: RefObject<HTMLDivElement | null>;
	readonly editor: RefObject<MarkdownEditor | null>;
	/** Saves; true once it landed. */
	readonly save: () => Promise<boolean>;
	/** Stops editing, asking first when that would drop text. */
	readonly leave: () => void;
	readonly compare: (on: boolean) => void;
	/** Closes the editor once nothing in it is unsaved, saving first when something is. */
	readonly done: () => void;
	readonly keepMine: () => void;
	readonly takeTheirs: () => void;
	/**
	 * Whether the keys pressed outside every editor are this one's: of several open, only the one that had the focus last
	 * takes them. `toFront` says it has the focus.
	 */
	readonly isInFront: () => boolean;
	readonly toFront: () => void;
	/** The question `leave` asks, to be drawn with the editor. */
	readonly question: ReactElement;
}

/**
 * A text in the Markdown editor, saved to its file (SHIP-305.5, SHIP-224.1, SHIP-427): the draft, the editor loaded on
 * demand, Mod+S, Mod+F and Escape, the text held as unsaved, and what a change on disk does to it. A change on disk
 * never replaces unsaved text; a save refused because the text changed shows theirs beside the person's, to keep one or
 * the other. How the text is read and sent is `file`'s; how all this looks is the caller's.
 */
export function useTextEditing({
	file,
	version,
	removed,
	projectUid,
	images,
	label,
	attributes,
	finds,
	at,
	foot,
	onClose,
}: {
	file: TextFile;
	/** The text as the page read it last. */
	version: TextVersion;
	/** The file was removed or moved: the page read it, and it is gone. */
	removed: boolean;
	projectUid: string;
	images: ImageSource;
	/** The editor's accessible name. */
	label: string;
	/** Attributes for the editable element. */
	attributes: Readonly<Record<string, string>>;
	/** Whether Mod+F outside the editor opens its find bar: where the editor alone is shown. */
	finds: boolean;
	/** Where the cursor starts; at the text's start, without moving the page, when left out. */
	at?: number;
	/** A bar over the window's foot, which the cursor stays above. */
	foot?: RefObject<HTMLElement | null>;
	onClose: () => void;
}): TextEditing {
	const [draft, setDraft] = useState<Draft>(() => openDraft(version));
	const current = useRef(draft);
	const step = useCallback((next: (draft: Draft) => Draft): Draft => {
		current.current = next(current.current);
		setDraft(current.current);
		return current.current;
	}, []);
	const [compared, setCompared] = useState(false);
	const [asking, setAsking] = useState(false);
	const [loadFailed, setLoadFailed] = useState(false);
	const host = useRef<HTMLDivElement>(null);
	const editor = useRef<MarkdownEditor | null>(null);
	// The IDs and links in the text as it is written, not only as it was opened.
	const issueRefs = useIssueRefs(useSettled(draft.text, 300), projectUid);
	const lookups = useEditorLookups(issueRefs, images);
	const conflict = draft.phase.kind === "conflict";
	const comparing = draft.theirs !== null && (conflict || compared);
	const now = { file, onClose, lookups, label, attributes, at, foot, finds: finds && !comparing };
	const latest = useRef(now);
	latest.current = now;

	const [self] = useState(() => ({}));
	const isInFront = useCallback((): boolean => inFront[0] === self, [self]);
	const toFront = useCallback((): void => {
		if (inFront[0] !== self) inFront = [self, ...inFront.filter((each) => each !== self)];
	}, [self]);
	useEffect(() => {
		toFront();
		return () => {
			inFront = inFront.filter((each) => each !== self);
		};
	}, [self, toFront]);

	useEffect(() => {
		step((each) => draftStep.read(each, version));
	}, [version, step]);

	useEffect(() => {
		if (removed) step((each) => draftStep.refused(each, { kind: "gone" }));
	}, [removed, step]);

	const save = useMemo(
		() => textSaver({ now: () => current.current, step }, () => latest.current.file),
		[step],
	);
	const leave = useCallback((): void => {
		// After the key that asked has finished: the dialog would otherwise take that same Escape as its own and close.
		if (isDirty(current.current)) window.setTimeout(() => setAsking(true), 0);
		else latest.current.onClose();
	}, []);

	// The editor loads on demand: CodeMirror is its own chunk, fetched the first time a text is edited.
	useEffect(() => {
		let cancelled = false;
		let mounted: MarkdownEditor | null = null;
		const loading = whenKnown().then(() => import("../editor/markdown-editor.ts"));
		loading.then(
			({ mountMarkdownEditor }) => {
				if (cancelled || host.current === null) return;
				mounted = mountMarkdownEditor(host.current, {
					text: current.current.text,
					label: latest.current.label,
					lookups: latest.current.lookups,
					onChange: (text) => step((each) => draftStep.edit(each, text)),
					keys: [
						{ key: "Mod-s", run: () => void save() },
						{ key: "Escape", run: leave },
					],
					attributes: latest.current.attributes,
					covered: () => latest.current.foot?.current?.offsetHeight ?? 0,
				});
				editor.current = mounted;
				mounted.focus(latest.current.at);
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
	}, [step, save, leave]);

	// Text that changed outside the editor (Take theirs) goes into it, as one change the person can undo.
	useEffect(() => {
		editor.current?.setText(draft.text);
	}, [draft.text]);

	useEffect(() => {
		editor.current?.setLookups(lookups);
	}, [lookups]);

	// Mod+S, Mod+F and Escape anywhere on the page while editing: the editor takes them itself when it has focus, and a
	// dialog that is open takes Escape.
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			if (event.defaultPrevented || event.isComposing || !isInFront()) return;
			const mod = (event.metaKey || event.ctrlKey) && !event.altKey;
			if (mod && event.key.toLowerCase() === "s") {
				event.preventDefault();
				void save();
				return;
			}
			if (document.querySelector(OPEN_LAYER) !== null || inAnotherField(event.target)) return;
			if (mod && !event.shiftKey && event.key.toLowerCase() === "f" && latest.current.finds) {
				event.preventDefault();
				editor.current?.find();
				return;
			}
			if (event.key === "Escape") {
				event.preventDefault();
				leave();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [save, leave, isInFront]);

	// Mod+K is a link's while text is selected or the cursor is in one, and the palette's everywhere else.
	useShortcuts({ palette: () => (isInFront() && editor.current?.link()) || false });

	// Leaving the page (a link, Back, the palette, closing the tab) with unsaved text asks first (`LeaveQuestion`).
	const dirty = isDirty(draft);
	useUnsaved(dirty ? { what: file.what, text: draft.text } : null);

	// A refused save shows theirs, and it stays in view until the person closes it or settles it.
	useEffect(() => {
		if (conflict) setCompared(true);
	}, [conflict]);
	const keepMine = (): void => {
		step(draftStep.keepMine);
		setCompared(false);
		editor.current?.focus();
		if (conflict) void save();
	};
	const done = (): void => {
		if (!isDirty(current.current)) onClose();
		else
			void save().then((landed) => {
				if (landed && !isDirty(current.current)) latest.current.onClose();
			});
	};
	const takeTheirs = (): void => {
		step(draftStep.takeTheirs);
		setCompared(false);
		editor.current?.focus();
	};

	return {
		draft,
		dirty,
		savable: canSave(draft) && !conflict && draft.phase.kind !== "saving",
		comparing,
		loadFailed,
		issueRefs,
		host,
		editor,
		save,
		leave,
		compare: setCompared,
		done,
		keepMine,
		takeTheirs,
		isInFront,
		toFront,
		question: (
			<AlertDialog open={asking} onOpenChange={setAsking}>
				<DiscardContent
					texts={[{ key: file.what, what: file.what, text: draft.text }]}
					onDiscard={() => {
						setAsking(false);
						onClose();
					}}
				/>
			</AlertDialog>
		),
	};
}

/** Where the draft is with saving, in a few words; empty while there is nothing to say. */
export function saveStateText(draft: Draft): string {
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
			return "Not saved: it changed on disk since you opened it.";
		case "gone":
			return "Not saved: it was removed or moved.";
		case "read_only":
			return `Not saved: ${draft.phase.message}`;
	}
}

/** Whether `saveStateText` says something went wrong. */
export function saveWentWrong(draft: Draft): boolean {
	return !["editing", "saving", "saved"].includes(draft.phase.kind);
}

/**
 * What happened to the file while its text was edited: it changed on disk, it was removed or moved, or it can no longer
 * be written here. Each keeps the person's text and says so.
 */
export function TextNotices({
	editing,
	record,
	subject,
	className,
}: {
	editing: TextEditing;
	/** What is gone when the file is: a document's path, an issue's ID. */
	record: string;
	/** What changed on disk, as a sentence starts with it: `This file`, `The description`. */
	subject: string;
	className?: string;
}): ReactElement | null {
	const { draft } = editing;
	const bar = cn("shrink-0 bg-muted/60 py-2 text-sm", className);
	const copy = (
		<Button
			variant="outline"
			size="sm"
			className="gap-1.5"
			data-text-copy=""
			onClick={() => void copyText(draft.text)}
		>
			<Copy className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
			Copy text
		</Button>
	);
	if (draft.phase.kind === "gone") {
		return (
			<div
				role="alert"
				data-text-gone=""
				className={cn(bar, "flex flex-wrap items-center gap-x-3 gap-y-2")}
			>
				<span className="min-w-0 flex-1 basis-60">
					<span className="font-mono">{record}</span> was removed or moved while you edited it. Your
					text is still here: copy it before you leave.
				</span>
				{copy}
			</div>
		);
	}
	if (draft.phase.kind === "read_only") {
		return (
			<div
				role="alert"
				data-text-now-read-only=""
				className={cn(bar, "flex flex-wrap items-center gap-x-3 gap-y-2")}
			>
				<span className="min-w-0 flex-1 basis-60">
					{draft.phase.message} Your text is still here: copy it before you leave.
				</span>
				{copy}
			</div>
		);
	}
	if (draft.theirs === null || editing.comparing) return null;
	return (
		<div
			role="status"
			data-text-changed-on-disk=""
			className={cn(bar, "flex flex-wrap items-center gap-x-3 gap-y-2")}
		>
			<span className="min-w-0 flex-1 basis-60">
				{subject} changed on disk since you opened it. Your text is kept.
			</span>
			<Button variant="outline" size="sm" onClick={() => editing.compare(true)}>
				Compare
			</Button>
			<Button variant="outline" size="sm" data-text-take-theirs="" onClick={editing.takeTheirs}>
				Take theirs
			</Button>
			<Button variant="outline" size="sm" data-text-keep-mine="" onClick={editing.keepMine}>
				Keep mine
			</Button>
		</div>
	);
}

/**
 * Their text beside the person's: the lines only theirs has and only the person's has, marked, with Keep mine and Take
 * theirs. Nothing is written over text this hasn't shown.
 */
export function TextCompare({
	editing,
	className,
}: {
	editing: TextEditing;
	className?: string;
}): ReactElement | null {
	const { draft } = editing;
	if (draft.theirs === null || !editing.comparing) return null;
	const conflict = draft.phase.kind === "conflict";
	return (
		<aside
			aria-label="Changed on disk"
			data-text-compare={conflict ? "conflict" : "changed"}
			className={cn("flex min-h-0 min-w-0 flex-col", className)}
		>
			<div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2 text-sm">
				<span className="min-w-0 flex-1 basis-44 font-medium">
					{conflict ? "Not saved: changed since you opened it" : "Changed on disk"}
				</span>
				<div className="flex items-center gap-2">
					<Button variant="outline" size="sm" data-text-take-theirs="" onClick={editing.takeTheirs}>
						Take theirs
					</Button>
					<Button size="sm" data-text-keep-mine="" onClick={editing.keepMine}>
						Keep mine
					</Button>
					{conflict ? null : (
						<Button variant="ghost" size="sm" onClick={() => editing.compare(false)}>
							Close
						</Button>
					)}
				</div>
			</div>
			<p className="shrink-0 px-4 pt-2 text-muted-foreground text-xs">
				Another client or an editor changed it. Lines marked − are only in theirs, + only in yours.
			</p>
			<pre
				data-text-theirs=""
				className="min-h-0 flex-1 overflow-auto px-4 py-2 font-mono text-[13px] leading-5"
			>
				{lineDiff(draft.theirs.source, draft.text).map((line, index) => (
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
						{line.text === "" ? "\u200b" : line.text}
					</div>
				))}
			</pre>
		</aside>
	);
}
