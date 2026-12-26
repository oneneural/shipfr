import { answerLost } from "@shipfr/client";
import type { AppendDocInput, DocAppendResult, Outcome } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { ListPlus } from "lucide-react";
import { type ReactElement, useId, useRef, useState } from "react";
import { docQuery, NO_FOLDER, service } from "../api.ts";
import { headingQuery } from "../doc-editing.ts";
import { newKey } from "../edits.ts";
import { beginProjectSave } from "../saves.ts";
import { typedIn, useUnsaved } from "../unsaved.ts";
import type { BodyHeadingAt } from "./markdown.tsx";
import { Button } from "./ui/button.tsx";
import { Kbd } from "./ui/kbd.tsx";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "./ui/popover.tsx";

const mac = (): boolean => /Mac|iPhone|iPad/.test(navigator.platform);
/**
 * "Append here" on a document's heading (ADR 0027): a popover with a text field that appends at the end of the
 * heading's section, after a blank line, with the revision the page shows. The text stays until it lands or Cancel
 * drops it; a refusal (the file changed, a heading in the text) says why in the popover.
 */
export function AppendHere({
	projectUid,
	path,
	revision,
	body,
	bodyLine,
	heading,
}: {
	projectUid: string;
	path: string;
	/** The revision the page shows: the append lands only if the file still has it. */
	revision: string;
	body: string;
	/** The file line the body starts on: the heading's file line is this plus its body line, less one. */
	bodyLine: number;
	heading: BodyHeadingAt;
}): ReactElement {
	const queryClient = useQueryClient();
	const [open, setOpen] = useState(false);
	const [text, setText] = useState("");
	const [saving, setSaving] = useState(false);
	const [refusal, setRefusal] = useState<string | null>(null);
	const field = useId();
	const area = useRef<HTMLTextAreaElement>(null);
	const shownHeading = heading.text === "" ? "this heading" : `“${heading.text}”`;
	useUnsaved(typedIn(`Append to ${shownHeading}`, text));

	const append = async (): Promise<void> => {
		if (saving || text.trim() === "") return;
		const input: AppendDocInput = {
			scope: { cwd: NO_FOLDER, project: projectUid },
			path,
			expected_revision: revision,
			heading: headingQuery(body, heading),
			heading_line: bodyLine + heading.line - 1,
			text,
			idempotency_key: newKey(),
		};
		setSaving(true);
		setRefusal(null);
		const status = beginProjectSave();
		let outcome: Outcome<DocAppendResult> = await service.appendDoc(input);
		// The answer was lost: the same append once more, with the same key, so it lands once.
		if (answerLost(outcome)) outcome = await service.appendDoc(input);
		setSaving(false);
		if (outcome.ok) {
			const { document } = outcome.value;
			queryClient.setQueryData(docQuery(projectUid, path).queryKey, (before) =>
				before === undefined ? before : { ...before, document },
			);
			void queryClient.invalidateQueries({ queryKey: ["project", projectUid, "docs"] });
			status.saved();
			setText("");
			setOpen(false);
			return;
		}
		const { error } = outcome;
		const message =
			error.code === "conflict.stale_revision"
				? `${path} changed since you opened it. The page shows it as it is now: append again. Your text is kept.`
				: answerLost(outcome)
					? "ShipFR didn't answer, so this may not have been appended. Your text is kept."
					: error.message;
		if (error.code === "conflict.stale_revision") {
			void queryClient.invalidateQueries({ queryKey: docQuery(projectUid, path).queryKey });
		}
		setRefusal(message);
		status.failed(message, answerLost(outcome));
	};

	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) setRefusal(null);
			}}
		>
			<PopoverTrigger
				data-append-heading={bodyLine + heading.line - 1}
				aria-label={`Append to the section ${shownHeading}`}
				title="Append here"
				className="-my-1 ml-0.5 inline-flex size-6 translate-y-px items-center justify-center rounded-sm align-middle text-muted-foreground opacity-0 transition-opacity duration-100 hover:text-foreground focus-visible:opacity-100 group-hover/heading:opacity-100 data-popup-open:opacity-100"
			>
				<ListPlus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
			</PopoverTrigger>
			<PopoverContent
				data-append-popover=""
				className="flex w-[28rem] max-w-[calc(100vw-2rem)] flex-col gap-2 font-normal text-sm leading-5"
				initialFocus={area}
			>
				<PopoverTitle className="font-medium">Append to {shownHeading}</PopoverTitle>
				<label htmlFor={field} className="text-muted-foreground text-xs">
					Markdown, added at the end of the section after a blank line. The rest of the file stays
					as it is.
				</label>
				<textarea
					ref={area}
					id={field}
					data-append-text=""
					value={text}
					rows={6}
					onChange={(event) => setText(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Enter" && (mac() ? event.metaKey : event.ctrlKey)) {
							event.preventDefault();
							void append();
						}
					}}
					className="min-h-24 w-full resize-y rounded-sm border border-input bg-background px-2 py-1.5 font-mono text-[13px] leading-5 outline-none focus-visible:border-ring"
				/>
				{refusal === null ? null : (
					<p role="alert" data-append-refusal="" className="text-destructive text-xs">
						{refusal}
					</p>
				)}
				<div className="flex items-center justify-end gap-2">
					<Button
						variant="ghost"
						size="sm"
						onClick={() => {
							setText("");
							setOpen(false);
						}}
					>
						Cancel
					</Button>
					<Button
						size="sm"
						data-append-save=""
						disabled={saving || text.trim() === ""}
						onClick={() => void append()}
						className="gap-1.5"
					>
						{saving ? "Appending…" : "Append"}
						<Kbd>{mac() ? "⌘↵" : "Ctrl ↵"}</Kbd>
					</Button>
				</div>
			</PopoverContent>
		</Popover>
	);
}
