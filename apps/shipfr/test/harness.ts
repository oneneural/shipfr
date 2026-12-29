import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { Envelope, FailureEnvelope, SuccessEnvelope } from "@shipfr/contracts";
import type { UpgradePorts } from "@shipfr/core";
import type { FileOps } from "@shipfr/store";
import { afterAll, afterEach, expect } from "vitest";
import { logMachine, type StopOptions, stopServices } from "../../../test/services.ts";
import { removeFolder, tempRoot } from "../../../test/temp.ts";
import { main } from "../src/compose.ts";
import { TEST_STEP } from "./upgrade-step.ts";

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));

/** The app's version, as `shipfr --version` prints it. */
export const VERSION: string = (
	JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
		version: string;
	}
).version;
const made: string[] = [];
/** Every machine of this file: a test that timed out may still be running, and start a service, after its afterEach. */
const everMade: string[] = [];

/**
 * Stops every service of the machines' data folders, however it was started (a test, `shipfr open`, an MCP server),
 * one that no lock names yet included, then removes the machines. This runs after the test file's own afterEach hooks
 * (they close its MCP clients and child processes), and again after the file for every machine it made (SHIP-280).
 * It reads the process list once however many machines there are (`service-teardown.test.ts`).
 */
export async function clear(folders: readonly string[], options?: StopOptions): Promise<void> {
	// One read of the process list for every machine: on Windows each read is a PowerShell process.
	await stopServices(
		folders.map((folder) => join(folder, "home", "shipfr-data")),
		options,
	);
	for (const folder of folders) await removeFolder(folder);
}

afterEach(() => clear(made.splice(0)));
afterAll(() => clear(everMade.splice(0)));

export interface Run {
	readonly code: number;
	readonly stdout: string;
	readonly stderr: string;
}

/** A name ShipFR gives a file while it writes it: `tempPath` in the store's `atomic.ts`. */
const OWN_TEMP = /^\..+\.\d+\.[0-9a-f]{8}\.tmp$/;

/**
 * The files of a folder by name, sorted; none when it isn't there. ShipFR's own temporary names are left out, and no
 * other hidden one: a record's name shows a moment before the temporary ones beside it go, so a test that lists a
 * folder as soon as a write shows would count them (SHIP-762).
 */
export function filesOf(folder: string): string[] {
	if (!existsSync(folder)) return [];
	return readdirSync(folder)
		.filter((name) => !OWN_TEMP.test(name))
		.sort();
}

const NOW = new Date("2026-11-29T12:00:00.500Z");

/**
 * A throwaway machine: a temporary HOME, a data folder (SHIPFR_HOME) inside it that doesn't exist yet, and project
 * folders copied byte for byte from the fixtures. Nothing touches the real home.
 */
export function machine() {
	const root = tempRoot("shipfr-e2e-");
	made.push(root);
	everMade.push(root);
	const { testPath, currentTestName } = expect.getState();
	logMachine(
		root,
		`${relative(process.cwd(), testPath ?? "?")} > ${currentTestName ?? "(outside a test)"}`,
	);
	const home = join(root, "home");
	const data = join(home, "shipfr-data");
	mkdirSync(home);
	let ids = 0;

	return {
		root,
		home,
		data,
		registryPath: join(data, "config.json"),

		/** Copies a fixture project to `~/dev/<as>` and returns its path. */
		project(fixture: string, as = fixture): string {
			const path = join(home, "dev", as);
			cpSync(join(fixtures, fixture), path, { recursive: true });
			return path;
		},

		folder(relative: string): string {
			const path = join(home, relative);
			mkdirSync(path, { recursive: true });
			return path;
		},

		/**
		 * Runs `shipfr <args>` in-process from `cwd`, without colour, with a fixed clock and sequential UUIDs, and
		 * optionally filesystem calls that fail and text on standard input (none reads as empty, not a terminal).
		 */
		run(
			args: readonly string[],
			cwd = home,
			fileOps?: FileOps,
			stdin?: string | Uint8Array,
		): Promise<Run> {
			return runIn({}, args, cwd, fileOps, stdin);
		},

		/** `run`, with more environment variables, such as SHIPFR_PROJECTS_HOME. */
		runWith(
			env: Readonly<Record<string, string>>,
			args: readonly string[],
			cwd = home,
		): Promise<Run> {
			return runIn(env, args, cwd);
		},

		/**
		 * `run` on the real clock, for a test that compares what it writes with a service's, which runs on the real
		 * clock: a receipt from the fixed clock is older than a service keeps one.
		 */
		runNow(args: readonly string[], cwd = home): Promise<Run> {
			return runIn({}, args, cwd, undefined, undefined, () => new Date());
		},

		/**
		 * `run` with the test-only format step (ADR 0032, call 8) given to `project upgrade` and to the reads' note, as
		 * a ShipFR with a real step would run.
		 */
		runUpgrading(args: readonly string[], cwd = home): Promise<Run> {
			return runIn({}, args, cwd, undefined, undefined, undefined, { steps: [TEST_STEP] });
		},

		registry(): unknown {
			return existsSync(join(data, "config.json"))
				? JSON.parse(readFileSync(join(data, "config.json"), "utf8"))
				: null;
		},
	};

	async function runIn(
		env: Readonly<Record<string, string>>,
		args: readonly string[],
		cwd: string,
		fileOps?: FileOps,
		stdin?: string | Uint8Array,
		now: () => Date = () => NOW,
		upgrade?: UpgradePorts,
	): Promise<Run> {
		let stdout = "";
		let stderr = "";
		const code = await main({
			argv: args,
			cwd,
			env: { HOME: home, SHIPFR_HOME: data, NO_COLOR: "1", ...env },
			platform: process.platform,
			home,
			stdin: {
				isTTY: false,
				async *[Symbol.asyncIterator]() {
					yield stdin ?? "";
				},
			},
			stdout: { write: (text: string) => (stdout += text), isTTY: false },
			stderr: { write: (text: string) => (stderr += text), isTTY: false },
			clock: { now },
			...(fileOps === undefined ? {} : { fileOps }),
			...(upgrade === undefined ? {} : { upgrade }),
			ids: {
				uuid: () => {
					ids += 1;
					return `019b3fa1-2ce8-7000-8000-${String(ids).padStart(12, "a")}`;
				},
			},
		});
		return { code, stdout, stderr };
	}
}

/**
 * The revision `shipfr <noun> show <ref>` gives, read in-process: what a write that replaces a whole body, sets a section
 * or removes a view must name (ADR 0035), and a document's body or review, or a request's answer (ADR 0017).
 */
export async function revisionIn(
	m: Pick<ReturnType<typeof machine>, "run">,
	noun: string,
	ref: string,
	cwd: string,
): Promise<string> {
	const run = await m.run([noun, "show", ref, "--json"], cwd);
	const parsed = JSON.parse(run.stdout) as Envelope<Record<string, { revision?: string | null }>>;
	const revision = parsed.ok ? parsed.data[noun === "doc" ? "document" : noun]?.revision : null;
	if (typeof revision !== "string")
		throw new Error(`no revision for ${noun} ${ref}: ${run.stdout}`);
	return revision;
}

/** Parses the one JSON envelope a successful `--json` run prints. */
export function success<T>(run: Run): SuccessEnvelope<T> {
	const parsed = JSON.parse(run.stdout) as Envelope<T>;
	if (!parsed.ok) throw new Error(`expected success, got ${run.stdout}`);
	return parsed;
}

/** Parses the one JSON envelope a failed `--json` run prints. */
export function failed(run: Run): FailureEnvelope {
	const parsed = JSON.parse(run.stdout) as Envelope<unknown>;
	if (parsed.ok) throw new Error(`expected failure, got ${run.stdout}`);
	return parsed;
}

/** Every path under `root` with its type, mode, size, mtime and content hash. */
export function snapshot(root: string): Record<string, string> {
	const result: Record<string, string> = {};
	if (!existsSync(root)) return result;
	const walk = (path: string, rel: string): void => {
		const info = lstatSync(path, { bigint: true });
		const hash = info.isFile() ? createHash("sha256").update(readFileSync(path)).digest("hex") : "";
		result[rel] = `${info.mode} ${info.size} ${info.mtimeNs} ${hash}`;
		if (info.isDirectory()) {
			for (const name of readdirSync(path).sort()) walk(join(path, name), `${rel}/${name}`);
		}
	};
	walk(root, ".");
	return result;
}

export function fixtureBytes(relative: string): Buffer {
	return readFileSync(join(fixtures, relative));
}

/**
 * Settings for a test's own Git that commits and then copies the repository: no auto maintenance. `git commit` starts
 * `git maintenance run --auto --detach`, which takes and drops `.git/objects/maintenance.lock` in the background, and a
 * copy made meanwhile fails with ENOENT on `.git/objects` (SHIP-395).
 */
export const NO_GIT_MAINTENANCE: readonly string[] = ["-c", "maintenance.auto=false"];
