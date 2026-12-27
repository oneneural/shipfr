import type { IssueShow } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import {
	type ReactElement,
	type RefObject,
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { commentsQuery, issueQuery, NO_FOLDER, service } from "../api.ts";
import {
	type CommentedIssue,
	commentDraft,
	commentKey,
	dropComment,
	holdComment,
	sendComment,
	typeComment,
	useCommentDraft,
} from "../comment-draft.ts";
import { addedTo } from "../comments.ts";
import { whenKnown } from "../connection.ts";
import type { MarkdownEditor } from "../editor/markdown-editor.ts";
import { useIssueRefs } from "../issue-refs.ts";
import { cn } from "../lib/cn.ts";
import { copyText } from "../lib/copy.ts";
import { useHoldStill } from "../lib/hold-still.ts";
import { beginSave } from "../saves.ts";
import type { Shown } from "../screens/issue-detail.tsx";
import { keepFocus, useShortcuts } from "../shortcuts.ts";
import { useEditorLookups, useSettled } from "./editor-lookups.ts";
import { CodedText, Hint } from "./hint.tsx";
import { Button } from "./ui/button.tsx";
import { Kbd } from "./ui/kbd.tsx";

type FullShown = Extract<Shown, { kind: "full" }>;

/** ⌘↵, or Ctrl ↵ where there is no ⌘. */
const SEND_KEYS = (): string => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘↵" : "Ctrl ↵");

/**
 * The issue as it was read last, while a comment typed on it isn't sent: an issue that is gone, or that can't be read
 * now, never takes the text off the page. Null while the issue is there, or with nothing typed.
 */
export function useCommentKept(projectUid: string, known: Shown | null): FullShown | null {
	const last = useRef<FullShown | null>(null);
	if (known?.kind === "full") last.current = known;
	const uid = last.current?.issue.uid ?? null;
	const { text } = useCommentDraft(uid === null ? null : commentKey(projectUid, uid));
	return known === null && text.trim() !== "" ? last.current : null;
}

/** Sends the issue's comment, and puts it in every read of its thread the page has. */
function useSendComment(issue: CommentedIssue, issueRef: string): () => void {
	const queryClient = useQueryClient();
	return useCallback((): void => {
		const { projectUid, issueUid, name } = issue;
		const { queryKey } = issueQuery(projectUid, issueRef);
		const all = commentsQuery(projectUid, issueRef).queryKey;
		void sendComment(issue, {
			write: (body, idempotency_key) =>
				service.addComment({
					scope: { cwd: NO_FOLDER, project: projectUid },
					ref: issueUid,
					body,
					idempotency_key,
				}),
			landed: ({ comment }) => {
				// A read under way may be from before the comment.
				void queryClient.cancelQueries({ queryKey }).then(() => {
					queryClient.setQueryData<IssueShow>(queryKey, (read) =>
						read?.comments === undefined
							? read
							: { ...read, comments: addedTo(read.comments, comment) },
					);
					queryClient.setQueryData(all, (read) =>
						read === undefined || read.some((each) => each.id === comment.id)
							? read
							: [...read, comment],
					);
					return queryClient.invalidateQueries({ queryKey });
				});
			},
			begin: () => beginSave(projectUid, name),
		});
	}, [queryClient, issue, issueRef]);
}

/**
 * Where a person writes a comment (SHIP-428), at the end of an issue's comments. It is a plain text box until it has the
 * focus; then the Markdown editor loads and takes its place, with the text and the cursor as they are, so nobody waits
 * for it and an issue nobody comments on loads nothing. Mod+Enter and Comment send. The text is the draft's
 * (`comment-draft.ts`), so it outlives the field.
 */
export function CommentField({
	projectUid,
	issueRef,
	issueUid,
	name,
	removed,
}: {
	projectUid: string;
	/** The issue as the URL names it: the key its reads are cached under. */
	issueRef: string;
	issueUid: string;
	/** What it goes by: its ID, else its UID. */
	name: string;
	/** The issue is gone from the project: the text stays until the person leaves. */
	removed: boolean;
}): ReactElement {
	const issue = useMemo(
		(): CommentedIssue => ({ projectUid, issueUid, name }),
		[projectUid, issueUid, name],
	);
	const key = commentKey(projectUid, issueUid);
	const draft = useCommentDraft(key);
	const send = useSendComment(issue, issueRef);
	const box = useRef<HTMLFieldSetElement>(null);
	const area = useRef<HTMLTextAreaElement>(null);
	const foot = useRef<HTMLDivElement>(null);
	const editor = useRef<MarkdownEditor | null>(null);
	/** Whether the person has been in the field: the editor loads then. */
	const [wanted, setWanted] = useState(false);
	const [edits, setEdits] = useState(false);
	const problemId = useId();
	useHoldStill(box);

	const leave = useCallback((): void => {
		if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
		keepFocus();
	}, []);
	useShortcuts({
		"comment.write": () => {
			if (editor.current !== null) editor.current.focus();
			else area.current?.focus();
			box.current?.scrollIntoView({ block: "nearest" });
			return true;
		},
	});

	// No page shows the text again once its issue is gone: leaving asks first, and then drops it.
	useEffect(() => {
		holdComment(issue, draft.text, removed);
	}, [issue, draft.text, removed]);
	const shown = useRef(false);
	useEffect(() => {
		shown.current = true;
		return () => {
			shown.current = false;
			if (!removed) return;
			window.setTimeout(() => {
				if (!shown.current) dropComment(issue);
			}, 0);
		};
	}, [issue, removed]);

	// Said only of what was sent from here, not of a comment that landed before this was opened.
	const [before] = useState(draft.sent);
	const { problem, sending, text } = draft;
	const landed = draft.justSent && draft.sent > before;
	const label = `Comment on ${name}`;
	return (
		<fieldset
			ref={box}
			data-comment-field=""
			aria-label="Add a comment"
			className="mt-4 min-w-0 rounded-md border border-field bg-card px-3 pt-2.5 text-card-foreground"
		>
			<div className="lv-inline relative min-w-0 text-[13px] leading-6 [&_.cm-content]:min-h-6! [&_.cm-editor]:bg-transparent!">
				{edits ? null : (
					<textarea
						ref={area}
						data-comment-text=""
						rows={1}
						value={text}
						aria-label={label}
						aria-describedby={problem === null ? undefined : problemId}
						aria-keyshortcuts="M"
						placeholder="Write a comment"
						onFocus={() => setWanted(true)}
						onChange={(event) => typeComment(issue, event.target.value)}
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
					<CommentEditor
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
						Write a comment
					</span>
				) : null}
			</div>
			{removed ? (
				<div
					role="alert"
					data-comment-gone=""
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
						data-comment-copy=""
						onClick={() => void copyText(textOf(issue))}
					>
						<Copy className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
						Copy text
					</Button>
				</div>
			) : null}
			{problem === null ? null : (
				<div id={problemId} role="alert" data-comment-problem="" className="mt-2 text-sm">
					<p className="text-destructive">
						<CodedText text={problem.message} />
					</p>
					{problem.hint === null ? null : <Hint text={problem.hint} />}
				</div>
			)}
			<div ref={foot} className="flex items-center gap-3 pt-2 pb-2.5">
				<p
					role="status"
					data-comment-state=""
					className="min-w-0 flex-1 text-muted-foreground text-xs"
				>
					{sending ? "Sending…" : landed ? "Comment sent" : ""}
				</p>
				<Button
					variant="outline"
					size="sm"
					data-comment-send=""
					aria-disabled={sending || undefined}
					onClick={send}
					className={cn("gap-2", sending && "opacity-50")}
				>
					Comment
					<Kbd aria-hidden="true">{SEND_KEYS()}</Kbd>
				</Button>
			</div>
		</fieldset>
	);
}

const textOf = ({ projectUid, issueUid }: CommentedIssue): string =>
	commentDraft(commentKey(projectUid, issueUid)).text;

/** The editor in the text box's place: until it has loaded, and if it can't, the box stays and works. */
function CommentEditor({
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
	issue: CommentedIssue;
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
	const issueRefs = useIssueRefs(useSettled(text, 300), projectUid);
	const images = useMemo(() => ({ projectUid }), [projectUid]);
	const found = useEditorLookups(issueRefs, images);
	// A comment shows no image in the thread, so it shows none while it is written.
	const lookups = useMemo(
		() => ({ ...found, image: () => ({ refused: "Comments don't show images" }) }),
		[found],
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
					typeComment(latest.current.issue, next);
				},
				// Before the editor's own Mod+Enter, which does something else in a table, a list and code.
				keys: [
					{ key: "Mod-Enter", run: () => latest.current.onSend() },
					{ key: "Escape", run: () => latest.current.onEscape() },
				],
				// The row with Comment stays in view under the line that is written.
				covered: () => latest.current.foot.current?.offsetHeight ?? 0,
				attributes: { "data-comment-editor": "", "aria-keyshortcuts": "M" },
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
			// The text box stays: an old page after an upgrade can still send its comment.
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
	}, [area, editor, onReady]);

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
