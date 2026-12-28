import type {
	BindingRoute,
	Diagnostic,
	Outcome,
	ProjectSummary,
	ShipfrError,
} from "@shipfr/contracts";
import { failure, success } from "./outcome.ts";
import { isInside } from "./paths.ts";
import type {
	GitLock,
	GitRead,
	GitReader,
	HeadMark,
	Ports,
	ProjectLocks,
	RegistryDecision,
	RegistryEntry,
	RegistryGit,
} from "./ports.ts";
import { PortFailure } from "./ports.ts";
import { archivedError } from "./writable.ts";

/**
 * ADR 0008: every Git worktree of a project's repository works on the registered checkout's `.shipfr/`, and while
 * that checkout is off its home branch the project is paused: reads warn, writes and new claims are refused.
 */

/** A Git work tree as `GitReader` reads it. */
export type GitWorktree = Extract<GitRead, { kind: "worktree" }>;

/** A registered project as the worktree rules need it: where it is registered and what the registry records. */
type Registered = Pick<ProjectSummary, "uid" | "key" | "path" | "git">;

/**
 * Whether `here` (a folder Git read as a work tree) is another worktree of the repository `project` is registered
 * in: the same common Git directory, and not the registered checkout's own work tree. Returns the registered
 * checkout's work tree, so the caller can place the project folder in `here`; null when it isn't one.
 */
export async function otherWorktree(
	git: GitReader,
	project: Registered,
	here: GitWorktree,
): Promise<GitWorktree | null> {
	if (project.git !== null && project.git.common_dir !== here.commonDir) return null;
	const registered = await git.inspect(project.path);
	if (registered.kind !== "worktree" || registered.commonDir !== here.commonDir) return null;
	return registered.root === here.root ? null : registered;
}

/**
 * The folder in worktree `here` that holds its copy of `project`: the registered path's place in its own work tree,
 * applied to `here`'s root. Null when the registered path isn't inside its work tree (it always is, unless Git
 * answered strangely).
 */
export function copyIn(
	project: Registered,
	registered: GitWorktree,
	here: GitWorktree,
): string | null {
	if (!isInside(registered.root, project.path)) return null;
	return here.root + project.path.slice(registered.root.length);
}

/** `refs/heads/main` as people say it: `main`. Other refs stay as they are. */
function shortBranch(ref: string): string {
	return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
}

/** What the registered checkout's HEAD says about the project, for a read or for a protected call. */
type BranchState =
	| { readonly kind: "live" }
	/** No home branch recorded (outside Git, or registered before ADR 0008): nothing to compare. */
	| { readonly kind: "unrecorded" }
	| { readonly kind: "paused"; readonly home: string; readonly now: GitWorktree }
	/** Git can't say, or the checkout is no longer in the recorded repository. */
	| { readonly kind: "unknown"; readonly why: string };

async function branchState(
	git: Pick<GitReader, "inspect">,
	project: Registered,
): Promise<BranchState> {
	if (project.git === null) return { kind: "unrecorded" };
	const read = await git.inspect(project.path);
	if (read.kind === "unavailable")
		return { kind: "unknown", why: `Git can't be run (${read.message})` };
	if (read.kind === "none" || read.commonDir !== project.git.common_dir) {
		return {
			kind: "unknown",
			why: `${project.path} is no longer in the Git repository ShipFR recorded (${project.git.common_dir})`,
		};
	}
	return read.branch === project.git.home_branch
		? { kind: "live" }
		: { kind: "paused", home: project.git.home_branch, now: read };
}

/** The warnings a read of the project carries: paused, or Git can't tell (ADR 0008). Reads never fail on it. */
export async function readWarnings(git: GitReader, project: Registered): Promise<Diagnostic[]> {
	const state = await branchState(git, project);
	switch (state.kind) {
		case "live":
		case "unrecorded":
			return [];
		case "paused":
			return [
				{
					code: "project.branch_switched",
					severity: "warning",
					message: `${project.path} is on ${headOf(state.now)}, not its home branch ${shortBranch(state.home)}: these are that branch's files, and ShipFR's writes and claims are paused until it switches back.`,
				},
			];
		case "unknown":
			return [
				{
					code: "project.git_unavailable",
					severity: "warning",
					message: `ShipFR can't tell which branch ${project.path} is on: ${state.why}. Writes and claims are refused until it can.`,
				},
			];
	}
}

/** A project a write is gated for. */
type GatedProject = Registered & Pick<ProjectSummary, "state">;

/** How many times a write asks Git before its lock, when HEAD keeps changing, before it asks under it. */
const ASKS_BEFORE_LOCK = 3;

/**
 * How long a write waits, before its lock, for a Git command at work in the checkout (SHIP-714): longer than a
 * `git status` or `git add` usually takes. One still at work after that refuses the write as retryable.
 */
const GIT_PATIENCE_MS = 5000;

/**
 * What Git said about a folder before the lock, and the folder's HEAD just before Git was asked. While a Git command is
 * at work there it isn't asked (null): the write is refused.
 */
interface Asked {
	readonly folder: string;
	readonly mark: HeadMark;
	readonly read: GitRead | null;
}

/**
 * Thrown to a write's own `withGate`: a Git command came to the checkout since Git was asked, and nothing was written,
 * so the write starts again. After the last try it is the write's refusal.
 */
class HeadMoved extends PortFailure {
	constructor(folder: string) {
		super({
			code: "store.git_busy",
			message: `A Git command was at work in ${folder} just then, so ShipFR can't tell which commit's files are there. Nothing was changed.`,
			hint: "Try again in a moment.",
			details: { registered_path: folder, lock_path: null, lock_seconds: null },
		});
	}
}

/** What the gate saw as it let a write through, until the write changes something (`beforeFirstChange`). */
interface Passed {
	readonly git: Pick<GitReader, "headMark">;
	readonly folder: string;
	readonly mark: HeadMark;
	/** Whether the write may still start again: a new index alone sends it back then, and never refuses it. */
	readonly again: boolean;
}

/** The writes under their project's lock now that changed nothing yet, by the locks they hold and the project's UID. */
const passed = new WeakMap<ProjectLocks, Map<string, Passed>>();

/**
 * Looks at the checkout once more right before a gated write puts its first file in place or changes a claim (SHIP-714): a Git command
 * that came since the gate let it through sends the write back to `withGate`, which waits for it and starts again. A
 * write that has begun to change things goes on to its end. Does nothing outside `withGate`.
 */
export async function beforeFirstChange(locks: ProjectLocks, projectUid: string): Promise<void> {
	const writes = passed.get(locks);
	const seen = writes?.get(projectUid);
	if (writes === undefined || seen === undefined) return;
	writes.delete(projectUid);
	const now = await seen.git.headMark(seen.folder);
	if (
		now === null ||
		now.lock !== null ||
		!sameHead(now, seen.mark) ||
		(seen.again && now.recent)
	) {
		throw new HeadMoved(seen.folder);
	}
}

function sameHead(a: HeadMark, b: HeadMark): boolean {
	return a.root === b.root && a.state === b.state;
}

/**
 * Runs `work` under the project's lock with the gate every write passes (`gateWrite`): refused while the project is
 * paused or when Git can't tell (ADR 0008).
 *
 * Git is asked before the lock (SHIP-401): it may take seconds to answer, and another writer gives a holder 2 s. Under the
 * lock only the mark of HEAD is read again, from files. The same mark means no switch came between, so the answer is as
 * good as one asked there. Another one lets go of the lock and asks Git again; when there is no mark to compare, or HEAD
 * keeps changing, Git is asked under the lock. Nothing is ever decided on an answer that may be out of date.
 *
 * Git changes a checkout's files first and HEAD last, so the mark also says whether a Git command is at work there
 * (SHIP-714). It is waited for before the lock, for `GIT_PATIENCE_MS`, and never under it; then the write is refused
 * (`store.git_busy`). `work` starts again when one came before its first change (`beforeFirstChange`).
 */
export async function withGate<T>(
	ports: Pick<Ports, "git" | "registry" | "locks">,
	project: GatedProject,
	/** Calls `gate` once, before it writes anything, with the project as it read it there (default: `project`). */
	work: (gate: (current?: GatedProject) => Promise<Outcome<Diagnostic[]>>) => Promise<T>,
): Promise<T> {
	for (let left = ASKS_BEFORE_LOCK; ; left -= 1) {
		const asked = left > 0 && project.state !== "missing" ? await askFirst(ports, project) : null;
		const git = asked === null ? askedNow(ports.git) : answered(ports.git, asked);
		try {
			return await ports.locks.withProjectLock(project.uid, async () => {
				try {
					return await work(async (current = project) => {
						const gate = await gateWrite({ git, registry: ports.registry }, current);
						const mark = git.mark();
						if (gate.ok && mark !== null) {
							const writes = passed.get(ports.locks) ?? new Map<string, Passed>();
							writes.set(project.uid, { git: ports.git, ...mark, again: left > 0 });
							passed.set(ports.locks, writes);
						}
						return gate;
					});
				} finally {
					passed.get(ports.locks)?.delete(project.uid);
				}
			});
		} catch (error) {
			if (!(error instanceof HeadMoved) || left <= 0) throw error;
		}
	}
}

/** `withGate` for a write that does nothing when the gate refuses it; a dry run takes no lock and records nothing. */
export function withWriteLock<T>(
	ports: Pick<Ports, "git" | "registry" | "locks">,
	project: GatedProject,
	work: (gate: Extract<Outcome<Diagnostic[]>, { ok: true }>) => Promise<Outcome<T>>,
	dryRun = false,
): Promise<Outcome<T>> {
	const run = async (gate: () => Promise<Outcome<Diagnostic[]>>): Promise<Outcome<T>> => {
		const gated = await gate();
		return gated.ok ? work(gated) : gated;
	};
	return dryRun ? run(() => gateDryRun(ports, project)) : withGate(ports, project, run);
}

/**
 * The gate of a dry run (SHIP-300.6), outside the project lock: refused as the write would be, a Git command at work in
 * the checkout included (its files may be another commit's), but a home branch is not recorded.
 */
export async function gateDryRun(
	ports: Pick<Ports, "git" | "registry">,
	project: GatedProject,
): Promise<Outcome<Diagnostic[]>> {
	const { git, registry } = ports;
	const looked: GateGit = {
		inspect: (folder) => git.inspect(folder),
		atWork: async (folder) => (await git.settled(folder, GIT_PATIENCE_MS))?.lock ?? null,
	};
	return gateWrite({ git: looked, registry }, project, undefined, true);
}

/**
 * Refuses a command that writes a project's files outside `withGate` (a new project, a fork, a restore) while a Git
 * command is at work in the work tree `folder` is in, or would be in once it is made; null when none is.
 */
export async function gitAtWork(
	git: Pick<GitReader, "settled">,
	folder: string,
): Promise<{ readonly ok: false; readonly error: ShipfrError } | null> {
	for (let at = folder; ; ) {
		const mark = await git.settled(at, GIT_PATIENCE_MS);
		if (mark !== null)
			return mark.lock === null ? null : { ok: false, error: gitBusy(at, mark.lock) };
		const up = at.replace(/[\\/][^\\/]*$/, "");
		if (up === at || up === "") return null;
		at = up;
	}
}

/**
 * Asks Git about the registered checkout, with HEAD's mark taken first, once no Git command is at work there; null when
 * the mark and Git don't agree.
 */
async function askFirst(
	{ git, registry }: Pick<Ports, "git" | "registry">,
	project: Registered,
): Promise<Asked | null> {
	const entry = (await registry.read()).entries.find((e) => e.uid === project.uid);
	const folder = entry?.path ?? project.path;
	const mark = await git.settled(folder, GIT_PATIENCE_MS);
	if (mark === null) return null;
	if (mark.lock !== null) return { folder, mark, read: null };
	const read = await git.inspect(folder);
	// The mark is of another repository than Git found (a `.git` Git passes over, say): it proves nothing.
	const root = read.kind === "worktree" ? read.root : read.kind === "none" ? null : mark.root;
	return root === mark.root ? { folder, mark, read } : null;
}

/** Git as the gate asks it. */
interface GateGit extends Pick<GitReader, "inspect"> {
	/** The lock of a Git command at work in the folder's work tree, asked before anything else; none: it isn't looked for. */
	atWork?(folder: string): Promise<GitLock | null>;
}

/** Git as `withGate` asks it, and the mark its answer holds for; null when there is none. */
interface MarkedGit extends GateGit {
	mark(): Pick<Passed, "folder" | "mark"> | null;
}

/** Git as the gate asks it under the lock: the answer from before it, while the folder's HEAD is still as it was then. */
function answered(git: GitReader, { folder, mark, read }: Asked): MarkedGit {
	return {
		async atWork(asked) {
			const now = asked === folder ? await git.headMark(folder) : null;
			// Another folder: the project was relocated meanwhile.
			if (now === null || !sameHead(now, mark)) throw new HeadMoved(folder);
			// Waited for already, and still there.
			if (read === null && now.lock !== null) return now.lock;
			// One came, ended or replaced the index since: Git is asked again.
			if (read === null || now.lock !== null || now.recent) throw new HeadMoved(folder);
			return null;
		},
		async inspect() {
			if (read === null) throw new HeadMoved(folder);
			return read;
		},
		mark: () => ({ folder, mark }),
	};
}

/** Git asked under the lock, where nothing waits: a lock file refuses at once, and a new index says nothing. */
function askedNow(git: GitReader): MarkedGit {
	let seen: Pick<Passed, "folder" | "mark"> | null = null;
	return {
		async atWork(folder) {
			const mark = await git.headMark(folder);
			seen = mark === null ? null : { folder, mark };
			return mark?.lock ?? null;
		},
		inspect: (folder) => git.inspect(folder),
		mark: () => seen,
	};
}

/** What the gate needs: Git's questions, and the registry. */
type GatePorts = Pick<Ports, "registry"> & { readonly git: GateGit };

/**
 * Checks a write, claim or renewal against the registered checkout's branch, under the project lock the caller
 * holds: refused while paused (`conflict.branch_switched`), when Git can't tell (`store.git_unavailable`) or, where
 * `git.atWork` is given, while a Git command is at work there (`store.git_busy`; a renewal writes no file). An entry
 * without a home branch whose checkout is in a repository gets one recorded first (warning
 * `project.home_branch_recorded`), unless its HEAD is detached; with `locks`, the caller doesn't hold the project lock,
 * so only that recording takes it. Reads the registry again, since a relocation may have changed the entry since the
 * project was resolved.
 */
async function guardWrite(
	ports: GatePorts,
	project: Registered,
	locks?: ProjectLocks,
	dryRun = false,
): Promise<Outcome<Diagnostic[]>> {
	const entry = (await ports.registry.read()).entries.find((e) => e.uid === project.uid);
	// Unregistered meanwhile: the write's own checks report the project as it is.
	if (entry === undefined) return success([]);
	// Archived since it was resolved (ADR 0013): `project archive` takes the project lock, so this sees it.
	if (entry.archived_at !== undefined) {
		return { ok: false, error: archivedError({ ...project, archived_at: entry.archived_at }) };
	}
	const lock = (await ports.git.atWork?.(entry.path)) ?? null;
	if (lock !== null) return { ok: false, error: gitBusy(entry.path, lock) };
	const current: Registered = {
		...project,
		path: entry.path,
		git:
			entry.git === undefined
				? null
				: { common_dir: entry.git.common_dir, home_branch: entry.git.branch },
	};
	// A dry run writes nothing, the registry included: the write records the home branch.
	if (current.git === null)
		return dryRun ? success([]) : recordHomeBranch(ports, current, entry, locks);
	const state = await branchState(ports.git, current);
	switch (state.kind) {
		case "live":
		case "unrecorded":
			return success([]);
		case "paused":
			return { ok: false, error: branchSwitched(current, state.home, state.now) };
		case "unknown":
			return failure(
				"store.git_unavailable",
				`ShipFR can't tell which branch ${current.path} is on: ${state.why}. Nothing was changed.`,
				{
					hint: `Make \`git\` runnable (install it or fix PATH) and try again; if the folder left Git for good, run \`shipfr project relocate\` in ${current.path}.`,
					details: { registered_path: current.path, home_branch: current.git.home_branch },
				},
			);
	}
}

/** `guardWrite` for a project that is there; a missing one is left to the write's own checks (`project.unavailable`). */
export function gateWrite(
	ports: GatePorts,
	project: GatedProject,
	locks?: ProjectLocks,
	/** A dry run (SHIP-300.6): refused as the write would be, but a home branch is not recorded. */
	dryRun = false,
): Promise<Outcome<Diagnostic[]>> {
	return project.state === "missing"
		? Promise.resolve(success([]))
		: guardWrite(ports, project, locks, dryRun);
}

async function recordHomeBranch(
	ports: GatePorts,
	project: Registered,
	seen: RegistryEntry,
	locks: ProjectLocks | undefined,
): Promise<Outcome<Diagnostic[]>> {
	const read = await ports.git.inspect(project.path);
	// Outside Git, or Git can't be run: today's rule, one checkout and no pause.
	if (read.kind !== "worktree") return success([]);
	if (read.branch === null) return { ok: false, error: branchSwitched(project, null, read) };
	const git: RegistryGit = { common_dir: read.commonDir, branch: read.branch };
	const update = (): Promise<RegistryDecision> =>
		ports.registry.update((current): RegistryDecision => {
			const now = current.entries.find((e) => e.uid === project.uid);
			if (now === undefined || now.path !== project.path || now.git !== undefined) {
				// Relocated, recorded or unregistered meanwhile by another process: leave it as it is now.
				return { kind: "keep", entry: now ?? seen };
			}
			return { kind: "move", entry: { ...now, git } };
		});
	// The registry lock inside the project lock, the order `project relocate` uses (ADR 0008).
	const decision = await (locks === undefined
		? update()
		: locks.withProjectLock(project.uid, update));
	if (decision.kind !== "move") return success([]);
	return success([
		{
			code: "project.home_branch_recorded",
			severity: "warning",
			message: `ShipFR now records ${shortBranch(read.branch)} as the home branch of ${project.path}: while that checkout is on another branch, writes and claims are paused (ADR 0008).`,
		},
	]);
}

/** The refusal while a Git command is at work in the checkout, or a stopped one left its lock file behind (SHIP-714). */
function gitBusy(path: string, lock: GitLock): ShipfrError {
	const seconds = lock.ageMs === null ? null : Math.floor(lock.ageMs / 1000);
	const since = seconds === null ? "is there" : `has been there for ${lasting(seconds)}`;
	return {
		code: "store.git_busy",
		message: `A Git command is at work in ${path}: ${lock.path} ${since}. Until it ends, the files there may be another commit's, so nothing was changed.`,
		hint: `Try again once it has ended. If no Git command is running there, one that was stopped left the file behind: delete ${lock.path}, then try again.`,
		details: { registered_path: path, lock_path: lock.path, lock_seconds: seconds },
	};
}

/** `4 seconds`, `3 minutes`, `2 hours`, `5 days`: rounded down, for a person. */
function lasting(seconds: number): string {
	const units = [
		["day", 86_400],
		["hour", 3600],
		["minute", 60],
	] as const;
	const [unit, size] = units.find(([, each]) => seconds >= each) ?? (["second", 1] as const);
	const count = Math.floor(seconds / size);
	return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** The refusal while the registered checkout is off its home branch (null: none recorded yet, and HEAD detached). */
export function branchSwitched(
	project: Registered,
	home: string | null,
	now: GitWorktree,
): ShipfrError {
	const shown = project.key ?? project.path;
	const path = project.path;
	const here = headOf(now);
	const details = {
		registered_path: path,
		home_branch: home,
		current_branch: now.branch,
		head: now.branch === null ? now.head : null,
	};
	if (home === null) {
		return {
			code: "conflict.branch_switched",
			message: `${path} is on ${here}, so ShipFR can't record which branch ${shown}'s issues live on. Nothing was changed.`,
			hint: `Switch ${path} to the branch the project's issues live on (usually \`git -C ${path} switch main\`), then try again.`,
			details,
		};
	}
	const homeShort = shortBranch(home);
	const keep =
		now.branch === null
			? ""
			: ` To keep working on ${shortBranch(now.branch)}, switch back and run \`git -C ${path} worktree add ../<folder> ${shortBranch(now.branch)}\`.`;
	return {
		code: "conflict.branch_switched",
		message: `${shown} is paused: its registered checkout ${path} is on ${here}, not its home branch ${homeShort}, so ShipFR doesn't write its issues or take claims. Nothing was changed.`,
		hint: `To resume, run \`git -C ${path} switch ${homeShort}\`. To make the current branch the queue's branch, run \`shipfr project relocate\` in ${path}.${keep}`,
		details,
	};
}

/** `feature-x`, or `a detached HEAD (1a2b3c4)`. */
function headOf(read: GitWorktree): string {
	if (read.branch !== null) return shortBranch(read.branch);
	return read.head === null ? "a detached HEAD" : `a detached HEAD (${read.head.slice(0, 7)})`;
}

/**
 * An outcome with warnings added before its own and, when set, the worktree it ran from, the repository binding it
 * reached the project through (ADR 0016) or the attached checkout it ran in (ADR 0034).
 */
export function decorate<T>(
	outcome: Outcome<T>,
	warnings: readonly Diagnostic[],
	worktree: string | undefined,
	binding?: BindingRoute,
	checkout?: string,
): Outcome<T> {
	if (!outcome.ok) return outcome;
	return {
		...outcome,
		warnings: [...warnings, ...outcome.warnings],
		...(worktree === undefined ? {} : { worktree }),
		...(binding === undefined ? {} : { binding }),
		...(checkout === undefined ? {} : { checkout }),
	};
}
