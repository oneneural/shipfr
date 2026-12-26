import { answerLost } from "@shipfr/client";
import type { IssueCreate, Outcome, WorkflowState } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { type ReactElement, useRef, useState } from "react";
import { docLinksQuery, NO_FOLDER, service } from "../api.ts";
import { newKey, unreachableText } from "../edits.ts";
import { keepsListMounted } from "../issue-view.ts";
import { beginSave } from "../saves.ts";
import { statusLabel } from "../statuses.ts";
import { typedIn, useUnsaved } from "../unsaved.ts";
import { StatusIcon } from "./status-icon.tsx";
import { Button } from "./ui/button.tsx";
import { Kbd } from "./ui/kbd.tsx";
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "./ui/menu.tsx";

/**
 * Quick create (ADR 0020), as in Linear: a row at the top of the list with a title and a status, the workflow's first
 * state unless a group's + chose another. Enter creates the issue and selects it; Esc or Cancel closes the row and gives
 * focus back to where it was when the row opened (a row, the New issue button; SHIP-149). A refusal stays
 * in the row, with the title. The draft keeps one idempotency key until ShipFR answers it (ADR 0020): a lost answer is
 * sent once more with it, and pressing Enter again on the same title and status sends it again, so a create that did
 * land is never made twice. A changed title or status is a new draft, with a new key. The status bar shows it saving
 * until ShipFR answers (`saves.ts`).
 */
export function QuickCreate({
	projectUid,
	states,
	status,
	onStatus,
	onCreated,
	onClose,
}: {
	projectUid: string;
	states: readonly WorkflowState[];
	status: string;
	onStatus: (status: string) => void;
	/** The new issue's ID (or UID), once it is written. */
	onCreated: (ref: string) => void;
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
	const [error, setError] = useState<string | null>(null);
	/** The draft still waiting for an answer: its key and what it asked for. */
	const unanswered = useRef<{ key: string; title: string; status: string } | null>(null);

	const create = async (): Promise<void> => {
		const text = title.replace(/\s+/g, " ").trim();
		if (text === "" || busy) return;
		setBusy(true);
		setError(null);
		const draft = unanswered.current;
		const key =
			draft !== null && draft.title === text && draft.status === status ? draft.key : newKey();
		unanswered.current = { key, title: text, status };
		const save = beginSave(projectUid, key);
		const input = {
			scope: { cwd: NO_FOLDER, project: projectUid },
			title: text,
			status,
			idempotency_key: key,
		};
		let outcome: Outcome<IssueCreate> = await service.createIssue(input);
		if (answerLost(outcome)) outcome = await service.createIssue(input);
		setBusy(false);
		const answered =
			!answerLost(outcome) && (outcome.ok || outcome.error.code !== "conflict.idempotency_pending");
		if (answered) unanswered.current = null;
		if (!outcome.ok) {
			const lost = answerLost(outcome);
			const message = lost
				? "ShipFR didn't answer, so the issue may have been created. Check the list before trying again."
				: (unreachableText(outcome.error) ?? outcome.error.message);
			setError(message);
			save.failed(lost ? message : `The issue wasn't created: ${message}`, lost);
			return;
		}
		save.saved();
		settle();
		const { issue } = outcome.value;
		await queryClient.invalidateQueries({ queryKey: ["project", projectUid] });
		// The link report has its own key: a new issue can bring links.
		void queryClient.invalidateQueries({ queryKey: docLinksQuery(projectUid).queryKey });
		setTitle("");
		onCreated(issue.id ?? issue.uid ?? "");
	};

	return (
		<div data-quick-create="" className="border-b bg-muted/40 px-4 py-2">
			<div className="flex items-center gap-3">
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
						if (event.key === "Enter") {
							event.preventDefault();
							void create();
						} else if (event.key === "Escape") {
							event.preventDefault();
							event.stopPropagation();
							close();
						}
					}}
					className="h-8 min-w-0 flex-1 rounded-sm border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring"
				/>
				<Button size="sm" onClick={() => void create()} disabled={busy || title.trim() === ""}>
					Create
					<Kbd>Enter</Kbd>
				</Button>
				<Button size="sm" variant="ghost" onClick={close}>
					Cancel
				</Button>
			</div>
			{error === null ? null : (
				<p
					role="alert"
					data-create-error=""
					className="mt-2 flex items-start gap-2 text-destructive text-sm"
				>
					<AlertTriangle className="mt-0.5 size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
					{error}
				</p>
			)}
		</div>
	);
}
