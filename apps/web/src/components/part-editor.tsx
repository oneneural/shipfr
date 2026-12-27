import type { EditIssueInput, IssueShow, ShipfrError } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import {
	type ReactElement,
	type ReactNode,
	type RefObject,
	useEffect,
	useMemo,
	useRef,
} from "react";
import { NO_FOLDER, service } from "../api.ts";
import { useBodyWrite } from "../entry-send.ts";
import type { ImageSource } from "../images.ts";
import { readIssueAgain } from "../issue-again.ts";
import {
	asTyped,
	descriptionOf,
	type IssueParts,
	issueParts,
	recordText,
	type TextRecord,
} from "../issue-sections.ts";
import { cn } from "../lib/cn.ts";
import { useStable } from "../lib/hooks.ts";
import { beginSave } from "../saves.ts";
import { useShortcuts } from "../shortcuts.ts";
import type { TextVersion } from "../text-draft.ts";
import type { TextFile } from "../text-saving.ts";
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

// One part of an issue's body in the documents' editor, where it stands: the description (SHIP-427), the plan, the
// notes or the summary (SHIP-429). What differs between them is an `EditedPart`; the box and the save are one.

/** A part of an issue's body that is edited as a text of its own. */
interface EditedPart {
	/** What its parts are named by for tests: `data-description-save`, `data-record-save`. */
	readonly mark: "description" | "record";
	/** The editor's name, and whose text it is in a sentence, for an issue. */
	readonly label: (issue: string) => string;
	readonly whose: (issue: string) => string;
	/** What changed on disk, as a sentence starts with it. */
	readonly subject: string;
	readonly text: (parts: IssueParts) => string;
	/** The edit that sets it, and nothing else of the body. */
	readonly edit: (text: string) => Pick<EditIssueInput, "description" | "section">;
	/** Why the text itself was refused, with what to do instead; null when the refusal is about something else. */
	readonly refused: (error: ShipfrError) => string | null;
}

const withHint = ({ message, hint }: ShipfrError): string =>
	hint === undefined ? message : `${message} ${hint}`;

export const DESCRIPTION: EditedPart = {
	mark: "description",
	label: (issue) => `Description of ${issue}`,
	whose: (issue) => `${issue}'s description`,
	subject: "The description",
	text: (parts) => descriptionOf(parts).text,
	edit: (text) => ({ description: text }),
	refused: (error) => (error.details?.field === "description" ? withHint(error) : null),
};

function recordPart(name: TextRecord, verb: "is" | "are"): EditedPart {
	return {
		mark: "record",
		label: (issue) => `${name.charAt(0).toUpperCase()}${name.slice(1)} of ${issue}`,
		whose: (issue) => `${issue}'s ${name}`,
		subject: `The ${name}`,
		text: (parts) => recordText(parts, name),
		edit: (text) => ({ section: { name, mode: "set", text } }),
		refused: (error) => {
			const { field, reason } = error.details ?? {};
			if (typeof field !== "string" || !/^section(?:\.|$)/.test(field)) return null;
			// Core's words are for a command; here the way out is on the page.
			return reason === "empty"
				? `The ${name} ${verb} empty, and nothing is taken out of the file here. Write something, or press Cancel to leave the file as it is.`
				: withHint(error);
		},
	};
}

export const RECORD_PART: Readonly<Record<TextRecord, EditedPart>> = {
	plan: recordPart("plan", "is"),
	notes: recordPart("notes", "are"),
	summary: recordPart("summary", "is"),
};

/** Errors that mean the project isn't written any more. */
const READ_ONLY_CODES = new Set(["project.archived", "project.unavailable", "schema.unsupported"]);

/** The part's text in an issue as it was read, at that read's revision; null when it can't be read. */
function versionIn(show: IssueShow, part: EditedPart): TextVersion | null {
	const { body, revision } = show.issue;
	if (body === null || revision === null) return null;
	return { source: part.text(issueParts(body)), revision };
}

/**
 * How a part is read and sent: alone, in the issue's own queue of writes (ADR 0020). `sent` holds the text as it was
 * typed, whose outer blank lines the file doesn't take.
 */
function usePartFile(
	part: EditedPart,
	projectUid: string,
	issueRef: string,
	name: string,
	sent: RefObject<string>,
): TextFile {
	const queryClient = useQueryClient();
	const inTurn = useBodyWrite(projectUid, issueRef);
	return useMemo(
		(): TextFile => ({
			what: part.whose(name),
			record: name,
			begin: () => beginSave(projectUid, name),
			read: async () => {
				const again = await readIssueAgain(queryClient, projectUid, issueRef);
				if (again === null || again === "gone") return again;
				const now = versionIn(again, part);
				return now && { ...now, source: asTyped(now.source, sent.current) };
			},
			send: async (base, text, idempotency_key) => {
				const outcome = await inTurn(async () => {
					const answer = await service.editIssue({
						scope: { cwd: NO_FOLDER, project: projectUid },
						ref: issueRef,
						expected_revision: base.revision,
						...part.edit(text),
						idempotency_key,
					});
					// Before the issue is read again: what it draws then is the text as it was typed.
					if (answer.ok) sent.current = text;
					return answer;
				});
				if (outcome.ok) {
					return { ...outcome, value: { source: text, revision: outcome.value.revision } };
				}
				const message = part.refused(outcome.error);
				return message === null ? outcome : { ...outcome, error: { ...outcome.error, message } };
			},
			refusal: ({ code }) =>
				code.startsWith("not_found") ? "gone" : READ_ONLY_CODES.has(code) ? "read_only" : null,
		}),
		[queryClient, inTurn, part, projectUid, issueRef, name, sent],
	);
}

export interface PartEditorProps {
	readonly part: EditedPart;
	readonly projectUid: string;
	readonly issueRef: string;
	/** What the issue goes by: its ID, else its UID. */
	readonly name: string;
	/** The part as the page read it last, and its file's revision; null when the body can't be read. */
	readonly text: string | null;
	readonly revision: string | null;
	/** The issue is gone from the project. */
	readonly removed: boolean;
	readonly images: ImageSource;
	/** Where the cursor starts in the text. */
	readonly at: number;
	/** Said above the text for as long as it is true: what saving a change does besides. */
	readonly notice?: ReactNode;
	readonly onClose: () => void;
	readonly className?: string;
}

/**
 * The editor in its box, a little wider than the text it takes the place of, with what happens to the text and Save at
 * its lower edge. Mod+S saves and stays; Save saves and goes back to reading; Escape and Cancel leave, asking first
 * when that drops text.
 */
export function PartEditor({
	part,
	projectUid,
	issueRef,
	name,
	text,
	revision,
	removed,
	images,
	at,
	notice,
	onClose,
	className,
}: PartEditorProps): ReactElement {
	const mark = (what: string, value = ""): Record<string, string> => ({
		[`data-${part.mark}-${what}`]: value,
	});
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
		file: usePartFile(part, projectUid, issueRef, name, sent),
		version,
		removed,
		projectUid,
		images,
		label: part.label(name),
		attributes: mark("editor"),
		finds: false,
		at,
		foot,
		onClose,
	});
	const { draft, dirty, comparing } = editing;
	// Escape outside the editor is the page's "close the issue": it leaves the editor first.
	useShortcuts({
		"list.close": () => {
			if (!editing.isInFront()) return false;
			editing.leave();
			return true;
		},
	});
	const box = useRef<HTMLElement>(null);
	const bringIntoView = useStable((): void => {
		// A record stands low on the page, so its editor would open under the window's edge. The description keeps its place.
		if (part.mark !== "record") return;
		requestAnimationFrame(() => {
			const element = box.current;
			const room = element?.closest(".overflow-y-auto")?.clientHeight ?? window.innerHeight;
			element?.scrollIntoView({ block: element.offsetHeight > room - 32 ? "start" : "nearest" });
		});
	});
	const opened = useRef(false);
	useEffect(() => {
		if (comparing) bringIntoView();
	}, [comparing, bringIntoView]);
	const { kind } = draft.phase;
	const wrong = saveWentWrong(draft);
	const saved = kind === "saved" && !dirty;
	return (
		<section
			aria-label={`Editing ${part.whose(name)}`}
			{...mark("editing")}
			ref={box}
			onFocus={() => {
				editing.toFront();
				// The editor takes the focus once it has loaded, at its full height.
				if (!opened.current) bringIntoView();
				opened.current = true;
			}}
			className={cn(
				"@container relative scroll-my-4 rounded-lg border border-field bg-background",
				className,
			)}
		>
			<TextNotices
				editing={editing}
				record={name}
				subject={part.subject}
				className="rounded-t-lg border-b px-4 max-sm:px-3"
			/>
			{notice}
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
						{...mark("refused")}
						// Beside theirs, the comparison says it: here it is only read out.
						className={cn("mb-2 text-destructive text-sm", comparing && "sr-only")}
					>
						{saveStateText(draft)}
					</p>
				) : null}
				<div className="flex items-center gap-3 max-sm:gap-2">
					<p
						{...mark("state", kind)}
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
						{...mark("cancel")}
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
						{...mark("save")}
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
