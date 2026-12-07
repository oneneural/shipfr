import type {
	Blocker,
	CrossProjectEntry,
	LinkDisclosure,
	ProjectDetail,
	UnreadProject,
	WorkflowCategory,
	WorkflowState,
} from "@shipfr/contracts";
import type { IssueFile } from "./issue-view.ts";
import { loadProjectIssues } from "./issues.ts";
import type { ContentReader, RegistryEntry, RegistryReader } from "./ports.ts";
import { type IssuesByUid, issuesByUid } from "./prerequisites.ts";
import { viewProject } from "./project-view.ts";
import { statesOf } from "./workflow.ts";

// ADR 0013, cross-project dependencies (SHIP-337.2): another project's issues, read only when an entry names its
// project, each project at most once per read, and judged by that project's own workflow.

/** A project a cross-project entry names, as one read found it. */
export type LinkedProject =
	| {
			readonly kind: "read";
			readonly project: ProjectDetail;
			readonly archived: boolean;
			readonly files: readonly IssueFile[];
			readonly issues: IssuesByUid;
			/** Its workflow's states; none while its workflow is invalid, so nothing there counts as done. */
			readonly states: readonly WorkflowState[];
	  }
	| {
			readonly kind: "unavailable";
			readonly uid: string;
			readonly key: string | null;
			readonly path: string;
			readonly message: string;
	  }
	| { readonly kind: "not_registered"; readonly uid: string };

/** The projects a read's cross-project entries name, by project UID. */
export type LinkedSet = ReadonlyMap<string, LinkedProject>;

export const NO_LINKED: LinkedSet = new Map();

/** What reading other projects needs: their files, and the registry that says where they are. */
export interface CrossPorts {
	readonly content: ContentReader;
	readonly registry: RegistryReader;
}

/** Reads one registered project for a cross-project read: its descriptor (unless viewed already), workflow and issues. */
async function readLinked(
	content: ContentReader,
	entry: RegistryEntry,
	viewed?: ProjectDetail,
): Promise<LinkedProject> {
	const project = viewed ?? (await viewProject(content, entry));
	const unavailable = (message: string): LinkedProject => ({
		kind: "unavailable",
		uid: entry.uid,
		key: project.key,
		path: entry.path,
		message,
	});
	if (project.state === "missing") {
		return unavailable(project.diagnostics[0]?.message ?? `${entry.path} can't be read.`);
	}
	const loaded = await loadProjectIssues(content, project).catch((error: unknown) => ({
		ok: false as const,
		error: { message: error instanceof Error ? error.message : String(error) },
	}));
	if (!loaded.ok) return unavailable(loaded.error.message);
	const { files, workflow } = loaded.value;
	return {
		kind: "read",
		project,
		archived: entry.archived_at !== undefined,
		files,
		issues: issuesByUid(files),
		states: statesOf(workflow),
	};
}

/**
 * The projects named by `uids` other than `home`, each read once: read, unavailable (registered but its folder or
 * files can't be read) or not registered. Reads nothing, not even the registry, when no UID is named.
 */
export async function loadLinked(
	ports: { readonly content: ContentReader; readonly registry?: RegistryReader | undefined },
	home: Pick<ProjectDetail, "uid">,
	uids: Iterable<string>,
): Promise<LinkedSet> {
	const wanted = new Set([...uids].filter((uid) => uid !== home.uid));
	if (wanted.size === 0) return NO_LINKED;
	const reader = crossReader(ports, home);
	await Promise.all([...wanted].map((uid) => reader.linked(uid)));
	return reader.loaded;
}

/** A registered project other than the home one, with its descriptor read (its issues aren't). */
export interface Registered {
	readonly entry: RegistryEntry;
	readonly project: ProjectDetail;
}

/**
 * One operation's reads of other projects (ADR 0013): the registry and the descriptors once, each project's issues at
 * most once, and only the projects asked for.
 */
export interface CrossReader {
	/** Every registered project other than the home one, its descriptor read. */
	registered(): Promise<readonly Registered[]>;
	/** The project with this UID, read once: read, unavailable or not registered. */
	linked(uid: string): Promise<LinkedProject>;
	/** Every project read so far, by UID. */
	readonly loaded: LinkedSet;
}

export function crossReader(
	ports: { readonly content: ContentReader; readonly registry?: RegistryReader | undefined },
	home: Pick<ProjectDetail, "uid">,
): CrossReader {
	let entries: Promise<readonly RegistryEntry[]> | null = null;
	let registered: Promise<readonly Registered[]> | null = null;
	const loaded = new Map<string, LinkedProject>();
	const pending = new Map<string, Promise<LinkedProject>>();
	const others = (): Promise<readonly RegistryEntry[]> => {
		entries ??= (async () => {
			if (ports.registry === undefined) return [];
			const read = await ports.registry.read();
			return read.entries.filter((entry) => entry.uid !== home.uid);
		})();
		return entries;
	};
	const reader: CrossReader = {
		registered() {
			registered ??= others().then((list) =>
				Promise.all(
					list.map(async (entry) => ({ entry, project: await viewProject(ports.content, entry) })),
				),
			);
			return registered;
		},
		linked(uid) {
			let found = pending.get(uid);
			if (found === undefined) {
				found = (async () => {
					const entry = (await others()).find((registered) => registered.uid === uid);
					const viewed =
						entry === undefined || registered === null
							? undefined
							: (await registered).find((known) => known.entry.uid === uid)?.project;
					const linked: LinkedProject =
						entry === undefined
							? { kind: "not_registered", uid }
							: await readLinked(ports.content, entry, viewed);
					loaded.set(uid, linked);
					return linked;
				})();
				pending.set(uid, found);
			}
			return found;
		},
		loaded,
	};
	return reader;
}

/** The project UIDs the files' cross-project entries name, each once. */
export function linkedProjectsOf(files: Iterable<IssueFile>): Set<string> {
	const uids = new Set<string>();
	for (const { detail } of files) {
		for (const entry of detail.cross_project_blocked_by ?? []) uids.add(entry.project_uid);
	}
	return uids;
}

/** A cross-project entry as ADR 0013's rule judged it, with what was found and why it can't be used. */
export interface CrossPrerequisite {
	readonly done: boolean;
	readonly entry: CrossProjectEntry;
	readonly linked: LinkedProject | null;
	/** The issue it names; null when it isn't found or its project can't be read. */
	readonly file: IssueFile | null;
	/** The issue's state's category in its own project's workflow; null when unknown. */
	readonly category: WorkflowCategory | null;
	readonly disclosure: LinkDisclosure | null;
	/** True when the project was read but its workflow is invalid: nothing there counts as done. */
	readonly workflowInvalid: boolean;
}

const FINISHED: readonly WorkflowCategory[] = ["done", "canceled"];

/**
 * ADR 0013's rule for an issue in another project: done only when its project is registered and readable, an issue
 * with its UID is found there, and its state is in the `done` or `canceled` category of that project's workflow. An
 * archived project still counts by its states, labelled `archived`.
 */
export function resolveCrossPrerequisite(
	entry: CrossProjectEntry,
	linked: LinkedSet,
): CrossPrerequisite {
	const project = linked.get(entry.project_uid) ?? null;
	const open = (
		disclosure: LinkDisclosure | null,
		file: IssueFile | null = null,
		category: WorkflowCategory | null = null,
		workflowInvalid = false,
	): CrossPrerequisite => ({
		done: false,
		entry,
		linked: project,
		file,
		category,
		disclosure,
		workflowInvalid,
	});
	if (project === null || project.kind === "not_registered") return open("not_registered");
	if (project.kind === "unavailable") return open("unavailable");
	const file = project.issues.get(entry.issue_uid) ?? null;
	if (file === null) return open("unresolved");
	const archived = project.archived ? "archived" : null;
	if (project.states.length === 0) return open(archived, file, null, true);
	const state = project.states.find((s) => s.slug === file.detail.status);
	const category = state?.category ?? null;
	if (category !== null && FINISHED.includes(category)) {
		return {
			done: true,
			entry,
			linked: project,
			file,
			category,
			disclosure: archived,
			workflowInvalid: false,
		};
	}
	return open(archived, file, category);
}

/** A cross-project entry as a `Blocker`: the issue it names when found, with its project and disclosure. */
export function crossBlocker(judged: CrossPrerequisite): Blocker {
	const { entry, linked, file } = judged;
	const project = linked?.kind === "read" ? linked.project : null;
	const detail = file?.detail ?? null;
	const label =
		linked?.kind === "read"
			? (linked.states.find((s) => s.slug === detail?.status)?.label ?? null)
			: null;
	return {
		uid: entry.issue_uid,
		resolved: detail !== null,
		id: detail?.id ?? null,
		title: detail?.title ?? null,
		status: detail?.status ?? null,
		status_label: label,
		project_uid: entry.project_uid,
		project_key: project?.key ?? (linked?.kind === "unavailable" ? linked.key : null),
		project_name: project?.name ?? null,
		disclosure: judged.disclosure,
		done: judged.done,
	};
}

/** How a cross-project issue is named in messages: `WEB-7`, else its UID. */
export function crossShown(judged: CrossPrerequisite): string {
	return judged.file?.detail.id ?? judged.entry.issue_uid;
}

/**
 * What `issue` blocks in other projects (ADR 0013, derived, never stored): the issues of every other registered,
 * readable project (archived ones included) whose `blocked_by` names it, by project then readable number, and every
 * project that couldn't be read. Each project is read once, through the operation's reader.
 */
export async function crossBlocks(
	reader: CrossReader,
	home: Pick<ProjectDetail, "uid">,
	uid: string | null,
): Promise<{ readonly blocks: Blocker[]; readonly unread: UnreadProject[] }> {
	const blocks: Blocker[] = [];
	const unread: UnreadProject[] = [];
	if (uid === null) return { blocks, unread };
	const registered = await reader.registered();
	const read = await Promise.all(registered.map(({ entry }) => reader.linked(entry.uid)));
	for (const linked of read) {
		if (linked.kind === "unavailable") {
			unread.push({
				uid: linked.uid,
				key: linked.key,
				path: linked.path,
				reason: "unavailable",
				message: linked.message,
			});
			continue;
		}
		if (linked.kind !== "read") continue;
		const { project } = linked;
		for (const { detail } of linked.files) {
			const names = (detail.cross_project_blocked_by ?? []).some(
				(entry) => entry.project_uid === home.uid && entry.issue_uid === uid,
			);
			if (!names || detail.uid === null) continue;
			blocks.push({
				uid: detail.uid,
				resolved: true,
				id: detail.id,
				title: detail.title,
				status: detail.status,
				status_label: linked.states.find((s) => s.slug === detail.status)?.label ?? null,
				project_uid: project.uid,
				project_key: project.key,
				project_name: project.name,
				disclosure: linked.archived ? "archived" : null,
			});
		}
	}
	return { blocks, unread };
}
