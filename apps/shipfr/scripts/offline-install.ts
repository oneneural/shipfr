// Installing a shipfr tarball the way a person would, offline: what smoke.ts and first-run.ts share. npm gets a
// temporary prefix, cache, HOME and config, and a registry at a dead local address, so an install that needs anything
// beyond the tarball fails.
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { windowsEnv } from "./installed.ts";

/** A registry nothing answers at, kept for it in the workspace's test/ports.ts. */
export const DEAD_REGISTRY = "http://127.0.0.1:4399/";

/**
 * The tarball to install: `given`, else the one `pnpm release:pack` wrote into `app`'s release folder. Throws, saying
 * what to do, when there is none or more than one there.
 */
export function packedTarball(app: string, given: string | undefined): string {
	if (given !== undefined) return resolve(given);
	const folder = join(app, "release");
	const found = existsSync(folder)
		? readdirSync(folder).filter((f) => /^shipfr-.+\.tgz$/.test(f))
		: [];
	if (found.length !== 1)
		throw new Error(
			`expected one shipfr-*.tgz in ${folder}; run \`pnpm release:pack\` or pass a path`,
		);
	return join(folder, found[0] ?? "");
}

/**
 * npm's environment for an offline install into `prefix`, under `home`, with its cache and config in `root`: only what
 * npm needs, so nothing comes from the caller's npm config, pnpm's script variables or HOME (on Windows, with the
 * machine's own variables a program there needs, installed.ts).
 */
export function offlineNpmEnv(
	root: string,
	home: string,
	prefix: string,
	path: string,
): Record<string, string> {
	return {
		PATH: path,
		HOME: home,
		npm_config_cache: join(root, "npm-cache"),
		npm_config_prefix: prefix,
		npm_config_userconfig: join(home, ".npmrc"),
		npm_config_globalconfig: join(root, "npmrc-global"),
		npm_config_registry: DEAD_REGISTRY,
		npm_config_offline: "true",
		npm_config_audit: "false",
		npm_config_fund: "false",
		npm_config_update_notifier: "false",
		npm_config_fetch_retries: "0",
		npm_config_fetch_timeout: "2000",
		...windowsEnv(root, home),
	};
}
