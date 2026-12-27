import type { Diagnostic, ProjectDetail, ProjectState, ProjectSummary } from "@shipfr/contracts";
import { readForkedFrom } from "./forks.ts";
import { sortDiagnostics } from "./frontmatter-rules.ts";
import { LINK_OUT_WAYS_ON } from "./link-out.ts";
import { readMounts } from "./mounts.ts";
import type { ContentReader, RegistryEntry } from "./ports.ts";
import { joinRepositories, readRepositories, staleBindings, staleWarning } from "./repositories.ts";
import { suspectedInSource } from "./secret-writes.ts";
import { validateDescriptor } from "./validate-descriptor.ts";

export const DESCRIPTOR_FILE = ".shipfr/project.md";

/** Ends every message about a registration whose folder no longer holds its project. */
const RELOCATE_LINE = "If it moved, run `shipfr project relocate` in its new folder.";

/**
 * A registered project as it is on disk now: its registry entry joined with its descriptor and issue count. With
 * `count` false the issues folder isn't listed and the count is null, for a read that touches no issue (ADR 0031).
 */
export async function viewProject(
	content: ContentReader,
	entry: RegistryEntry,
	count = true,
	/** ShipFR's live credentials, for a show that has them (ADR 0033): the descriptor's warnings say so. */
	credentials: readonly string[] = [],
): Promise<ProjectDetail> {
	const project = await readProject(content, entry, credentials);
	if (project.state === "missing" || !count) return { ...project, issue_count: null };
	// Counted from the folder listing, without reading the files: every issue file, valid or not.
	const folder = await content.listIssueFiles(entry.path);
	return { ...project, issue_count: folder.kind === "read" ? folder.names.length : null };
}

async function readProject(
	content: ContentReader,
	entry: RegistryEntry,
	credentials: readonly string[],
): Promise<Omit<ProjectDetail, "issue_count">> {
	const read = await content.readDescriptor(entry.path);
	// Key order is the JSON order: identity first, then where, then the rest.
	const base = {
		uid: entry.uid,
		key: null,
		name: null,
		path: entry.path,
		added_at: entry.added_at,
		git:
			entry.git === undefined
				? null
				: { common_dir: entry.git.common_dir, home_branch: entry.git.branch },
		archived_at: entry.archived_at ?? null,
		...checkoutsOf(entry),
		description: null,
		created_at: null,
		overview: null,
		documentation: [],
		repositories: [],
	};
	const descriptor = (revision: string | null) => ({ file: DESCRIPTOR_FILE, revision });

	if (read.kind === "missing") {
		return {
			...base,
			state: "missing",
			diagnostics: [
				{
					code: "registry.project_missing",
					severity: "error",
					message: `There is no ${DESCRIPTOR_FILE} at ${entry.path}. The folder was moved, deleted or is not mounted. ${RELOCATE_LINE}`,
				},
			],
			descriptor: descriptor(null),
		};
	}
	if (read.kind === "unreadable") {
		return {
			...base,
			state: "missing",
			diagnostics: [
				{
					code: "registry.project_unreadable",
					severity: "error",
					message: `${DESCRIPTOR_FILE} at ${entry.path} can't be read: ${read.message}${read.link === undefined ? "" : `. ${LINK_OUT_WAYS_ON}`}`,
				},
			],
			descriptor: descriptor(null),
		};
	}

	const { source } = read;
	if (!source.ok) {
		return {
			...base,
			state: "invalid",
			diagnostics: source.diagnostics,
			descriptor: descriptor(source.revision),
		};
	}

	const { data } = source;
	if (data.uid !== entry.uid) {
		return {
			...base,
			state: "missing",
			diagnostics: [
				{
					code: "registry.uid_mismatch",
					severity: "error",
					message: `${DESCRIPTOR_FILE} at ${entry.path} now belongs to another project (uid ${JSON.stringify(data.uid)}), not the registered ${entry.uid}. ${RELOCATE_LINE}`,
					key: "uid",
					...lineOf(source.keyLines, "uid"),
				},
			],
			descriptor: descriptor(source.revision),
		};
	}

	const validation = validateDescriptor(source);
	const { items } = readRepositories(data.repositories, source.keyLines.get("repositories"));
	const bindings = entry.bindings ?? [];
	const stale = staleBindings(items, bindings).map((binding) =>
		staleWarning(binding, "the descriptor no longer lists it"),
	);
	const state: ProjectState = validation.newerSchema
		? "read_only"
		: validation.valid
			? "ok"
			: "invalid";
	return {
		...base,
		key: text(data.key),
		name: text(data.name),
		description: text(data.description),
		created_at: text(data.created_at),
		overview: source.body,
		documentation: readMounts(data.documentation, source.keyLines.get("documentation")).mounts,
		repositories: joinRepositories(items, bindings),
		...forksOf(readForkedFrom(data.forked_from, data.uid)),
		state,
		diagnostics: sortDiagnostics([
			...validation.diagnostics,
			...stale,
			// A secret written outside ShipFR (ADR 0033): warned where it is, never shown.
			...suspectedInSource(DESCRIPTOR_FILE, source, credentials),
		]),
		descriptor: descriptor(source.revision),
	};
}

/**
 * The registry entry a project was viewed from, to view it again: its bindings are the ones its repositories show
 * as bound here (a stale one is left out).
 */
export function entryOf(
	project: ProjectSummary & Pick<ProjectDetail, "repositories">,
): RegistryEntry {
	const { uid, path, added_at, git } = project;
	const bindings = (project.repositories ?? []).flatMap((repository) =>
		repository.local === null ? [] : [{ key: repository.key, ...repository.local }],
	);
	return {
		uid,
		path,
		added_at,
		...(git === null ? {} : { git: { common_dir: git.common_dir, branch: git.home_branch } }),
		...(bindings.length === 0 ? {} : { bindings }),
		...(project.archived_at === null ? {} : { archived_at: project.archived_at }),
		...((project.checkouts ?? []).length === 0 ? {} : { checkouts: project.checkouts }),
	};
}

/** An entry's attached checkouts (ADR 0034), as a project shows them: absent when it has none. */
function checkoutsOf(entry: RegistryEntry): Pick<ProjectSummary, "checkouts"> {
	const checkouts = entry.checkouts ?? [];
	return checkouts.length === 0
		? {}
		: { checkouts: checkouts.map(({ path, added_at }) => ({ path, added_at })) };
}

function forksOf(
	forks: NonNullable<ProjectDetail["forked_from"]>,
): Pick<ProjectDetail, "forked_from"> {
	return forks.length === 0 ? {} : { forked_from: forks };
}

/** Adds a warning to every project whose key another registered project also uses. */
export function markDuplicateKeys<T extends ProjectSummary>(projects: readonly T[]): T[] {
	const byKey = new Map<string, T[]>();
	for (const project of projects) {
		if (project.key === null) continue;
		const key = project.key.toUpperCase();
		byKey.set(key, [...(byKey.get(key) ?? []), project]);
	}
	return projects.map((project) => {
		const others = (
			project.key === null ? [] : (byKey.get(project.key.toUpperCase()) ?? [])
		).filter((other) => other !== project);
		if (others.length === 0) return project;
		const warning: Diagnostic = {
			code: "registry.duplicate_key",
			severity: "warning",
			message: `The key ${project.key} is also used by ${others.map((o) => o.path).join(", ")}, so --project ${project.key} is ambiguous; use a path or UID.`,
			key: "key",
		};
		return { ...project, diagnostics: sortDiagnostics([...project.diagnostics, warning]) };
	});
}

/** The summary fields of a detail, for lists. */
export function summarize(detail: ProjectDetail): ProjectSummary {
	const { uid, key, name, path, added_at, git, archived_at, state, diagnostics, issue_count } =
		detail;
	return {
		uid,
		key,
		name,
		path,
		added_at,
		git,
		archived_at,
		...(detail.checkouts === undefined ? {} : { checkouts: detail.checkouts }),
		state,
		diagnostics,
		issue_count,
	};
}

function text(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

function lineOf(lines: ReadonlyMap<string, number>, key: string): { line?: number } {
	const line = lines.get(key);
	return line === undefined ? {} : { line };
}
