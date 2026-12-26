import { answerLost } from "@shipfr/client";
import type { ProjectList } from "@shipfr/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { type FormEvent, type ReactElement, type ReactNode, useId, useRef, useState } from "react";
import { projectsQuery, service } from "../api.ts";
import { cn } from "../lib/cn.ts";
import {
	createInput,
	createsNote,
	defaultFolder,
	folderProblem,
	keyProblem,
	type NewProject,
	nameProblem,
	type Refusal,
	refusalOf,
} from "../projects.ts";
import { newProject } from "../shortcuts.ts";
import { projectRef } from "../state.ts";
import { everywhere, fieldsText, typedIn, useUnsaved } from "../unsaved.ts";
import { AddFolderAction } from "./add-folder.tsx";
import { CodedText, Hint } from "./hint.tsx";
import { Button } from "./ui/button.tsx";
import { Field, INPUT } from "./ui/field.tsx";
import { FormDialog } from "./ui/form-dialog.tsx";

const EMPTY: NewProject = { key: "", name: "", folder: "" };

/**
 * Registers a new project from the browser (SHIP-299.3, ADR 0020's `createProject`): a key, a name and a folder of the
 * home. The page checks what is typed as you go, for speed only; the service is the authority, and each refusal shows
 * under the field it is about, with nothing written. Once created, the app goes to the new project.
 *
 * `createProject` has no idempotency key, and a second send would be refused as a folder that exists, so a lost answer
 * is never sent again: the page reads the projects and goes to the new one if it is there, else says it may not have
 * been created.
 */
export function NewProjectForm({
	autoFocus,
	onCancel,
	onCreated,
	inDialog = false,
	footer,
}: {
	autoFocus?: boolean;
	/** In the app's one dialog, which stays open wherever the page goes. */
	inDialog?: boolean;
	/** Shows a Cancel button that calls it. */
	onCancel?: () => void;
	/** Called once the app is on its way to the new project. */
	onCreated?: () => void;
	/** Beneath the buttons: the terminal's way to add an existing folder. */
	footer?: ReactNode;
}): ReactElement {
	const { data } = useQuery(projectsQuery);
	const queryClient = useQueryClient();
	const router = useRouter();
	const [values, setValues] = useState<NewProject>(EMPTY);
	const [touched, setTouched] = useState<ReadonlySet<keyof NewProject>>(new Set());
	const [refusal, setRefusal] = useState<Refusal | null>(null);
	const [sending, setSending] = useState(false);
	const id = useId();
	const keyInput = useRef<HTMLInputElement>(null);
	const typed = typedIn(
		"New project",
		fieldsText({ Key: values.key, Name: values.name, Folder: values.folder }),
	);
	const settle = useUnsaved(
		typed === null || !inDialog ? typed : { ...typed, staysAt: everywhere },
	);

	const folder =
		values.folder.trim() === ""
			? defaultFolder(values.name.trim(), values.key)
			: values.folder.trim();
	const creates = createsNote(data?.home.path ?? null, folder);
	const problems: Readonly<Record<keyof NewProject, string | null>> = {
		key: keyProblem(values.key),
		name: nameProblem(values.name),
		folder: folderProblem(values.folder.trim()),
	};
	const shown = (field: keyof NewProject): string | null => {
		if (refusal?.field === field) return refusal.message;
		return touched.has(field) ? problems[field] : null;
	};

	const change = (field: keyof NewProject, value: string): void => {
		setValues((now) => ({ ...now, [field]: value }));
		// What was refused is no longer what is typed.
		if (refusal !== null && (refusal.field === field || refusal.field === "form")) setRefusal(null);
	};

	const go = async (key: string): Promise<void> => {
		settle();
		await router.navigate({ to: "/projects/$ref", params: { ref: key } });
		onCreated?.();
	};

	const submit = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (sending) return;
		setTouched(new Set(["key", "name", "folder"]));
		if (problems.key !== null || problems.name !== null || problems.folder !== null) {
			if (problems.key !== null) keyInput.current?.focus();
			return;
		}
		setSending(true);
		setRefusal(null);
		const input = createInput(values);
		const outcome = await service.createProject(input);
		if (outcome.ok) {
			await queryClient.invalidateQueries({ queryKey: ["projects"] });
			setSending(false);
			await go(projectRef(outcome.value.project));
			return;
		}
		if (answerLost(outcome)) {
			// Never sent again (no key): the projects say whether it was made.
			const list = await queryClient
				.fetchQuery({ ...projectsQuery, staleTime: 0 })
				.catch((): ProjectList | null => null);
			setSending(false);
			if (list?.projects.some((project) => project.key === input.key) === true) {
				await go(input.key);
				return;
			}
			setRefusal({
				field: "form",
				message: "ShipFR didn't answer, so the project may not have been created.",
				hint: "Check that the ShipFR service is running, then try again.",
			});
			return;
		}
		setSending(false);
		const refused = refusalOf(outcome.error);
		setRefusal(refused);
		if (refused.field === "key") keyInput.current?.focus();
		else if (refused.field !== "form") document.getElementById(`${id}-${refused.field}`)?.focus();
	};

	return (
		<form
			noValidate
			onSubmit={(event) => void submit(event)}
			data-new-project=""
			className="flex flex-col gap-4"
		>
			<Field
				id={`${id}-key`}
				label="Key"
				problem={shown("key")}
				hint={refusal?.field === "key" ? refusal.hint : null}
				note="For issue IDs, such as ATL-42."
			>
				<input
					id={`${id}-key`}
					ref={keyInput}
					name="key"
					value={values.key}
					// biome-ignore lint/a11y/noAutofocus: the dialog's first field, opened by a person to type in it
					autoFocus={autoFocus}
					autoComplete="off"
					spellCheck={false}
					maxLength={10}
					placeholder="ATL"
					onChange={(event) => change("key", event.target.value.toUpperCase().replace(/\s+/g, ""))}
					onBlur={() => setTouched((now) => new Set(now).add("key"))}
					className={cn(INPUT, "w-32 font-mono uppercase")}
				/>
			</Field>
			<Field
				id={`${id}-name`}
				label="Name"
				problem={shown("name")}
				hint={refusal?.field === "name" ? refusal.hint : null}
				note="Optional: the key when left empty."
			>
				<input
					id={`${id}-name`}
					name="name"
					value={values.name}
					autoComplete="off"
					placeholder={values.key === "" ? "Atlas" : values.key}
					onChange={(event) => change("name", event.target.value)}
					onBlur={() => setTouched((now) => new Set(now).add("name"))}
					className={INPUT}
				/>
			</Field>
			<Field
				id={`${id}-folder`}
				label="Folder in the home"
				problem={shown("folder")}
				hint={refusal?.field === "folder" ? refusal.hint : null}
				note={
					creates.kind === "words" ? (
						creates.text
					) : (
						<>
							Creates{" "}
							<span data-new-project-path="" className="break-all font-mono text-foreground/85">
								{creates.path}
							</span>
						</>
					)
				}
			>
				<input
					id={`${id}-folder`}
					name="folder"
					value={values.folder}
					autoComplete="off"
					spellCheck={false}
					placeholder={folder === "" ? "atlas" : folder}
					onChange={(event) => change("folder", event.target.value)}
					onBlur={() => setTouched((now) => new Set(now).add("folder"))}
					className={cn(INPUT, "font-mono")}
				/>
			</Field>
			{refusal?.field === "form" ? (
				<div role="alert" data-new-project-refusal="form" className="flex flex-col gap-0.5 text-sm">
					<p className="text-destructive">
						<CodedText text={refusal.message} />
					</p>
					{refusal.hint === null ? null : <Hint text={refusal.hint} />}
				</div>
			) : null}
			<div className="flex items-center justify-end gap-2">
				{onCancel === undefined ? null : (
					<Button variant="ghost" onClick={onCancel}>
						Cancel
					</Button>
				)}
				<Button type="submit" disabled={sending} data-new-project-submit="">
					{sending ? "Creating…" : "Create project"}
				</Button>
			</div>
			{footer}
		</form>
	);
}

/**
 * Beneath the new-project form: the other way in, a folder that already holds a project. On this machine the web adds
 * it (ADR 0034); a page elsewhere shows the command to run on the machine ShipFR runs on.
 */
function AddFolderFooter({ onAdd }: { onAdd?: () => void }): ReactElement {
	return (
		<div className="flex flex-col items-start gap-2 border-t pt-4">
			<p className="text-muted-foreground text-sm">Already have a project folder?</p>
			<AddFolderAction {...(onAdd === undefined ? {} : { onOpen: onAdd })} variant="outline" />
		</div>
	);
}

/**
 * The new-project dialog: the button on the projects page, the sidebar's + and the palette's New project open it.
 * Escape or Cancel closes it, and focus goes back where it was.
 */
export function NewProjectDialog(): ReactElement {
	const open = newProject.use();
	return (
		<FormDialog
			open={open}
			onOpenChange={(next) => newProject.set(next)}
			title="New project"
			marker="new-project-dialog"
		>
			<NewProjectForm
				autoFocus
				inDialog
				onCancel={() => newProject.set(false)}
				onCreated={() => newProject.set(false)}
				footer={<AddFolderFooter onAdd={() => newProject.set(false)} />}
			/>
		</FormDialog>
	);
}
