// Publishes a Release's tarball to npm as @oneneural/shipfr under `latest`, and proves npm serves its bytes (ADR 0036):
// `node apps/shipfr/scripts/npm-publish.ts shipfr-<version>.tgz [--registry <url>] [--wait <seconds>]`.
// The Release workflow's publish job runs it before anything is installed, so it imports only `node:*` and its
// neighbours. npm signs itself in through trusted publishing (OIDC); no token is read or stored here. Running it again
// is safe: a version already on npm with the same bytes is a success that publishes nothing, one with other bytes fails.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { npmCommand } from "./installed.ts";
import { PACKAGE_NAME, releaseTarball } from "./npm-package.ts";
import { compareVersions } from "./release-tag.ts";

const REGISTRY = "https://registry.npmjs.org/";

/** How long npm may take to show a version: its CDN keeps a package's metadata for 5 minutes. */
const WAIT_SECONDS = 600;

/** What of npm's package metadata this reads. */
interface Packument {
	readonly "dist-tags"?: { readonly latest?: string };
	readonly versions?: Readonly<
		Record<string, { readonly dist: { readonly integrity?: string; readonly tarball: string } }>
	>;
}

/** What waiting can't fix: `until` doesn't try again after one. */
class Refused extends Error {}

/** `attempt`'s answer, tried again after any failure but a `Refused` until `deadline`; then the last failure. */
async function until<T>(deadline: number, attempt: () => Promise<T>): Promise<T> {
	for (let pause = 1_000; ; pause = Math.min(pause * 2, 15_000)) {
		try {
			return await attempt();
		} catch (error) {
			if (error instanceof Refused || Date.now() + pause > deadline) throw error;
			await sleep(pause);
		}
	}
}

/**
 * The package's metadata, empty when npm has no such package: `fresh` past npm's CDN, as npm reads it before a write;
 * otherwise what an install reads.
 */
async function packument(registry: string, fresh: boolean): Promise<Packument> {
	const url = new URL(PACKAGE_NAME.replace("/", "%2f") + (fresh ? "?write=true" : ""), registry);
	const accept = fresh ? "application/json" : "application/vnd.npm.install-v1+json";
	const response = await fetch(url, { headers: { accept }, signal: AbortSignal.timeout(30_000) });
	if (response.status === 404) return {};
	if (!response.ok) throw new Error(`${url} answered ${response.status}`);
	return (await response.json()) as Packument;
}

async function publish(tarball: string, registry: string, wait: number): Promise<void> {
	const name = basename(tarball);
	const version = /^shipfr-(.+)\.tgz$/.exec(name)?.[1];
	if (version === undefined || name !== releaseTarball(version))
		throw new Refused(`${name} is not a Release's tarball, shipfr-<version>.tgz`);
	const id = `${PACKAGE_NAME}@${version}`;
	const say = (line: string): boolean => process.stdout.write(`npm-publish: ${line}\n`);

	const bytes = readFileSync(tarball);
	const sha256 = createHash("sha256").update(bytes).digest("hex");
	const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
	const expected = readFileSync(`${tarball}.sha256`, "utf8").trim().split(/\s+/)[0];
	if (sha256 !== expected)
		throw new Refused(`${name}'s SHA-256 is ${sha256}, not ${expected}, as its .sha256 file says`);

	/** The version as `metadata` has it, if it has it. Refuses one with other bytes. */
	const published = (metadata: Packument) => {
		const versions = metadata.versions ?? {};
		const found = Object.hasOwn(versions, version) ? versions[version]?.dist : undefined;
		if (found !== undefined && found.integrity !== integrity)
			throw new Refused(
				`${id} is already on npm with other bytes (${found.integrity}, the Release's are ${integrity}). ` +
					"npm never takes a version twice: release the next one",
			);
		return found;
	};
	const read = (): Promise<Packument> =>
		until(Date.now() + Math.min(wait, 60_000), () => packument(registry, true));

	const before = await read();
	const already = published(before) !== undefined;
	const current = before["dist-tags"]?.latest;
	if (already) {
		say(`${id} is already on npm with the Release's bytes: nothing to publish`);
	} else {
		if (current !== undefined && compareVersions(current, version) > 0)
			throw new Refused(
				`npm's latest is ${current}, newer than ${version}: publishing it would move latest back. ` +
					"Release the next version instead",
			);
		const npm = npmCommand();
		const args = ["publish", `./${name}`, "--tag", "latest", "--access", "public"];
		const run = spawnSync(npm.file, [...npm.args, ...args, "--registry", registry], {
			cwd: dirname(resolve(tarball)),
			stdio: "inherit",
		});
		if (run.error) throw run.error;
		// npm can fail after the registry took the version (a lost answer), so what npm holds decides.
		if (run.status !== 0 && published(await read()) === undefined)
			throw new Refused(`npm publish failed (exit ${run.status}), and ${id} is not on npm`);
	}

	const latest = await until(Date.now() + wait, async () => {
		const metadata = await packument(registry, false);
		const dist = published(metadata);
		if (dist === undefined) throw new Error(`npm doesn't show ${id} yet`);
		const tag = metadata["dist-tags"]?.latest;
		// A version published before may no longer be latest: a newer one is, or a maintainer moved it back.
		if (!already && tag !== version) throw new Error(`npm's latest is ${tag}, not ${version} yet`);
		const response = await fetch(dist.tarball, { signal: AbortSignal.timeout(60_000) });
		if (!response.ok) throw new Error(`${dist.tarball} answered ${response.status}`);
		const served = createHash("sha256").update(new Uint8Array(await response.arrayBuffer()));
		if (served.digest("hex") !== sha256)
			throw new Refused(`${dist.tarball} doesn't serve the Release's bytes (SHA-256 ${sha256})`);
		return tag;
	});
	say(`npm serves ${id} with the Release's bytes, SHA-256 ${sha256}`);
	say(latest === version ? `latest is ${version}` : `latest is ${latest}, left as it is`);
}

if (import.meta.main) {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			registry: { type: "string", default: REGISTRY },
			wait: { type: "string", default: String(WAIT_SECONDS) },
		},
	});
	const tarball = join(positionals[0] ?? "");
	try {
		await publish(tarball, values.registry, Number(values.wait) * 1_000);
	} catch (error) {
		process.stderr.write(`npm-publish: ${error instanceof Error ? error.message : error}\n`);
		process.exitCode = 1;
	}
}
