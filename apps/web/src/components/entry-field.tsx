import { Copy } from "lucide-react";
import {
	type ReactElement,
	type RefObject,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { whenKnown } from "../connection.ts";
import type { MarkdownEditor } from "../editor/markdown-editor.ts";
import {
	dropEntry,
	type EntryKind,
	type EntrySubject,
	entryDraft,
	entryKey,
	entryName,
	holdEntry,
	typeEntry,
	useEntryDraft,
} from "../entry-draft.ts";
import { useIssueRefs } from "../issue-refs.ts";
import { cn } from "../lib/cn.ts";
import { copyText } from "../lib/copy.ts";
import { useHoldStill } from "../lib/hold-still.ts";
import { useStable, useWhenLeft } from "../lib/hooks.ts";
import { keepFocus, useShortcuts } from "../shortcuts.ts";
import { useEditorLookups, useSettled } from "./editor-lookups.ts";
import { CodedText, Hint } from "./hint.tsx";
import { Button } from "./ui/button.tsx";
import { Kbd } from "./ui/kbd.tsx";

/** ⌘↵, or Ctrl ↵ where there is no ⌘. */
const SEND_KEYS = (): string => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘↵" : "Ctrl ↵");

/** How each kind of entry is spoken of. */
const WORDS: Readonly<
	Record<
		EntryKind,
		{
			readonly field: string;
			readonly placeholder: string;
			readonly send: string;
			readonly sent: string;
			/** The key that goes to the field, as `aria-keyshortcuts` names it. */
			readonly key?: string;
		}
	>
> = {
	comment: {
		field: "Add a comment",
		placeholder: "Write a comment",
		send: "Comment",
		sent: "Comment sent",
		key: "M",
	},
	note: {
		field: "Add a note",
		placeholder: "Add a note, dated and with your name",
		send: "Add note",
		sent: "Note added",
	},
};

/**
 * Where a person writes an entry: a comment (SHIP-428), at the end of an issue's comments, or a note (SHIP-429), at the
 * end of its notes. It is a plain text box until it has the
 * focus; then the Markdown editor loads and takes its place, with the text and the cursor as they are, so nobody waits
 * for it and an issue nobody writes on loads nothing. Mod+Enter and the button send. The text is the draft's
 * (`entry-draft.ts`), so it outlives the field.
 */
export function EntryField({
	kind,
	projectUid,
	issueUid,
	name,
	removed,
	send: sendAs,
	asked = false,
	onAsked,
	onEmptied,
}: {
	kind: EntryKind;
	projectUid: string;
	issueUid: string;
	/** What it goes by: its ID, else its UID. */
	name: string;
	/** The issue is gone from the project: the text stays until the person leaves. */
	removed: boolean;
	/** Sends the draft (`sendEntry`). */
	send: (entry: EntrySubject) => void;
	/** The field is asked for from elsewhere: it takes the focus, and says so (`onAsked`). */
	asked?: boolean;
	onAsked?: () => void;
	/** Escape in the field while it is empty. */
	onEmptied?: () => void;
}): ReactElement {
	const issue = useMemo(
		(): EntrySubject => ({ kind, projectUid, issueUid, name }),
		[kind, projectUid, issueUid, name],
	);
	const words = WORDS[kind];
	/** The names tests find the field's parts by: `data-comment-send`, `data-note-send`. */
	const mark = (part: string): Record<string, string> => ({ [`data-${kind}-${part}`]: "" });
	const key = entryKey(kind, projectUid, issueUid);
	const draft = useEntryDraft(key);
	const send = useStable(() => sendAs(issue));
	const box = useRef<HTMLFieldSetElement>(null);
	const area = useRef<HTMLTextAreaElement>(null);
	const foot = useRef<HTMLDivElement>(null);
	const editor = useRef<MarkdownEditor | null>(null);
	/** Whether the person has been in the field: the editor loads then. */
	const [wanted, setWanted] = useState(false);
	const [edits, setEdits] = useState(false);
	const problemId = useId();
	useHoldStill(box);

	const leave = useStable((): void => {
		if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
		keepFocus();
		if (textOf(issue).trim() === "") onEmptied?.();
	});
	const goTo = useStable((): void => {
		if (editor.current !== null) editor.current.focus();
		else area.current?.focus();
		box.current?.scrollIntoView({ block: "nearest" });
	});
	useShortcuts({
		"comment.write":
			kind === "comment"
				? () => {
						goTo();
						return true;
					}
				: null,
	});
	useEffect(() => {
		if (!asked) return;
		goTo();
		onAsked?.();
	}, [asked, goTo, onAsked]);

	// No page shows the text again once its issue is gone: leaving asks first, and then drops it.
	useEffect(() => {
		holdEntry(issue, draft.text, removed);
	}, [issue, draft.text, removed]);
	useWhenLeft(removed, () => dropEntry(issue));

	// Said only of what was sent from here, not of an entry that landed before this was opened.
	const [before] = useState(draft.sent);
	const { problem, sending, text } = draft;
	const landed = draft.justSent && draft.sent > before;
	const label = entryName(issue);
	return (
		<fieldset
			ref={box}
			{...mark("field")}
			aria-label={words.field}
			className={cn(
				"min-w-0 rounded-md border border-field bg-card px-3 pt-2.5 text-card-foreground",
				kind === "comment" && "mt-4",
			)}
		>
			<div className="lv-inline relative min-w-0 text-[13px] leading-6 [&_.cm-content]:min-h-6! [&_.cm-editor]:bg-transparent!">
				{edits ? null : (
					<textarea
						ref={area}
						{...mark("text")}
						rows={1}
						value={text}
						aria-label={label}
						aria-describedby={problem === null ? undefined : problemId}
						aria-keyshortcuts={words.key}
						placeholder={words.placeholder}
						onFocus={() => setWanted(true)}
						onChange={(event) => typeEntry(issue, event.target.value)}
						onKeyDown={(event) => {
							if (event.nativeEvent.isComposing) return;
							if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
								event.preventDefault();
								send();
							} else if (event.key === "Escape") {
								event.preventDefault();
								leave();
							}
						}}
						className="field-sizing-content block min-h-6 w-full resize-none bg-transparent outline-none placeholder:text-muted-foreground"
					/>
				)}
				{wanted ? (
					<EntryEditor
						issue={issue}
						label={label}
						text={text}
						area={area}
						foot={foot}
						editor={editor}
						onReady={setEdits}
						onSend={send}
						onEscape={leave}
					/>
				) : null}
				{edits && text === "" ? (
					<span
						aria-hidden="true"
						className="pointer-events-none absolute top-0 left-0 text-muted-foreground"
					>
						{words.placeholder}
					</span>
				) : null}
			</div>
			{removed ? (
				<div
					role="alert"
					{...mark("gone")}
					className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm"
				>
					<span className="min-w-0 flex-1 basis-60">
						<span className="font-mono text-[13px]">{name}</span> was removed or renamed while you
						wrote this. Your text is still here: copy it before you leave.
					</span>
					<Button
						variant="outline"
						size="sm"
						className="gap-1.5"
						{...mark("copy")}
						onClick={() => void copyText(textOf(issue))}
					>
						<Copy className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
						Copy text
					</Button>
				</div>
			) : null}
			{problem === null ? null : (
				<div id={problemId} role="alert" {...mark("problem")} className="mt-2 text-sm">
					<p className="text-destructive">
						<CodedText text={problem.message} />
					</p>
					{problem.hint === null ? null : <Hint text={problem.hint} />}
				</div>
			)}
			<div ref={foot} className="flex items-center gap-3 pt-2 pb-2.5">
				<p
					role="status"
					{...mark("state")}
					className="min-w-0 flex-1 text-muted-foreground text-xs"
				>
					{sending ? "Sending…" : landed ? words.sent : ""}
				</p>
				<Button
					variant="outline"
					size="sm"
					{...mark("send")}
					aria-disabled={sending || undefined}
					onClick={send}
					className={cn("gap-2", sending && "opacity-50")}
				>
					{words.send}
					<Kbd aria-hidden="true">{SEND_KEYS()}</Kbd>
				</Button>
			</div>
		</fieldset>
	);
}

const textOf = ({ kind, projectUid, issueUid }: EntrySubject): string =>
	entryDraft(entryKey(kind, projectUid, issueUid)).text;

/** The editor in the text box's place: until it has loaded, and if it can't, the box stays and works. */
function EntryEditor({
	issue,
	label,
	text,
	area,
	foot,
	editor,
	onReady,
	onSend,
	onEscape,
}: {
	issue: EntrySubject;
	label: string;
	text: string;
	area: RefObject<HTMLTextAreaElement | null>;
	/** What stands under the text in the box. */
	foot: RefObject<HTMLElement | null>;
	editor: RefObject<MarkdownEditor | null>;
	onReady: (ready: boolean) => void;
	onSend: () => void;
	onEscape: () => void;
}): ReactElement {
	const host = useRef<HTMLDivElement>(null);
	const { projectUid } = issue;
	const { key } = WORDS[issue.kind];
	const issueRefs = useIssueRefs(useSettled(text, 300), projectUid);
	const images = useMemo(() => ({ projectUid }), [projectUid]);
	const found = useEditorLookups(issueRefs, images);
	// A comment shows no image in the thread, so it shows none while it is written; a note does.
	const lookups = useMemo(
		() =>
			issue.kind === "comment"
				? { ...found, image: () => ({ refused: "Comments don't show images" }) }
				: found,
		[found, issue.kind],
	);
	const now = { issue, label, lookups, foot, onSend, onEscape };
	const latest = useRef(now);
	latest.current = now;

	/** The text as the editor has it: any other came from outside it. */
	const own = useRef("");

	useEffect(() => {
		let cancelled = false;
		let composing = false;
		let mounted: MarkdownEditor | null = null;
		const box = area.current;
		const started = textOf(latest.current.issue);
		const mount = (loaded: typeof import("../editor/markdown-editor.ts")): void => {
			const { mountMarkdownEditor } = loaded;
			if (cancelled || host.current === null) return;
			// A word an input method is writing ends in the box it began in.
			if (composing) {
				box?.addEventListener("compositionend", () => setTimeout(() => mount(loaded), 0), {
					once: true,
				});
				return;
			}
			own.current = started;
			mounted = mountMarkdownEditor(host.current, {
				text: started,
				label: latest.current.label,
				lookups: latest.current.lookups,
				onChange: (next) => {
					own.current = next;
					typeEntry(latest.current.issue, next);
				},
				// Before the editor's own Mod+Enter, which does something else in a table, a list and code.
				keys: [
					{ key: "Mod-Enter", run: () => latest.current.onSend() },
					{ key: "Escape", run: () => latest.current.onEscape() },
				],
				// The row with the button stays in view under the line that is written.
				covered: () => latest.current.foot.current?.offsetHeight ?? 0,
				attributes: {
					[`data-${latest.current.issue.kind}-editor`]: "",
					...(key === undefined ? {} : { "aria-keyshortcuts": key }),
				},
			});
			editor.current = mounted;
			// What was typed or pasted before it loaded, as a change of its own, so undo takes it back here too.
			mounted.setText(textOf(latest.current.issue));
			// Focus goes from the one to the other where the cursor was, before anything is painted.
			if (box !== null && document.activeElement === box) mounted.focus(box.selectionEnd);
			onReady(true);
		};
		const loading = whenKnown().then(() => import("../editor/markdown-editor.ts"));
		loading.then(
			mount,
			// The text box stays: an old page after an upgrade can still send its text.
			() => undefined,
		);
		const begin = (): void => {
			composing = true;
		};
		const end = (): void => {
			composing = false;
		};
		box?.addEventListener("compositionstart", begin);
		box?.addEventListener("compositionend", end);
		return () => {
			cancelled = true;
			box?.removeEventListener("compositionstart", begin);
			box?.removeEventListener("compositionend", end);
			mounted?.destroy();
			editor.current = null;
			onReady(false);
		};
	}, [area, editor, onReady, key]);

	// Text that changed outside the editor: sent, or dropped. What was typed meanwhile goes on at its end.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the draft's text, read again when it changes.
	useEffect(() => {
		// The draft's own text, not the one drawn: a key may have come since.
		const next = textOf(latest.current.issue);
		if (editor.current === null || next === own.current) return;
		editor.current.setText(next);
		if (next !== "" && host.current?.contains(document.activeElement) === true) {
			editor.current.focus(next.length);
		}
	}, [text, editor]);

	useEffect(() => {
		editor.current?.setLookups(lookups);
	}, [lookups, editor]);

	// Mod+K is a link's while text is selected or the cursor is in one, and the palette's everywhere else.
	useShortcuts({ palette: () => editor.current?.link() ?? false });

	return <div ref={host} />;
}
