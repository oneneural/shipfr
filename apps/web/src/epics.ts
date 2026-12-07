import { answerLost } from "@shipfr/client";
import type {
	CreateEpicInput,
	EditEpicInput,
	EpicCreate,
	EpicEdit,
	EpicStatus,
	EpicSummary,
	Outcome,
} from "@shipfr/contracts";
import { NO_FOLDER, service } from "./api.ts";
import { newKey } from "./edits.ts";

/** An epic's status in words. */
export const EPIC_STATUS_LABEL: Readonly<Record<EpicStatus, string>> = {
	open: "Open",
	done: "Done",
	canceled: "Canceled",
};

/**
 * What an epic closed by a person still holds (ADR 0031: done and canceled are a person's call, whatever its issues'
 * states): the count of its open issues in words, or null when it is open or has none open.
 */
export function closedWithOpen(epic: Pick<EpicSummary, "status" | "progress">): string | null {
	if (epic.status === "open" || epic.status === null || epic.progress.open === 0) return null;
	const open = epic.progress.open;
	const issues = `${open} open ${open === 1 ? "issue" : "issues"}`;
	return epic.status === "done" ? `Marked done with ${issues}` : `Canceled with ${issues}`;
}

/** What an epic goes by in a URL: its ID, else its UID; null for a file with neither, which can't be opened. */
export function epicRef(epic: Pick<EpicSummary, "id" | "uid">): string | null {
	return epic.id ?? epic.uid;
}

/** An epic as a picker or filter offers it: its UID (what an issue stores), its ID and its title. */
export interface EpicChoice {
	readonly uid: string;
	readonly id: string;
	readonly title: string | null;
	readonly status: EpicStatus | null;
}

/** The epics an issue can be put in: each with a UID and an ID, in the list's order. */
export function epicChoices(epics: readonly EpicSummary[]): readonly EpicChoice[] {
	return epics.flatMap((epic) =>
		epic.uid === null || epic.id === null
			? []
			: [{ uid: epic.uid, id: epic.id, title: epic.title, status: epic.status }],
	);
}

/**
 * Creates an epic from the browser (ADR 0031, through ADR 0020's browser routes, as the local user). The write has an
 * idempotency key, so a lost answer is sent once more with the same key.
 */
export async function createEpic(
	projectUid: string,
	fields: Pick<CreateEpicInput, "title" | "due">,
): Promise<Outcome<EpicCreate>> {
	const input: CreateEpicInput = {
		scope: { cwd: NO_FOLDER, project: projectUid },
		...fields,
		idempotency_key: newKey(),
	};
	const outcome = await service.createEpic(input);
	return answerLost(outcome) ? service.createEpic(input) : outcome;
}

/** Changes an epic's status, under the revision the page read; a lost answer goes once more with the same key. */
export async function setEpicStatus(
	projectUid: string,
	ref: string,
	status: EpicStatus,
	revision: string,
): Promise<Outcome<EpicEdit>> {
	const input: EditEpicInput = {
		scope: { cwd: NO_FOLDER, project: projectUid },
		ref,
		status,
		expected_revision: revision,
		idempotency_key: newKey(),
	};
	const outcome = await service.editEpic(input);
	return answerLost(outcome) ? service.editEpic(input) : outcome;
}
