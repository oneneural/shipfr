import { execFile } from "node:child_process";
import { lstat, readFile, readlink, realpath, stat } from "node:fs/promises";
import { platform as osPlatform } from "node:os";
import { dirname, isAbsolute, join, parse, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type {
	CheckoutRead,
	CloneGap,
	CommitRead,
	GitLock,
	GitRead,
	GitReader,
	HeadMark,
	Place,
	PlacesRead,
} from "@shipfr/core";
import { errorCode } from "./io-failure.ts";
import { findProgram } from "./programs.ts";

export interface GitReaderOptions {
	/** The environment Git runs with (for PATH and HOME); every `GIT_*` variable is removed from it. */
	readonly env: Readonly<Record<string, string | undefined>>;
	/** How long one Git call may take before it counts as `unavailable`. */
	readonly timeoutMs?: number;
	/** The program to run; tests pass another. */
	readonly command?: string;
	/**
	 * The system Git runs on, this one by default: on Windows Git is started by its full path (`findProgram`), and a
	 * folder whose path is too long for Git to enter is refused (ADR 0036).
	 */
	readonly platform?: NodeJS.Platform;
}

/** What one Git call answered: its output, or why it failed. */
type Ran =
	| { readonly ok: true; readonly stdout: string }
	| {
			readonly ok: false;
			readonly missing: boolean;
			/** Killed for taking longer than the timeout. */
			readonly timedOut: boolean;
			/** Git's exit status; null when it didn't exit on its own. */
			readonly exitCode: number | null;
			readonly stderr: string;
			readonly message: string;
	  };

/**
 * Asks Git where a folder is (ADR 0008): one `git rev-parse` for the common Git directory, the work tree's root and
 * HEAD's full ref. A detached HEAD asks again for its commit; an unborn branch, a path with a line break in it or a ref
 * named HEAD asks for each value on its own. None of these needs a Git newer than 2.15 (SHIP-492). Every command is
 * built by `gitArgs` and `gitEnv`, so it only reads, fetches nothing and answers alike whatever the person's Git
 * settings are.
 */
export function createGitReader({
	env,
	timeoutMs = 5000,
	command = "git",
	platform = osPlatform(),
}: GitReaderOptions): GitReader {
	const clean = gitEnv(env);

	const run = async (folder: string, args: readonly string[], input?: string): Promise<Ran> => {
		// A folder that isn't there is missing, whatever language Git would say it in.
		if (!(await exists(folder))) return refused(`${folder} is not there`, true);
		const tooLong = gitCantEnter(folder, platform);
		if (tooLong !== null) return refused(tooLong, false);
		// Looked up for each call: a service outlives a Git installed or moved meanwhile.
		const program = findProgram(command, env, platform);
		if (program === null) return refused(`${command} is not on the PATH`, true);
		return new Promise((resolve) => {
			const child = execFile(
				program,
				[...gitArgs(folder), ...args],
				{
					cwd: shortCwd(folder),
					env: clean,
					timeout: timeoutMs,
					encoding: "utf8",
					windowsHide: true,
					// A diff of a long-lived branch can name many thousands of paths.
					maxBuffer: 64 * 1024 * 1024,
				},
				(error, stdout, stderr) => {
					if (error === null) {
						resolve({ ok: true, stdout });
						return;
					}
					const code = (error as { code?: unknown }).code;
					resolve({
						ok: false,
						// ENOENT for the program itself; a missing folder shows up the same way, and is checked by the caller.
						missing: code === "ENOENT" || isMissingFolder(String(stderr)),
						timedOut: error.killed === true,
						exitCode: typeof code === "number" ? code : null,
						stderr: String(stderr),
						message: error.killed ? `git took longer than ${timeoutMs} ms` : error.message,
					});
				},
			);
			// A command that reads its input gets it all at once; one that doesn't gets an empty, closed stdin.
			child.stdin?.on("error", () => undefined);
			child.stdin?.end(input ?? "");
		});
	};

	const inspect = async (folder: string): Promise<GitRead> => {
		// A path with a line break in it takes more than one line: asked value by value.
		if (folder.includes("\n") || (await real(folder)).includes("\n")) return apart(folder);
		const ran = await run(folder, [
			"rev-parse",
			"--git-common-dir",
			"--show-toplevel",
			"--symbolic-full-name",
			"HEAD",
		]);
		if (!ran.ok) {
			// An unborn branch: HEAD names a ref with no commit yet, so `--symbolic-full-name HEAD` fails.
			if (!ran.missing && /ambiguous argument 'HEAD'|unknown revision/i.test(ran.stderr)) {
				return apart(folder);
			}
			return unread(folder, ran);
		}
		const [commonDir = "", root = "", ref = "", end, ...more] = ran.stdout.split("\n");
		// Three lines, the last a ref: anything else (a repository whose path holds a line break, a ref named HEAD, for
		// which Git prints none) can't be told apart by its place.
		if (end !== "" || more.length > 0 || !(ref === "HEAD" || ref.startsWith("refs/"))) {
			return apart(folder);
		}
		if (ref !== "HEAD") return worktree(folder, commonDir, root, ref, null);
		return worktree(folder, commonDir, root, null, await headCommit(folder));
	};

	/** `inspect` with a call for each value, so no answer is taken for another's, and the branch from `symbolic-ref`. */
	const apart = async (folder: string): Promise<GitRead> => {
		const commonDir = await run(folder, ["rev-parse", "--git-common-dir"]);
		if (!commonDir.ok) return unread(folder, commonDir);
		const root = await run(folder, ["rev-parse", "--show-toplevel"]);
		if (!root.ok) return unread(folder, root);
		const ref = await run(folder, ["symbolic-ref", "-q", "HEAD"]);
		// 1 is a detached HEAD; any other failure doesn't say.
		if (!ref.ok && ref.exitCode !== 1) return unread(folder, ref);
		const branch = ref.ok ? ref.stdout.trim() : null;
		return worktree(
			folder,
			answerOf(commonDir.stdout),
			answerOf(root.stdout),
			branch,
			branch === null ? await headCommit(folder) : null,
		);
	};

	const headCommit = async (folder: string): Promise<string | null> => {
		const ran = await run(folder, ["rev-parse", "--verify", "-q", "HEAD"]);
		return ran.ok ? ran.stdout.trim() : null;
	};

	/** What a failed call of `inspect` means: no work tree, or Git that can't say. */
	const unread = async (folder: string, ran: Extract<Ran, { ok: false }>): Promise<GitRead> => {
		if (ran.missing) {
			// The folder itself may be gone: that is no work tree, not a missing Git.
			return (await exists(folder))
				? { kind: "unavailable", message: `git can't be run: ${ran.message}` }
				: { kind: "none" };
		}
		if (/not a git repository|must be run in a work tree/i.test(ran.stderr))
			return { kind: "none" };
		return { kind: "unavailable", message: reasonIn(ran.stderr) || ran.message };
	};

	const origin = async (folder: string): Promise<string | null> => {
		// Only reads the configuration; no remote is contacted (ADR 0016).
		const ran = await run(folder, ["config", "--get", "remote.origin.url"]);
		if (!ran.ok) return null;
		const url = ran.stdout.trim();
		return url === "" ? null : url;
	};

	/** What a failed call means for a checkout capture: Git that can't run or took too long. */
	const failed = (ran: Extract<Ran, { ok: false }>): CheckoutRead => ({
		kind: "unavailable",
		message: reasonIn(ran.stderr) || ran.message,
	});

	/**
	 * The paths that differ between two commits, or all of a commit's with no `from`. Through `diff-tree`, which reads
	 * none of the `diff.*` settings `git diff` follows (`diff.relative`, `diff.orderFile`), and with a submodule's change
	 * shown whatever its `ignore` says.
	 */
	const changedPaths = (folder: string, from: string | null, to: string): Promise<Ran> =>
		run(folder, [
			"diff-tree",
			"-r",
			"--name-only",
			"-z",
			"--no-renames",
			"--ignore-submodules=none",
			...(from === null ? ["--no-commit-id", "--root", to] : [from, to]),
		]);

	/** The commits a clone made with a depth cuts its history at, as `cutCommits` reads them. */
	const cutsOf = async (folder: string): Promise<Cuts> => {
		const dir = await run(folder, ["rev-parse", "--git-common-dir"]);
		return dir.ok ? cutCommits(await gitFolder(folder, answerOf(dir.stdout))) : dir;
	};

	/**
	 * Whether history that isn't here could hold a commit that `tips` reach and `known` doesn't: a cut commit among those
	 * the tips reach and `known` doesn't. What can't be said gives its failure, never a no.
	 */
	const cutBeyond = async (
		folder: string,
		cuts: Cuts,
		tips: readonly string[],
		known: string,
	): Promise<boolean | Extract<Ran, { ok: false }>> => {
		if ("ok" in cuts) return cuts;
		if (cuts.size === 0) return false;
		// A cut commit reads as one without a parent, so only those are listed.
		const roots = await run(folder, ["rev-list", "--max-parents=0", ...tips, `^${known}`, "--"]);
		return roots.ok ? roots.stdout.split("\n").some((id) => cuts.has(id)) : roots;
	};

	/** Whether the clone was made with a filter (`--filter=blob:none`), so that Git fetches objects when it needs them. */
	const isPartial = async (folder: string): Promise<boolean> =>
		(
			await run(folder, [
				"config",
				"--get-regexp",
				"^(extensions\\.partialclone|remote\\..*\\.promisor)$",
			])
		).ok;

	/** Why a commit's files can't be told, once Git failed to compare it. */
	const gapOf = async (
		folder: string,
		commit: string,
		ran: Extract<Ran, { ok: false }>,
	): Promise<CloneGap> => {
		const message = reasonIn(ran.stderr) || ran.message;
		if (ran.timedOut || ran.missing) return { kind: "failed", message };
		const cuts = await cutsOf(folder);
		if (!("ok" in cuts) && cuts.has(commit)) return { kind: "shallow", message };
		return { kind: (await isPartial(folder)) ? "partial" : "failed", message };
	};

	/** A commit Git doesn't have, with why it may be missing here: a clone with a depth or a filter. */
	const notHere = async (
		folder: string,
		ran: Extract<Ran, { ok: false }>,
	): Promise<Extract<CommitRead, { kind: "none" }>> => {
		const message = reasonIn(ran.stderr) || ran.message;
		if (ran.timedOut) return { kind: "none", gap: { kind: "failed", message } };
		if (ran.missing) return { kind: "none" };
		const cuts = await cutsOf(folder);
		if (!("ok" in cuts) && cuts.size > 0)
			return { kind: "none", gap: { kind: "shallow", message } };
		return (await isPartial(folder))
			? { kind: "none", gap: { kind: "partial", message } }
			: { kind: "none" };
	};

	return {
		inspect,
		headMark,
		settled,
		origin,
		/**
		 * A checkout capture (ADR 0028): where the folder is and its branch (`inspect`), its own Git directory (ADR 0030),
		 * HEAD's commit on a branch
		 * (`rev-parse --verify`), `origin`'s URL, whether the work tree is dirty (`status --porcelain`), the base
		 * (`rev-parse --verify` of the one given, else `symbolic-ref` of `refs/remotes/origin/HEAD`) and the paths
		 * changed since the merge base (`merge-base`, then `changedPaths`). No `log`, no `fetch`. A comparison that fails
		 * without timing out, or that a cut history leaves uncertain, gives the checkout without base and paths, with
		 * `diffFailed`, and with `gap` when it is the way the clone was made.
		 */
		async checkout(folder: string, base: string | null): Promise<CheckoutRead> {
			const here = await inspect(folder);
			if (here.kind !== "worktree") return here;
			const branch = here.branch?.replace(/^refs\/heads\//, "") ?? null;
			let head = here.head;
			if (branch !== null) {
				// A branch's commit; none on an unborn branch.
				const ran = await run(folder, ["rev-parse", "--verify", "-q", "HEAD"]);
				if (!ran.ok && ran.timedOut) return failed(ran);
				head = ran.ok ? ran.stdout.trim() : null;
			}
			// The work tree's own Git directory, which names a linked worktree (ADR 0030).
			const dir = await run(folder, ["rev-parse", "--git-dir"]);
			if (!dir.ok) return failed(dir);
			const gitDir = await gitFolder(folder, answerOf(dir.stdout));
			const url = await origin(folder);
			const status = await run(folder, [
				"status",
				"--porcelain",
				"-z",
				"--untracked-files=normal",
				"--no-renames",
			]);
			if (!status.ok) return failed(status);
			const dirty = status.stdout !== "";
			const answer = (
				compared: string | null,
				paths: readonly string[] | null,
				diffFailed?: { readonly message: string; readonly gap?: "shallow" | "partial" },
			): CheckoutRead => ({
				kind: "checkout",
				commonDir: here.commonDir,
				gitDir,
				root: here.root,
				branch,
				head,
				origin: url,
				base: compared,
				paths,
				dirty,
				...(diffFailed === undefined ? {} : { diffFailed: diffFailed.message }),
				...(diffFailed?.gap === undefined ? {} : { gap: diffFailed.gap }),
			});
			// A detached HEAD is recorded as its commit, and an unborn branch has nothing to compare.
			if (branch === null || head === null) return answer(null, null);
			let compared = base;
			if (base !== null) {
				if (base.startsWith("-")) return { kind: "no_such_base", base };
				const ran = await run(folder, [
					"rev-parse",
					"--verify",
					"-q",
					"--end-of-options",
					`${base}^{commit}`,
				]);
				if (!ran.ok) return ran.timedOut ? failed(ran) : { kind: "no_such_base", base };
			} else {
				const ran = await run(folder, [
					"symbolic-ref",
					"-q",
					"--short",
					"refs/remotes/origin/HEAD",
				]);
				if (!ran.ok && ran.timedOut) return failed(ran);
				compared = ran.ok && ran.stdout.trim() !== "" ? ran.stdout.trim() : null;
			}
			if (compared === null) return answer(null, null);
			// A comparison that fails without timing out (a stale origin/HEAD, no merge base) leaves the rest of the read.
			const uncompared = (
				ran: Extract<Ran, { ok: false }>,
				gap?: "shallow" | "partial",
			): CheckoutRead =>
				ran.timedOut || ran.missing
					? failed(ran)
					: answer(null, null, {
							message: reasonIn(ran.stderr) || ran.message,
							...(gap === undefined ? {} : { gap }),
						});
			const cuts = await cutCommits(here.commonDir);
			if ("ok" in cuts) return uncompared(cuts);
			const common = await run(folder, ["merge-base", compared, head]);
			if (!common.ok && common.exitCode !== 1) return uncompared(common);
			const since = common.ok ? common.stdout.trim() : null;
			const noneHere = `no merge base with ${compared}`;
			// 1 with nothing said: the two share no commit, or a clone with a depth doesn't show which.
			if (since === null) {
				return answer(null, null, {
					message: noneHere,
					...(cuts.size > 0 ? { gap: "shallow" as const } : {}),
				});
			}
			// A commit cut off on either side may hide a merge base nearer than this one.
			const beyond = await cutBeyond(folder, cuts, [head, compared], since);
			if (typeof beyond !== "boolean") return uncompared(beyond);
			if (beyond) return answer(null, null, { message: noneHere, gap: "shallow" });
			const diff = await changedPaths(folder, since, head);
			if (diff.ok) return answer(compared, names(diff.stdout));
			return uncompared(diff, (await isPartial(folder)) ? "partial" : undefined);
		},
		/**
		 * A commit (ADR 0028): its full ID (`rev-parse --verify <id>^{commit}`), its subject (`cat-file commit`) and the
		 * paths it changed against its first parent (`changedPaths`), a merge as the branch it landed on saw it. The parent
		 * is the one the commit itself names: Git shows a commit its clone cuts the history at as one without a parent, which
		 * would have changed every file. Without what the comparison needs, `paths` is null and `gap` says why.
		 */
		async commit(folder: string, commit: string): Promise<CommitRead> {
			if (!/^[0-9a-f]{4,64}$/i.test(commit)) return { kind: "none" };
			const full = await run(folder, [
				"rev-parse",
				"--verify",
				"-q",
				"--end-of-options",
				`${commit}^{commit}`,
			]);
			if (!full.ok) return notHere(folder, full);
			const id = full.stdout.trim();
			const object = await run(folder, ["cat-file", "commit", id]);
			if (!object.ok) return { kind: "none", gap: await gapOf(folder, id, object) };
			const read = { kind: "commit", commit: id, subject: subjectOf(object.stdout) } as const;
			const changed = await changedPaths(folder, firstParentOf(object.stdout), id);
			return changed.ok
				? { ...read, paths: names(changed.stdout) }
				: { ...read, paths: null, gap: await gapOf(folder, id, changed) };
		},
		/**
		 * Where commits are (ADR 0028, call C): `cat-file --batch-check` once for all of them, then
		 * `merge-base --is-ancestor` for each one the repository has. A commit with no base of its own is compared with
		 * `origin`'s HEAD (`symbolic-ref -q --short refs/remotes/origin/HEAD`), else HEAD's branch
		 * (`symbolic-ref -q --short HEAD`), asked once and only when needed. No `log`, no `fetch`. A call that fails to
		 * run or takes too long makes the whole answer `unavailable`.
		 *
		 * In a clone with a depth, a commit `merge-base` doesn't find in the base may be in it all the same: that is
		 * `unknown`, unless every cut commit the base reaches is the commit's own ancestor, which can't hold it.
		 */
		async places(folder, asks): Promise<PlacesRead> {
			if (asks.length === 0) return { kind: "places", places: [] };
			const wanted = asks.map((ask) => (/^[0-9a-f]{4,64}$/i.test(ask.commit) ? ask.commit : ""));
			// Whether the history is cut is asked beside it, so that knowing takes no longer.
			const [batch, cuts] = await Promise.all([
				run(
					folder,
					["cat-file", "--batch-check=%(objectname) %(objecttype)"],
					// A line per commit; an empty line answers `missing`.
					`${wanted.join("\n")}\n`,
				),
				cutsOf(folder),
			]);
			if (!batch.ok) {
				if (batch.missing) {
					return (await exists(folder))
						? { kind: "unavailable", message: `git can't be run: ${batch.message}` }
						: { kind: "none" };
				}
				if (/not a git repository/i.test(batch.stderr)) return { kind: "none" };
				return failedPlaces(batch);
			}
			const lines = batch.stdout.split("\n");
			let fallback: string | null | undefined;
			const defaultBase = async (): Promise<string | null | Extract<Ran, { ok: false }>> => {
				if (fallback !== undefined) return fallback;
				for (const ref of ["refs/remotes/origin/HEAD", "HEAD"]) {
					const ran = await run(folder, ["symbolic-ref", "-q", "--short", ref]);
					if (!ran.ok && ran.timedOut) return ran;
					const name = ran.ok ? ran.stdout.trim() : "";
					if (name !== "") {
						fallback = name;
						return name;
					}
				}
				fallback = null;
				return null;
			};
			const places: Place[] = [];
			for (const [i, ask] of asks.entries()) {
				const [id = "", type = ""] = (lines[i] ?? "").split(" ");
				if (wanted[i] === "" || type !== "commit" || !/^[0-9a-f]{40,64}$/.test(id)) {
					places.push({ status: "not_found" });
					continue;
				}
				const base = ask.base ?? (await defaultBase());
				if (base !== null && typeof base !== "string") return failedPlaces(base);
				if (base === null) {
					places.push({ status: "no_base" });
					continue;
				}
				if (base.startsWith("-")) {
					places.push({ status: "base_not_found", base });
					continue;
				}
				const ran = await run(folder, ["merge-base", "--is-ancestor", id, base]);
				if (ran.ok) places.push({ status: "in_base", base });
				else if (ran.timedOut || ran.missing) return failedPlaces(ran);
				else if (ran.exitCode === 1) {
					const beyond = await cutBeyond(folder, cuts, [base], id);
					if (typeof beyond !== "boolean") return failedPlaces(beyond);
					places.push({ status: beyond ? "unknown" : "not_in_base", base });
				} else places.push({ status: "base_not_found", base });
			}
			return { kind: "places", places };
		},
	};

	function failedPlaces(ran: Extract<Ran, { ok: false }>): PlacesRead {
		return { kind: "unavailable", message: reasonIn(ran.stderr) || ran.message };
	}
}

/**
 * Git's answers as a work tree. A Git folder may be named relative to `folder` (only Git 2.31 can be asked for an
 * absolute path). An answer that is no path or no ref, such as an option an older Git printed back, is `unavailable`:
 * it would be recorded in the registry.
 */
async function worktree(
	folder: string,
	commonDir: string,
	root: string,
	branch: string | null,
	head: string | null,
): Promise<GitRead> {
	if (root === "") return { kind: "none" };
	const odd =
		commonDir === "" || commonDir.startsWith("--")
			? commonDir
			: !isAbsolute(root)
				? root
				: branch !== null && !branch.startsWith("refs/")
					? branch
					: null;
	if (odd !== null) {
		return {
			kind: "unavailable",
			message: `git answered ${JSON.stringify(odd)} for where ${folder} is`,
		};
	}
	return {
		kind: "worktree",
		commonDir: await gitFolder(folder, commonDir),
		root: await real(root),
		branch,
		head,
	};
}

/** The real path of a Git folder `rev-parse` named, absolute or relative to the real path of the folder asked about. */
async function gitFolder(folder: string, named: string): Promise<string> {
	return real(resolve(await real(folder), named));
}

/** The one value a call printed: its output less the line end Git adds, since a path may hold line breaks itself. */
function answerOf(stdout: string): string {
	return stdout.replace(/\n$/, "");
}

/**
 * A folder's HEAD as its files show it (SHIP-401), found as Git finds it: the nearest `.git` at or above the folder, a
 * folder or a file naming one. The state is that `.git`'s identity, the HEAD file and, for reftable, whose HEAD file is a
 * stub, the work tree's own list of tables, which every change of its refs rewrites. With it goes whether a Git command
 * is at work there (`gitLock`), read last, so one that ended meanwhile is still seen by its new index.
 */
async function headMark(folder: string): Promise<HeadMark | null> {
	try {
		let root = await realpath(folder);
		for (;;) {
			const dot = join(root, ".git");
			const found = await stat(dot, { bigint: true }).catch(absent);
			if (found !== null) {
				let dir = dot;
				if (!found.isDirectory()) {
					const named = /^gitdir: ([^\r\n]+)/.exec(await readFile(dot, "utf8"))?.[1];
					if (named === undefined) return null;
					dir = resolve(root, named);
				}
				const head = await fileState(join(dir, "HEAD"));
				if (head === null) return null;
				const tables = await fileState(join(dir, "reftable", "tables.list"));
				if (tables === null && head.text.trim() === REFTABLE_HEAD) return null;
				const state = JSON.stringify([dir, String(found.ino), head, tables]);
				const [lock, recent] = await Promise.all([gitLock(dir), changedNow(join(dir, "index"))]);
				return { root, state, lock, recent };
			}
			const parent = dirname(root);
			if (parent === root) return { root: null, state: "", lock: null, recent: false };
			root = parent;
		}
	} catch {
		return null;
	}
}

/** How long after Git's last change to its index or a filled lock the rest of its command may still follow. */
const SETTLE_MS = 250;
const LOCK_POLL_MS = 20;

/**
 * The lock file of a Git command that may be changing the files of the work tree whose own Git folder is `dir`
 * (SHIP-714). Git takes `index.lock` first, changes the files while it is empty, fills it, renames it to `index` and then
 * moves HEAD, under `HEAD.lock` (for reftable the lock of its list of tables).
 *
 * A filled `index.lock` that no longer changes is a commit's, waiting for its message or a hook: it changes no file, so
 * it is no sign. `git status` and `git add` hold an empty one too while they read files, and can't be told apart.
 */
async function gitLock(dir: string): Promise<GitLock | null> {
	const locks = [
		join(dir, "index.lock"),
		join(dir, "HEAD.lock"),
		join(dir, "reftable", "tables.list.lock"),
	];
	const [index, ...refs] = await Promise.all(locks.map(lockAt));
	if (index != null && (index.empty || isNow(index.age))) return seen(index);
	const held = refs.find((lock) => lock !== null);
	return held === undefined || held === null ? null : seen(held);
}

interface LockFile {
	readonly path: string;
	readonly empty: boolean;
	readonly age: number;
}

async function lockAt(path: string): Promise<LockFile | null> {
	try {
		const file = await lstat(path);
		return { path, empty: file.size === 0, age: Date.now() - file.mtimeMs };
	} catch (error) {
		// Windows refuses a file that Git is just removing or renaming: it is still there.
		if (["EPERM", "EACCES", "EBUSY"].includes(errorCode(error) ?? "")) {
			return { path, empty: true, age: 0 };
		}
		return absent(error);
	}
}

function seen({ path, age }: LockFile): GitLock {
	return { path, ageMs: age <= -SETTLE_MS ? null : Math.max(0, Math.round(age)) };
}

/** Whether a file was written or renamed there within the last moment. A time in the future says nothing. */
async function changedNow(path: string): Promise<boolean> {
	const file = await lstat(path).catch(absent);
	if (file === null) return false;
	const now = Date.now();
	return isNow(now - file.mtimeMs) || isNow(now - file.ctimeMs);
}

/** Within `SETTLE_MS` either way: a file system's clock may be a little ahead of the process's. */
function isNow(age: number): boolean {
	return Math.abs(age) < SETTLE_MS;
}

async function settled(folder: string, patienceMs: number): Promise<HeadMark | null> {
	const began = performance.now();
	for (;;) {
		const mark = await headMark(folder);
		if (mark === null || (mark.lock === null && !mark.recent)) return mark;
		if (performance.now() - began >= patienceMs) return mark;
		if (mark.lock !== null && (mark.lock.ageMs ?? 0) >= patienceMs) return mark;
		await sleep(LOCK_POLL_MS);
	}
}

/** What the HEAD file holds in a repository whose refs are in reftable. */
const REFTABLE_HEAD = "ref: refs/heads/.invalid";

/** A small file's identity, times and text (a link's target, for a HEAD that is one); null when it isn't there. */
async function fileState(path: string): Promise<{ id: string; text: string } | null> {
	const file = await lstat(path, { bigint: true }).catch(absent);
	if (file === null) return null;
	const text = file.isSymbolicLink() ? await readlink(path) : await readFile(path, "utf8");
	return { id: [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(" "), text };
}

/** Null for a file that isn't there; any other failure is thrown. */
function absent(error: unknown): null {
	const code = errorCode(error);
	if (code === "ENOENT" || code === "ENOTDIR") return null;
	throw error;
}

/** The real path, as the registry compares paths; the path as given when it can't be resolved. */
async function real(path: string): Promise<string> {
	try {
		return await realpath(path);
	} catch {
		return path;
	}
}

async function exists(path: string): Promise<boolean> {
	try {
		await realpath(path);
		return true;
	} catch {
		return false;
	}
}

/** The paths of a `-z` listing, in Git's order. */
function names(output: string): string[] {
	return output.split("\0").filter((name) => name !== "");
}

/** The commits a clone made with a depth cuts its history at; or the failure to read them, which is never "none". */
type Cuts = ReadonlySet<string> | Extract<Ran, { ok: false }>;

/** `Cuts` from the file Git keeps them in, which a whole clone doesn't have. */
async function cutCommits(commonDir: string): Promise<Cuts> {
	const file = join(commonDir, "shallow");
	try {
		const text = (await readFile(file, "utf8").catch(absent)) ?? "";
		return new Set(text.split("\n").filter((line) => line !== ""));
	} catch (error) {
		return refused(`${file} can't be read (${errorCode(error) ?? "unknown error"})`, false);
	}
}

/** The first parent a raw commit object names, whatever the clone's history shows; null for a first commit. */
function firstParentOf(object: string): string | null {
	const end = object.indexOf("\n\n");
	const headers = end === -1 ? object : object.slice(0, end);
	return /^parent ([0-9a-f]{40,64})$/m.exec(headers)?.[1] ?? null;
}

/** A raw commit object's subject: the message's first line, after the headers; null when it is empty. */
function subjectOf(object: string): string | null {
	const start = object.indexOf("\n\n");
	if (start === -1) return null;
	const line = (object.slice(start + 2).split("\n")[0] ?? "").trim();
	return line === "" ? null : line;
}

/** Why Git failed, in its words: its `fatal:` line, which a warning or a hint may stand before; else the first line. */
function reasonIn(stderr: string): string {
	const lines = stderr.trim().split("\n");
	return lines.find((line) => line.startsWith("fatal: ")) ?? lines[0] ?? "";
}

/**
 * What every Git command starts with, wherever ShipFR runs one: the folder, and settings that go before the person's
 * own. An older Git passes over a setting it doesn't know, so none makes a command fail.
 *
 * - The folder is named through `-C`, from a short working folder, its root (ADR 0036, long paths): Windows can't start
 *   a process in a folder whose path passes 260 characters, while Git reaches one with `core.longpaths`.
 * - No optional lock and no fsmonitor: Git only reads, and starts no program for it.
 * - A short ID names a commit when it fits an object of another kind too, whatever `core.disambiguate` says.
 * - No hint about grafts, which `gitEnv` turns off: it would stand first in a failure's message.
 */
export function gitArgs(folder: string): string[] {
	return [
		"-C",
		folder,
		"-c",
		"core.longpaths=true",
		"--no-optional-locks",
		"-c",
		"core.fsmonitor=false",
		"-c",
		"core.disambiguate=commit",
		"-c",
		"advice.graftFileDeprecated=false",
	];
}

/** The working folder Git starts in: the root of the folder it works in, which always exists and is short. */
export function shortCwd(folder: string): string {
	return parse(folder).root || folder;
}

/** A failure without Git's own, such as a call refused before it runs: `missing` for a folder that isn't there, else with why. */
function refused(message: string, missing: boolean): Extract<Ran, { ok: false }> {
	return { ok: false, missing, timedOut: false, exitCode: null, stderr: "", message };
}

/**
 * The environment Git runs with: every `GIT_*` variable removed (Windows takes them in any case), so a hook's `GIT_DIR`
 * can't point it elsewhere, and its messages in English (`LC_ALL=C`, which makes gettext ignore `LANGUAGE`), since ShipFR
 * reads a few of them. Then ShipFR's own:
 *
 * - `GIT_NO_LAZY_FETCH`: a clone made with a filter fetches no object it lacks (Git 2.45 and later).
 * - `GIT_ALLOW_PROTOCOL`: no transport is allowed, whatever `protocol.*.allow` says. An older Git tries that fetch and
 *   is refused before it starts a program, a prompt or a credential helper.
 * - `GIT_NO_REPLACE_OBJECTS` and `GIT_GRAFT_FILE`: a commit reads as it was made, whatever replace refs and grafts say.
 */
export function gitEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
	const clean: Record<string, string> = {};
	for (const [name, value] of Object.entries(env)) {
		if (value !== undefined && !/^GIT_/i.test(name) && name !== "LANGUAGE") clean[name] = value;
	}
	clean.LC_ALL = "C";
	clean.GIT_NO_LAZY_FETCH = "1";
	// A list of one name that is no transport: an empty value would count as unset on Windows.
	clean.GIT_ALLOW_PROTOCOL = "none";
	clean.GIT_NO_REPLACE_OBJECTS = "1";
	// Git reads this name as the null device on Windows too.
	clean.GIT_GRAFT_FILE = "/dev/null";
	return clean;
}

/**
 * The longest folder path Git for Windows enters: `-C` changes folder while Git reads its options, before
 * `core.longpaths` is read, so a folder of MAX_PATH less 12 characters or more is refused (ADR 0036, long paths).
 */
const WINDOWS_GIT_FOLDER_MAX = 247;

/**
 * Why Git can't be run in `folder` on `platform`, or null when it can: on Windows, a folder whose path passes
 * {@link WINDOWS_GIT_FOLDER_MAX} characters is refused before Git runs, so nothing is half done (ADR 0036).
 */
export function gitCantEnter(folder: string, platform: NodeJS.Platform): string | null {
	if (platform !== "win32" || folder.length <= WINDOWS_GIT_FOLDER_MAX) return null;
	return `Git can't enter ${folder} on Windows: its path is ${folder.length} characters, past the ${WINDOWS_GIT_FOLDER_MAX} Git can enter. Move the project to a shorter path to use Git with it`;
}

/** True when Git said it can't enter the folder `-C` names: the folder is gone, as a missing working folder was. */
function isMissingFolder(stderr: string): boolean {
	return /^fatal: cannot change to /m.test(stderr);
}
