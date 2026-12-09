import { answerLost } from "@shipfr/client";
import type { ProjectList, ProjectListItem } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Ellipsis, X } from "lucide-react";
import type { ReactElement } from "react";
import { NO_FOLDER, projectsQuery, service } from "../api.ts";
import { cn } from "../lib/cn.ts";
import {
	type ArchiveNotice,
	archiveAction,
	archiveRefusal,
	lostNotice,
	unchangedNotice,
} from "../projects.ts";
import { projectName } from "../state.ts";
import { CodedText, Hint } from "./hint.tsx";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "./ui/menu.tsx";

/** Where an archive or unarchive is: being sent, or what the row says after it. */
export interface ArchiveState {
	readonly pending: string | null;
	readonly notice: ArchiveNotice | null;
}

export const IDLE: ArchiveState = { pending: null, notice: null };

/**
 * A project row's actions menu (SHIP-301): Archive on an active project, Unarchive on an archived one, through ADR 0020's
 * `archiveProject` and `unarchiveProject`, made by the service as the local user. The project is named by its UID, so
 * a shared or unreadable key never matters. Tab from the selected row reaches the button; Enter, Space or a click
 * opens it. Unregister stays the terminal's (`shipfr project unregister`).
 *
 * Neither has a revision: each names the state it wants, so a page that read an old state can't undo another change,
 * and one that finds it already so says that. The answer reads the projects again, and the change event does the same
 * for every other open page.
 */
export function ProjectActions({
	project,
	selected,
	state,
	onState,
	onFocus,
}: {
	project: ProjectListItem;
	/** Whether its row is the selected one: only then is the button in the tab order. */
	selected: boolean;
	state: ArchiveState;
	onState: (state: ArchiveState) => void;
	onFocus: () => void;
}): ReactElement {
	const action = archiveAction(project);
	const name = projectName(project);
	const run = useArchive(project, state, onState);

	return (
		<Menu>
			<MenuTrigger
				data-project-actions=""
				aria-label={`Actions for ${name}`}
				title={`Actions for ${name}`}
				tabIndex={selected ? 0 : -1}
				onFocus={onFocus}
				className="flex size-7 shrink-0 cursor-default items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-100 ease-out hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring data-popup-open:bg-muted data-popup-open:text-foreground"
			>
				<Ellipsis className="size-4" strokeWidth={1.5} aria-hidden="true" />
			</MenuTrigger>
			<MenuContent align="end" className="min-w-40">
				<MenuItem
					data-project-archive={action.change}
					disabled={state.pending !== null}
					title={action.description}
					aria-description={action.description}
					onClick={() => void run()}
				>
					{action.change === "archive" ? (
						<Archive
							className="size-4 text-muted-foreground"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
					) : (
						<ArchiveRestore
							className="size-4 text-muted-foreground"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
					)}
					{action.label}
				</MenuItem>
			</MenuContent>
		</Menu>
	);
}

/**
 * Archives or unarchives a project as `archiveAction` says, by its UID, and tells `onState` how it went: pending while
 * sent, then a note or a refusal (SHIP-301). The projects page's row menu and the project's settings use it.
 */
export function useArchive(
	project: ProjectListItem,
	state: ArchiveState,
	onState: (state: ArchiveState) => void,
): () => Promise<void> {
	const queryClient = useQueryClient();
	const action = archiveAction(project);
	const name = projectName(project);

	return async (): Promise<void> => {
		if (state.pending !== null) return;
		const { change } = action;
		onState({ pending: action.pending, notice: null });
		const input = { cwd: NO_FOLDER, ref: project.uid };
		const outcome =
			change === "archive"
				? await service.archiveProject(input)
				: await service.unarchiveProject(input);
		if (outcome.ok) {
			await queryClient.invalidateQueries({ queryKey: ["projects"] });
			onState({
				pending: null,
				notice: outcome.value.changed ? null : unchangedNotice(change, name),
			});
			return;
		}
		if (answerLost(outcome)) {
			const list = await queryClient
				.fetchQuery({ ...projectsQuery, staleTime: 0 })
				.catch((): ProjectList | null => null);
			const now = list?.projects.find((each) => each.uid === project.uid);
			onState({ pending: null, notice: lostNotice(change, name, now) });
			return;
		}
		onState({ pending: null, notice: archiveRefusal(outcome.error) });
	};
}

/** Under the row: "Archiving…" while sent, then a refusal or a note beside the project, until dismissed. */
export function ArchiveStatus({
	state,
	onDismiss,
	inset = "px-6 pb-3 pl-12",
}: {
	state: ArchiveState;
	onDismiss: () => void;
	/** Its padding: under a row, the row's indent. */
	inset?: string;
}): ReactElement | null {
	if (state.pending !== null) {
		return (
			<p
				data-project-pending=""
				role="status"
				className={cn(inset, "text-muted-foreground text-sm")}
			>
				{state.pending}
			</p>
		);
	}
	const notice = state.notice;
	if (notice === null) return null;
	return (
		<div
			data-project-refusal={notice.tone}
			role={notice.tone === "refused" ? "alert" : "status"}
			className={cn(inset, "flex items-start gap-2 text-sm")}
		>
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				<p className={notice.tone === "refused" ? "text-destructive" : undefined}>
					<CodedText text={notice.message} />
				</p>
				{notice.hint === null ? null : <Hint text={notice.hint} />}
			</div>
			<button
				type="button"
				data-project-refusal-dismiss=""
				aria-label="Dismiss"
				onClick={onDismiss}
				className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
			>
				<X className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
			</button>
		</div>
	);
}
