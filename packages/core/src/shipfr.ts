import {
	type ArchiveExporter,
	type ArchiveProjectInput,
	type BacklogImportResult,
	type BackupCreated,
	type BackupRestorer,
	type BackupWriter,
	type BindingRoute,
	type BundleImportResult,
	COMMENTS_LIMIT_MAX,
	type CommentView,
	type Diagnostic,
	type ExecutionRunner,
	type ExecutionWorkspaceInput,
	IMPORT_FILE_READERS,
	type ImageReader,
	type IssueClaim,
	type Outcome,
	type ProjectArchiveResult,
	type ProjectDetail,
	type Scope,
	SECRET_WRITE_METHODS,
	type ShipfrApi,
	type SiteExporter,
	type WriteBackupInput,
} from "@shipfr/contracts";
import { type ActivityScope, checkActivityInput, listActivity } from "./activity.ts";
import { addProject } from "./add-project.ts";
import { addAgent, listAgents, removeAgent, showAgent } from "./agents.ts";
import { appendDoc } from "./append-doc.ts";
import {
	type ArchiveChange,
	changeArchive,
	checkActor,
	checkRef,
	unregisterProject,
} from "./archive-project.ts";
import { createBackup, listBackups } from "./backup.ts";
import { bindRepository, unbindRepository } from "./bind-repository.ts";
import { bulkEditIssues } from "./bulk-edit.ts";
import { checkImportBundle } from "./bundle-check.ts";
import {
	type ClaimOperation,
	type ClaimRequest,
	liveClaimsAcross,
	parseRequest,
	resetClaims,
} from "./claims.ts";
import { listComments } from "./comment-reads.ts";
import { addComment } from "./comment-writes.ts";
import { issueContext } from "./context.ts";
import { controlNotices, withNotices } from "./control-notices.ts";
import { listControls, showControl } from "./control-reads.ts";
import { ackControl, cancelExecution, releaseControl, retryExecution } from "./control-writes.ts";
import { detachCheckout } from "./copies.ts";
import { createIssue } from "./create-issue.ts";
import { createProject } from "./create-project.ts";
import { listCycles, showCycle } from "./cycle-views.ts";
import { createCycle, editCycle, moveUnfinished } from "./cycle-writes.ts";
import { collectDiagnostics } from "./diagnostics.ts";
import { type DispatchAsk, parseDispatch } from "./dispatch.ts";
import { keptOutOf, listDocs, resolveMounts, showDoc } from "./docs.ts";
import { editIssue } from "./edit-issue.ts";
import { listEpics, showEpic } from "./epic-views.ts";
import { createEpic, editEpic } from "./epic-writes.ts";
import { attributed } from "./events.ts";
import { listEvidence } from "./evidence-reads.ts";
import { addEvidence } from "./evidence-writes.ts";
import {
	machinePlaceOf,
	type PlaceRead,
	parseRunner,
	readPlace,
	workspaceEntry,
} from "./execution-places.ts";
import { postHandoff, postProgress } from "./execution-posts.ts";
import { listExecutions, showExecution } from "./execution-reads.ts";
import { resumeExecution } from "./execution-resume.ts";
import { claimAndRecord, findTarget, type Opening, startExecution } from "./execution-writes.ts";
import { exportArchive } from "./export-archive.ts";
import { exportBundle } from "./export-bundle.ts";
import { exportSite } from "./export-site.ts";
import { listGitLinks } from "./git-link-reads.ts";
import { addGitLink } from "./git-link-writes.ts";
import { checkHealth } from "./health.ts";
import { inHome, locateHome, resolveHome, setHome, showHome } from "./home.ts";
import { readImage } from "./images.ts";
import { applyBacklogImport, importBacklogDryRun } from "./import-apply.ts";
import {
	applyBundleImport,
	bundleDryRun,
	initBundleImport,
	verifyBundleImport,
} from "./import-bundle.ts";
import { applyLeftOut, leftOutDryRun } from "./import-left-out.ts";
import { verifyBacklogImport } from "./import-verify.ts";
import { indexStatus, rebuildIndex } from "./index-admin.ts";
import { listIssues, showIssue } from "./issues.ts";
import { limitsOf, setSettings, showSettings } from "./limits.ts";
import { saysLinkOut } from "./link-out.ts";
import { listDocLinks } from "./link-problems.ts";
import { listMilestones, showMilestone } from "./milestone-views.ts";
import { createMilestone, editMilestone } from "./milestone-writes.ts";
import { mountDocs, unmountDocs } from "./mount-docs.ts";
import { claimNext, peekNext } from "./next.ts";
import { caught, failure, success } from "./outcome.ts";
import { pathsOf } from "./paths.ts";
import {
	type ClaimReader,
	type Clock,
	type ContentReader,
	type GitRead,
	type GitReader,
	PortFailure,
	type Ports,
	type RegistryReader,
} from "./ports.ts";
import { projectHome } from "./project-home.ts";
import { markDuplicateKeys, summarize, viewProject } from "./project-view.ts";
import { pruneProject } from "./prune.ts";
import { rankIssue } from "./rank-issue.ts";
import { rankMilestone } from "./rank-milestone.ts";
import { readyIssues } from "./ready.ts";
import { listReleases, releaseChangelog, releaseNotes, showRelease } from "./release-views.ts";
import { createRelease, editRelease } from "./release-writes.ts";
import { relocateProject } from "./relocate-project.ts";
import { renameDoc } from "./rename-doc.ts";
import { bindingsNow, withFolders } from "./repositories.ts";
import { listRequests, showRequest } from "./request-reads.ts";
import { answerRequest, askRequest, withdrawRequest } from "./request-writes.ts";
import { type RestorePorts, restoreBackup } from "./restore.ts";
import { listReviews } from "./review-reads.ts";
import { reviewPlan } from "./review-writes.ts";
import { resolveProject } from "./scope.ts";
import { checkSearchInput, type SearchScope, search } from "./search.ts";
import { secretPolicy, underPolicy, withAllowed } from "./secret-writes.ts";
import { submitIssue } from "./submit.ts";
import { wholeSeconds } from "./time.ts";
import { trustBackupKey } from "./trust-key.ts";
import { upgradeNote, upgradeProject } from "./upgrade.ts";
import { showWorkflow, useWorkflow, validateWorkflow } from "./use-workflow.ts";
import { listViews, showView } from "./view-reads.ts";
import { editView, removeView, saveView } from "./view-writes.ts";
import { decorate, gateWrite, readWarnings, withGate, withWriteLock } from "./worktree.ts";
import { archivedError, checkProjectReadable } from "./writable.ts";
import { createDoc, updateDoc } from "./write-docs.ts";

/** ShipFR in-process, and the image reader the service's image route uses (SHIP-305.3). */
export type Shipfr = ShipfrApi &
	ImageReader &
	ArchiveExporter &
	SiteExporter &
	BackupWriter &
	BackupRestorer;

/** ShipFR in-process: every operation over the given ports, with the same results a remote client will return. */
/** A start's checked runner, place and dispatch (ADR 0030), before the project lock. */
interface Prepared {
	readonly runner: ExecutionRunner | null;
	readonly place: PlaceRead;
	readonly dispatch: DispatchAsk;
}

export function createShipfr(ports: Ports): Shipfr {
	const shipfr = buildShipfr(ports);
	const secured: Record<string, unknown> = {};
	// Each method that writes text to a project file runs under its own call's secret policy (ADR 0033).
	for (const name of SECRET_WRITE_METHODS) {
		secured[name] = async (input: Record<string, unknown>): Promise<Outcome<unknown>> => {
			const plain = shipfr[name] as (input: unknown) => Promise<Outcome<unknown>>;
			// An input that isn't an object is the method's own to refuse.
			if (typeof input !== "object" || input === null) return plain(input);
			const policy = secretPolicy(ports, input);
			if (!policy.ok) return policy;
			const { allow_secret: _allow, ...rest } = input;
			// The method over ports under this call's policy: cheap to build, and nothing in it outlives the call.
			const method = buildShipfr(underPolicy(ports, policy.value))[name] as (
				input: unknown,
			) => Promise<Outcome<unknown>>;
			return withAllowed(await method(rest), policy.value);
		};
	}
	return { ...shipfr, ...(secured as Partial<Shipfr>) };
}

function buildShipfr(ports: Ports): Shipfr {
	// Read operations get only the reading half of each port, so they can't write (SHIP-45).
	const reader: Readers = { content: ports.content, registry: ports.registry, git: ports.git };
	// What an import's dry run says of a secret, as the import would (ADR 0033).
	const secretReaders = {
		...(ports.secrets === undefined ? {} : { secrets: ports.secrets }),
		...(ports.credentials === undefined ? {} : { credentials: ports.credentials }),
	};
	const claims: { reader: ClaimReader; clock: Clock } = {
		reader: ports.runtime,
		clock: ports.clock,
	};
	/** A holder's call on an issue, with a warning for each unanswered control on its live attempt (ADR 0030). */
	const noticed = async <T extends { readonly issue: { readonly uid: string | null } }>(
		project: ProjectDetail,
		holder: unknown,
		outcome: Outcome<T>,
	): Promise<Outcome<T>> =>
		outcome.ok
			? withNotices(
					outcome,
					await controlNotices(
						{ content: reader.content, reader: claims.reader, seals: ports.seals },
						project,
						outcome.value.issue.uid,
						holder,
					),
				)
			: outcome;
	/**
	 * A start's runner, place, dispatch key and `retry_of` (ADR 0030), before the project lock: each checked, and the
	 * checkout read in `folder` (else the caller's folder) unless a workspace is told. Without `start` none of them may
	 * be given.
	 */
	const prepareStart = async (
		input: {
			readonly runner?: unknown;
			readonly workspace?: unknown;
			readonly folder?: unknown;
			readonly dispatch_key?: unknown;
			readonly retry_of?: unknown;
		},
		cwd: string,
		start: boolean,
	): Promise<Outcome<Prepared>> => {
		if (!start) {
			for (const field of ["runner", "workspace", "folder", "dispatch_key", "retry_of"] as const) {
				if (input[field] !== undefined) {
					return failure(
						"invalid_input",
						`${field} goes with start: it describes the execution a start opens.`,
						{
							details: { field },
						},
					);
				}
			}
			return success({
				runner: null,
				place: { kind: "none", warnings: [] },
				dispatch: { dispatchKey: null, retryOf: null },
			});
		}
		const runner = parseRunner(input.runner);
		if (!runner.ok) return runner;
		const dispatch = parseDispatch(input);
		if (!dispatch.ok) return dispatch;
		const place = await readPlace(ports.git, pathsOf(ports.content), cwd, {
			workspace: input.workspace as ExecutionWorkspaceInput | undefined,
			folder: input.folder as string | undefined,
			read: "always",
		});
		if (!place.ok) return place;
		return success({ runner: runner.value, place: place.value, dispatch: dispatch.value });
	};
	/** The opening a prepared start gives, under the project lock: its Workspace 1 entry built against the project. */
	const openingOf = (project: ProjectDetail, prepared: Prepared): Outcome<Opening> => {
		const workspace = workspaceEntry(prepared.place, project, 1, wholeSeconds(ports.clock.now()));
		if (!workspace.ok) return workspace;
		return success(
			{
				runner: prepared.runner,
				workspace: workspace.value,
				dispatchKey: prepared.dispatch.dispatchKey,
				retryOf: prepared.dispatch.retryOf,
				machine: workspace.value === null ? null : machinePlaceOf(prepared.place),
			},
			prepared.place.warnings,
		);
	};
	/** A post's or submit's place (ADR 0030), before the project lock. */
	const placeOf = (
		input: { readonly workspace?: unknown; readonly folder?: unknown; readonly checkout?: unknown },
		cwd: string,
		read: "always" | "checkout",
	): Promise<Outcome<PlaceRead>> =>
		readPlace(ports.git, pathsOf(ports.content), cwd, {
			workspace: input.workspace as ExecutionWorkspaceInput | undefined,
			folder: input.folder as string | undefined,
			checkout: input.checkout as boolean | undefined,
			read,
		});

	/**
	 * Runs `work` on the project the scope names, reached from any worktree of its repository (ADR 0008). A read
	 * carries the warning of a paused project; the outcome names the worktree it ran in.
	 */
	const inProject = async <T>(
		scope: Scope,
		mode: "read" | "write",
		/** `atHome`: the registered checkout isn't known to be off its home branch (a read only). */
		work: (project: ProjectDetail, atHome: boolean) => Promise<Outcome<T>>,
		/** ShipFR's live credentials, for a show that warns of them in the descriptor (ADR 0033). */
		credentials: readonly string[] = [],
	): Promise<Outcome<T>> => {
		// One answer per folder for this command's resolution and read warning; a write asks again under its lock.
		const git = onceEach(reader.git);
		const resolved = await resolveProject(
			scope,
			await loadProjects(reader, true, credentials),
			reader.content,
			git,
		);
		if (!resolved.ok) return resolved;
		const project = resolved.value;
		// An archived project is read, never written or claimed (ADR 0013); each write checks again under its lock.
		if (mode === "write" && project.state !== "missing" && project.archived_at !== null) {
			return decorate(
				{ ok: false, error: archivedError(project) },
				[],
				resolved.worktree,
				resolved.binding,
				resolved.checkout,
			);
		}
		// A read notes a format upgrade that applies (ADR 0032), and never runs one.
		const warnings: Diagnostic[] =
			mode === "read" && project.state !== "missing"
				? [...(await readWarnings(git, project)), ...(await upgradeNote(ports, project))]
				: [];
		return decorate(
			await work(project, !warnings.some((one) => one.code === "project.branch_switched")),
			warnings,
			resolved.worktree,
			resolved.binding,
			resolved.checkout,
		);
	};

	/**
	 * A project write as `actor` names it (ADR 0024): checked as an archive's actor is, then named on each change the
	 * write publishes, so its event and activity entry say who. It stays out of the write's own input, so an
	 * idempotency key's comparison never sees it.
	 */
	const as = async <T>(
		actor: string | undefined,
		write: (ports: Ports) => Promise<Outcome<T>>,
	): Promise<Outcome<T>> => {
		const checked = checkActor(actor);
		if (!checked.ok) return checked;
		return write(checked.value === null ? ports : attributed(ports, { actor: checked.value }));
	};

	const claim =
		(operation: ClaimOperation) =>
		({
			scope,
			...request
		}: ClaimRequest & {
			readonly start?: boolean;
			readonly runner?: unknown;
			readonly workspace?: unknown;
			readonly folder?: unknown;
			readonly dispatch_key?: unknown;
			readonly retry_of?: unknown;
			readonly control?: unknown;
		}): Promise<Outcome<IssueClaim>> =>
			guard(() => {
				if (request.start !== undefined && typeof request.start !== "boolean") {
					return Promise.resolve(
						failure("invalid_input", "start must be true or false.", {
							details: { field: "start" },
						}),
					);
				}
				const start = request.start === true;
				if (request.control !== undefined && operation !== "release") {
					return Promise.resolve(
						failure("invalid_input", "control goes with a release: the control it answers.", {
							details: { field: "control" },
						}),
					);
				}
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
					opening: Opening | null = null,
				): Promise<Outcome<IssueClaim>> => {
					const {
						runner: _runner,
						workspace: _workspace,
						folder: _folder,
						dispatch_key: _key,
						retry_of: _retry,
						control: _control,
						...rest
					} = request;
					const asked = parseRequest(operation, rest);
					if (!asked.ok) return asked;
					const target = await findTarget(ports.content, project, request.ref, "Claim");
					if (!target.ok) return target;
					// A release that answers a control names it in the ended attempt's `## Ended` entry (ADR 0030).
					const control =
						request.control === undefined
							? null
							: await releaseControl(ports, project, target.value, request.control);
					if (control !== null && !control.ok) return control;
					const claimed = await claimAndRecord(
						ports,
						project,
						operation,
						asked.value,
						target.value,
						{
							start,
							files,
							...(opening === null ? {} : { opening }),
							...(control === null ? {} : { control: control.value }),
						},
					);
					// A holder hears of a control on its attempt on its next claim or renewal (ADR 0030).
					return operation === "claim" || operation === "renew"
						? noticed(project, request.holder, claimed)
						: claimed;
				};
				switch (operation) {
					// Releasing only ends the caller's own claim, and a paused project allows it (ADR 0008); under the project
					// lock, since it writes the `## Ended` entry of the execution it ends, when the project can be written.
					// Revoking ends anyone's claim: under the project lock, so a fenced write in flight lands first (SHIP-39).
					case "release":
					case "revoke":
						return inProject(scope, "read", (project) =>
							withGate(ports, project, async (check) => {
								const gate = await check();
								// A control is answered in the ended attempt's file, which a paused project doesn't write: the release
								// is refused rather than dropping the fact, and works without --control (ADR 0008, ADR 0030).
								if (!gate.ok && request.control !== undefined) {
									return failure(
										gate.error.code,
										`${gate.error.message} A release that names a control records it in the attempt's file, so it can't name one now; nothing was released.`,
										{
											hint: "Release without --control to end the claim now: a cancel is done once its attempt ends anyway.",
											details: { ...gate.error.details, field: "control" },
										},
									);
								}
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
						return inProject(scope, "write", async (project) => {
							const prepared = await prepareStart(request, scope.cwd, start);
							if (!prepared.ok) return prepared;
							return withWriteLock(ports, project, async (gate) => {
								const opening = openingOf(project, prepared.value);
								if (!opening.ok) return opening;
								return decorate(
									await run(project, true, start ? opening.value : null),
									[...gate.value, ...opening.warnings],
									undefined,
								);
							});
						});
				}
			});
	return {
		addProject: ({ actor, ...input }) => guard(() => as(actor, (by) => addProject(by, input))),
		// Writes only the registry, under the project's lock and then the registry's.
		relocateProject: ({ actor, ...input }) =>
			guard(() => as(actor, (by) => relocateProject(by, input))),
		// Writes only the registry: one checkout leaves the entry (ADR 0034).
		detachCheckout: ({ actor, ...input }) =>
			guard(() => as(actor, (by) => detachCheckout(by, input))),
		// Archiving, unarchiving and unregistering write only the registry, under the project's lock (ADR 0013).
		archiveProject: (input) => guard(() => archiving(input, "archive")),
		unarchiveProject: (input) => guard(() => archiving(input, "unarchive")),
		unregisterProject: (input) =>
			guard(async () => {
				const actor = checkActor(input?.actor);
				if (!actor.ok) return actor;
				const named = await namedProject(input);
				return named.ok ? unregisterProject(ports, named.value, actor.value) : named;
			}),
		// The descriptor's item under the project lock, then this machine's half under the registry lock (ADR 0016).
		bindRepository: ({ actor, ...input }) =>
			guard(async () => {
				const folder = await reader.content.resolveDirectory(input.cwd, input.path ?? ".");
				if (folder === null) {
					return failure("invalid_input", `There is no folder at ${input.path ?? input.cwd}.`, {
						details: { reason: "path", path: input.path ?? input.cwd },
					});
				}
				const git = onceEach(reader.git);
				const here = await git.inspect(folder);
				if (here.kind === "none") {
					return failure(
						"binding.not_a_repository",
						`${folder} is not in a Git work tree, so there is no repository to bind.`,
						{
							hint: "Run `shipfr project bind` inside a clone or worktree of the repository.",
							details: { path: folder },
						},
					);
				}
				if (here.kind === "unavailable") {
					return failure("store.git_unavailable", `Git can't be run: ${here.message}.`, {
						hint: "Make `git` runnable (install it or fix PATH) and try again.",
						details: { path: folder },
					});
				}
				const projects = await loadProjects(reader);
				const scope: Scope =
					input.project === undefined
						? { cwd: folder }
						: { cwd: input.cwd, project: input.project };
				const resolved = await resolveProject(scope, projects, reader.content, git);
				if (!resolved.ok) {
					if (resolved.error.code !== "scope.no_project" || input.project !== undefined) {
						return resolved;
					}
					return failure(
						"scope.no_project",
						`${folder} is in no project yet: name the one to bind it to.`,
						{
							hint: "Pass --project with the project's key, such as `shipfr project bind --project SHIP`.",
							details: { cwd: input.cwd },
						},
					);
				}
				return as(actor, (by) => bindRepository(by, resolved.value, projects, input, here));
			}),
		unbindRepository: ({ cwd, project, actor, ...input }) =>
			guard(() =>
				inProject(project === undefined ? { cwd } : { cwd, project }, "write", (found) =>
					as(actor, (by) => unbindRepository(by, found, input)),
				),
			),
		// Writes the home's new folder, then the registry (ADR 0016).
		createProject: (input) => guard(() => createProject(ports, input)),
		home: () => guard(() => showHome({ ...reader, home: ports.home })),
		setHome: (input) => guard(() => setHome(ports, input)),
		// Each project with where it lives: directly in the home, or in a folder of its own (ADR 0016).
		listProjects: () =>
			guard(async () => {
				const located = await locateHome({ ...reader, home: ports.home });
				if (!located.ok) return located;
				const { location, listing } = located.value;
				const projects = await loadProjects(reader);
				return success({
					projects: projects.map((project) => ({
						...summarize(project),
						location: inHome(listing.real, project.path) ? ("home" as const) : ("folder" as const),
					})),
					home: location,
				});
			}),
		// With the warnings of mounts that list nothing, read from disk only here and in the doc reads (ADR 0010).
		showProject: (scope) =>
			guard(() =>
				inProject(
					scope,
					"read",
					async (project) => {
						if (project.state === "missing") return success(project);
						const mounts = await resolveMounts(reader.content, project);
						// A binding whose repository is gone from this machine is stale (ADR 0016), read from disk only here.
						// So is whether each bound folder is there; both waits are bounded (SHIP-418).
						const [{ gone }, repositories] = await Promise.all([
							bindingsNow(reader.content, project),
							withFolders(reader.content, project.repositories ?? []),
						]);
						const shown =
							project.repositories === undefined ? project : { ...project, repositories };
						return success(shown, [
							...mounts.flatMap(({ warning }) => (warning === null ? [] : [warning])),
							...gone,
						]);
					},
					// ShipFR's live credentials written outside it (ADR 0033): warned in the descriptor's view.
					ports.credentials?.live() ?? [],
				),
			),
		workspace: () =>
			guard(async () => {
				const { dataFolder, registryPath } = reader.registry.location;
				const snapshot = await reader.registry.read();
				const home = resolveHome(ports.home, snapshot);
				if (!home.ok) return home;
				return success({
					data_folder: dataFolder,
					registry_path: registryPath,
					registry_exists: snapshot.exists,
					project_count: snapshot.entries.length,
					home: home.value,
				});
			}),
		listIssues: ({ scope, ...ask }) =>
			guard(() =>
				inProject(scope, "read", (project) =>
					listIssues(reader.content, claims, project, ask, ports.registry),
				),
			),
		// The other issues through the lookup (SHIP-300.3): the search index's rows stand in for unchanged files, and
		// the rows of files read here are brought up to date; never a project file or the runtime store.
		showIssue: ({ scope, ref }) =>
			guard(() =>
				inProject(scope, "read", (project, atHome) =>
					showIssue(
						{
							content: reader.content,
							index: ports.index,
							clock: ports.clock,
							seals: ports.seals,
							nameMissing: atHome,
							check: { git: reader.git, folder: scope.cwd },
							registry: ports.registry,
							// ShipFR's live credentials written outside it (ADR 0033): warned in the views it reads.
							credentials: ports.credentials?.live() ?? [],
						},
						claims,
						project,
						ref,
					),
				),
			),
		// The context pack (ADR 0015): only the files it names, and the runtime store read-only; a prerequisite found
		// through the lookup, as issue show's issues are.
		issueContext: ({ scope, ...ask }) =>
			guard(() =>
				inProject(scope, "read", async (project, atHome) =>
					noticed(
						project,
						ask.holder,
						await issueContext(
							{
								content: reader.content,
								index: ports.index,
								claims,
								seals: ports.seals,
								nameMissing: atHome,
								check: { git: reader.git },
								registry: ports.registry,
								credentials: ports.credentials?.live() ?? [],
							},
							project,
							ask,
						),
					),
				),
			),
		// Reads the issue files and the live claims in one read-only pass: never a project file or the runtime store.
		readyIssues: ({ scope, ...ask }) =>
			guard(() =>
				inProject(scope, "read", (project) =>
					readyIssues(reader.content, claims, project, ask, ports.registry),
				),
			),
		// One read of the issue files for all Home shows of a project (SHIP-410.2), and only its open issues' executions.
		projectHome: ({ scope }) =>
			guard(() =>
				inProject(scope, "read", (project) =>
					projectHome({ content: reader.content, claims, registry: ports.registry }, project),
				),
			),
		// Without claim, reads as readyIssues does. With it, the pick and the claim happen under the project lock, like
		// `issue claim`, so a paused project refuses it and two callers never get the same issue (ADR 0013).
		nextIssue: ({ scope, ...ask }) =>
			guard(() =>
				ask.claim === true
					? inProject(scope, "write", async (project) => {
							const prepared = await prepareStart(ask, scope.cwd, ask.start === true);
							if (!prepared.ok) return prepared;
							const {
								runner: _runner,
								workspace: _workspace,
								folder: _folder,
								dispatch_key: _key,
								retry_of: _retry,
								...rest
							} = ask;
							return withWriteLock(ports, project, async (gate) => {
								const opening = openingOf(project, prepared.value);
								if (!opening.ok) return opening;
								return decorate(
									await claimNext(ports, project, rest, opening.value),
									[...gate.value, ...opening.warnings],
									undefined,
								);
							});
						})
					: inProject(scope, "read", (project) =>
							peekNext(reader.content, claims, project, ask, ports.registry),
						),
			),
		// The one write to issue files: it gets the writer and the project locks, and checks the branch under the lock.
		editIssue: ({ scope, ...edit }) =>
			guard(() =>
				inProject(scope, "write", (project) => editIssue(ports, project, edit, scope.project)),
			),
		// Each item is its own issue edit in its own project (ADR 0031), the registry and descriptors read once.
		bulkEditIssues: ({ scope, ...input }) =>
			guard(() => {
				const git = onceEach(reader.git);
				let all: Promise<ProjectDetail[]> | null = null;
				const projects = (): Promise<ProjectDetail[]> => {
					all ??= loadProjects(reader);
					return all;
				};
				return bulkEditIssues(
					{
						content: reader.content,
						projects,
						resolve: async (itemScope) =>
							resolveProject(itemScope, await projects(), reader.content, git),
						edit: (project, edit) => editIssue(ports, project, edit),
						maxItems: limitsOf(ports).bulk_items,
					},
					scope,
					input,
				);
			}),
		// The one write that adds an issue file: the writer, the project locks, the clock and new UIDs.
		// A move in the manual order (ADR 0018): the project lock, the branch gate and the journal, as for an edit.
		rankIssue: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => rankIssue(ports, project, input))),
		createIssue: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => createIssue(ports, project, input))),
		// A comment is a new file in `.shipfr/comments/` (ADR 0021): the writer, the project lock, the branch gate and the
		// journal, as a create; the issue file is never written.
		addComment: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => addComment(ports, project, input))),
		listComments: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "read", (project) => listComments(reader.content, project, input)),
			),
		// A Git link is a new file in `.shipfr/git-links/` (ADR 0028), written as a comment is; nothing asks Git here.
		addGitLink: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) => addGitLink(ports, project, input, scope.cwd)),
			),
		listGitLinks: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "read", (project) =>
					listGitLinks(reader.content, project, input, { git: reader.git, folder: scope.cwd }),
				),
			),
		// A review is a new sealed file in `.shipfr/reviews/` (ADR 0026), written as a comment is; only a person's surface
		// may send one, which the service enforces for its callers and core checks by `via`.
		reviewPlan: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => reviewPlan(ports, project, input))),
		listReviews: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "read", (project, atHome) =>
					listReviews(
						{
							content: reader.content,
							seals: ports.seals,
							runtime: claims.reader,
							nameMissing: atHome,
						},
						project,
						input,
					),
				),
			),
		// Evidence is a new file in `.shipfr/evidence/` (ADR 0026), written as a comment is, its provenance derived here.
		addEvidence: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => addEvidence(ports, project, input))),
		listEvidence: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "read", (project) =>
					listEvidence(
						{ content: reader.content, seals: ports.seals, runtime: claims.reader },
						project,
						input,
					),
				),
			),
		// A request is a new file in `.shipfr/requests/`, and its resolution one beside it, sealed (ADR 0029).
		askRequest: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => askRequest(ports, project, input))),
		showRequest: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "read", (project) =>
					showRequest({ content: reader.content, seals: ports.seals }, project, input),
				),
			),
		listRequests: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "read", (project) =>
					listRequests({ content: reader.content, seals: ports.seals }, project, input),
				),
			),
		answerRequest: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => answerRequest(ports, project, input))),
		withdrawRequest: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => withdrawRequest(ports, project, input))),
		// A control is a new file in `.shipfr/controls/`, and its acknowledgement one beside it (ADR 0030). No control
		// path starts, signals or stops a process: the runner acts on what it reads.
		cancelExecution: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => cancelExecution(ports, project, input))),
		retryExecution: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => retryExecution(ports, project, input))),
		showControl: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "read", (project, atHome) =>
					showControl(
						{ content: reader.content, claims, seals: ports.seals, atHome },
						project,
						input,
					),
				),
			),
		listControls: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "read", (project, atHome) =>
					listControls(
						{
							content: reader.content,
							claims,
							seals: ports.seals,
							atHome,
							// A runner's check-in is the one write a list makes, to the runtime store only (ADR 0030).
							checkIn: (runner, instance, at) =>
								ports.runtime.checkInRunner(project.uid, runner, instance, at),
						},
						project,
						input,
					),
				),
			),
		ackControl: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => ackControl(ports, project, input))),
		// Milestone files and the issues whose progress they derive: read through the reader only (ADR 0017).
		listMilestones: ({ scope }) =>
			guard(() => inProject(scope, "read", (project) => listMilestones(reader.content, project))),
		showMilestone: ({ scope, ref }) =>
			guard(() =>
				inProject(scope, "read", (project) => showMilestone(reader.content, project, ref)),
			),
		// The writes to milestone files: the writer, the project lock, the branch gate and the journal.
		createMilestone: ({ scope, actor, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) =>
					as(actor, (by) => createMilestone(by, project, input)),
				),
			),
		editMilestone: ({ scope, actor, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) =>
					as(actor, (by) => editMilestone(by, project, input, scope.project)),
				),
			),
		rankMilestone: ({ scope, actor, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) =>
					as(actor, (by) => rankMilestone(by, project, input)),
				),
			),
		// Epic files (ADR 0031), read and written as milestone files are.
		listEpics: ({ scope }) =>
			guard(() => inProject(scope, "read", (project) => listEpics(reader.content, project))),
		showEpic: ({ scope, ref }) =>
			guard(() => inProject(scope, "read", (project) => showEpic(reader.content, project, ref))),
		createEpic: ({ scope, actor, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) => as(actor, (by) => createEpic(by, project, input))),
			),
		editEpic: ({ scope, actor, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) =>
					as(actor, (by) => editEpic(by, project, input, scope.project)),
				),
			),
		// Cycle files (ADR 0031), read and written as epic files are; a cycle's phase comes from the clock's local date.
		listCycles: ({ scope }) =>
			guard(() =>
				inProject(scope, "read", (project) => listCycles(reader.content, project, ports.clock)),
			),
		showCycle: ({ scope, ref }) =>
			guard(() =>
				inProject(scope, "read", (project) => showCycle(reader.content, project, ref, ports.clock)),
			),
		createCycle: ({ scope, actor, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) => as(actor, (by) => createCycle(by, project, input))),
			),
		editCycle: ({ scope, actor, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) =>
					as(actor, (by) => editCycle(by, project, input, scope.project)),
				),
			),
		// Each unfinished issue is its own issue edit, with its own lock, gates and journal entry (ADR 0031).
		moveUnfinished: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) =>
					moveUnfinished(ports, project, input, (edit) => editIssue(ports, project, edit)),
				),
			),
		// Release files (ADR 0031), read and written as epic files are; a ship's issue edits carry the actor.
		listReleases: ({ scope }) =>
			guard(() => inProject(scope, "read", (project) => listReleases(reader.content, project))),
		showRelease: ({ scope, ref }) =>
			guard(() => inProject(scope, "read", (project) => showRelease(reader.content, project, ref))),
		createRelease: ({ scope, actor, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) =>
					as(actor, (by) => createRelease(by, project, input)),
				),
			),
		editRelease: ({ scope, actor, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) =>
					as(actor, (by) =>
						editRelease(
							by,
							project,
							{ ...input, ...(actor === undefined ? {} : { actor }) },
							scope.project,
						),
					),
				),
			),
		releaseNotes: ({ scope, ref }) =>
			guard(() =>
				inProject(scope, "read", (project) => releaseNotes(reader.content, project, ref)),
			),
		releaseChangelog: ({ scope }) =>
			guard(() => inProject(scope, "read", (project) => releaseChangelog(reader.content, project))),
		// Saved views (ADR 0031): queries in `.shipfr/views/`, saved, edited and removed under the project lock.
		listViews: ({ scope }) =>
			guard(() => inProject(scope, "read", (project) => listViews(reader.content, project))),
		showView: ({ scope, ref }) =>
			guard(() => inProject(scope, "read", (project) => showView(reader.content, project, ref))),
		saveView: ({ scope, actor, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) => as(actor, (by) => saveView(by, project, input))),
			),
		editView: ({ scope, actor, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) =>
					as(actor, (by) => editView(by, project, input, scope.project)),
				),
			),
		removeView: ({ scope, actor, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) =>
					as(actor, (by) => removeView(by, project, input, scope.project)),
				),
			),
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
		// One read-only pass over the runtime store for every project (ADR 0031): the registry and descriptors are read,
		// never an issue file, so a page that shows the count everywhere costs one query.
		// Across the projects, the registry and descriptors only: no issues folder is listed, so the status bar's
		// reads after each claim event touch no project's issues (ADR 0031).
		listLiveClaims: ({ scope }) =>
			guard(() =>
				scope === undefined
					? loadProjects(reader, false).then((projects) =>
							liveClaimsAcross(ports.runtime, ports.clock, projects),
						)
					: inProject(scope, "read", (project) =>
							liveClaimsAcross(ports.runtime, ports.clock, [project]),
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
		// Every link to a document, checked now (ADR 0027): reads the files and the index's rows, never writes.
		listDocLinks: ({ scope, problems, limit, cursor }) =>
			guard(() =>
				inProject(scope, "read", (project) =>
					listDocLinks(
						{ content: reader.content, index: ports.index },
						project,
						problems === true,
						{
							limit,
							cursor,
						},
					),
				),
			),
		// Images are read through the reader only, by the document path rules (SHIP-305.3); never written.
		showImage: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "read", async (project) => {
					const read = await readImage(reader.content, project, input);
					if (!read.ok) return read;
					const { bytes: _bytes, ...shown } = read.value;
					return { ...read, value: shown };
				}),
			),
		readImage: ({ scope, ...input }) =>
			guard(() => inProject(scope, "read", (project) => readImage(reader.content, project, input))),
		// Writing documents (ADR 0017): the writer, the project lock, the branch gate and the journal, as an issue write.
		createDoc: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => createDoc(ports, project, input))),
		updateDoc: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => updateDoc(ports, project, input))),
		appendDoc: ({ scope, ...input }) =>
			guard(() => inProject(scope, "write", (project) => appendDoc(ports, project, input))),
		renameDoc: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, input.dry_run === true ? "read" : "write", (project) =>
					renameDoc(ports, project, input),
				),
			),
		// The two writes to the descriptor: the writer, the project lock, the branch gate and the journal.
		mountDocs: ({ scope, actor, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) => as(actor, (by) => mountDocs(by, project, input))),
			),
		unmountDocs: ({ scope, actor, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) => as(actor, (by) => unmountDocs(by, project, input))),
			),
		// Writes only the derived index (ADR 0011): the reader, the index and the clock, never a writer (SHIP-45).
		search: (input) =>
			guard(async () => {
				const checked = checkSearchInput(input);
				if (!checked.ok) return checked;
				const git = onceEach(reader.git);
				const projects = await loadProjects(reader);
				// A workspace search leaves archived projects out unless asked (ADR 0013); the index keeps their rows.
				const searchable =
					input.archived === true
						? projects
						: projects.filter((project) => project.archived_at === null);
				const everyProject: SearchScope = {
					kind: "workspace",
					projects: searchable,
					registered: projects.map((project) => project.uid),
					archivedLeftOut: projects.length - searchable.length,
				};
				let scope: SearchScope = everyProject;
				let worktree: string | undefined;
				let binding: BindingRoute | undefined;
				let checkout: string | undefined;
				if (input.all !== true) {
					const resolved = await resolveProject(input.scope, projects, reader.content, git);
					if (resolved.ok) {
						const project = resolved.value;
						const readable = checkProjectReadable(project);
						if (!readable.ok) return readable;
						scope = { kind: "project", projects: [project] };
						worktree = resolved.worktree;
						binding = resolved.binding;
						checkout = resolved.checkout;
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
					{
						content: reader.content,
						index: ports.index,
						clock: ports.clock,
						claims: claims.reader,
					},
					scope,
					input,
				);
				return decorate(found, warnings, worktree, binding, checkout);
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
		startExecution: ({ scope, runner, workspace, folder, dispatch_key, retry_of, ...input }) =>
			guard(() =>
				inProject(scope, "write", async (project) => {
					const prepared = await prepareStart(
						{ runner, workspace, folder, dispatch_key, retry_of },
						scope.cwd,
						true,
					);
					if (!prepared.ok) return prepared;
					return withWriteLock(ports, project, async (gate) => {
						const opening = openingOf(project, prepared.value);
						if (!opening.ok) return opening;
						return decorate(
							await startExecution(ports, project, input, opening.value),
							[...gate.value, ...opening.warnings],
							undefined,
						);
					});
				}),
			),
		// Execution files and one read-only pass over the runtime store; nothing is written (SHIP-45).
		listExecutions: ({ scope, ...ask }) =>
			guard(() =>
				inProject(scope, "read", (project, atHome) =>
					listExecutions(
						{ content: reader.content, claims, seals: ports.seals, git: reader.git, atHome },
						project,
						ask,
					),
				),
			),
		showExecution: ({ scope, ...ask }) =>
			guard(() =>
				inProject(scope, "read", (project, atHome) =>
					showExecution(
						{ content: reader.content, claims, seals: ports.seals, atHome },
						project,
						ask,
					),
				),
			),
		// The activity log (ADR 0024), and the issue files and index rows for titles; writes nothing.
		listActivity: (input) =>
			guard(async () => {
				const checked = checkActivityInput(input);
				if (!checked.ok) return checked;
				const { scope: given, all: _all, ...ask } = input;
				const projects = await loadProjects(reader);
				let scope: ActivityScope = { kind: "workspace", projects };
				let worktree: string | undefined;
				let binding: BindingRoute | undefined;
				let checkout: string | undefined;
				if (input.all !== true) {
					const resolved = await resolveProject(
						given,
						projects,
						reader.content,
						onceEach(reader.git),
					);
					if (resolved.ok) {
						scope = { kind: "project", project: resolved.value };
						worktree = resolved.worktree;
						binding = resolved.binding;
						checkout = resolved.checkout;
					} else if (!(resolved.error.code === "scope.no_project" && given.project === undefined)) {
						// A folder in no project shows every project's activity, as a search does.
						return resolved;
					}
				}
				return decorate(
					await listActivity(
						{
							...(ports.activity === undefined ? {} : { activity: ports.activity }),
							...(ports.retention === undefined ? {} : { retention: ports.retention }),
							content: reader.content,
							index: ports.index,
							clock: ports.clock,
						},
						scope,
						ask,
					),
					[],
					worktree,
					binding,
					checkout,
				);
			}),
		// Takes over a live execution and its claim at the next generation, under the project lock (ADR 0014).
		resumeExecution: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "write", (project) =>
					withWriteLock(ports, project, async (gate) => {
						return noticed(
							project,
							input.holder,
							decorate(await resumeExecution(ports, project, input), gate.value, undefined),
						);
					}),
				),
			),
		// Appends under the project lock and the caller's live claim, which it renews (ADR 0014, calls 6 and 9).
		postProgress: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "write", async (project) => {
					const place = await placeOf(input, scope.cwd, "checkout");
					if (!place.ok) return place;
					return withWriteLock(ports, project, async (gate) => {
						return noticed(
							project,
							input.holder,
							decorate(
								await postProgress(ports, project, input, place.value),
								[...gate.value, ...place.value.warnings],
								undefined,
							),
						);
					});
				}),
			),
		postHandoff: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "write", async (project) => {
					const place = await placeOf(input, scope.cwd, "checkout");
					if (!place.ok) return place;
					return withWriteLock(ports, project, async (gate) => {
						return noticed(
							project,
							input.holder,
							decorate(
								await postHandoff(ports, project, input, place.value),
								[...gate.value, ...place.value.warnings],
								undefined,
							),
						);
					});
				}),
			),
		// Moves the issue, then records the execution, then ends it and releases the claim (ADR 0014, call 10).
		submitIssue: ({ scope, folder, ...input }) =>
			guard(() =>
				inProject(scope, "write", async (project) => {
					// The submitting folder's workspace (ADR 0030); a check writes nothing, so reads no Git.
					const place: Outcome<PlaceRead> =
						input.check === true
							? success({ kind: "none", warnings: [] })
							: await placeOf({ folder }, scope.cwd, "always");
					if (!place.ok) return place;
					return withWriteLock(ports, project, async (gate) => {
						return decorate(
							await submitIssue(ports, project, input, place.value),
							gate.value,
							undefined,
						);
					});
				}),
			),
		// The Backlog.md import (ADR 0017): the dry run and the check read the source and the project and write nothing;
		// the import writes the plan into the project, under its lock, and never the source.
		importBacklog: ({ scope, actor, ...input }) =>
			guard(async (): Promise<Outcome<BacklogImportResult>> => {
				switch (input.mode) {
					case "dry_run":
						return inProject(scope, "read", (project) =>
							(input.completed === true ? leftOutDryRun : importBacklogDryRun)(
								{ content: reader.content, backlog: ports.backlog, ...secretReaders },
								project,
								input,
								scope.cwd,
							),
						);
					case "verify":
						if (input.completed === true) {
							return failure(
								"invalid_input",
								"The check compares the whole import: `completed` goes with the dry run or the import.",
								{ details: { field: "completed" } },
							);
						}
						return inProject(scope, "read", (project) =>
							verifyBacklogImport(
								{ content: reader.content, backlog: ports.backlog },
								project,
								input,
								scope.cwd,
							),
						);
					case "apply":
						return inProject(scope, "write", (project) =>
							as(actor, (by) =>
								(input.completed === true ? applyLeftOut : applyBacklogImport)(
									by,
									project,
									input,
									scope.cwd,
								),
							),
						);
					default:
						return failure("invalid_input", "Choose the dry run, the import or the check.", {
							details: { field: "mode", allowed: ["dry_run", "apply", "verify"] },
						});
				}
			}),
		// `import bundle` (ADR 0019, SHIP-293.5): through the config file `.shipfr/imports/<name>.md`.
		importBundle: ({ scope, ...input }) =>
			guard(async (): Promise<Outcome<BundleImportResult>> => {
				const readers = {
					content: reader.content,
					bundle: ports.bundle,
					clock: ports.clock,
					...secretReaders,
				};
				switch (input.mode) {
					case "init":
						return inProject(scope, "write", (project) =>
							initBundleImport(ports, project, input, scope.cwd),
						);
					case "dry_run":
						return inProject(scope, "read", (project) =>
							bundleDryRun(readers, project, input, scope.cwd),
						);
					case "verify":
						return inProject(scope, "read", (project) =>
							verifyBundleImport(readers, project, input, scope.cwd),
						);
					case "apply":
						return inProject(scope, "write", (project) =>
							applyBundleImport(ports, project, input, scope.cwd),
						);
					default:
						return failure(
							"invalid_input",
							"Choose --init, the dry run, the import or the check.",
							{
								details: { field: "mode", allowed: ["init", "dry_run", "apply", "verify"] },
							},
						);
				}
			}),
		// The settings in config.json (ADR 0033): limits now; written under the registry lock.
		showSettings: () => guard(() => showSettings(ports)),
		setSettings: (input) => guard(() => setSettings(ports, input)),
		// `export bundle` (SHIP-315.1): reads the project and writes nothing.
		exportBundle: ({ scope }) =>
			guard(() => inProject(scope, "read", (project) => exportBundle(reader.content, project))),
		// `import csv|json` (ADR 0019 section 3, SHIP-293.4): a file through the config's columns or paths; `import
		// markdown` (ADR 0034): a folder of Markdown files, or one, through its keys.
		importFile: ({ scope, reader: kind, file, ...rest }) =>
			guard(async (): Promise<Outcome<BundleImportResult>> => {
				const readers = {
					content: reader.content,
					bundle: ports.bundle,
					clock: ports.clock,
					...secretReaders,
				};
				if (!(IMPORT_FILE_READERS as readonly string[]).includes(kind)) {
					return failure("invalid_input", "Choose the csv, json or markdown reader.", {
						details: { field: "reader", allowed: [...IMPORT_FILE_READERS] },
					});
				}
				const input = { ...rest, bundle: file };
				switch (input.mode) {
					case "init":
						return inProject(scope, "write", (project) =>
							initBundleImport(ports, project, input, scope.cwd, kind),
						);
					case "dry_run":
						return inProject(scope, "read", (project) =>
							bundleDryRun(readers, project, input, scope.cwd, kind),
						);
					case "verify":
						return inProject(scope, "read", (project) =>
							verifyBundleImport(readers, project, input, scope.cwd, kind),
						);
					case "apply":
						return inProject(scope, "write", (project) =>
							applyBundleImport(ports, project, input, scope.cwd, kind),
						);
					default:
						return failure(
							"invalid_input",
							"Choose --init, the dry run, the import or the check.",
							{
								details: { field: "mode", allowed: ["init", "dry_run", "apply", "verify"] },
							},
						);
				}
			}),
		// `export archive` (SHIP-315.2, ADR 0025): reads the project and writes only the archive, in this process.
		exportArchive: ({ scope, output }) =>
			guard(() =>
				inProject(scope, "read", async (project) => {
					const archive = ports.archive;
					if (archive === undefined) {
						return failure(
							"internal",
							"This ShipFR can't write archives: export archive runs in the shipfr command.",
						);
					}
					return exportArchive(reader.content, archive, project, {
						cwd: scope.cwd,
						...(output === undefined ? {} : { output }),
					});
				}),
			),
		// `export site` (SHIP-357.8, ADR 0034): reads the project the API's own reads read, and writes only the folder,
		// in this process.
		exportSite: ({ scope, ...input }) =>
			guard(() =>
				inProject(scope, "read", async (project) => {
					const site = ports.site;
					if (site === undefined) {
						return failure(
							"internal",
							"This ShipFR can't write sites: export site runs in the shipfr command.",
						);
					}
					const lookup = {
						content: reader.content,
						index: ports.index,
						clock: ports.clock,
						seals: ports.seals,
						// A site is for others: what this machine misses is told where its people work.
						nameMissing: false,
						check: { git: reader.git, folder: scope.cwd },
						registry: ports.registry,
						credentials: ports.credentials?.live() ?? [],
					};
					// What the mounts keep out, asked for the first picture and then the same for all.
					let kept: ReturnType<typeof keptOutOf> | undefined;
					const keptOut = () => {
						kept ??= keptOutOf(reader.content, project);
						return kept;
					};
					/** What the issue list says of a link out of the project: a site then lacks an epic's title, say. */
					const links = new Map<string, Diagnostic>();
					const exported = await exportSite(
						{
							paths: pathsOf(reader.content),
							listIssues: async (ask) => {
								const listed = await listIssues(reader.content, claims, project, ask);
								if (listed.ok) {
									for (const warning of listed.warnings) {
										if (saysLinkOut(warning.message)) links.set(warning.message, warning);
									}
								}
								return listed;
							},
							showIssue: (ref) => showIssue(lookup, claims, project, ref),
							listDocs: async (ask) => {
								const listed = await listDocs(reader.content, project, { ...ask, archived: true });
								return listed.ok ? success(listed.value.documents, listed.warnings) : listed;
							},
							showDoc: (path) =>
								showDoc({ content: reader.content, index: ports.index }, project, path),
							listComments: async (ref) => {
								const all: CommentView[] = [];
								for (;;) {
									const page = await listComments(reader.content, project, {
										ref,
										limit: COMMENTS_LIMIT_MAX,
										offset: all.length,
									});
									if (!page.ok) return page;
									all.push(...page.value.comments);
									if (page.value.comments.length === 0 || all.length >= page.value.total) {
										return success(all);
									}
								}
							},
							readImage: async (src, document) =>
								readImage(
									reader.content,
									project,
									{ src, ...(document === null ? {} : { document }) },
									await keptOut(),
								),
							issueRevision: async (file) => {
								const read = await reader.content.readIssueFile(
									project.path,
									file.slice(file.lastIndexOf("/") + 1),
								);
								return read.kind === "read" ? read.source.revision : null;
							},
							credentials: ports.credentials?.live() ?? [],
						},
						site,
						project,
						{ ...input, cwd: scope.cwd },
					);
					return exported.ok
						? success(exported.value, [...links.values(), ...exported.warnings])
						: exported;
				}),
			),
		// `backup create` (ADR 0032): reads the project and its runtime rows, and writes only into `backups/`.
		createBackup: ({ scope, review_key, dry_run }) =>
			backingUp({
				scope,
				...(review_key === undefined ? {} : { review_key }),
				...(dry_run === undefined ? {} : { dry_run }),
			}),
		// `backup create --output`: only the CLI's own process names a path (ADR 0032).
		writeBackup: (input) => backingUp(input),
		listBackups: () =>
			guard(async () => {
				const backup = ports.backup;
				if (backup === undefined) return noBackups();
				return listBackups(backup);
			}),
		// `backup restore` (ADR 0032): reads the caller's backup and restores it only into a new folder in the home. Never
		// trusts its key: that is a person's, at the CLI's terminal (`trustBackupKey`).
		restoreBackup: ({ scope, backup, folder, mode, actor }) =>
			guard(async () => {
				const restoring = restorePorts();
				if (restoring === null) return noBackups();
				return restoreBackup(restoring, {
					backup,
					cwd: scope.cwd,
					target: { kind: "home", ...(folder === undefined ? {} : { folder }) },
					mode,
					actor: actor ?? null,
				});
			}),
		// `project upgrade` (ADR 0032): the dry run only reads; apply takes a snapshot, then writes each file it planned.
		upgradeProject: ({ scope, mode, plan_revision, actor }) =>
			guard(() =>
				as(actor, (acting) =>
					inProject(scope, "write", (project) =>
						upgradeProject(acting, project, {
							mode,
							...(plan_revision === undefined ? {} : { planRevision: plan_revision }),
						}),
					),
				),
			),
		// `backup restore --into`: only the CLI's own process names a path (ADR 0032).
		restoreBackupInto: ({ backup, into, mode, actor }) =>
			guard(async () => {
				const restoring = restorePorts();
				if (restoring === null) return noBackups();
				return restoreBackup(restoring, {
					backup,
					cwd: into,
					target: { kind: "into", path: into },
					mode,
					actor: actor ?? null,
				});
			}),
		// `backup trust` and a terminal restore's step 7: only the CLI's own process, after a person confirms.
		trustBackupKey: (input) =>
			guard(async () => {
				const restoring = restorePorts();
				if (restoring === null) return noBackups();
				return trustBackupKey(restoring, input);
			}),
		// `import check` (ADR 0019): reads the bundle, never a project, and writes nothing.
		checkImportBundle: ({ scope, ...input }) =>
			guard(() => checkImportBundle(ports.bundle, input, scope.cwd)),
		// `shipfr prune` (ADR 0033): the dry run only reads; otherwise each listed file under the lock, journaled.
		pruneProject: ({ scope, actor, ...input }) =>
			guard(() =>
				as(actor, (acting) =>
					inProject(scope, "write", (project) => pruneProject(acting, project, input)),
				),
			),
		// `shipfr diagnostics` (ADR 0033): reads the machine and counts in the projects; the CLI writes the file.
		collectDiagnostics: () =>
			guard(async () => {
				const diagnostics = ports.diagnostics;
				if (diagnostics === undefined) {
					return failure(
						"internal",
						"This ShipFR can't collect diagnostics: run `shipfr diagnostics`.",
					);
				}
				const credentials = ports.credentials?.live() ?? [];
				let projects: ProjectDetail[] | null;
				try {
					projects = await loadProjects(reader, true, credentials);
				} catch (error) {
					// A registry that can't be read is itself a finding: the settings say so, and no project is listed.
					if (!(error instanceof PortFailure)) throw error;
					projects = null;
				}
				return collectDiagnostics({
					diagnostics,
					content: reader.content,
					index: ports.index,
					clock: ports.clock,
					credentials,
					projects,
				});
			}),
		// `shipfr doctor` (ADR 0034): every check, from reads only; failed checks are in the report.
		checkHealth: (input) =>
			guard(async () => {
				const { health, diagnostics } = ports;
				if (health === undefined || diagnostics === undefined) {
					return failure("internal", "This ShipFR can't check its health: run `shipfr doctor`.");
				}
				return checkHealth(
					{
						health,
						diagnostics,
						content: reader.content,
						registry: reader.registry,
						git: onceEach(reader.git),
						home: ports.home,
						index: ports.index,
						...(ports.upgrade === undefined ? {} : { upgrade: ports.upgrade }),
						credentials: ports.credentials?.live() ?? [],
					},
					input,
				);
			}),
	};

	/** The ports a restore needs, when this ShipFR has them. */
	function restorePorts(): RestorePorts | null {
		const backup = ports.backup;
		if (
			backup?.archive === undefined ||
			backup.restore === undefined ||
			backup.importer === undefined ||
			backup.trusted === undefined
		) {
			return null;
		}
		return {
			...ports,
			backup: {
				...backup,
				archive: backup.archive,
				restore: backup.restore,
				importer: backup.importer,
				trusted: backup.trusted,
			},
		};
	}

	function backingUp(input: WriteBackupInput): Promise<Outcome<BackupCreated>> {
		return guard(() =>
			inProject(input.scope, "read", async (project) => {
				const backup = ports.backup;
				if (backup === undefined) return noBackups();
				return createBackup({ ...ports, backup }, project, {
					reviewKey: input.review_key !== false,
					dryRun: input.dry_run === true,
					...(input.output === undefined ? {} : { output: input.output }),
				});
			}),
		);
	}

	/** The project a command that changes its registration names: required, by key, UID or path. */
	async function namedProject(input: ArchiveProjectInput): Promise<Outcome<ProjectDetail>> {
		const ref = checkRef(input?.ref);
		if (!ref.ok) return ref;
		const projects = await loadProjects(reader);
		return resolveProject(
			{ cwd: input.cwd, project: ref.value },
			projects,
			reader.content,
			onceEach(reader.git),
		);
	}

	async function archiving(
		input: ArchiveProjectInput,
		change: ArchiveChange,
	): Promise<Outcome<ProjectArchiveResult>> {
		const actor = checkActor(input?.actor);
		if (!actor.ok) return actor;
		const named = await namedProject(input);
		return named.ok ? changeArchive(ports, named.value, change, actor.value) : named;
	}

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

/** Every registered project as it is on disk now, sorted by key, then path; with `count` false, without issue counts. */
async function loadProjects(
	{ content, registry }: Pick<Readers, "content" | "registry">,
	count = true,
	credentials: readonly string[] = [],
): Promise<ProjectDetail[]> {
	const { entries } = await registry.read();
	const projects = await Promise.all(
		entries.map((entry) => viewProject(content, entry, count, credentials)),
	);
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
		headMark: (folder) => git.headMark(folder),
		settled: (folder, patienceMs) => git.settled(folder, patienceMs),
		origin: (folder) => git.origin(folder),
		checkout: (folder, base) => git.checkout(folder, base),
		commit: (folder, commit) => git.commit(folder, commit),
		places: (folder, asks) => git.places(folder, asks),
	};
}

/** Turns a port's expected failure into its error, and anything else into `internal`. */
function noBackups<T>(): Outcome<T> {
	return failure(
		"internal",
		"This ShipFR can't make backups: run shipfr backup in the shipfr command.",
	);
}

async function guard<T>(run: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
	try {
		return await run();
	} catch (error) {
		return caught(error);
	}
}
