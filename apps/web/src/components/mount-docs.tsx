import { answerLost } from "@shipfr/client";
import type { DocMount, ProjectSummary, ShipfrError } from "@shipfr/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderPlus } from "lucide-react";
import { type FormEvent, type ReactElement, useEffect, useId, useRef, useState } from "react";
import { NO_FOLDER, projectQuery, service } from "../api.ts";
import { newKey } from "../edits.ts";
import { isLocalOnly, useLocal } from "../local.ts";
import { mountInput, mountPathProblem, shortRevision } from "../mounts.ts";
import { mountDocsFor } from "../shortcuts.ts";
import { projectRef } from "../state.ts";
import { everywhere, fieldsText, typedIn, useUnsaved } from "../unsaved.ts";
import { CopyCommand } from "./copy-command.tsx";
import { CodedText, Hint } from "./hint.tsx";
import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogTitle,
} from "./ui/alert-dialog.tsx";
import { Button } from "./ui/button.tsx";
import { Field, INPUT } from "./ui/field.tsx";
import { FormDialog } from "./ui/form-dialog.tsx";

/** What a refused mount or unmount says, and the command when the step is this machine's alone (ADR 0034). */
interface Shown {
	readonly message: string;
	readonly hint: string | null;
	readonly command: string | null;
}

function shownOf(error: ShipfrError, command: string): Shown {
	if (isLocalOnly(error)) {
		return {
			message: "Only a page on the machine ShipFR runs on can change a project's mounts.",
			hint: "On that machine, run:",
			command,
		};
	}
	if (error.code === "conflict.stale_revision") {
		return {
			message: "The project's descriptor changed since this page read it, so nothing was written.",
			hint: "It has been read again: check it, then try again.",
			command: null,
		};
	}
	return { message: error.message, hint: error.hint ?? null, command: null };
}

/**
 * The descriptor's revision a form read, kept while it is open (AGENTS.md: a write names the revision it read): a
 * change made meanwhile, even one this page hears about live, is refused rather than written over. `repin` takes the
 * revision read next, after a refusal or when a confirmation opens again.
 */
function usePinnedRevision(current: string | null): {
	readonly pinned: string | null;
	readonly repin: () => void;
} {
	const [pinned, setPinned] = useState<string | null>(current);
	const [waiting, setWaiting] = useState(current === null);
	useEffect(() => {
		if (waiting && current !== null) {
			setPinned(current);
			setWaiting(false);
		}
	}, [waiting, current]);
	return {
		pinned,
		repin: () => {
			setPinned(null);
			setWaiting(true);
		},
	};
}

/**
 * Mounting a folder of docs: on this machine a button that opens the dialog (ADR 0034), on any other the command to
 * run on this one, since a page elsewhere never changes a project's descriptor's mounts.
 */
export function MountAction({
	project,
	variant = "default",
	size = "default",
}: {
	project: ProjectSummary;
	variant?: "default" | "outline" | "ghost";
	/** `icon`: the folder icon alone, labelled for a screen reader. */
	size?: "default" | "sm" | "icon";
}): ReactElement {
	const local = useLocal();
	if (!local) {
		return (
			<div data-mount-docs="command" className="flex flex-col gap-1.5 self-stretch">
				<p className="text-muted-foreground text-xs">On the machine ShipFR runs on, run:</p>
				<CopyCommand command={`shipfr doc mount docs --project ${projectRef(project)}`} />
			</div>
		);
	}
	return (
		<Button
			variant={variant}
			size={size}
			data-mount-docs="button"
			{...(size === "icon" ? { "aria-label": "Mount a folder", title: "Mount a folder" } : {})}
			onClick={() => mountDocsFor.set(project)}
		>
			<FolderPlus strokeWidth={1.5} aria-hidden="true" />
			{size === "icon" ? null : "Mount a folder"}
		</Button>
	);
}

/** The mount dialog, one for the app, open for the project `mountDocsFor` holds. */
export function MountDocsDialog(): ReactElement {
	const project = mountDocsFor.use();
	return (
		<FormDialog
			open={project !== null}
			onOpenChange={(next) => {
				if (!next) mountDocsFor.set(null);
			}}
			title="Mount a folder"
			marker="mount-docs-dialog"
		>
			{project === null ? null : (
				<MountForm key={project.uid} project={project} onDone={() => mountDocsFor.set(null)} />
			)}
		</FormDialog>
	);
}

/** The folder the form opens with. */
const MOUNT_PATH = "docs";

/**
 * Adds a mount to the project's `documentation` list (ADR 0010) from a page (ADR 0034): a folder, `.` or one Markdown
 * file relative to the project root, and a key if not the folder's name. The form says what will be written, and
 * writes it at the descriptor's revision it read, so a descriptor changed meanwhile is refused and read again. One
 * idempotency key per opening, so a lost answer is sent again safely.
 */
function MountForm({
	project,
	onDone,
}: {
	project: ProjectSummary;
	onDone: () => void;
}): ReactElement {
	const queryClient = useQueryClient();
	const detail = useQuery(projectQuery(project.uid));
	const id = useId();
	const pathInput = useRef<HTMLInputElement>(null);
	const [path, setPath] = useState(MOUNT_PATH);
	const [key, setKey] = useState("");
	const [touched, setTouched] = useState(false);
	const [sending, setSending] = useState(false);
	const [refusal, setRefusal] = useState<Shown | null>(null);
	const [idempotency, setIdempotency] = useState(newKey);

	const { pinned: revision, repin } = usePinnedRevision(detail.data?.descriptor.revision ?? null);
	const problem = mountPathProblem(path);
	const typed = typedIn(
		"Mount a folder",
		path === MOUNT_PATH && key === "" ? null : fieldsText({ Folder: path, Key: key }),
	);
	useUnsaved(typed === null ? null : { ...typed, staysAt: everywhere });
	const command = `shipfr doc mount ${path.trim() === "" ? "docs" : path.trim()} --project ${projectRef(project)}`;

	const submit = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (sending || revision === null) return;
		setTouched(true);
		if (problem !== null) {
			pathInput.current?.focus();
			return;
		}
		setSending(true);
		setRefusal(null);
		const outcome = await service.mountDocs(
			mountInput(project.uid, { path, key, revision, idempotency }),
		);
		setSending(false);
		if (outcome.ok) {
			await queryClient.invalidateQueries({ queryKey: ["project", project.uid] });
			onDone();
			return;
		}
		if (answerLost(outcome)) {
			setRefusal({
				message: "ShipFR didn't answer, so the folder may not have been mounted.",
				hint: "Mount it again: a second send applies once.",
				command: null,
			});
			return;
		}
		// Nothing was written: what is sent next is a new change, at the revision read again if it moved.
		setIdempotency(newKey());
		if (outcome.error.code === "conflict.stale_revision") {
			await queryClient.invalidateQueries({ queryKey: projectQuery(project.uid).queryKey });
			repin();
		}
		setRefusal(shownOf(outcome.error, command));
	};

	return (
		<form
			noValidate
			onSubmit={(event) => void submit(event)}
			data-mount-form=""
			className="flex flex-col gap-4"
		>
			<Field
				id={`${id}-path`}
				label="Folder"
				problem={touched ? problem : null}
				hint={null}
				note="Relative to the project's folder: a folder, . for all of it, or one Markdown file."
			>
				<input
					id={`${id}-path`}
					ref={pathInput}
					name="path"
					value={path}
					// biome-ignore lint/a11y/noAutofocus: the dialog's first field, opened by a person to type in it
					autoFocus
					autoComplete="off"
					spellCheck={false}
					onChange={(event) => {
						setPath(event.target.value);
						setRefusal(null);
					}}
					onBlur={() => setTouched(true)}
					className={`${INPUT} font-mono`}
				/>
			</Field>
			<Field
				id={`${id}-key`}
				label="Key"
				problem={null}
				hint={null}
				note="Optional: made from the folder's name when left empty."
			>
				<input
					id={`${id}-key`}
					name="key"
					value={key}
					autoComplete="off"
					spellCheck={false}
					placeholder="docs"
					onChange={(event) => {
						setKey(event.target.value.toLowerCase());
						setRefusal(null);
					}}
					className={`${INPUT} w-48 font-mono`}
				/>
			</Field>
			<p data-mount-preview="" className="text-muted-foreground text-xs">
				{detail.isError ? (
					"ShipFR couldn't read the project's descriptor, so nothing can be mounted yet."
				) : revision === null ? (
					"Reading the project's descriptor…"
				) : (
					<>
						Adds the mount to{" "}
						<span className="font-mono">
							{detail.data?.descriptor.file ?? ".shipfr/project.md"}
						</span>{" "}
						as read at{" "}
						<span className="font-mono" title={revision} data-mount-revision={revision}>
							{shortRevision(revision)}
						</span>
						. Nothing in the folder is copied or changed.
					</>
				)}
			</p>
			{refusal === null ? null : (
				<div role="alert" data-mount-refusal="" className="flex flex-col gap-1 text-sm">
					<p className="text-destructive">
						<CodedText text={refusal.message} />
					</p>
					{refusal.hint === null ? null : <Hint text={refusal.hint} />}
					{refusal.command === null ? null : <CopyCommand command={refusal.command} />}
				</div>
			)}
			<div className="flex items-center justify-end gap-2">
				<Button variant="ghost" onClick={onDone}>
					Cancel
				</Button>
				<Button type="submit" disabled={sending || revision === null} data-mount-submit="">
					{sending ? "Mounting…" : "Mount"}
				</Button>
			</div>
		</form>
	);
}

/**
 * Unmounting docs from a page on this machine (ADR 0034), after a confirmation that says what changes: the mount's
 * lines leave `.shipfr/project.md`, written at the revision this page read; the folder and its files stay. A page
 * elsewhere shows nothing: the overview and settings say how from the terminal.
 */
export function UnmountButton({
	project,
	mount,
}: {
	project: ProjectSummary;
	mount: Pick<DocMount, "key" | "path">;
}): ReactElement | null {
	const local = useLocal();
	const queryClient = useQueryClient();
	const detail = useQuery(projectQuery(project.uid));
	const [open, setOpen] = useState(false);
	const [sending, setSending] = useState(false);
	const [refusal, setRefusal] = useState<Shown | null>(null);
	const [idempotency, setIdempotency] = useState(newKey);
	const cancel = useRef<HTMLButtonElement>(null);
	const { pinned: revision, repin } = usePinnedRevision(detail.data?.descriptor.revision ?? null);
	if (!local) return null;
	const command = `shipfr doc unmount ${mount.key} --project ${projectRef(project)}`;

	const unmount = async (): Promise<void> => {
		if (sending || revision === null) return;
		setSending(true);
		setRefusal(null);
		const outcome = await service.unmountDocs({
			scope: { cwd: NO_FOLDER, project: project.uid },
			key: mount.key,
			expected_revision: revision,
			idempotency_key: idempotency,
		});
		setSending(false);
		if (outcome.ok) {
			await queryClient.invalidateQueries({ queryKey: ["project", project.uid] });
			setOpen(false);
			return;
		}
		if (answerLost(outcome)) {
			setRefusal({
				message: "ShipFR didn't answer, so the mount may not have been removed.",
				hint: "Unmount it again: a second send applies once.",
				command: null,
			});
			return;
		}
		// Nothing was written: what is sent next is a new change, at the revision read again if it moved.
		setIdempotency(newKey());
		if (outcome.error.code === "conflict.stale_revision") {
			await queryClient.invalidateQueries({ queryKey: projectQuery(project.uid).queryKey });
			repin();
		}
		setRefusal(shownOf(outcome.error, command));
	};

	return (
		<AlertDialog
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) return;
				// The confirmation names the revision it reads as it opens.
				setRefusal(null);
				repin();
			}}
		>
			<Button
				variant="ghost"
				size="sm"
				data-unmount={mount.key}
				aria-label={`Unmount ${mount.key}`}
				onClick={() => {
					setOpen(true);
					setRefusal(null);
					repin();
				}}
			>
				Unmount
			</Button>
			<AlertDialogContent initialFocus={cancel} data-unmount-dialog={mount.key}>
				<AlertDialogTitle className="mb-2 font-medium text-base">
					Unmount {mount.key}?
				</AlertDialogTitle>
				<AlertDialogDescription className="text-muted-foreground">
					Removes the mount <span className="font-mono">{mount.key}</span> (
					<span className="font-mono">{mount.path}</span>) from{" "}
					<span className="font-mono">{detail.data?.descriptor.file ?? ".shipfr/project.md"}</span>
					{revision === null ? null : (
						<>
							{" "}
							as read at <span className="font-mono">{shortRevision(revision)}</span>
						</>
					)}
					. The folder and its files stay as they are.
				</AlertDialogDescription>
				{refusal === null ? null : (
					<div role="alert" data-unmount-refusal="" className="mt-3 flex flex-col gap-1 text-sm">
						<p className="text-destructive">
							<CodedText text={refusal.message} />
						</p>
						{refusal.hint === null ? null : <Hint text={refusal.hint} />}
						{refusal.command === null ? null : <CopyCommand command={refusal.command} />}
					</div>
				)}
				<div className="mt-4 flex justify-end gap-2">
					<AlertDialogClose ref={cancel} render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant="outline"
						size="sm"
						// A filled destructive button falls below 4.5:1 in dark: the word carries the colour.
						className="text-destructive"
						disabled={sending || revision === null}
						data-unmount-confirm=""
						onClick={() => void unmount()}
					>
						{sending ? "Unmounting…" : "Unmount"}
					</Button>
				</div>
			</AlertDialogContent>
		</AlertDialog>
	);
}
