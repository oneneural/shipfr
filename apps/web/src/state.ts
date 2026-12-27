import {
	isOwnerUnchecked,
	type Outcome,
	type ProjectLocation,
	type ProjectState,
	type ProjectSummary,
	type ShipfrError,
} from "@shipfr/contracts";

/** A failed call, carrying the service's typed error so screens can branch on its code. */
export class ApiError extends Error {
	readonly error: ShipfrError;
	constructor(error: ShipfrError) {
		super(error.message);
		this.name = "ApiError";
		this.error = error;
	}
}

/** The value of an outcome, or an `ApiError` thrown for TanStack Query to hold. */
export async function unwrap<T>(outcome: Promise<Outcome<T>>): Promise<T> {
	const result = await outcome;
	if (!result.ok) throw new ApiError(result.error);
	return result.value;
}

/**
 * What a failed call means for the whole app. There is no sign-in (ADR 0023), so:
 * - `refused`: the service turned this page away (its address, origin or network isn't one the service answers);
 * - `unchecked`: the service couldn't check who is calling (ADR 0033), so the person may try again;
 * - `unreachable`: nothing answers, so the service isn't running;
 * - `error`: anything else, shown where it happened (a route that needs the token, or this machine, among them).
 */
export type Access = "refused" | "unchecked" | "unreachable" | "error";

export function accessOf(error: unknown): Access {
	if (!(error instanceof ApiError)) return "error";
	const { code, details } = error.error;
	if (isOwnerUnchecked(error.error)) return "unchecked";
	// A route only this machine's pages may call (ADR 0034) is that action's error: the page keeps the board.
	if (
		code === "service.refused" &&
		details?.reason !== "token" &&
		details?.reason !== "local_only"
	) {
		return "refused";
	}
	if (code === "service.unavailable") return "unreachable";
	return "error";
}

/**
 * Answers a retry can't change, so a read shows them on the first one (SHIP-301): a project whose folder is missing or
 * unmounted stays so until the person brings it back, and a live event reads it again then.
 */
const SETTLED: ReadonlySet<string> = new Set(["project.unavailable"]);

/**
 * Whether a failed read is tried again: at most twice, and only when the failure may pass. A service that refused the
 * page or stopped won't answer a retry either, nor will an unavailable project. One that couldn't check who calls is the
 * person's to try again: each try costs the busy machine another check.
 */
export function retries(failures: number, error: unknown): boolean {
	if (failures >= 2 || accessOf(error) !== "error") return false;
	return !(error instanceof ApiError && SETTLED.has(error.error.code));
}

/** The reference a project's page goes by: its key, readable and stable, else its uid. */
export function projectRef(project: Pick<ProjectSummary, "key" | "uid">): string {
	return project.key ?? project.uid;
}

/** The project a page reference names, by key (any case) or uid. */
export function findProject<T extends Pick<ProjectSummary, "key" | "uid">>(
	projects: readonly T[],
	ref: string,
): T | undefined {
	const wanted = ref.toUpperCase();
	return projects.find((p) => p.uid === ref || p.key?.toUpperCase() === wanted);
}

/**
 * What a screen shows in place of a place on the machine ShipFR runs on, which a page off loopback isn't told (ADR 0034):
 * the service answers such a page `""` for every project folder, Git directory, checkout, home and data folder.
 */
export const PATH_HIDDEN = "Shown on the machine ShipFR runs on";

/** Whether the service left a path out, as it does for a page off loopback (ADR 0034). */
export function isHiddenPath(path: string): boolean {
	return path === "";
}

/**
 * A project's name as people see it; a project whose descriptor can't be read shows its folder's name, or, to a page
 * that isn't told its folder (ADR 0034), its key or UID.
 */
export function projectName(
	project: Pick<ProjectSummary, "name" | "path"> & Partial<Pick<ProjectSummary, "key" | "uid">>,
): string {
	if (project.name !== null && project.name.trim() !== "") return project.name;
	if (isHiddenPath(project.path)) return project.key ?? project.uid ?? "";
	const parts = project.path.split(/[\\/]/).filter((part) => part !== "");
	return parts.at(-1) ?? project.path;
}

/** The label a project's state carries beside its name; none when it is fine. */
export const STATE_LABEL: Readonly<Record<ProjectState, string | null>> = {
	ok: null,
	read_only: "Read-only",
	invalid: "Invalid",
	missing: "Unavailable",
};

/** Whether a project is archived on this machine (ADR 0013); a service older than archiving sends no `archived_at`. */
export function isArchived(project: Pick<ProjectSummary, "archived_at">): boolean {
	return (project.archived_at ?? null) !== null;
}

/**
 * The projects the sidebar, its switcher and the palette offer (SHIP-300.7): every project but the archived ones,
 * which the projects page lists; an archived project stays while it is the one in view.
 */
export function offeredProjects<T extends Pick<ProjectSummary, "uid" | "archived_at">>(
	projects: readonly T[],
	current: Pick<ProjectSummary, "uid"> | undefined,
): T[] {
	return projects.filter((project) => !isArchived(project) || project.uid === current?.uid);
}

/** The live connection to the service, as the status bar shows it. */
export type Connection = "connecting" | "live" | "reconnecting" | "stopped";

/** How many issue files a project holds, in words. */
export function issueCountLabel(count: number | null): string {
	if (count === null) return "Issues can't be read";
	return count === 1 ? "1 issue" : `${count} issues`;
}

/**
 * Where a project lives, in words (ADR 0016): a folder of the ShipFR home (made by `project create`), or a folder of its
 * own anywhere else (a repository with its own `.shipfr/`, registered with `project add`).
 */
export const LOCATION_LABEL: Readonly<Record<ProjectLocation, string>> = {
	home: "In the home",
	folder: "Own folder",
};

/** A project's location and path as one line, for a tooltip or a screen reader. */
export function locationText(
	project: Pick<ProjectSummary, "path"> & { location?: ProjectLocation },
): string {
	const path = isHiddenPath(project.path) ? PATH_HIDDEN : project.path;
	return project.location === undefined ? path : `${LOCATION_LABEL[project.location]}: ${path}`;
}
