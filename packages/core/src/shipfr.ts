import type {
	Diagnostic,
	IssueClaim,
	Outcome,
	ProjectDetail,
	Scope,
	ShipfrApi,
} from "@shipfr/contracts";
import { addProject } from "./add-project.ts";
import { addAgent, listAgents, removeAgent, showAgent } from "./agents.ts";
import { type ClaimOperation, type ClaimRequest, parseRequest, resetClaims } from "./claims.ts";
import { issueContext } from "./context.ts";
import { createIssue } from "./create-issue.ts";
import { listDocs, resolveMounts, showDoc } from "./docs.ts";
import { editIssue } from "./edit-issue.ts";
import { postHandoff, postProgress } from "./execution-posts.ts";
import { listExecutions, showExecution } from "./execution-reads.ts";
import { resumeExecution } from "./execution-resume.ts";
import { claimAndRecord, findTarget, startExecution } from "./execution-writes.ts";
import { indexStatus, rebuildIndex } from "./index-admin.ts";
import { listIssues, showIssue } from "./issues.ts";
import { mountDocs, unmountDocs } from "./mount-docs.ts";
import { claimNext, peekNext } from "./next.ts";
import { caught, failure, success } from "./outcome.ts";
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
import { readyIssues } from "./ready.ts";
import { relocateProject } from "./relocate-project.ts";
import { resolveProject } from "./scope.ts";
import { checkSearchInput, type SearchScope, search } from "./search.ts";
import { submitIssue } from "./submit.ts";
import { showWorkflow, useWorkflow, validateWorkflow } from "./use-workflow.ts";
import { decorate, gateWrite, readWarnings } from "./worktree.ts";
import { checkProjectReadable } from "./writable.ts";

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
		({
			scope,
			...request
		}: ClaimRequest & { readonly start?: boolean }): Promise<Outcome<IssueClaim>> =>
			guard(() => {
				if (request.start !== undefined && typeof request.start !== "boolean") {
					return Promise.resolve(
						failure("invalid_input", "start must be true or false.", {
							details: { field: "start" },
						}),
					);
				}
				const start = request.start === true;
				if (start && operation !== "claim") {
					return Promise.resolve(
						failure(
							"invalid_input",
							"start goes with a claim: renew, release and revoke open no execution.",
							{
								details: { field: "start" },
							},
						),
					);
				}
				// The call, and with `files` the execution files it ends or opens (ADR 0014), under the journal.
				const run = async (
					project: ProjectDetail,
					files: boolean,
				): Promise<Outcome<IssueClaim>> => {
					const asked = parseRequest(operation, request);
					if (!asked.ok) return asked;
					const target = await findTarget(ports.content, project, request.ref, "Claim");
					if (!target.ok) return target;
					return claimAndRecord(ports, project, operation, asked.value, target.value, {
						start,
						files,
					});
				};
				switch (operation) {
					// Releasing only ends the caller's own claim, and a paused project allows it (ADR 0008); under the project
					// lock, since it writes the `## Ended` entry of the execution it ends, when the project can be written.
					// Revoking ends anyone's claim: under the project lock, so a fenced write in flight lands first (SHIP-39).
					case "release":
					case "revoke":
						return inProject(scope, "read", (project) =>
							ports.locks.withProjectLock(project.uid, async () => {
								const gate = await gateWrite(ports, project);
								return decorate(await run(project, gate.ok), gate.ok ? gate.value : [], undefined);
							}),
						);
					// A renewal keeps the caller's own claim: no owner changes, so no lock beyond recording a home branch.
					case "renew":
						return inProject(scope, "write", async (project) => {
							const gate = await gateWrite(ports, project, ports.locks);
							if (!gate.ok) return gate;
							return decorate(await run(project, false), gate.value, undefined);
						});
					// A claim may grant the issue to a new owner: under the project lock, like a write, so a fenced write's
					// check and its rename never interleave with a change of owner (SHIP-39).
					case "claim":
						return inProject(scope, "write", (project) =>
							ports.locks.withProjectLock(project.uid, async () => {
								const gate = await gateWrite(ports, project);
								if (!gate.ok) return gate;
								return decorate(await run(project, true), gate.value, undefined);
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
		listIssues: ({ scope, ...ask }) =>
			guard(() =>
				inProject(scope, "read", (project) => listIssues(reader.content, claims, project, ask)),
			),
		showIssue: ({ scope, ref }) =>
			guard(() =>
				inProject(scope, "read", (project) => showIssue(reader.content, claims, project, ref)),
			),
		// The context pack (ADR 0015): only the files it names, and the runtime store read-only; never the search index.
		issueContext: ({ scope, ...ask }) =>
			guard(() =>
				inProject(scope, "read", (project) =>
					issueContext({ content: reader.content, claims }, project, ask),
				),
			),
		// Reads the issue files and the live claims in one read-only pass: never a project file or the runtime store.
		readyIssues: ({ scope, ...ask }) =>
			guard(() =>
				inProject(scope, "read", (project) => readyIssues(reader.content, claims, project, ask)),
			),
		// Without claim, reads as readyIssues does. With it, the pick and the claim happen under the project lock, like
		// `issue claim`, so a paused project refuses it and two callers never get the same issue (ADR 0013).
		nextIssue: ({ scope, ...ask }) =>
			guard(() =>
				ask.claim === true
					? inProject(scope, "write", (project) =>
							ports.locks.withProjectLock(project.uid, async () => {
								const gate = await gateWrite(ports, project);
								if (!gate.ok) return gate;
								return decorate(await claimNext(ports, project, ask), gate.value, undefined);
							}),
						)
					: inProject(scope, "read", (project) => peekNext(reader.content, claims, project, ask)),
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
		listDocs: ({ scope, ...ask }) =>
			guard(() => inProject(scope, "read", (project) => listDocs(reader.content, project, ask))),
		// Its linked issues come from the index's read only, and from the issue files it doesn't hold as they are now.
		showDoc: ({ scope, path }) =>
			guard(() =>
				inProject(scope, "read", (project) =>
					showDoc({ content: reader.content, index: ports.index }, project, path),
				),
			),
		// The two writes to the descriptor: the writer, the project lock, the branch gate and the journal.
		mountDocs: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => mountDocs(ports, project, input))),
		unmountDocs: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => unmountDocs(ports, project, input))),
		// Writes only the derived index (ADR 0011): the reader, the index and the clock, never a writer (SHIP-45).
		search: (input) =>
			guard(async () => {
				const checked = checkSearchInput(input);
				if (!checked.ok) return checked;
				const git = onceEach(reader.git);
				const projects = await loadProjects(reader);
				const everyProject: SearchScope = {
					kind: "workspace",
					projects,
					registered: projects.map((project) => project.uid),
				};
				let scope: SearchScope = everyProject;
				let worktree: string | undefined;
				if (input.all !== true) {
					const resolved = await resolveProject(input.scope, projects, reader.content, git);
					if (resolved.ok) {
						const project = resolved.value;
						const readable = checkProjectReadable(project);
						if (!readable.ok) return readable;
						scope = { kind: "project", projects: [project] };
						worktree = resolved.worktree;
					} else if (
						!(resolved.error.code === "scope.no_project" && input.scope.project === undefined)
					) {
						// A folder in no project searches every project; anything else is the usual error.
						return resolved;
					}
				}
				const warnings = (
					await Promise.all(
						scope.projects
							.filter((project) => project.state !== "missing")
							.map((project) => readWarnings(git, project)),
					)
				).flat();
				const found = await search(
					{ content: reader.content, index: ports.index, clock: ports.clock },
					scope,
					input,
				);
				return decorate(found, warnings, worktree);
			}),
		// The workflow is read from the registered checkout, never written by these two (ADR 0012).
		showWorkflow: ({ scope }) =>
			guard(() => inProject(scope, "read", (project) => showWorkflow(reader.content, project))),
		validateWorkflow: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "read", (project) => validateWorkflow(reader.content, project, input)),
			),
		// The third write to the descriptor: the writer, the project lock, the branch gate and the journal.
		useWorkflow: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => useWorkflow(ports, project, input))),
		// Inspects the index and compares stamps; writes nothing, not even the index.
		indexStatus: ({ scope }) =>
			guard(async () => {
				const chosen = await chosenProjects(scope);
				if (!chosen.ok) return chosen;
				return indexStatus({ content: reader.content, index: ports.index }, chosen.value);
			}),
		rebuildIndex: ({ scope }) =>
			guard(async () => {
				const chosen = await chosenProjects(scope);
				if (!chosen.ok) return chosen;
				return rebuildIndex(
					{ content: reader.content, index: ports.index, clock: ports.clock },
					chosen.value,
					scope.project !== undefined,
				);
			}),
		// The user's profiles (ADR 0014): `agents.json` in the data folder, under its own lock; no project is touched.
		listAgents: () => guard(() => listAgents(ports.agents)),
		showAgent: (input) => guard(() => showAgent(ports.agents, input)),
		addAgent: (input) => guard(() => addAgent(ports, input)),
		removeAgent: (input) => guard(() => removeAgent(ports.agents, input)),
		// Claims (or renews) and opens an execution under the project lock, like `issue claim` (ADR 0014).
		startExecution: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) =>
					ports.locks.withProjectLock(project.uid, async () => {
						const gate = await gateWrite(ports, project);
						if (!gate.ok) return gate;
						return decorate(await startExecution(ports, project, input), gate.value, undefined);
					}),
				),
			),
		// Execution files and one read-only pass over the runtime store; nothing is written (SHIP-45).
		listExecutions: ({ scope, ...ask }) =>
			guard(() =>
				inProject(scope, "read", (project) =>
					listExecutions({ content: reader.content, claims }, project, ask),
				),
			),
		showExecution: ({ scope, ...ask }) =>
			guard(() =>
				inProject(scope, "read", (project) =>
					showExecution({ content: reader.content, claims }, project, ask),
				),
			),
		// Takes over a live execution and its claim at the next generation, under the project lock (ADR 0014).
		resumeExecution: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) =>
					ports.locks.withProjectLock(project.uid, async () => {
						const gate = await gateWrite(ports, project);
						if (!gate.ok) return gate;
						return decorate(await resumeExecution(ports, project, input), gate.value, undefined);
					}),
				),
			),
		// Appends under the project lock and the caller's live claim, which it renews (ADR 0014, calls 6 and 9).
		postProgress: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) =>
					ports.locks.withProjectLock(project.uid, async () => {
						const gate = await gateWrite(ports, project);
						if (!gate.ok) return gate;
						return decorate(await postProgress(ports, project, input), gate.value, undefined);
					}),
				),
			),
		postHandoff: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) =>
					ports.locks.withProjectLock(project.uid, async () => {
						const gate = await gateWrite(ports, project);
						if (!gate.ok) return gate;
						return decorate(await postHandoff(ports, project, input), gate.value, undefined);
					}),
				),
			),
		// Moves the issue, then records the execution, then ends it and releases the claim (ADR 0014, call 10).
		submitIssue: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) =>
					ports.locks.withProjectLock(project.uid, async () => {
						const gate = await gateWrite(ports, project);
						if (!gate.ok) return gate;
						return decorate(await submitIssue(ports, project, input), gate.value, undefined);
					}),
				),
			),
	};

	/** The project `--project` names, or every registered project. */
	async function chosenProjects(scope: Scope): Promise<Outcome<readonly ProjectDetail[]>> {
		const projects = await loadProjects(reader);
		if (scope.project === undefined) return success(projects);
		const resolved = await resolveProject(scope, projects, reader.content, onceEach(reader.git));
		return resolved.ok ? success([resolved.value]) : resolved;
	}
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
