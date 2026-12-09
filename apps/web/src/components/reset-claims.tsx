import { answerLost } from "@shipfr/client";
import type { ProjectSummary } from "@shipfr/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactElement, useEffect, useRef, useState } from "react";
import { issuesQuery, NO_FOLDER, service } from "../api.ts";
import { resetConfirmation, resetDifference } from "../claims.ts";
import { heldIssues } from "../issues.ts";
import { useNow } from "../lib/hooks.ts";
import { beginProjectSave } from "../saves.ts";
import { projectRef } from "../state.ts";
import { CodedText, Hint } from "./hint.tsx";
import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogTitle,
} from "./ui/alert-dialog.tsx";
import { Button } from "./ui/button.tsx";

/**
 * Where a reset is: reading the claims afresh, asking, sending, or answered with something to say (a number that
 * differs from the one asked about, a failure, a lost answer).
 */
type Phase =
	| { readonly kind: "reading" }
	| { readonly kind: "asking" }
	| { readonly kind: "resetting" }
	| {
			readonly kind: "said";
			readonly title: string;
			readonly message: string;
			/** A refusal's next step, shown under the message. */
			readonly hint?: string | undefined;
	  };

/**
 * Ends every live claim in a project, after a confirmation that names how many and whose (SHIP-289.9, ADR 0020), as
 * `shipfr project reset-claims` does. The count is read afresh as the dialog opens and stays live while it is open;
 * focus starts on Cancel, so a stray Enter ends nothing, and Escape cancels. The holders go from the list, the board
 * and the status bar with the `project.claims_reset` event; an agent that held one gets `conflict.claim_lost` on its
 * next write.
 */
export function ResetClaimsDialog({
	project,
	open,
	onOpenChange,
}: {
	project: ProjectSummary;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement {
	const queryClient = useQueryClient();
	const issues = useQuery(issuesQuery(project.uid)).data?.issues;
	const now = useNow(15_000);
	const held = heldIssues(issues ?? [], now);
	const ref = projectRef(project);
	const [phase, setPhase] = useState<Phase>({ kind: "reading" });
	const cancel = useRef<HTMLButtonElement>(null);

	const refresh = (): Promise<void> =>
		queryClient.invalidateQueries({ queryKey: issuesQuery(project.uid).queryKey });

	// Read the claims afresh each time it opens, so the count asked about is the service's as the person sees it.
	useEffect(() => {
		if (!open) return;
		let current = true;
		setPhase({ kind: "reading" });
		queryClient.fetchQuery({ ...issuesQuery(project.uid), staleTime: 0 }).then(
			() => {
				if (current) setPhase({ kind: "asking" });
			},
			(error: unknown) => {
				if (current) {
					setPhase({
						kind: "said",
						title: "Couldn't read the claims",
						message: error instanceof Error ? error.message : String(error),
					});
				}
			},
		);
		return () => {
			current = false;
		};
	}, [open, queryClient, project.uid]);

	const reset = async (): Promise<void> => {
		const shown = held.length;
		setPhase({ kind: "resetting" });
		const save = beginProjectSave();
		// The service records the user it runs as; the page's actor only fills the field (ADR 0020).
		const outcome = await service.resetClaims({
			scope: { cwd: NO_FOLDER, project: project.uid },
			actor: "browser",
		});
		if (outcome.ok) {
			save.saved();
			await refresh();
			const difference = resetDifference(shown, outcome.value.ended);
			if (difference === null) onOpenChange(false);
			else setPhase({ kind: "said", title: `Claims reset in ${ref}`, message: difference });
			return;
		}
		if (answerLost(outcome)) {
			// No key makes a reset safe to send twice, so it is never sent again: read the list and say so.
			const message = "No answer from ShipFR, so the claims may have been reset.";
			save.failed(message, true);
			await refresh();
			setPhase({ kind: "said", title: "Reset unconfirmed", message });
			return;
		}
		const { message, hint } = outcome.error;
		save.failed(`Claims not reset: ${message}`);
		setPhase({
			kind: "said",
			title: "Claims not reset",
			message,
			hint,
		});
	};

	const confirmation = resetConfirmation(ref, held);
	const title =
		phase.kind === "said"
			? phase.title
			: phase.kind === "reading"
				? `Reset claims in ${ref}?`
				: confirmation.title;
	const body =
		phase.kind === "said"
			? phase.message
			: phase.kind === "reading"
				? "Reading the claims…"
				: confirmation.body;
	const asking = phase.kind === "asking" || phase.kind === "resetting";
	const confirm = asking ? confirmation.confirm : null;

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent initialFocus={cancel} data-reset-claims={phase.kind}>
				<AlertDialogTitle className="mb-2 font-medium text-base">{title}</AlertDialogTitle>
				{/* One live region: a refusal's next step is heard with its message. */}
				<div aria-live="polite">
					<AlertDialogDescription data-reset-message="" className="text-muted-foreground">
						<CodedText text={body} />
					</AlertDialogDescription>
					{phase.kind === "said" && phase.hint !== undefined ? (
						<Hint text={phase.hint} className="mt-1" />
					) : null}
				</div>
				<div className="mt-4 flex justify-end gap-2">
					<AlertDialogClose
						ref={cancel}
						data-reset-cancel=""
						render={<Button variant="outline" size="sm" />}
					>
						{confirm === null ? "Close" : "Cancel"}
					</AlertDialogClose>
					{confirm === null ? null : (
						<Button
							variant="outline"
							size="sm"
							// A filled destructive button falls below 4.5:1 in dark: the word carries the colour.
							className="text-destructive"
							data-reset-confirm=""
							disabled={phase.kind === "resetting"}
							onClick={() => void reset()}
						>
							{phase.kind === "resetting" ? "Resetting…" : confirm}
						</Button>
					)}
				</div>
			</AlertDialogContent>
		</AlertDialog>
	);
}
