import { Dialog } from "@base-ui/react/dialog";
import { answerLost } from "@shipfr/client";
import type { ProjectList } from "@shipfr/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { X } from "lucide-react";
import {
	cloneElement,
	type FormEvent,
	type ReactElement,
	type ReactNode,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { projectsQuery, service } from "../api.ts";
import { cn } from "../lib/cn.ts";
import {
	createInput,
	defaultFolder,
	folderProblem,
	joinPath,
	keyProblem,
	type NewProject,
	nameProblem,
	type Refusal,
	refusalOf,
} from "../projects.ts";
import { newProject } from "../shortcuts.ts";
import { projectRef } from "../state.ts";
import { CopyCommand } from "./copy-command.tsx";
import { Button } from "./ui/button.tsx";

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
	footer,
}: {
	autoFocus?: boolean;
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

	const folder =
		values.folder.trim() === ""
			? defaultFolder(values.name.trim(), values.key)
			: values.folder.trim();
	const home = data?.home.path ?? null;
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
					home === null || folder === "" ? (
						"One folder name, made inside the ShipFR home."
					) : (
						<>
							Creates{" "}
							<span data-new-project-path="" className="break-all font-mono text-foreground/85">
								{joinPath(home, folder)}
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
					<p className="text-destructive">{refusal.message}</p>
					{refusal.hint === null ? null : <p className="text-muted-foreground">{refusal.hint}</p>}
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

const INPUT =
	"h-8 w-full rounded-sm border border-input bg-background px-2.5 text-sm outline-none transition-colors duration-100 placeholder:text-muted-foreground/70 focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring/40 aria-invalid:border-destructive";

/** A labelled field, with its note, or the problem with what is typed and what to do. */
function Field({
	id,
	label,
	problem,
	hint,
	note,
	children,
}: {
	id: string;
	label: string;
	problem: string | null;
	hint: string | null;
	note: ReactNode;
	children: ReactElement<{ "aria-invalid"?: boolean | undefined; "aria-describedby"?: string }>;
}): ReactElement {
	const described = `${id}-note`;
	return (
		<div className="flex flex-col gap-1.5" data-field={id.split("-").at(-1)}>
			<label htmlFor={id} className="font-medium text-sm">
				{label}
			</label>
			{cloneElement(children, {
				"aria-invalid": problem !== null || undefined,
				"aria-describedby": described,
			})}
			<div id={described} className="flex flex-col gap-0.5 text-xs">
				{problem === null ? (
					<p className="text-muted-foreground">{note}</p>
				) : (
					<>
						<p role="alert" data-field-problem="" className="text-destructive">
							{problem}
						</p>
						{hint === null ? null : <p className="text-muted-foreground">{hint}</p>}
					</>
				)}
			</div>
		</div>
	);
}

/** The ways to add a folder that holds a project, or to start one in any folder: the terminal's. */
export function AddFolderInTerminal(): ReactElement {
	return (
		<div className="flex flex-col gap-2 border-t pt-4">
			<p className="text-muted-foreground text-sm">
				Already have a project folder? In a terminal, from that folder:
			</p>
			<CopyCommand command="shipfr project add" />
		</div>
	);
}

/**
 * The new-project dialog: the button on the projects page, the sidebar's + and the palette's New project open it.
 * Escape or Cancel closes it, and focus goes back where it was.
 */
export function NewProjectDialog(): ReactElement {
	const open = newProject.use();
	const returnTo = useRef<Element | null>(null);
	useEffect(() => {
		if (open) {
			returnTo.current = document.activeElement;
			return;
		}
		const back = returnTo.current;
		returnTo.current = null;
		if (back instanceof HTMLElement && back.isConnected && back !== document.body) {
			back.focus({ preventScroll: true });
		}
	}, [open]);
	return (
		<Dialog.Root open={open} onOpenChange={(next) => newProject.set(next)}>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-50 bg-black/20 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
				<Dialog.Popup
					data-new-project-dialog=""
					finalFocus={false}
					className={cn(
						"fixed top-[14vh] left-1/2 z-50 flex w-[30rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground text-sm shadow-popover outline-none",
						"transition-[opacity,scale] duration-150 ease-out-expo data-ending-style:duration-100 data-ending-style:ease-in",
						"data-ending-style:scale-[0.98] data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:opacity-0",
					)}
				>
					<div className="flex h-12 shrink-0 items-center gap-3 border-b px-5">
						<Dialog.Title className="flex-1 font-medium text-sm">New project</Dialog.Title>
						<Dialog.Close
							aria-label="Close (Escape)"
							className="flex size-7 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
						>
							<X className="size-4" strokeWidth={1.5} aria-hidden="true" />
						</Dialog.Close>
					</div>
					<div className="px-5 py-4">
						{open ? (
							<NewProjectForm
								autoFocus
								onCancel={() => newProject.set(false)}
								onCreated={() => newProject.set(false)}
								footer={<AddFolderInTerminal />}
							/>
						) : null}
					</div>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
