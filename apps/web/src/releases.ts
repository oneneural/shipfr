import { answerLost } from "@shipfr/client";
import type {
	CreateReleaseInput,
	EditReleaseInput,
	IssueSummary,
	Outcome,
	ReleaseCreate,
	ReleaseEdit,
	ReleaseStatus,
	ReleaseSummary,
	ShippedIn,
	WorkflowCategory,
	WorkflowState,
} from "@shipfr/contracts";
import { NO_FOLDER, service } from "./api.ts";
import { newKey } from "./edits.ts";

/** A release's status in words. */
export const RELEASE_STATUS_LABEL: Readonly<Record<ReleaseStatus, string>> = {
	planned: "Planned",
	released: "Released",
	rolled_back: "Rolled back",
};

/**
 * What the app names a release by in a URL and a write: its UID, which two valid files never share, else its ID; null
 * for a file with neither, which can't be opened.
 */
export function releaseRef(release: Pick<ReleaseSummary, "id" | "uid">): string | null {
	return release.uid ?? release.id;
}

/** What a person calls a release: its version, else its ID, else its file. */
export function releaseName(
	release: Pick<ReleaseSummary, "id" | "version"> & { file?: string },
): string {
	return release.version ?? release.id ?? release.file ?? "Release";
}

/** A release as a picker or filter offers it: its UID (what an issue stores), ID, version and why it takes no issue. */
export interface ReleaseChoice {
	readonly uid: string;
	readonly id: string;
	readonly version: string | null;
	readonly title: string | null;
	readonly status: ReleaseStatus | null;
	/** Why the service would refuse to plan an issue for it (ADR 0031: only a valid planned release takes issues). */
	readonly unusable: string | null;
}

/** The releases an issue can name: each with a UID and an ID, in the list's order, the unusable ones saying why. */
export function releaseChoices(releases: readonly ReleaseSummary[]): readonly ReleaseChoice[] {
	return releases.flatMap((release) =>
		release.uid === null || release.id === null
			? []
			: [
					{
						uid: release.uid,
						id: release.id,
						version: release.version,
						title: release.title,
						status: release.status,
						unusable:
							release.status === "released" || release.status === "rolled_back"
								? RELEASE_STATUS_LABEL[release.status]
								: !release.valid || release.status === null
									? "Has problems"
									: null,
					},
				],
	);
}

/** One section of the Releases page: its releases under a heading. */
export interface ReleaseSection {
	readonly key: ReleaseStatus;
	readonly label: string;
	readonly releases: readonly ReleaseSummary[];
}

/**
 * The Releases page's sections: Planned in the list's order (by ID; a file whose status can't be read goes here, to
 * be fixed), then Released and Rolled back, newest ship first. A section with no release is left out.
 */
export function releaseSections(releases: readonly ReleaseSummary[]): readonly ReleaseSection[] {
	const newestFirst = (a: ReleaseSummary, b: ReleaseSummary): number =>
		(b.released_at ?? "").localeCompare(a.released_at ?? "");
	const of = (status: ReleaseStatus): ReleaseSummary[] =>
		releases.filter((release) =>
			status === "planned"
				? release.status === "planned" || release.status === null
				: release.status === status,
		);
	const sections: ReleaseSection[] = [
		{ key: "planned", label: "Planned", releases: of("planned") },
		{ key: "released", label: "Released", releases: of("released").sort(newestFirst) },
		{ key: "rolled_back", label: "Rolled back", releases: of("rolled_back").sort(newestFirst) },
	];
	return sections.filter((section) => section.releases.length > 0);
}

/** A state's category for a status; null when the workflow doesn't have it. */
export function categoryOf(
	status: string | null,
	states: readonly WorkflowState[],
): WorkflowCategory | null {
	return states.find((state) => state.slug === status)?.category ?? null;
}

/**
 * What a ship of the release would do with its planned issues, as the service decides it (ADR 0031): done ones are
 * frozen in `shipped`, open ones (any category but done and canceled, or a status the workflow doesn't have) refuse
 * the ship unless they are left out or moved, and canceled ones are left out and named.
 */
export function shipPreview<T extends Pick<IssueSummary, "status">>(
	issues: readonly T[],
	states: readonly WorkflowState[],
): {
	readonly shipping: readonly T[];
	readonly open: readonly T[];
	readonly canceled: readonly T[];
} {
	const shipping: T[] = [];
	const open: T[] = [];
	const canceled: T[] = [];
	for (const issue of issues) {
		const category = categoryOf(issue.status, states);
		if (category === "done") shipping.push(issue);
		else if (category === "canceled") canceled.push(issue);
		else open.push(issue);
	}
	return { shipping, open, canceled };
}

/**
 * Where an issue shipped, in words (ADR 0031): "Shipped in 0.12.0", with ", rolled back" when that release was, and
 * ", reopened" when the issue is open again (any category but done and canceled).
 */
export function shippedInText(
	shipped: Pick<ShippedIn, "id" | "version" | "status" | "uid">,
	category: WorkflowCategory | null,
): string {
	const name = shipped.version ?? shipped.id ?? shipped.uid;
	const rolledBack = shipped.status === "rolled_back" ? ", rolled back" : "";
	const reopened = category === "done" || category === "canceled" ? "" : ", reopened";
	return `Shipped in ${name}${rolledBack}${reopened}`;
}

/**
 * Creates a planned release from the browser (ADR 0031, through ADR 0020's browser routes, as the local user). The
 * write has an idempotency key, so a lost answer is sent once more with the same key.
 */
export async function createRelease(
	projectUid: string,
	fields: Pick<CreateReleaseInput, "version" | "title" | "due">,
): Promise<Outcome<ReleaseCreate>> {
	const input: CreateReleaseInput = {
		scope: { cwd: NO_FOLDER, project: projectUid },
		...fields,
		idempotency_key: newKey(),
	};
	const outcome = await service.createRelease(input);
	return answerLost(outcome) ? service.createRelease(input) : outcome;
}

/**
 * What the release page changes: a value (title, due date, tag or URL, null clearing it, or the notes), a ship
 * (`status: "released"` with what to do with open issues and an optional commit) or a roll back (with its reason).
 */
export type ReleaseChange = Pick<
	EditReleaseInput,
	| "title"
	| "due"
	| "tag"
	| "url"
	| "body"
	| "status"
	| "commit"
	| "leave_out"
	| "move_open_to"
	| "reason"
>;

/**
 * Changes a release under the revision the page read (ADR 0020: a change since is a conflict, never overwritten); a
 * lost answer goes once more with the same key, so a ship or a roll back is applied at most once.
 */
export async function editRelease(
	projectUid: string,
	ref: string,
	change: ReleaseChange,
	revision: string,
): Promise<Outcome<ReleaseEdit>> {
	const input: EditReleaseInput = {
		scope: { cwd: NO_FOLDER, project: projectUid },
		ref,
		...change,
		expected_revision: revision,
		idempotency_key: newKey(),
	};
	const outcome = await service.editRelease(input);
	return answerLost(outcome) ? service.editRelease(input) : outcome;
}
