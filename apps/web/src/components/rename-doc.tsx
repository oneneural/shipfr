import { answerLost } from "@shipfr/client";
import type { DocRenamePlan, DocRenameResult, Outcome, RenameDocInput } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactElement, useId, useRef, useState } from "react";
import { docLinksQuery, docQuery, NO_FOLDER, service } from "../api.ts";
import { docHref } from "../docs.ts";
import type { Said } from "../next-step.ts";
import { beginProjectSave } from "../saves.ts";
import { typedIn, useUnsaved } from "../unsaved.ts";
import { CodedText, Hint } from "./hint.tsx";
import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogTitle,
} from "./ui/alert-dialog.tsx";
import { Button } from "./ui/button.tsx";

/** Where a rename is: typing the new path, planning it, showing the plan, applying it. */
type Phase =
	| { readonly kind: "typing" }
	| { readonly kind: "planning" }
	| { readonly kind: "planned"; readonly plan: DocRenamePlan }
	| { readonly kind: "renaming"; readonly plan: DocRenamePlan };

/**
 * Renaming a document (ADR 0027), as `shipfr doc rename` does: the new path first, then the plan (every file it
 * touches, its revision and each changed line, and the links it can't update), then the rename with that plan's
 * digest, which nothing changed since may break. Links that will break need a tick to go on. When it lands the page
 * opens at the new path.
 */
export function RenameDocDialog({
	projectUid,
	projectRef,
	path,
	open,
	onOpenChange,
}: {
	projectUid: string;
	projectRef: string;
	path: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const [to, setTo] = useState(path);
	const [phase, setPhase] = useState<Phase>({ kind: "typing" });
	const [refusal, setRefusal] = useState<Said | null>(null);
	const [allowBroken, setAllowBroken] = useState(false);
	const field = useId();
	const input = useRef<HTMLInputElement>(null);
	const scope = { cwd: NO_FOLDER, project: projectUid };
	const settle = useUnsaved(open && to !== path ? typedIn(`Rename ${path}`, to) : null);

	const reset = (): void => {
		setTo(path);
		setPhase({ kind: "typing" });
		setRefusal(null);
		setAllowBroken(false);
	};

	const plan = async (): Promise<void> => {
		if (to.trim() === "" || to.trim() === path) return;
		setPhase({ kind: "planning" });
		setRefusal(null);
		const outcome = await service.renameDoc({ scope, from: path, to: to.trim(), dry_run: true });
		if (outcome.ok) {
			setPhase({ kind: "planned", plan: outcome.value.plan });
			return;
		}
		setPhase({ kind: "typing" });
		setRefusal(saidOf(outcome));
	};

	const apply = async (shown: DocRenamePlan): Promise<void> => {
		setPhase({ kind: "renaming", plan: shown });
		setRefusal(null);
		const ask: RenameDocInput = {
			scope,
			from: shown.from,
			to: shown.to,
			plan: shown.digest,
			...(shown.will_break.length > 0 ? { allow_broken: true } : {}),
			actor: "browser",
		};
		const save = beginProjectSave();
		const outcome = await service.renameDoc(ask);
		if (outcome.ok) {
			save.saved();
			settle();
			onOpenChange(false);
			// The new page first, so the old one never asks for a path that is gone; then the rest reads afresh.
			await navigate({ href: docHref(projectRef, shown.to) });
			queryClient.removeQueries({ queryKey: docQuery(projectUid, shown.from).queryKey });
			void queryClient.invalidateQueries({ queryKey: ["project", projectUid] });
			// The link report has its own key: the rename moved links, so it reads afresh too.
			void queryClient.invalidateQueries({ queryKey: docLinksQuery(projectUid).queryKey });
			return;
		}
		const said = saidOf(outcome);
		save.failed(said.message, answerLost(outcome));
		if (outcome.error.code === "conflict.stale_revision") {
			// The files changed since the plan: show the plan as it is now, to check again.
			const details = outcome.error.details as { readonly plan?: DocRenamePlan } | undefined;
			if (details?.plan !== undefined) {
				setAllowBroken(false);
				setPhase({ kind: "planned", plan: details.plan });
				// The page shows the plan again, so the terminal's "read it again" step is left out.
				setRefusal({
					message: `${said.message} Here is the plan as the files are now.`,
					hint: null,
				});
				return;
			}
		}
		setPhase({ kind: "planned", plan: shown });
		setRefusal(said);
	};

	const shown = phase.kind === "planned" || phase.kind === "renaming" ? phase.plan : null;
	const breaking = shown !== null && shown.will_break.length > 0;

	return (
		<AlertDialog
			open={open}
			onOpenChange={(next) => {
				if (next) reset();
				onOpenChange(next);
			}}
		>
			<AlertDialogContent
				initialFocus={input}
				data-rename-dialog={phase.kind}
				className="flex max-h-[calc(100vh-4rem)] w-[40rem] flex-col gap-3"
			>
				<AlertDialogTitle className="font-medium text-base">Rename {path}</AlertDialogTitle>
				<AlertDialogDescription className="text-muted-foreground">
					Every link to it follows: relative and wiki links, issue links and superseded_by. The rest
					of each file stays as it is.
				</AlertDialogDescription>
				<label htmlFor={field} className="text-muted-foreground text-xs">
					New path, from the project root
				</label>
				<input
					ref={input}
					id={field}
					data-rename-to=""
					value={to}
					spellCheck={false}
					onChange={(event) => {
						setTo(event.target.value);
						if (phase.kind === "planned") setPhase({ kind: "typing" });
					}}
					onKeyDown={(event) => {
						if (event.key === "Enter" && phase.kind === "typing") {
							event.preventDefault();
							void plan();
						}
					}}
					className="w-full rounded-sm border border-field bg-background px-2 py-1.5 font-mono text-[13px] outline-none focus-visible:border-ring"
				/>
				{shown === null ? null : <PlanView plan={shown} />}
				{breaking ? (
					<label className="flex items-center gap-2 text-xs">
						<input
							type="checkbox"
							data-rename-allow-broken=""
							checked={allowBroken}
							onChange={(event) => setAllowBroken(event.target.checked)}
						/>
						Rename anyway: these links will lead nowhere
					</label>
				) : null}
				{refusal === null ? null : (
					<div role="alert" data-rename-refusal="" className="flex flex-col gap-0.5 text-xs">
						<p className="text-destructive">
							<CodedText text={refusal.message} />
						</p>
						{refusal.hint === null ? null : <Hint text={refusal.hint} />}
					</div>
				)}
				<div className="flex justify-end gap-2">
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					{shown === null ? (
						<Button
							size="sm"
							data-rename-plan=""
							disabled={phase.kind === "planning" || to.trim() === "" || to.trim() === path}
							onClick={() => void plan()}
						>
							{phase.kind === "planning" ? "Planning…" : "Show the changes"}
						</Button>
					) : (
						<Button
							size="sm"
							data-rename-apply=""
							disabled={phase.kind === "renaming" || (breaking && !allowBroken)}
							onClick={() => void apply(shown)}
						>
							{phase.kind === "renaming"
								? "Renaming…"
								: `Rename and update ${shown.files.length - 1 === 1 ? "1 file" : `${shown.files.length - 1} files`}`}
						</Button>
					)}
				</div>
			</AlertDialogContent>
		</AlertDialog>
	);
}

/** The plan: each file with its revision and changed lines, then the links that will break. */
function PlanView({ plan }: { plan: DocRenamePlan }): ReactElement {
	return (
		<div
			data-rename-plan-files=""
			className="min-h-0 flex-1 overflow-auto rounded-sm border bg-muted/30 font-mono text-xs leading-5"
		>
			<ul>
				{plan.files.map((file) => (
					<li
						key={file.path}
						data-rename-file={file.path}
						className="border-b px-2 py-1.5 last:border-b-0"
					>
						<div className="flex items-center gap-2">
							<span className="font-sans font-medium">
								{file.action === "move" ? "Move" : "Edit"}
							</span>
							<span className="min-w-0 flex-1 truncate" title={file.path}>
								{file.action === "move" ? `${file.path} → ${plan.to}` : file.path}
							</span>
							<span className="shrink-0 text-muted-foreground" title={file.revision}>
								{file.revision.replace(/^sha256:/, "").slice(0, 12)}
							</span>
						</div>
						{file.changes.length === 0 ? null : (
							<table className="mt-1 w-full">
								<tbody>
									{file.changes.map((change) => (
										<tr key={change.line} data-rename-line={change.line} className="align-top">
											<td className="w-8 pr-2 text-right text-muted-foreground">{change.line}</td>
											<td className="whitespace-pre-wrap break-all">
												<del className="block bg-diff-theirs no-underline">- {change.before}</del>
												<ins className="block bg-diff-mine no-underline">+ {change.after}</ins>
											</td>
										</tr>
									))}
								</tbody>
							</table>
						)}
					</li>
				))}
			</ul>
			{plan.will_break.length === 0 ? null : (
				<div data-rename-will-break="" className="border-t px-2 py-1.5">
					<p className="font-medium font-sans">
						{plan.will_break.length === 1 ? "1 link" : `${plan.will_break.length} links`} can't be
						updated
					</p>
					<ul>
						{plan.will_break.map((link) => (
							<li key={`${link.path}:${link.line}`}>
								{link.path}:{link.line}{" "}
								<span className="font-sans text-muted-foreground">{link.why}</span>
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	);
}

/** What a refusal says, and its hint. */
function saidOf(outcome: Extract<Outcome<DocRenameResult>, { ok: false }>): Said {
	if (answerLost(outcome))
		return { message: "ShipFR didn't answer, so this may not have been renamed.", hint: null };
	return { message: outcome.error.message, hint: outcome.error.hint ?? null };
}
