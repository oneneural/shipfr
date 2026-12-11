// The package npm gets (ADR 0036): `@oneneural/shipfr`, public, with the `shipfr` command. pack.ts stages this manifest
// and renames npm's tarball to the Release's asset name; the smoke test checks the installed package by these names.
// The workspace package stays `shipfr`: only the staged manifest is scoped.
import type { Manifest } from "./third-party.ts";

/** The name on npm. The placeholder 0.0.2 holds it until the beta publishes (decision-71). */
export const PACKAGE_NAME = "@oneneural/shipfr";

/** The repository npm's trusted publishing checks the package against, exactly. */
export const REPOSITORY_URL = "git+https://github.com/oneneural/shipfr.git";

/** The Release's asset for a version, the name every release has had: `shipfr-<version>.tgz`. */
export function releaseTarball(version: string): string {
	return `shipfr-${version}.tgz`;
}

/** What `npm pack` names the scoped package's tarball: `oneneural-shipfr-<version>.tgz`. */
export function npmTarball(version: string): string {
	return `${PACKAGE_NAME.slice(1).replace("/", "-")}-${version}.tgz`;
}

export type Staged =
	| { readonly ok: true; readonly manifest: Record<string, unknown> }
	| { readonly ok: false; readonly reason: string };

/**
 * The staged `package.json`: the source's version, description, license, homepage, repository and engines under
 * `@oneneural/shipfr`, with no `private`, `publishConfig.access` public (the first public publish of a scoped name
 * needs it), the one `shipfr` command and no dependencies (ADR 0002). Refused when the source's repository isn't
 * exactly the one trusted publishing checks.
 */
export function stagedManifest(source: Manifest): Staged {
	const url = source.repository?.url;
	if (url !== REPOSITORY_URL) {
		return {
			ok: false,
			reason: `repository.url is ${JSON.stringify(url)}; npm's trusted publishing needs exactly ${REPOSITORY_URL}`,
		};
	}
	return {
		ok: true,
		manifest: {
			name: PACKAGE_NAME,
			version: source.version,
			description: source.description,
			license: source.license,
			homepage: source.homepage,
			repository: source.repository,
			publishConfig: { access: "public" },
			type: "module",
			bin: { shipfr: "./dist/bin.js" },
			files: ["dist", "web", "static", "LICENSE", "THIRD-PARTY-NOTICES.md"],
			engines: source.engines,
		},
	};
}
