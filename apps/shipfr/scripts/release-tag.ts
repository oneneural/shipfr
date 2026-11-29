// Checks that a release tag names the package's version: `node apps/shipfr/scripts/release-tag.ts v0.1.0-pre.1`.
// The release workflow runs it before installing anything, so it imports only `node:*`.
import { readFileSync } from "node:fs";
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

if (import.meta.main) {
	const tag = process.argv[2] ?? "";
	const manifest = new URL("../package.json", import.meta.url);
	const { version } = JSON.parse(readFileSync(manifest, "utf8")) as { version: string };
	const check = checkReleaseTag(tag, version);
	if (check.ok) {
		process.stdout.write(`${tag} matches shipfr ${version}\n`);
	} else {
		process.stderr.write(`release-tag: ${check.reason}\n`);
		process.exitCode = 1;
	}
}
