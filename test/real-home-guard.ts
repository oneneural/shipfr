import childProcess from "node:child_process";
import { appendFileSync } from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect } from "vitest";
import { STARTS, unmarkedChild } from "./child-env.ts";
import { REAL_HOME, REAL_HOME_LOG } from "./real-home.ts";

// The setup file of every Vitest project: refuses and logs any of the calls below on a path in the real ShipFR home,
// and any node process started with an environment not from childEnv (child-env.ts), which on Windows would find the
// runner's own profile, so the run fails naming the test (real-home.ts).

const WRAPPED = [
	"realpath",
	"readdir",
	"stat",
	"lstat",
	"mkdir",
	"rmdir",
	"open",
	"readFile",
] as const;

/** Whether `path` is the real home or inside it. */
function inRealHome(path: unknown): boolean {
	if (typeof path !== "string" && !(path instanceof URL)) return false;
	// A file URL as its path on any system (on Windows, `pathname` is `/C:/…`).
	const named =
		path instanceof URL ? (path.protocol === "file:" ? fileURLToPath(path) : path.pathname) : path;
	const absolute = resolve(named);
	return absolute === REAL_HOME || absolute.startsWith(`${REAL_HOME}${sep}`);
}

/**
 * Set by `refusedRealHome` while a test checks the guard itself, so a refusal it expects isn't logged. On `globalThis`,
 * since Vitest loads this file again for each test file while the wrapped calls stay the first load's.
 */
const state = globalThis as { shipfrExpectingRealHome?: boolean; shipfrRefusedRealHome?: number };

/**
 * Runs `work`, expecting the guard to refuse a path in the real home, or a node process started with an environment not
 * from childEnv; returns whether it did, whatever `work` made of the refusal (the store reports a home it can't list as
 * unreadable).
 */
export async function refusedRealHome(work: () => Promise<unknown>): Promise<boolean> {
	state.shipfrExpectingRealHome = true;
	const before = state.shipfrRefusedRealHome ?? 0;
	try {
		await work();
	} catch {
		// The refusal, or what the code made of it: counted below either way.
	} finally {
		state.shipfrExpectingRealHome = false;
	}
	return (state.shipfrRefusedRealHome ?? 0) > before;
}

/** The setup file: wraps the calls, once per worker. */
function guardRealHome(): void {
	const target = fs as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
	if ((target.realpath as { guarded?: boolean }).guarded === true) return;
	for (const name of WRAPPED) {
		const original = target[name];
		if (original === undefined) continue;
		const wrapped = (...args: unknown[]): Promise<unknown> => {
			if (inRealHome(args[0])) {
				state.shipfrRefusedRealHome = (state.shipfrRefusedRealHome ?? 0) + 1;
				if (state.shipfrExpectingRealHome !== true) logRefusal(name, String(args[0]));
				return Promise.reject(
					Object.assign(
						new Error(`test guard: ${name} on the real ShipFR home ${String(args[0])} refused`),
						{
							code: "SHIPFR_REAL_HOME",
						},
					),
				);
			}
			return original.apply(fs, args);
		};
		Object.assign(wrapped, { guarded: true });
		target[name] = wrapped;
	}
	syncBuiltinESMExports();
}

/** Writes a refusal to the run's log, with the test that made it, so the run fails at its end (real-home.ts). */
function logRefusal(call: string, path: string): void {
	const { currentTestName, testPath } = expect.getState();
	const log = process.env[REAL_HOME_LOG];
	const line = {
		test: `${testPath ?? "?"} > ${currentTestName ?? "(outside a test)"}`,
		call,
		path,
	};
	if (log !== undefined && log !== "") appendFileSync(log, `${JSON.stringify(line)}\n`);
}

/** Refuses a call that starts node with an environment not from childEnv, logging it with its test. */
function checkChild(name: (typeof STARTS)[number], args: readonly unknown[]): void {
	const why = unmarkedChild(name, args);
	if (why === null) return;
	state.shipfrRefusedRealHome = (state.shipfrRefusedRealHome ?? 0) + 1;
	if (state.shipfrExpectingRealHome !== true) logRefusal(name, why);
	throw Object.assign(new Error(`test guard: ${name} ${why}`), { code: "SHIPFR_CHILD_ENV" });
}

/** The setup file: wraps child_process's calls that start a process, once per worker. */
function guardChildren(): void {
	const target = childProcess as unknown as Record<string, (...args: unknown[]) => unknown>;
	if ((target.spawn as { guarded?: boolean }).guarded === true) return;
	for (const name of STARTS) {
		const original = target[name];
		if (original === undefined) continue;
		const wrapped = (...args: unknown[]): unknown => {
			checkChild(name, args);
			return original.apply(childProcess, args);
		};
		// execFile's promisified form, which util.promisify takes from the function: checked the same.
		const custom = (original as { [promisify.custom]?: (...args: unknown[]) => unknown })[
			promisify.custom
		];
		if (custom !== undefined) {
			Object.defineProperty(wrapped, promisify.custom, {
				value: (...args: unknown[]): unknown => {
					checkChild(name, args);
					return custom.apply(childProcess, args);
				},
			});
		}
		Object.assign(wrapped, { guarded: true });
		target[name] = wrapped;
	}
	syncBuiltinESMExports();
}

guardRealHome();
guardChildren();
