import { answerLost } from "@shipfr/client";
import type { ShipfrError } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { FolderPlus } from "lucide-react";
import { type FormEvent, type ReactElement, useId, useRef, useState } from "react";
import { service } from "../api.ts";
import { isLocalOnly, useLocal } from "../local.ts";
import {
	addInput,
	addPathProblem,
	type CopyAnswer,
	type CopyQuestion,
	copyQuestionOf,
} from "../projects.ts";
import { addFolder } from "../shortcuts.ts";
import { projectRef } from "../state.ts";
import { everywhere, fieldsText, typedIn, useUnsaved } from "../unsaved.ts";
import { CopyCommand } from "./copy-command.tsx";
import { CodedText, Hint } from "./hint.tsx";
import { Button } from "./ui/button.tsx";
import { Field, INPUT } from "./ui/field.tsx";
import { FormDialog } from "./ui/form-dialog.tsx";

/** The command that adds a folder, for a page that can't (ADR 0034): run on the machine ShipFR runs on. */
const ADD_COMMAND = "shipfr project add <folder>";

/**
 * The way to add a folder that already holds a project: on this machine a button that opens the dialog (ADR 0034), on
 * any other the command to run on this one, since a page elsewhere never reaches this machine's folders.
 */
export function AddFolderAction({
	onOpen,
	variant = "default",
}: {
	/** Called before the dialog opens, such as to close the dialog this sits in. */
	onOpen?: () => void;
	variant?: "default" | "outline";
}): ReactElement {
	const local = useLocal();
	if (!local) {
		return (
			<div data-add-folder="command" className="flex flex-col gap-1.5 self-stretch">
				<p className="text-muted-foreground text-xs">On the machine ShipFR runs on, run:</p>
				<CopyCommand command={ADD_COMMAND} />
			</div>
		);
	}
	return (
		<Button
			variant={variant}
			data-add-folder="button"
			onClick={() => {
				onOpen?.();
				addFolder.set(true);
			}}
		>
			<FolderPlus strokeWidth={1.5} aria-hidden="true" />
			Add a folder you have
		</Button>
	);
}

/** The add-a-folder dialog, one for the app: first run, the new-project dialog and the projects page open it. */
export function AddFolderDialog(): ReactElement {
	const open = addFolder.use();
	return (
		<FormDialog
			open={open}
			onOpenChange={(next) => addFolder.set(next)}
			title="Add a folder you have"
			marker="add-folder-dialog"
		>
			<AddFolderForm onDone={() => addFolder.set(false)} />
		</FormDialog>
	);
}

/** A refusal shown in the form: what happened, and what to do. */
interface Shown {
	readonly message: string;
	readonly hint: string | null;
	/** Shown with the command to copy: the step is this machine's alone. */
	readonly command: string | null;
}

function shownOf(error: ShipfrError): Shown {
	if (isLocalOnly(error)) {
		return {
			message: "Only a page on the machine ShipFR runs on can add a folder.",
			hint: "On that machine, run:",
			command: ADD_COMMAND,
		};
	}
	return { message: error.message, hint: error.hint ?? null, command: null };
}

/**
 * Registers a folder that already holds `.shipfr/project.md` (ADR 0034's `addProject` from a page): its whole path,
 * then the service's answer. Nothing inside the folder is written, unless it is a copy of a project registered
 * elsewhere: then the form asks, as `shipfr project add` does, whether it is another checkout of that project (which
 * writes only the registry) or a fork (a new project, made by one edit to its descriptor, at the revision the question
 * read). Once added, the app goes to the project.
 *
 * `addProject` has no idempotency key, but a second send of the same folder answers that it is already registered, so
 * a lost answer is checked by sending again only the plain add, never a fork.
 */
function AddFolderForm({ onDone }: { onDone: () => void }): ReactElement {
	const queryClient = useQueryClient();
	const router = useRouter();
	const id = useId();
	const pathInput = useRef<HTMLInputElement>(null);
	const [path, setPath] = useState("");
	const [touched, setTouched] = useState(false);
	const [sending, setSending] = useState(false);
	const [refusal, setRefusal] = useState<Shown | null>(null);
	const [question, setQuestion] = useState<CopyQuestion | null>(null);
	const [choice, setChoice] = useState<"attach" | "fork">("attach");
	const [name, setName] = useState("");

	const problem = addPathProblem(path);
	const typed = typedIn("Add a folder", fieldsText({ Folder: path, "Fork's name": name }));
	const settle = useUnsaved(typed === null ? null : { ...typed, staysAt: everywhere });

	const send = async (answer: CopyAnswer | null): Promise<void> => {
		setSending(true);
		setRefusal(null);
		const outcome = await service.addProject(addInput(path, answer));
		setSending(false);
		if (outcome.ok) {
			settle();
			await queryClient.invalidateQueries({ queryKey: ["projects"] });
			await router.navigate({
				to: "/projects/$ref",
				params: { ref: projectRef(outcome.value.project) },
			});
			onDone();
			return;
		}
		if (answerLost(outcome)) {
			setRefusal({
				message: "ShipFR didn't answer, so the folder may not have been added.",
				hint:
					answer?.copy === "fork"
						? "Check the projects list before you fork it again."
						: "Check that the ShipFR service is running, then add it again.",
				command: null,
			});
			return;
		}
		const asked = copyQuestionOf(outcome.error);
		if (asked !== null) {
			// A fork whose copy changed since the question asks again, at the copy's new revision.
			setQuestion(asked);
			if (answer !== null) setRefusal(shownOf(outcome.error));
			return;
		}
		if (outcome.error.code === "conflict.stale_revision" && answer?.copy === "fork") {
			setRefusal({
				message: "The folder's descriptor changed since you were asked, so nothing was written.",
				hint: "Add it again to see the question as it is now.",
				command: null,
			});
			setQuestion(null);
			return;
		}
		setQuestion(null);
		setRefusal(shownOf(outcome.error));
		pathInput.current?.focus();
	};

	const submit = (event: FormEvent): void => {
		event.preventDefault();
		if (sending) return;
		if (question !== null) {
			void send(
				choice === "attach"
					? { copy: "attach" }
					: { copy: "fork", revision: question.revision, name },
			);
			return;
		}
		setTouched(true);
		if (problem !== null) {
			pathInput.current?.focus();
			return;
		}
		void send(null);
	};

	const shownProblem = touched ? problem : null;
	return (
		<form
			noValidate
			onSubmit={submit}
			data-add-folder-form={question === null ? "path" : "copy"}
			className="flex flex-col gap-4"
		>
			<Field
				id={`${id}-path`}
				label="Folder"
				problem={question === null && refusal !== null ? refusal.message : shownProblem}
				hint={question === null && refusal !== null ? refusal.hint : null}
				note="Its whole path. It must already hold .shipfr/project.md; nothing in it is written."
			>
				<input
					id={`${id}-path`}
					ref={pathInput}
					name="path"
					value={path}
					readOnly={question !== null}
					// biome-ignore lint/a11y/noAutofocus: the dialog's one field, opened by a person to type in it
					autoFocus
					autoComplete="off"
					spellCheck={false}
					placeholder="/Users/dana/dev/atlas"
					onChange={(event) => {
						setPath(event.target.value);
						setRefusal(null);
					}}
					onBlur={() => setTouched(true)}
					className={`${INPUT} font-mono read-only:text-muted-foreground`}
				/>
			</Field>
			{question === null && refusal?.command != null ? (
				<CopyCommand command={refusal.command} />
			) : null}
			{question === null ? null : (
				<CopyChoice
					question={question}
					choice={choice}
					onChoice={setChoice}
					name={name}
					onName={setName}
					refusal={refusal}
				/>
			)}
			<div className="flex items-center justify-end gap-2">
				<Button
					variant="ghost"
					onClick={() => {
						if (question === null) {
							onDone();
							return;
						}
						setQuestion(null);
						setRefusal(null);
					}}
				>
					{question === null ? "Cancel" : "Back"}
				</Button>
				<Button type="submit" disabled={sending} data-add-folder-submit="">
					{sending
						? "Adding…"
						: question === null
							? "Add folder"
							: choice === "attach"
								? "Attach checkout"
								: "Fork project"}
				</Button>
			</div>
		</form>
	);
}

/** The copy question (ADR 0034) and its two answers, with what each does to the folder. */
function CopyChoice({
	question,
	choice,
	onChoice,
	name,
	onName,
	refusal,
}: {
	question: CopyQuestion;
	choice: "attach" | "fork";
	onChoice: (choice: "attach" | "fork") => void;
	name: string;
	onName: (name: string) => void;
	refusal: Shown | null;
}): ReactElement {
	const id = useId();
	const who = question.key ?? "this project";
	const differs =
		question.differs === null ? null : question.differs.paths.length + question.differs.more;
	return (
		<fieldset data-copy-question="" className="flex flex-col gap-3">
			<legend className="mb-2 text-sm">
				{question.key ?? "This project"} is registered at{" "}
				<span className="break-all font-mono text-[13px]">{question.registeredPath}</span>, which
				still holds it. Is this folder another checkout of {who}, or a fork?
			</legend>
			<Option
				id={`${id}-attach`}
				value="attach"
				checked={choice === "attach"}
				onChoice={onChoice}
				title="Another checkout"
				text={`Shares ${who}'s issues; this folder's own .shipfr/ is ignored while ShipFR runs.${
					differs === null || differs === 0
						? ""
						: ` ${differs} of its files differ from the registered checkout's.`
				}`}
			/>
			<Option
				id={`${id}-fork`}
				value="fork"
				checked={choice === "fork"}
				onChoice={onChoice}
				title="A fork"
				text="A new project with its own issues from here on. One file changes: this folder's .shipfr/project.md gets a new UID."
			/>
			{choice === "fork" ? (
				<Field
					id={`${id}-name`}
					label="Fork's name"
					problem={null}
					hint={null}
					note="Optional: the name it has now when left empty."
				>
					<input
						id={`${id}-name`}
						name="name"
						value={name}
						autoComplete="off"
						onChange={(event) => onName(event.target.value)}
						className={INPUT}
					/>
				</Field>
			) : null}
			{refusal === null ? null : (
				<div role="alert" data-add-folder-refusal="" className="flex flex-col gap-0.5 text-sm">
					<p className="text-destructive">
						<CodedText text={refusal.message} />
					</p>
					{refusal.hint === null ? null : <Hint text={refusal.hint} />}
				</div>
			)}
		</fieldset>
	);
}

function Option({
	id,
	value,
	checked,
	onChoice,
	title,
	text,
}: {
	id: string;
	value: "attach" | "fork";
	checked: boolean;
	onChoice: (choice: "attach" | "fork") => void;
	title: string;
	text: string;
}): ReactElement {
	return (
		<label
			htmlFor={id}
			data-copy-answer={value}
			className="flex cursor-pointer items-start gap-2.5 rounded-sm border border-border px-3 py-2.5 has-checked:border-ring has-checked:bg-muted/50"
		>
			<input
				id={id}
				type="radio"
				name="copy"
				value={value}
				checked={checked}
				onChange={() => onChoice(value)}
				className="mt-0.5 accent-primary"
			/>
			<span className="flex flex-col gap-0.5">
				<span className="font-medium text-sm">{title}</span>
				<span className="text-muted-foreground text-xs">{text}</span>
			</span>
		</label>
	);
}
