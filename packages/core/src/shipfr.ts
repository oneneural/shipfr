import type {
	Diagnostic,
	IssueClaim,
	Outcome,
	ProjectDetail,
	Scope,
	ShipfrApi,
} from "@shipfr/contracts";
import { addProject } from "./add-project.ts";
import { type ClaimOperation, type ClaimRequest, resetClaims, runClaim } from "./claims.ts";
import { createIssue } from "./create-issue.ts";
import { listDocs, resolveMounts, showDoc } from "./docs.ts";
import { editIssue } from "./edit-issue.ts";
import { listIssues, showIssue } from "./issues.ts";
import { mountDocs, unmountDocs } from "./mount-docs.ts";
import { caught, success } from "./outcome.ts";
import type {
	ClaimReader,
	Clock,
	ContentReader,
	GitRead,
	GitReader,
	Ports,
	RegistryReader,
} from "./ports.ts";
import { markDuplicateKeys, summarize, viewProject } from "./project-view.ts";
import { relocateProject } from "./relocate-project.ts";
import { resolveProject } from "./scope.ts";
import { decorate, gateWrite, readWarnings } from "./worktree.ts";

/** ShipFR in-process: every operation over the given ports, with the same results a remote client will return. */
export function createShipfr(ports: Ports): ShipfrApi {
	// Read operations get only the reading half of each port, so they can't write (SHIP-45).
	const reader: Readers = { content: ports.content, registry: ports.registry, git: ports.git };
	const claims: { reader: ClaimReader; clock: Clock } = {
		reader: ports.runtime,
		clock: ports.clock,
	};

	/**
	 * Runs `work` on the project the scope names, reached from any worktree of its repository (ADR 0008). A read
	 * carries the warning of a paused project; the outcome names the worktree it ran in.
	 */
	const inProject = async <T>(
		scope: Scope,
		mode: "read" | "write",
		work: (project: ProjectDetail) => Promise<Outcome<T>>,
	): Promise<Outcome<T>> => {
		// One answer per folder for this command's resolution and read warning; a write asks again under its lock.
		const git = onceEach(reader.git);
		const resolved = await resolveProject(scope, await loadProjects(reader), reader.content, git);
		if (!resolved.ok) return resolved;
		const project = resolved.value;
		const warnings: Diagnostic[] =
			mode === "read" && project.state !== "missing" ? await readWarnings(git, project) : [];
		return decorate(await work(project), warnings, resolved.worktree);
	};

	const claim =
		(operation: ClaimOperation) =>
		({ scope, ...request }: ClaimRequest): Promise<Outcome<IssueClaim>> =>
			guard(() => {
				const run = (project: ProjectDetail): Promise<Outcome<IssueClaim>> =>
					runClaim(ports, project, operation, { scope, ...request });
				switch (operation) {
					// Releasing only ends the caller's own claim: no lock, and a paused project allows it (ADR 0008).
					case "release":
						return inProject(scope, "read", run);
					// Revoking ends anyone's claim: under the project lock, so a fenced write in flight lands first (SHIP-39).
					case "revoke":
						return inProject(scope, "read", (project) =>
							ports.locks.withProjectLock(project.uid, () => run(project)),
						);
					// A renewal keeps the caller's own claim: no owner changes, so no lock beyond recording a home branch.
					case "renew":
						return inProject(scope, "write", async (project) => {
							const gate = await gateWrite(ports, project, ports.locks);
							if (!gate.ok) return gate;
							return decorate(await run(project), gate.value, undefined);
						});
					// A claim may grant the issue to a new owner: under the project lock, like a write, so a fenced write's
					// check and its rename never interleave with a change of owner (SHIP-39).
					case "claim":
						return inProject(scope, "write", (project) =>
							ports.locks.withProjectLock(project.uid, async () => {
								const gate = await gateWrite(ports, project);
								if (!gate.ok) return gate;
								return decorate(await run(project), gate.value, undefined);
							}),
						);
				}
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
		// With the warnings of mounts that list nothing, read from disk only here and in the doc reads (ADR 0010).
		showProject: (scope) =>
			guard(() =>
				inProject(scope, "read", async (project) => {
					if (project.state === "missing") return success(project);
					const mounts = await resolveMounts(reader.content, project);
					return success(
						project,
						mounts.flatMap(({ warning }) => (warning === null ? [] : [warning])),
					);
				}),
			),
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
			guard(() =>
				inProject(scope, "read", (project) => listIssues(reader.content, project, status)),
			),
		showIssue: ({ scope, ref }) =>
			guard(() =>
				inProject(scope, "read", (project) => showIssue(reader.content, claims, project, ref)),
			),
		// The one write to issue files: it gets the writer and the project locks, and checks the branch under the lock.
		editIssue: ({ scope, ...edit }) =>
			guard(() => inProject(scope, "write", (project) => editIssue(ports, project, edit))),
		// The one write that adds an issue file: the writer, the project locks, the clock and new UIDs.
		createIssue: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => createIssue(ports, project, input))),
		// Claims change only the runtime store, in one transaction each; reads of them never write (SHIP-37).
		claimIssue: claim("claim"),
		renewClaim: claim("renew"),
		releaseClaim: claim("release"),
		revokeClaim: claim("revoke"),
		// Moves the project to its next claim epoch under its lock; a paused project allows it, as it only ends claims.
		resetClaims: ({ scope, actor }) =>
			guard(() =>
				inProject(scope, "read", (project) =>
					ports.locks.withProjectLock(project.uid, () => resetClaims(ports, project, { actor })),
				),
			),
		// Documents are read through the reader only: listing and showing never write (SHIP-45, ADR 0010).
		listDocs: ({ scope, mount }) =>
			guard(() => inProject(scope, "read", (project) => listDocs(reader.content, project, mount))),
		showDoc: ({ scope, path }) =>
			guard(() => inProject(scope, "read", (project) => showDoc(reader.content, project, path))),
		// The two writes to the descriptor: the writer, the project lock, the branch gate and the journal.
		mountDocs: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => mountDocs(ports, project, input))),
		unmountDocs: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => unmountDocs(ports, project, input))),
	};
}

interface Readers {
	readonly content: ContentReader;
	readonly registry: RegistryReader;
	readonly git: GitReader;
}

/** Every registered project as it is on disk now, sorted by key, then path. */
async function loadProjects({
	content,
	registry,
}: Pick<Readers, "content" | "registry">): Promise<ProjectDetail[]> {
	const { entries } = await registry.read();
	const projects = await Promise.all(entries.map((entry) => viewProject(content, entry)));
	return markDuplicateKeys(projects).sort(
		(a, b) =>
			(a.key ?? "\u{10FFFF}").localeCompare(b.key ?? "\u{10FFFF}", "en") ||
			a.path.localeCompare(b.path, "en"),
	);
}

/** A Git reader that asks Git once per folder. */
function onceEach(git: GitReader): GitReader {
	const seen = new Map<string, Promise<GitRead>>();
	return {
		inspect(folder) {
			let read = seen.get(folder);
			if (read === undefined) {
				read = git.inspect(folder);
				seen.set(folder, read);
			}
			return read;
		},
	};
}

/** Turns a port's expected failure into its error, and anything else into `internal`. */
async function guard<T>(run: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
	try {
		return await run();
	} catch (error) {
		return caught(error);
	}
}
