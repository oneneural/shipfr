import { answerLost } from "@shipfr/client";
import type { IssueCreate, Outcome, WorkflowState } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { type ReactElement, useState } from "react";
import { NO_FOLDER, service } from "../api.ts";
import { newKey } from "../edits.ts";
import { statusLabel } from "../statuses.ts";
import { StatusIcon } from "./status-icon.tsx";
import { Button } from "./ui/button.tsx";
import { Kbd } from "./ui/kbd.tsx";
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "./ui/menu.tsx";

/**
 * Quick create (ADR 0020), as in Linear: a row at the top of the list with a title and a status, the workflow's first
 * state unless a group's + chose another. Enter creates the issue with its own idempotency key (sent once more with
 * the same key if the answer is lost) and selects it; Esc closes the row. A refusal stays in the row, with the title.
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
	const [title, setTitle] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const create = async (): Promise<void> => {
		const text = title.replace(/\s+/g, " ").trim();
		if (text === "" || busy) return;
		setBusy(true);
		setError(null);
		const input = {
			scope: { cwd: NO_FOLDER, project: projectUid },
			title: text,
			status,
			idempotency_key: newKey(),
		};
		let outcome: Outcome<IssueCreate> = await service.createIssue(input);
		if (answerLost(outcome)) outcome = await service.createIssue(input);
		setBusy(false);
		if (!outcome.ok) {
			setError(
				answerLost(outcome)
					? "ShipFR didn't answer, so the issue may have been created. Check the list before trying again."
					: outcome.error.message,
			);
			return;
		}
		const { issue } = outcome.value;
		await queryClient.invalidateQueries({ queryKey: ["project", projectUid] });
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
							onClose();
						}
					}}
					className="h-8 min-w-0 flex-1 rounded-sm border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring"
				/>
				<Button size="sm" onClick={() => void create()} disabled={busy || title.trim() === ""}>
					Create
					<Kbd>Enter</Kbd>
				</Button>
				<Button size="sm" variant="ghost" onClick={onClose}>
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
