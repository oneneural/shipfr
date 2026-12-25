import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { program } from "../../../test/program.ts";
import { main } from "../src/compose.ts";
import { machine, type Run } from "./harness.ts";
import { shipfr, startService, until } from "./service-harness.ts";

// SHIP-401: every write asks Git which branch the registered checkout is on (ADR 0008), and Git may take seconds to
// answer. It is asked before the project lock, so a second writer, which gives a holder 2 s, isn't refused for it.

type Machine = ReturnType<typeof machine>;

/** Longer than the 2 s a writer waits for one holder, and shorter than the 5 s Git gets. */
const SLOW_MS = 3_000;

/**
 * A `git` first on the PATH that runs the real one. After `slow()`, the next call alone waits `SLOW_MS` first, and
 * `asked()` says whether it has begun.
 */
function slowGit(m: Machine) {
	const folder = join(m.root, "slow-git");
	mkdirSync(folder);
	const next = join(folder, "next-is-slow");
	const began = join(folder, "slow-call-began");
	program(
		join(folder, "git"),
		`
const fs = process.getBuiltinModule("node:fs");
const { spawnSync } = process.getBuiltinModule("node:child_process");
const answer = () => {
	const ran = spawnSync("git", process.argv.slice(2), {
		stdio: "inherit",
		env: { ...process.env, PATH: ${JSON.stringify(process.env.PATH)} },
		windowsHide: true,
	});
	process.exitCode = ran.status ?? 1;
};
let slow = true;
try {
	fs.unlinkSync(${JSON.stringify(next)});
} catch {
	slow = false;
}
if (slow) {
	fs.writeFileSync(${JSON.stringify(began)}, "");
	setTimeout(answer, ${SLOW_MS});
} else answer();
`,
	);
	return {
		path: `${folder}${delimiter}${process.env.PATH}`,
		slow: () => writeFileSync(next, ""),
		asked: () => existsSync(began),
	};
}

async function edit(
	m: Machine,
	cwd: string,
	path: string,
	change: readonly string[],
	how: "in-process" | "service",
): Promise<Run> {
	let stdout = "";
	let stderr = "";
	const code = await main({
		argv: ["issue", "edit", "ATL-42", ...change, "--json"],
		cwd,
		env: childEnv({ PATH: path, HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1" }),
		platform: process.platform,
		home: m.home,
		stdout: { write: (text: string) => (stdout += text), isTTY: false },
		stderr: { write: (text: string) => (stderr += text), isTTY: false },
		...(how === "service" ? {} : { service: "off" }),
	});
	return { code, stdout, stderr };
}

describe("a second writer while the first one's Git is slow", () => {
	it.each([
		["in-process", "service"],
		["service", "in-process"],
	] as const)("isn't refused: the first %s, the second %s", async (first, second) => {
		const m = machine();
		const atlas = m.project("atlas");
		const init = spawnSync("git", ["init", "-q", "-b", "main"], {
			cwd: atlas,
			env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		});
		expect(init.status, init.stderr).toBe(0);
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const git = slowGit(m);
		await startService(m, { PATH: git.path });

		git.slow();
		const slow = edit(m, atlas, git.path, ["--priority", "low"], first);
		await until(git.asked);
		const other = await edit(m, atlas, git.path, ["--assignee", "dana"], second);
		const done = await slow;

		expect(other.code, other.stdout).toBe(0);
		expect(done.code, done.stdout).toBe(0);
		const text = readFileSync(
			join(atlas, ".shipfr", "issues", "ATL-42-add-email-sign-in.md"),
			"utf8",
		);
		expect(text).toContain("priority: low");
		expect(text).toMatch(/^assignee: "?dana"?$/m);
	});
});
