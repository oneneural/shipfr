import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import type { GitRead, GitReader } from "@shipfr/core";

export interface GitReaderOptions {
	/** The environment Git runs with (for PATH and HOME); every `GIT_*` variable is removed from it. */
	readonly env: Readonly<Record<string, string | undefined>>;
	/** How long one Git call may take before it counts as `unavailable`. */
	readonly timeoutMs?: number;
	/** The program to run; tests pass another. */
	readonly command?: string;
}

/** What one Git call answered: its output, or why it failed. */
type Ran =
	| { readonly ok: true; readonly stdout: string }
	| {
			readonly ok: false;
			readonly missing: boolean;
			readonly stderr: string;
			readonly message: string;
	  };

/**
 * Asks Git where a folder is (ADR 0008): one `git rev-parse` for the common Git directory, the work tree's root and
 * HEAD's full ref. Only a detached HEAD (for its commit) or an unborn branch (for its ref) asks a second time. Git
 * runs without any `GIT_*` variable, so a hook's `GIT_DIR` can't point it elsewhere, and without optional locks or
 * the fsmonitor, so it only reads.
 */
export function createGitReader({
	env,
	timeoutMs = 5000,
	command = "git",
}: GitReaderOptions): GitReader {
	const clean: Record<string, string> = {};
	for (const [name, value] of Object.entries(env)) {
		if (value !== undefined && !name.startsWith("GIT_")) clean[name] = value;
	}

	const run = (cwd: string, args: readonly string[]): Promise<Ran> =>
		new Promise((resolve) => {
			execFile(
				command,
				["--no-optional-locks", "-c", "core.fsmonitor=false", ...args],
				{ cwd, env: clean, timeout: timeoutMs, encoding: "utf8", windowsHide: true },
				(error, stdout, stderr) => {
					if (error === null) {
						resolve({ ok: true, stdout });
						return;
					}
					const code = (error as NodeJS.ErrnoException).code;
					resolve({
						ok: false,
						// ENOENT for the program itself; a missing cwd shows up the same way, and is checked by the caller.
						missing: code === "ENOENT",
						stderr: String(stderr),
						message: error.killed ? `git took longer than ${timeoutMs} ms` : error.message,
					});
				},
			);
		});

	return {
		async inspect(folder: string): Promise<GitRead> {
			const ran = await run(folder, [
				"rev-parse",
				"--path-format=absolute",
				"--git-common-dir",
				"--show-toplevel",
				"--symbolic-full-name",
				"HEAD",
			]);
			if (!ran.ok) {
				if (ran.missing) {
					// The folder itself may be gone: that is no work tree, not a missing Git.
					return (await exists(folder))
						? { kind: "unavailable", message: `git can't be run: ${ran.message}` }
						: { kind: "none" };
				}
				if (/not a git repository|must be run in a work tree/i.test(ran.stderr))
					return { kind: "none" };
				// An unborn branch: HEAD names a ref with no commit yet, so `--symbolic-full-name HEAD` fails.
				if (/ambiguous argument 'HEAD'|unknown revision/i.test(ran.stderr)) return unborn(folder);
				return { kind: "unavailable", message: firstLine(ran.stderr) || ran.message };
			}
			const [commonDir, root, ref] = ran.stdout.split("\n");
			if (commonDir === undefined || root === undefined || ref === undefined || root === "") {
				return { kind: "none" };
			}
			if (ref !== "HEAD") return worktree(commonDir, root, ref, null);
			const head = await run(folder, ["rev-parse", "--verify", "-q", "HEAD"]);
			return worktree(commonDir, root, null, head.ok ? head.stdout.trim() : null);
		},
		async origin(folder: string): Promise<string | null> {
			// Only reads the configuration; no remote is contacted (ADR 0016).
			const ran = await run(folder, ["config", "--get", "remote.origin.url"]);
			if (!ran.ok) return null;
			const url = ran.stdout.trim();
			return url === "" ? null : url;
		},
	};

	async function unborn(folder: string): Promise<GitRead> {
		const dirs = await run(folder, [
			"rev-parse",
			"--path-format=absolute",
			"--git-common-dir",
			"--show-toplevel",
		]);
		if (!dirs.ok) return { kind: "unavailable", message: firstLine(dirs.stderr) || dirs.message };
		const [commonDir, root] = dirs.stdout.split("\n");
		if (commonDir === undefined || root === undefined || root === "") return { kind: "none" };
		const ref = await run(folder, ["symbolic-ref", "-q", "HEAD"]);
		return worktree(commonDir, root, ref.ok ? ref.stdout.trim() : null, null);
	}
}

async function worktree(
	commonDir: string,
	root: string,
	branch: string | null,
	head: string | null,
): Promise<GitRead> {
	return {
		kind: "worktree",
		commonDir: await real(commonDir),
		root: await real(root),
		branch,
		head,
	};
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

function firstLine(text: string): string {
	return text.trim().split("\n")[0] ?? "";
}
