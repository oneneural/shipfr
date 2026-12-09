import type {
	AddProjectInput,
	CheckoutDifferences,
	CreateProjectInput,
	IssueList,
	ProjectListItem,
	ShipfrError,
	WorkflowCategory,
} from "@shipfr/contracts";
import { isHiddenPath } from "./state.ts";

/**
 * The projects page and registering a project from the browser (SHIP-299.3): what a row shows beside the registry's
 * own fields, what a project's problem says and how to fix it, and the new-project form's checks and refusals. Plain
 * data, so the rules are tested without a page.
 */

/** The categories of a closed issue: every other one is open (ADR 0012). */
const CLOSED: ReadonlySet<WorkflowCategory> = new Set(["done", "canceled"]);

/** A project's open issues and when one last changed, from its issue list. */
export interface ProjectStats {
	/** Issues whose state's category isn't done or canceled; one with no status, or one the workflow lacks, is open. */
	readonly open: number;
	/** The newest `updated_at` among its issues; null with none. */
	readonly lastChange: string | null;
}

export function projectStats(list: Pick<IssueList, "issues" | "states">): ProjectStats {
	const category = new Map(list.states.map((state) => [state.slug, state.category]));
	let open = 0;
	let newest: string | null = null;
	let newestAt = Number.NEGATIVE_INFINITY;
	for (const issue of list.issues) {
		const at = issue.status === null ? undefined : category.get(issue.status);
		if (at === undefined || !CLOSED.has(at)) open += 1;
		const time = issue.updated_at === null ? Number.NaN : Date.parse(issue.updated_at);
		if (!Number.isNaN(time) && time > newestAt) {
			newestAt = time;
			newest = issue.updated_at;
		}
	}
	return { open, lastChange: newest };
}

/** Whether a project's issues can be read at all: a missing project has none to read. */
export function hasIssues(project: Pick<ProjectListItem, "state">): boolean {
	return project.state !== "missing";
}

/** What is wrong with a project, in words, and how to fix it. */
export interface ProjectProblem {
	/** What is wrong: the descriptor's first problem as ShipFR words it. */
	readonly message: string;
	/** How to fix it, in words. */
	readonly fix: string;
	/** The command that fixes it or shows more, to copy; null when none does. */
	readonly command: string | null;
}

/** Ends a missing project's message; a moved folder's fix says it already. */
const RELOCATE = "If it moved, run `shipfr project relocate` in its new folder.";

/** A project key (ADR 0001): an uppercase letter, then 1 to 9 uppercase letters or digits. */
const PROJECT_KEY = /^[A-Z][A-Z0-9]{1,9}$/;

/**
 * How a command names a project: its key when it is a valid one, else its path, quoted when it needs to be, or its UID
 * for a page that isn't told the path (ADR 0034).
 */
function projectArgument(
	project: Pick<ProjectListItem, "key" | "path"> & Partial<Pick<ProjectListItem, "uid">>,
): string {
	if (project.key !== null && PROJECT_KEY.test(project.key)) return project.key;
	if (isHiddenPath(project.path)) return project.uid ?? "<folder>";
	return /^[\w./~-]+$/.test(project.path)
		? project.path
		: `'${project.path.replaceAll("'", "'\\''")}'`;
}

/** The problem a project that isn't ok has: none for an ok one. */
export function projectProblem(
	project: Pick<ProjectListItem, "state" | "diagnostics" | "key" | "path"> &
		Partial<Pick<ProjectListItem, "uid">>,
): ProjectProblem | null {
	if (project.state === "ok") return null;
	const first =
		project.diagnostics.find((d) => d.severity === "error") ?? project.diagnostics[0] ?? null;
	const where = first?.line === undefined ? "" : ` (line ${first.line})`;
	if (project.state === "missing") {
		const message = (
			first?.message ??
			(isHiddenPath(project.path)
				? "There is no project in its folder."
				: `There is no project at ${project.path}.`)
		)
			.replace(RELOCATE, "")
			.trim();
		if (first?.code === "registry.project_unreadable") {
			return {
				message,
				fix: "Check that the folder is there and that you can read it; it is read again at once.",
				command: null,
			};
		}
		return {
			message,
			fix:
				project.uid === undefined
					? "If it moved, run this in its new folder. If it was deleted, put it back."
					: `If it moved, run this in its new folder. If it was deleted, put it back, or forget it with \`shipfr project unregister ${project.uid}\` (no file is deleted).`,
			command: "shipfr project relocate",
		};
	}
	if (project.state === "invalid") {
		return {
			message: `${first?.message ?? "Its descriptor breaks the file format."}${where}`,
			fix: "Fix .shipfr/project.md in an editor; ShipFR reads it again as soon as it is saved. To see every problem in a terminal:",
			command: `shipfr project show ${projectArgument(project)}`,
		};
	}
	return {
		message: "A newer version of ShipFR made it: it is shown as far as this version reads it.",
		fix: "Update ShipFR to edit it.",
		command: null,
	};
}

/** What is wrong with a typed key, or null when it is one. Uniqueness is the service's to check. */
export function keyProblem(key: string): string | null {
	if (key === "") return "Give it a key for its issue IDs, such as ATL.";
	return PROJECT_KEY.test(key)
		? null
		: "2 to 10 characters: an uppercase letter, then letters or digits (ATL).";
}

/** What is wrong with a typed name, or null when it is fine (empty: the key is the name). */
export function nameProblem(name: string): string | null {
	return /[\r\n]/.test(name) ? "One line." : null;
}

const FOLDER_MAX = 64;
const FOLDER_FORBIDDEN = /[/\\\p{Cc}]/u;
const SLUG_MAX = 50;

/** The folder a new project gets when none is typed: its name's slug, else its key in lowercase (as core does). */
export function defaultFolder(name: string, key: string): string {
	const words = name
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	let slug = words;
	if (words.length > SLUG_MAX) {
		const head = words.slice(0, SLUG_MAX);
		const boundary = head.lastIndexOf("-");
		slug = words[SLUG_MAX] === "-" || boundary <= 0 ? head : head.slice(0, boundary);
	}
	return slug === "" ? key.toLowerCase() : slug;
}

/** What is wrong with a typed folder, or null when it is one folder name inside the home. */
export function folderProblem(folder: string): string | null {
	if (folder === "") return null;
	if (folder.length > FOLDER_MAX) return `At most ${FOLDER_MAX} characters.`;
	if (folder.startsWith(".") || FOLDER_FORBIDDEN.test(folder)) {
		return "One folder name inside the home: no / or \\, and not starting with a dot.";
	}
	return null;
}

/** The form's values as typed. */
export interface NewProject {
	readonly key: string;
	readonly name: string;
	readonly folder: string;
}

/** The `createProject` input for the form's values: the name and folder only when typed. */
export function createInput(values: NewProject): CreateProjectInput {
	const name = values.name.trim();
	const folder = values.folder.trim();
	return {
		key: values.key,
		...(name === "" ? {} : { name }),
		...(folder === "" ? {} : { folder }),
	};
}

/** Where a refusal shows: under one of the form's fields, or above its buttons. */
type RefusalField = "key" | "name" | "folder" | "form";

export interface Refusal {
	readonly field: RefusalField;
	readonly message: string;
	readonly hint: string | null;
}

/** A refused `createProject`, placed under the field it is about, with a hint for the browser rather than the CLI. */
export function refusalOf(error: ShipfrError): Refusal {
	const details = error.details ?? {};
	switch (error.code) {
		case "conflict.key_taken":
			return { field: "key", message: error.message, hint: "Choose another key." };
		case "conflict.folder_exists":
			return {
				field: "folder",
				message: error.message,
				hint: "Choose another folder. If it already holds a project, add it with Add a folder you have.",
			};
		case "conflict.path_registered":
			return { field: "folder", message: error.message, hint: "Choose another folder." };
		case "invalid_input": {
			const field: RefusalField =
				"key" in details
					? "key"
					: "name" in details
						? "name"
						: "folder" in details
							? "folder"
							: "form";
			return { field, message: error.message, hint: error.hint ?? null };
		}
		default:
			return { field: "form", message: error.message, hint: error.hint ?? null };
	}
}

/** Where a folder of the home is: the home's path and the folder, with the home's own separator. */
export function joinPath(home: string, folder: string): string {
	const separator = home.includes("\\") && !home.includes("/") ? "\\" : "/";
	return home.endsWith(separator) ? `${home}${folder}` : `${home}${separator}${folder}`;
}

/**
 * What the new-project form says it creates: the folder's full path on this machine, or, where the home's path is
 * unknown or hidden from a page on the network (ADR 0034), only that it goes inside the ShipFR home.
 */
export function createsNote(
	home: string | null,
	folder: string,
): { kind: "path"; path: string } | { kind: "words"; text: string } {
	if (folder === "")
		return { kind: "words", text: "One folder name, made inside the ShipFR home." };
	if (home === null || isHiddenPath(home)) {
		return { kind: "words", text: `Creates ${folder} inside the ShipFR home.` };
	}
	return { kind: "path", path: joinPath(home, folder) };
}

/** Archiving from the projects page (SHIP-301, ADR 0020's `archiveProject` and `unarchiveProject`). */
export type ArchiveChange = "archive" | "unarchive";

/** The one archive action a project's row offers: Archive on an active project, Unarchive on an archived one. */
export interface ArchiveAction {
	readonly change: ArchiveChange;
	readonly label: string;
	/** What it does, for the item's tooltip and screen readers. */
	readonly description: string;
	/** Shown under the row while it is sent. */
	readonly pending: string;
}

export function archiveAction(
	project: Partial<Pick<ProjectListItem, "archived_at">>,
): ArchiveAction {
	return (project.archived_at ?? null) === null
		? {
				change: "archive",
				label: "Archive",
				description:
					"Hide it from the sidebar, ready work and search, and stop its writes. Its files stay as they are.",
				pending: "Archiving…",
			}
		: {
				change: "unarchive",
				label: "Unarchive",
				description:
					"Bring it back to the sidebar, ready work and search, and allow its writes again.",
				pending: "Unarchiving…",
			};
}

/** What the row says after an archive or unarchive that wasn't simply done: a refusal, or a note. */
export interface ArchiveNotice {
	readonly tone: "refused" | "note";
	readonly message: string;
	readonly hint: string | null;
}

/** The note for an archive or unarchive that changed nothing: someone else had already made it so. */
export function unchangedNotice(change: ArchiveChange, name: string): ArchiveNotice {
	return {
		tone: "note",
		message:
			change === "archive" ? `${name} was already archived.` : `${name} was already unarchived.`,
		hint: null,
	};
}

/** The row's refusal: the service's words, and its hint when it gives one. */
export function archiveRefusal(error: Pick<ShipfrError, "message" | "hint">): ArchiveNotice {
	return { tone: "refused", message: error.message, hint: error.hint ?? null };
}

/**
 * After an answer that never came: the projects read again say whether the change was made. Archiving twice changes
 * nothing, so asking again is safe, but the page leaves that to the person.
 */
export function lostNotice(
	change: ArchiveChange,
	name: string,
	now: Pick<ProjectListItem, "archived_at"> | undefined,
): ArchiveNotice | null {
	if (now !== undefined && ((now.archived_at ?? null) !== null) === (change === "archive"))
		return null;
	return {
		tone: "refused",
		message: `ShipFR didn't answer, so ${name} may not have been ${change === "archive" ? "archived" : "unarchived"}.`,
		hint: "Check that the ShipFR service is running, then try again.",
	};
}

/**
 * What is wrong with a folder's path typed into Add a folder you have (ADR 0034), or null. A page has no working
 * folder of its own, so the path must be whole: from `/`, a drive (`C:\`) or a share (`\\host`).
 */
export function addPathProblem(path: string): string | null {
	const typed = path.trim();
	if (typed === "") return "Give the folder's path.";
	if (typed.startsWith("~")) {
		return "Give the whole path: this page can't tell where ~ is.";
	}
	if (!/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(typed)) {
		return "Give the whole path, from / (such as /Users/dana/dev/atlas).";
	}
	return null;
}

/** The question `project.copy_found` asks (ADR 0034): another checkout of the registered project, or a fork. */
export interface CopyQuestion {
	readonly key: string | null;
	readonly uid: string;
	/** Where the project is registered, still holding it. */
	readonly registeredPath: string;
	/** The copy: the folder being added. */
	readonly path: string;
	/** The copy's descriptor revision, which a fork names. */
	readonly revision: string;
	/** Its `.shipfr/` files that differ from the registered checkout's; null when they couldn't be compared. */
	readonly differs: CheckoutDifferences | null;
}

/** The copy question a refused `addProject` asks, or null when it is another refusal. */
export function copyQuestionOf(error: ShipfrError): CopyQuestion | null {
	if (error.code !== "project.copy_found") return null;
	const details = error.details ?? {};
	const text = (key: string): string | null =>
		typeof details[key] === "string" ? (details[key] as string) : null;
	const uid = text("uid");
	const registeredPath = text("registered_path");
	const path = text("path");
	const revision = text("revision");
	if (uid === null || registeredPath === null || path === null || revision === null) return null;
	const differs = details.differs as CheckoutDifferences | undefined;
	return {
		key: text("key"),
		uid,
		registeredPath,
		path,
		revision,
		differs:
			typeof differs === "object" && differs !== null && Array.isArray(differs.paths)
				? differs
				: null,
	};
}

/** How a page answers the copy question: attach the folder, or fork it, optionally under a new name. */
export type CopyAnswer =
	| { readonly copy: "attach" }
	| { readonly copy: "fork"; readonly revision: string; readonly name: string };

/** The `addProject` input for a typed path (from a page: `cwd` is `/`), with the copy question's answer if any. */
export function addInput(path: string, answer: CopyAnswer | null = null): AddProjectInput {
	const base = { cwd: "/", path: path.trim() };
	if (answer === null) return base;
	if (answer.copy === "attach") return { ...base, copy: "attach" };
	const name = answer.name.trim();
	return {
		...base,
		copy: "fork",
		expected_revision: answer.revision,
		...(name === "" ? {} : { name }),
	};
}
