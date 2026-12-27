import { answerLost } from "@shipfr/client";
import type { Outcome, ViewSummary } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Bookmark, MoreHorizontal } from "lucide-react";
import { type ReactElement, type ReactNode, useId, useRef, useState } from "react";
import type { Said } from "../next-step.ts";
import { forgetRecentView } from "../recent-views.ts";
import {
	editView,
	removeView,
	saveView,
	type ViewState,
	viewName,
	viewRef,
	viewsQuery,
} from "../saved-views.ts";
import { beginProjectSave } from "../saves.ts";
import { typedIn, useUnsaved } from "../unsaved.ts";
import { VIEW_LIST } from "../view.ts";
import { CodedText, Hint } from "./hint.tsx";
import { MoreMenu } from "./more-menu.tsx";
import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogTitle,
} from "./ui/alert-dialog.tsx";
import { Button } from "./ui/button.tsx";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "./ui/menu.tsx";

// Saved views in the web (ADR 0031): "Save view" in the filter bar of a project's issues, and on a saved view's page
// "Save changes" and "Save as new view" once its filter, sort or layout changed, with Rename and Remove in its menu.
// Each write goes as the local user, with an idempotency key, and the view's revision for a change.

/** A refusal in words: the service's message and hint, or that the answer was lost. */
function saidOf(outcome: Extract<Outcome<unknown>, { ok: false }>): Said {
	if (answerLost(outcome))
		return { message: "ShipFR didn't answer, so this may not have been saved.", hint: null };
	return { message: outcome.error.message, hint: outcome.error.hint ?? null };
}

/** A refusal under a view's field or controls: the message in `destructive`, then its hint. */
function ViewRefusal({ said }: { said: Said }): ReactElement {
	return (
		<div role="alert" data-view-refusal="" className="flex flex-col gap-0.5 text-xs">
			<p className="text-destructive">
				<CodedText text={said.message} />
			</p>
			{said.hint === null ? null : <Hint text={said.hint} />}
		</div>
	);
}

/** A dialog that asks for a view's name, then runs `onSubmit`; a refusal shows under the field and keeps it open. */
function NameDialog({
	open,
	onOpenChange,
	title,
	description,
	initial,
	action,
	onSubmit,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	description: string;
	initial: string;
	action: string;
	/** Saves under the name; what the refusal said when it was refused, null when it landed. */
	onSubmit: (name: string) => Promise<Said | null>;
}): ReactElement {
	const [name, setName] = useState(initial);
	const [busy, setBusy] = useState(false);
	const [refusal, setRefusal] = useState<Said | null>(null);
	const field = useId();
	const input = useRef<HTMLInputElement>(null);
	const trimmed = name.trim();
	const settle = useUnsaved(open && name !== initial ? typedIn(title, name) : null);
	const submit = async (): Promise<void> => {
		if (trimmed === "" || busy) return;
		setBusy(true);
		setRefusal(null);
		// A view that lands opens itself, which leaves this page.
		settle();
		const refused = await onSubmit(trimmed);
		setBusy(false);
		if (refused === null) onOpenChange(false);
		else {
			settle(false);
			setRefusal(refused);
		}
	};
	return (
		<AlertDialog
			open={open}
			onOpenChange={(next) => {
				if (next) {
					setName(initial);
					setRefusal(null);
				}
				onOpenChange(next);
			}}
		>
			<AlertDialogContent initialFocus={input} data-view-dialog="" className="w-[28rem]">
				<form
					className="flex flex-col gap-3"
					onSubmit={(event) => {
						event.preventDefault();
						void submit();
					}}
				>
					<AlertDialogTitle className="font-medium text-base">{title}</AlertDialogTitle>
					<AlertDialogDescription className="text-muted-foreground">
						{description}
					</AlertDialogDescription>
					<label htmlFor={field} className="text-muted-foreground text-xs">
						Name
					</label>
					<input
						ref={input}
						id={field}
						data-view-name=""
						value={name}
						maxLength={200}
						onChange={(event) => setName(event.target.value)}
						className="w-full rounded-sm border border-field bg-background px-2 py-1.5 text-sm outline-none focus-visible:border-ring"
					/>
					{refusal === null ? null : <ViewRefusal said={refusal} />}
					<div className="flex justify-end gap-2">
						<AlertDialogClose render={<Button variant="outline" size="sm" type="button" />}>
							Cancel
						</AlertDialogClose>
						<Button size="sm" type="submit" data-view-submit="" disabled={trimmed === "" || busy}>
							{busy ? "Saving…" : action}
						</Button>
					</div>
				</form>
			</AlertDialogContent>
		</AlertDialog>
	);
}

/** Saves `state` as a new view and opens it; what the refusal said when it was refused. */
function useSaveAsNew(
	projectUid: string,
	project: string,
	state: ViewState,
): (name: string) => Promise<Said | null> {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	return async (name) => {
		const save = beginProjectSave();
		const outcome = await saveView(projectUid, name, state);
		if (!outcome.ok) {
			const said = saidOf(outcome);
			save.failed(said.message, answerLost(outcome));
			return said;
		}
		save.saved();
		await queryClient.invalidateQueries({ queryKey: viewsQuery(projectUid).queryKey });
		const ref = viewRef(outcome.value.view) ?? "";
		await navigate({ to: VIEW_LIST, params: { ref: project, view: ref } });
		return null;
	};
}

/**
 * "Save view" in a project's filter bar: the filter, sort and layout as a new view, which then opens. Whether its dialog
 * is open is the page's, which opens it from the header's "..." menu too.
 */
export function SaveViewButton({
	projectUid,
	project,
	state,
	open,
	onOpenChange,
}: {
	projectUid: string;
	/** The project's ref in URLs. */
	project: string;
	state: ViewState;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement {
	const save = useSaveAsNew(projectUid, project, state);
	return (
		<>
			<Button
				size="sm"
				variant="ghost"
				data-save-view=""
				className="@max-[560px]/header:hidden"
				onClick={() => onOpenChange(true)}
			>
				<Bookmark aria-hidden="true" strokeWidth={1.5} />
				Save view
			</Button>
			<NameDialog
				open={open}
				onOpenChange={onOpenChange}
				title="Save view"
				description="The filter, sort and layout, saved in the project as a file in .shipfr/views/. Its issues stay where they are."
				initial=""
				action="Save view"
				onSubmit={save}
			/>
		</>
	);
}

/**
 * A saved view's own controls: once its filter, sort or layout changed, Save changes (under the revision read), Save
 * as new view and Reset; and always its menu, with Rename and Remove.
 */
export function SavedViewActions({
	projectUid,
	project,
	view,
	state,
	edited,
	onReset,
	more,
}: {
	projectUid: string;
	project: string;
	view: ViewSummary;
	state: ViewState;
	edited: boolean;
	/** Back to the view as saved. */
	onReset: () => void;
	/** What the "..." menu of a narrow header holds before the view's own items. */
	more: ReactNode;
}): ReactElement | null {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const [saving, setSaving] = useState(false);
	const [refusal, setRefusal] = useState<Said | null>(null);
	const [asNew, setAsNew] = useState(false);
	const [renaming, setRenaming] = useState(false);
	const [removing, setRemoving] = useState(false);
	/** A refusal because the view changed elsewhere since the page started from it: offers to show it as saved. */
	const [stale, setStale] = useState(false);
	const saveAsNew = useSaveAsNew(projectUid, project, state);
	// The revision the page's changes started from: the view as shown when its filter, sort or layout first changed.
	// The view is read again on every change elsewhere, but the changes stay in the URL, so a save under the newest
	// revision would write over that change unseen; under this one, it is refused as stale.
	const [started, setStarted] = useState(view.revision);
	if (!edited && started !== view.revision) setStarted(view.revision);
	const ref = viewRef(view);
	const revision = edited ? started : view.revision;
	if (ref === null || revision === null) return null;
	const name = viewName(view);
	const reread = (): Promise<void> =>
		queryClient.invalidateQueries({ queryKey: viewsQuery(projectUid).queryKey });

	/** A refusal in words; one for a change made elsewhere says so and offers the view as saved. */
	const refused = (outcome: Extract<Outcome<unknown>, { ok: false }>, what: string): Said => {
		const isStale = outcome.error.code === "conflict.stale_revision";
		setStale(isStale);
		return isStale
			? {
					message: `${name} changed elsewhere since you started changing it, so it wasn't ${what}. Show it as saved to see the change, or save yours as a new view.`,
					hint: null,
				}
			: saidOf(outcome);
	};

	const saveChanges = async (): Promise<void> => {
		setSaving(true);
		setRefusal(null);
		const save = beginProjectSave();
		const outcome = await editView(projectUid, ref, { kind: "state", state }, revision);
		setSaving(false);
		if (!outcome.ok) {
			const said = refused(outcome, "saved");
			save.failed(said.message, answerLost(outcome));
			setRefusal(said);
			return;
		}
		setStale(false);
		save.saved();
		await reread();
		onReset();
	};

	const rename = async (next: string): Promise<Said | null> => {
		const save = beginProjectSave();
		// Only the name changes, and the page shows the view's name as it is now: the newest revision.
		const base = view.revision ?? revision;
		const outcome = await editView(projectUid, ref, { kind: "name", name: next }, base);
		if (!outcome.ok) {
			const said = saidOf(outcome);
			save.failed(said.message, answerLost(outcome));
			return said;
		}
		save.saved();
		// The page's own rename is no change made elsewhere: when the page's changes started from the revision it
		// renamed, they now start from the renamed one. One that started earlier (a change elsewhere since) stays stale.
		if (edited && started === base) setStarted(outcome.value.revision);
		await reread();
		return null;
	};

	const remove = async (): Promise<void> => {
		const save = beginProjectSave();
		const outcome = await removeView(projectUid, ref, revision);
		if (!outcome.ok) {
			const said = refused(outcome, "removed");
			save.failed(said.message, answerLost(outcome));
			setRefusal(said);
			setRemoving(false);
			return;
		}
		save.saved();
		setRemoving(false);
		await navigate({ to: "/projects/$ref", params: { ref: project } });
		// Nothing goes back to a view that is gone (SHIP-337.12), by whichever ref its page had.
		for (const gone of [ref, view.id, view.uid]) {
			if (gone !== null && gone !== undefined) forgetRecentView(projectUid, `views/${gone}`);
		}
		await reread();
	};

	const own = (
		<>
			<MenuItem data-view-rename="" disabled={!view.valid} onClick={() => setRenaming(true)}>
				Rename view
			</MenuItem>
			<MenuItem data-view-remove="" onClick={() => setRemoving(true)}>
				Remove view
			</MenuItem>
		</>
	);

	return (
		<>
			{edited && view.valid ? (
				<>
					<Button
						size="sm"
						data-header-wrap=""
						data-view-save-changes=""
						className="@max-[560px]/header:hidden"
						disabled={saving}
						onClick={() => void saveChanges()}
					>
						{saving ? "Saving…" : "Save changes"}
					</Button>
					<Button
						size="sm"
						variant="outline"
						data-view-save-new=""
						className="@max-[560px]/header:hidden"
						onClick={() => setAsNew(true)}
					>
						Save as new view
					</Button>
					<Button
						size="sm"
						variant="ghost"
						data-view-reset=""
						className="@max-[560px]/header:hidden"
						onClick={onReset}
					>
						Reset
					</Button>
				</>
			) : null}
			{refusal === null ? null : (
				<div
					data-header-wrap=""
					className="flex basis-full items-center gap-2 @max-[560px]/header:order-last"
				>
					<ViewRefusal said={refusal} />
					{stale ? (
						<Button
							size="sm"
							variant="outline"
							data-view-reload=""
							onClick={() => {
								setRefusal(null);
								setStale(false);
								onReset();
							}}
						>
							Show as saved
						</Button>
					) : null}
				</div>
			)}
			<Menu>
				<MenuTrigger
					render={
						<Button
							size="sm"
							variant="ghost"
							aria-label={`${name}: view options`}
							data-view-menu=""
							className="@max-[560px]/header:hidden"
						/>
					}
				>
					<MoreHorizontal aria-hidden="true" strokeWidth={1.5} />
				</MenuTrigger>
				<MenuContent align="end">{own}</MenuContent>
			</Menu>
			<MoreMenu unsaved={edited && view.valid}>
				{edited && view.valid ? (
					<>
						<MenuItem data-more="save-changes" disabled={saving} onClick={() => void saveChanges()}>
							Save changes
						</MenuItem>
						<MenuItem data-more="save-new" onClick={() => setAsNew(true)}>
							Save as new view
						</MenuItem>
						<MenuItem data-more="reset" onClick={onReset}>
							Reset
						</MenuItem>
					</>
				) : null}
				{own}
				<MenuSeparator />
				{more}
			</MoreMenu>
			<NameDialog
				open={asNew}
				onOpenChange={setAsNew}
				title="Save as new view"
				description={`The filter, sort and layout as shown, saved as a new view; ${name} stays as it was.`}
				initial={`${name} (copy)`}
				action="Save view"
				onSubmit={saveAsNew}
			/>
			<NameDialog
				open={renaming}
				onOpenChange={setRenaming}
				title="Rename view"
				description="Only its name changes; its file keeps its name."
				initial={name}
				action="Rename"
				onSubmit={rename}
			/>
			<AlertDialog open={removing} onOpenChange={setRemoving}>
				<AlertDialogContent data-view-remove-dialog="" className="flex w-[28rem] flex-col gap-3">
					<AlertDialogTitle className="font-medium text-base">Remove {name}?</AlertDialogTitle>
					<AlertDialogDescription className="text-muted-foreground">
						Deletes {view.file}. No issue changes.
					</AlertDialogDescription>
					<div className="flex justify-end gap-2">
						<AlertDialogClose render={<Button variant="outline" size="sm" />}>
							Cancel
						</AlertDialogClose>
						<Button
							size="sm"
							variant="outline"
							// A filled destructive button falls below 4.5:1 in dark: the word carries the colour.
							className="text-destructive"
							data-view-remove-confirm=""
							onClick={() => void remove()}
						>
							Remove view
						</Button>
					</div>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}
