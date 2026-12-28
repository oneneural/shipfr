// Checks that a release tag names the package's version, and that the commit checked out here, the one the tag names or
// will name, is on origin's main: `node apps/shipfr/scripts/release-tag.ts v0.1.0-pre.1`. A maintainer runs it before
// making the tag, since a pushed one can't be moved (docs/releasing.md), and the release workflow before installing
// anything, so it imports only `node:*`. In the workflow (GITHUB_OUTPUT set) it also writes the release's kind,
// `kind=prerelease` or `kind=latest`, for the job that makes the GitHub Release.
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import process from "node:process";

// Semantic Versioning 2.0.0, from semver.org.
const SEMVER =
	/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

export type TagCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** A tag releases a version only when it is exactly `v<version>` and the version is valid semver. */
export function checkReleaseTag(tag: string, version: string): TagCheck {
	if (!SEMVER.test(version)) {
		return { ok: false, reason: `the package version ${JSON.stringify(version)} is not semver` };
	}
	if (tag !== `v${version}`) {
		return {
			ok: false,
			reason: `the tag ${JSON.stringify(tag)} does not match the package version ${version} (expected v${version})`,
		};
	}
	return { ok: true };
}

export type CommitCheck =
	| { readonly ok: true; readonly commit: string }
	| { readonly ok: false; readonly reason: string };

/**
 * A tag releases only a commit of `main`: the one checked out in `folder` must be on origin's main, as last fetched.
 * Without the history to tell, the reason says so, and never that the commit isn't there.
 */
export function checkReleaseCommit(folder: string): CommitCheck {
	const git = (...args: string[]) => spawnSync("git", args, { cwd: folder, encoding: "utf8" });
	const commit = git("rev-parse", "HEAD").stdout?.trim() || "HEAD";
	const unknown = (why: string): CommitCheck => ({
		ok: false,
		reason: `can't tell whether commit ${commit} is on origin/main: ${why}`,
	});
	const found = git("merge-base", "--is-ancestor", "HEAD", "refs/remotes/origin/main");
	if (found.status === 0) return { ok: true, commit };
	// 1 is Git's "no"; anything else is an error, such as an origin/main that was never fetched.
	if (found.status !== 1) {
		return unknown(found.error?.message ?? found.stderr.trim().replaceAll(/\s+/g, " "));
	}
	// A shallow history ends early, so there Git's "no" can be about a commit of main.
	if (git("rev-parse", "--is-shallow-repository").stdout.trim() !== "false") {
		return unknown("this checkout's history is shallow");
	}
	return { ok: false, reason: `commit ${commit} isn't on origin/main, so it can't be released` };
}

export type ReleaseKind = "prerelease" | "latest";

/**
 * How the GitHub Release is marked (ADR 0036): the beta's `0.<minor>.0-beta.<n>` and a version without a pre-release
 * part are marked latest, so `/releases/latest` finds them; a `-pre.<n>` version, or any other form, is a pre-release.
 */
export function releaseKind(version: string): ReleaseKind {
	const match = SEMVER.exec(version);
	if (match === null) return "prerelease";
	const pre = match[4];
	return pre === undefined || /^beta\.(0|[1-9]\d*)$/.test(pre) ? "latest" : "prerelease";
}

/**
 * Negative when the version `a` comes before `b`, positive when after, 0 when neither does, by Semantic Versioning's
 * precedence: `0.13.0-beta.2`, `0.13.0-beta.10`, `0.13.0`. Throws on a version that isn't semver.
 */
export function compareVersions(a: string, b: string): number {
	const [x, y] = [parts(a), parts(b)];
	for (const [i, part] of x.core.entries()) {
		const by = part - (y.core[i] ?? 0);
		if (by !== 0) return by;
	}
	// A version without a pre-release part comes after its pre-releases.
	if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length;
	for (const [i, part] of x.pre.entries()) {
		const other = y.pre[i];
		if (other === undefined) return 1;
		if (part === other) continue;
		const [n, m] = [/^\d+$/.test(part), /^\d+$/.test(other)];
		if (n && m) return Number(part) - Number(other);
		// A number comes before a word.
		if (n !== m) return n ? -1 : 1;
		return part < other ? -1 : 1;
	}
	return x.pre.length - y.pre.length;
}

/** A version's three numbers and its pre-release identifiers. */
function parts(version: string): { readonly core: number[]; readonly pre: string[] } {
	const match = SEMVER.exec(version);
	if (match === null) throw new Error(`${JSON.stringify(version)} is not semver`);
	return { core: match.slice(1, 4).map(Number), pre: match[4]?.split(".") ?? [] };
}

if (import.meta.main) {
	const tag = process.argv[2] ?? "";
	const manifest = new URL("../package.json", import.meta.url);
	const { version } = JSON.parse(readFileSync(manifest, "utf8")) as { version: string };
	const named = checkReleaseTag(tag, version);
	const check = named.ok ? checkReleaseCommit(import.meta.dirname) : named;
	if (check.ok) {
		process.stdout.write(
			`${tag} matches shipfr ${version}\ncommit ${check.commit} is on origin/main\n`,
		);
		const output = process.env.GITHUB_OUTPUT;
		if (output !== undefined && output !== "")
			appendFileSync(output, `kind=${releaseKind(version)}\n`);
	} else {
		process.stderr.write(`release-tag: ${check.reason}\n`);
		process.exitCode = 1;
	}
}
