import type { IssueClaim, Outcome, ProjectDetail, ShipfrApi } from "@shipfr/contracts";
import { addProject } from "./add-project.ts";
import { type ClaimOperation, type ClaimRequest, runClaim } from "./claims.ts";
import { createIssue } from "./create-issue.ts";
import { editIssue } from "./edit-issue.ts";
import { listIssues, showIssue } from "./issues.ts";
import { caught, success } from "./outcome.ts";
import type { ClaimReader, Clock, ContentReader, Ports, RegistryReader } from "./ports.ts";
import { markDuplicateKeys, summarize, viewProject } from "./project-view.ts";
import { relocateProject } from "./relocate-project.ts";
import { resolveProject } from "./scope.ts";

/** ShipFR in-process: every operation over the given ports, with the same results a remote client will return. */
export function createShipfr(ports: Ports): ShipfrApi {
	// Read operations get only the reading half of each port, so they can't write (SHIP-45).
	const reader: Readers = { content: ports.content, registry: ports.registry };
	const claims: { reader: ClaimReader; clock: Clock } = {
		reader: ports.runtime,
		clock: ports.clock,
	};
	const claim =
		(operation: ClaimOperation) =>
		({ scope, ...request }: ClaimRequest): Promise<Outcome<IssueClaim>> =>
			guard(async () => {
				const project = await resolveProject(scope, await loadProjects(reader), reader.content);
				return project.ok
					? runClaim(ports, project.value, operation, { scope, ...request })
					: project;
			});
	return {
		addProject: (input) => guard(() => addProject(ports, input)),
		// Writes only the registry, under the project's lock and then the registry's.
		relocateProject: (input) => guard(() => relocateProject(ports, input)),
		listProjects: () =>
			guard(async () => {
				const projects = await loadProjects(reader);
				return success({ projects: projects.map(summarize) });
			}),
		showProject: (scope) =>
			guard(async () => resolveProject(scope, await loadProjects(reader), reader.content)),
		workspace: () =>
			guard(async () => {
				const { dataFolder, registryPath } = reader.registry.location;
				const snapshot = await reader.registry.read();
				return success({
					data_folder: dataFolder,
					registry_path: registryPath,
					registry_exists: snapshot.exists,
					project_count: snapshot.entries.length,
				});
			}),
		listIssues: ({ scope, status }) =>
			guard(async () => {
				const project = await resolveProject(scope, await loadProjects(reader), reader.content);
				return project.ok ? listIssues(reader.content, project.value, status) : project;
			}),
		showIssue: ({ scope, ref }) =>
			guard(async () => {
				const project = await resolveProject(scope, await loadProjects(reader), reader.content);
				return project.ok ? showIssue(reader.content, claims, project.value, ref) : project;
			}),
		// The one write to issue files: it gets the writer and the project locks.
		editIssue: ({ scope, ...edit }) =>
			guard(async () => {
				const project = await resolveProject(scope, await loadProjects(reader), reader.content);
				return project.ok ? editIssue(ports, project.value, edit) : project;
			}),
		// The one write that adds an issue file: the writer, the project locks, the clock and new UIDs.
		createIssue: ({ scope, ...input }) =>
			guard(async () => {
				const project = await resolveProject(scope, await loadProjects(reader), reader.content);
				return project.ok ? createIssue(ports, project.value, input) : project;
			}),
		// Claims change only the runtime store, in one transaction each; reads of them never write (SHIP-37).
		claimIssue: claim("claim"),
		renewClaim: claim("renew"),
		releaseClaim: claim("release"),
		revokeClaim: claim("revoke"),
	};
}

interface Readers {
	readonly content: ContentReader;
	readonly registry: RegistryReader;
}

/** Every registered project as it is on disk now, sorted by key, then path. */
async function loadProjects({ content, registry }: Readers): Promise<ProjectDetail[]> {
	const { entries } = await registry.read();
	const projects = await Promise.all(entries.map((entry) => viewProject(content, entry)));
	return markDuplicateKeys(projects).sort(
		(a, b) =>
			(a.key ?? "\u{10FFFF}").localeCompare(b.key ?? "\u{10FFFF}", "en") ||
			a.path.localeCompare(b.path, "en"),
	);
}

/** Turns a port's expected failure into its error, and anything else into `internal`. */
async function guard<T>(run: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
	try {
		return await run();
	} catch (error) {
		return caught(error);
	}
}
