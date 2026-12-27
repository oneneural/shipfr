import type { DocShow } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import { type ReactElement, useMemo, useRef, useState } from "react";
import { docQuery, NO_FOLDER, service } from "../api.ts";
import { lineEndingOf, previewText, sourceToSend, versionOf } from "../doc-editing.ts";
import type { ImageSource } from "../images.ts";
import { cn } from "../lib/cn.ts";
import { beginProjectSave } from "../saves.ts";
import type { TextFile } from "../text-saving.ts";
import { type DocLinks, Markdown } from "./markdown.tsx";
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

/** Errors that mean the document can't be written here any more: its mount, or its project, became read-only. */
const READ_ONLY_CODES = new Set([
	"project.archived",
	"project.unavailable",
	"schema.unsupported",
	"validation.failed",
]);

/**
 * A document in the Markdown editor (SHIP-305.5, SHIP-224.1, ADR 0020 and 0038): its frontmatter and body as they are
 * on disk, saved through `updateDoc` with the revision it was opened at. How it is saved, what a change on disk does
 * and the question before leaving are `useTextEditing`'s; this is where the text comes from and how it looks.
 */
export function DocEditor({
	projectUid,
	shown,
	removed,
	onClose,
	docLinks,
	images,
}: {
	projectUid: string;
	shown: DocShow;
	/** The file was removed or moved: the watcher saw it, and the document no longer reads. */
	removed: boolean;
	onClose: () => void;
	docLinks: DocLinks;
	images: ImageSource;
}): ReactElement {
	const queryClient = useQueryClient();
	const { document } = shown;
	const { path } = document;
	const version = useMemo(() => versionOf(document), [document]);
	const ending = useRef<string | null>(null);
	ending.current = lineEndingOf(document, ending.current);
	const [preview, setPreview] = useState(false);
	const scope = { cwd: NO_FOLDER, project: projectUid };
	const { queryKey } = docQuery(projectUid, path);
	const file: TextFile = {
		what: path,
		record: path,
		begin: beginProjectSave,
		async send(base, text, idempotency_key) {
			const outcome = await service.updateDoc({
				scope,
				path,
				expected_revision: base.revision,
				source: sourceToSend(text, base.source, ending.current),
				idempotency_key,
			});
			if (!outcome.ok) return outcome;
			const written = outcome.value.document;
			queryClient.setQueryData(queryKey, (before) =>
				before === undefined ? before : { ...before, document: written },
			);
			void queryClient.invalidateQueries({ queryKey: ["project", projectUid, "docs"] });
			return { ...outcome, value: versionOf(written) };
		},
		async read() {
			const again = await service.showDoc({ scope, path });
			if (!again.ok) return again.error.code === "not_found.document" ? "gone" : null;
			queryClient.setQueryData(queryKey, again.value);
			return versionOf(again.value.document);
		},
		refusal: ({ code, details }) => {
			if (code === "not_found.document") return "gone";
			const closed = code === "invalid_input" && details?.reason === "read_only";
			return closed || READ_ONLY_CODES.has(code) ? "read_only" : null;
		},
	};
	const editing = useTextEditing({
		file,
		version,
		removed,
		projectUid,
		images,
		label: `Source of ${path}`,
		attributes: { "data-doc-editor": "" },
		finds: !preview,
		onClose,
	});
	const { draft, dirty, comparing } = editing;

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
						saveWentWrong(draft) ? "text-destructive" : "text-muted-foreground",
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
							editing.editor.current?.focus();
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
				<Button variant="outline" size="sm" data-doc-cancel="" onClick={editing.leave}>
					{dirty ? "Cancel" : "Done"}
				</Button>
				<Button
					size="sm"
					data-doc-save=""
					disabled={!editing.savable}
					onClick={() => void editing.save()}
					className="gap-2"
				>
					{draft.phase.kind === "saving" ? "Saving…" : "Save"}
					<Kbd className="border-primary-foreground/30 bg-transparent text-primary-foreground">
						{SAVE_KEYS()}
					</Kbd>
				</Button>
			</div>
			<TextNotices editing={editing} record={path} subject="This file" className="border-b px-6" />
			<div className={cn("flex min-h-0 flex-1", comparing && "grid grid-cols-2")}>
				<div className={cn("doc-source relative min-h-0 min-w-0 flex-1", preview && "hidden")}>
					{editing.loadFailed ? (
						<p role="alert" className="px-8 py-6 text-muted-foreground">
							The editor couldn't load. Reload the page to try again.
						</p>
					) : null}
					<div ref={editing.host} className="absolute inset-0" />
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
								issueRefs={editing.issueRefs}
								images={images}
							/>
						)}
					</article>
				) : null}
				<TextCompare editing={editing} className="border-l" />
			</div>
			{editing.question}
		</section>
	);
}
