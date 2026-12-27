import type { WorkflowState } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactElement, useState } from "react";
import { docLinksQuery, NO_FOLDER, service } from "../api.ts";
import { type CreateEnd, type Creation, newCreation } from "../creating.ts";
import { keepsListMounted } from "../issue-view.ts";
import { titleOf } from "../new-issue.ts";
import { beginSave } from "../saves.ts";
import { statusLabel } from "../statuses.ts";
import { typedIn, useUnsaved } from "../unsaved.ts";
import { CreateNotice } from "./create-notice.tsx";
import { StatusIcon } from "./status-icon.tsx";
import { Button } from "./ui/button.tsx";
import { Kbd } from "./ui/kbd.tsx";
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "./ui/menu.tsx";

/**
 * Quick create (ADR 0020), as in Linear: a row at the top of the list with a title and a status, the workflow's first
 * state unless a group's + chose another. Enter creates the issue and selects it; Esc or Cancel closes the row and gives
 * focus back to where it was when the row opened (a row, the New issue button; SHIP-149). Shift+Enter or All fields goes
 * on in the full form, with what is typed (SHIP-430.2). A refusal stays in the row, with the title. The draft makes one
 * issue however often it is sent (`creating.ts`), and the status bar shows it saving until ShipFR answers (`saves.ts`).
 */
export function QuickCreate({
	projectUid,
	project,
	states,
	status,
	onStatus,
	onCreated,
	onAllFields,
	onClose,
}: {
	projectUid: string;
	/** The project's ref in URLs. */
	project: string;
	states: readonly WorkflowState[];
	status: string;
	onStatus: (status: string) => void;
	/** The new issue's ID (or UID), once it is written. */
	onCreated: (ref: string) => void;
	/** Goes on in the full form with the row's draft. */
	onAllFields: (row: {
		readonly title: string;
		readonly status: string;
		readonly creation: Creation;
		readonly from: Element | null;
	}) => void;
	onClose: () => void;
}): ReactElement {
	const queryClient = useQueryClient();
	/** What had focus as the row opened (it renders before its field takes focus). */
	const [returnTo] = useState(() => document.activeElement);
	const close = (): void => {
		// Before the row goes, so focus never falls to the page with the field.
		if (returnTo instanceof HTMLElement && returnTo.isConnected && returnTo !== document.body) {
			returnTo.focus({ preventScroll: true });
		}
		onClose();
	};
	const [title, setTitle] = useState("");
	/** The row is the list's, which stays under an issue opened from it. */
	const [staysAt] = useState(() => {
		const from = window.location.pathname;
		return (to: string) => keepsListMounted(from, to);
	});
	const typed = typedIn("New issue", title);
	const settle = useUnsaved(typed === null ? null : { ...typed, staysAt });
	const [busy, setBusy] = useState(false);
	const [end, setEnd] = useState<Exclude<CreateEnd, { readonly kind: "created" }> | null>(null);
	const [creation] = useState(() =>
		newCreation(
			(input) => service.createIssue(input),
			(key) => beginSave(projectUid, key),
		),
	);

	const create = async (): Promise<void> => {
		const text = titleOf(title);
		if (text === "" || busy) return;
		setBusy(true);
		setEnd(null);
		const scope = { cwd: NO_FOLDER, project: projectUid };
		const ended = await creation.send({ scope, title: text, status });
		setBusy(false);
		if (ended === null) return;
		if (ended.kind !== "created") {
			setEnd(ended);
			return;
		}
		settle();
		const { issue } = ended;
		await queryClient.invalidateQueries({ queryKey: ["project", projectUid] });
		// The link report has its own key: a new issue can bring links.
		void queryClient.invalidateQueries({ queryKey: docLinksQuery(projectUid).queryKey });
		setTitle("");
		onCreated(issue.id ?? issue.uid ?? "");
	};
	const allFields = (): void => {
		if (busy) return;
		settle();
		onAllFields({ title, status, creation, from: returnTo });
	};

	return (
		<div data-quick-create="" className="border-b bg-muted/40 px-4 py-2">
			<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
				<Menu>
					<MenuTrigger
						data-create-status=""
						data-value={status}
						aria-label={`Status: ${statusLabel(status, states)}`}
						className="flex h-8 shrink-0 cursor-default items-center gap-1.5 rounded-sm border border-input bg-background px-2 text-sm outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring data-popup-open:bg-muted"
					>
						<StatusIcon status={status} />
						{statusLabel(status, states)}
					</MenuTrigger>
					<MenuContent className="min-w-44">
						<MenuRadioGroup value={status} onValueChange={(value: string) => onStatus(value)}>
							{states.map((state) => (
								<MenuRadioItem key={state.slug} value={state.slug} data-status-option={state.slug}>
									<StatusIcon status={state.slug} />
									{state.label}
								</MenuRadioItem>
							))}
						</MenuRadioGroup>
					</MenuContent>
				</Menu>
				<input
					// The row opens to be typed in.
					// biome-ignore lint/a11y/noAutofocus: the row exists only because the person asked to type a title.
					autoFocus
					data-create-title=""
					aria-label="New issue title"
					placeholder="Issue title"
					value={title}
					disabled={busy}
					onChange={(event) => setTitle(event.target.value)}
					onKeyDown={(event) => {
						// An input method's Enter takes its word.
						if (event.nativeEvent.isComposing) return;
						if (event.key === "Enter" && event.shiftKey) {
							event.preventDefault();
							allFields();
						} else if (event.key === "Enter") {
							event.preventDefault();
							void create();
						} else if (event.key === "Escape") {
							event.preventDefault();
							event.stopPropagation();
							close();
						}
					}}
					className="h-8 min-w-0 flex-1 basis-52 rounded-sm border border-field bg-background px-2 text-sm outline-none focus-visible:border-ring"
				/>
				<Button size="sm" onClick={() => void create()} disabled={busy || title.trim() === ""}>
					Create
					<Kbd className="max-sm:hidden">Enter</Kbd>
				</Button>
				<Button
					size="sm"
					variant="outline"
					data-create-all-fields=""
					aria-keyshortcuts="Shift+Enter"
					onClick={allFields}
					disabled={busy}
				>
					All fields
					<Kbd aria-hidden="true" className="max-sm:hidden">
						⇧↵
					</Kbd>
				</Button>
				<Button size="sm" variant="ghost" onClick={close}>
					Cancel
				</Button>
			</div>
			{end === null ? null : (
				<div className="mt-2">
					<CreateNotice
						end={end}
						project={project}
						onAgain={() => {
							creation.startOver();
							void create();
						}}
					/>
				</div>
			)}
		</div>
	);
}
