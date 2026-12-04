import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";

// SHIP-300.3: issue show and the context pack find issues by UID through the search index's rows, trusted only while a
// file's stamp is the one indexed. Whatever happens to the files between two reads (a hand edit, a rename, a Git
// checkout, a UID copied into another file), the answer is the one reading every file gives.

type M = ReturnType<typeof machine>;

const UID = (n: number): string => `019b3fa1-2ce8-7000-8000-${String(n).padStart(12, "0")}`;
const ISSUES = join(".shipfr", "issues");
const ATL31 = "ATL-31-design-the-session-flow.md";
const ATL9 = "ATL-9-write-the-readme.md";

/** Git in the machine's temporary HOME, with no system configuration. */
function git(m: M, cwd: string, ...args: string[]): void {
	const run = spawnSync(
		"git",
		[
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.invalid",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{
			cwd,
			env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
}

async function atlas(): Promise<{ m: M; atlas: string; index: string }> {
	const m = machine();
	const path = m.project("atlas");
	expect((await m.run(["project", "add"], path)).code).toBe(0);
	return { m, atlas: path, index: join(m.data, "index.sqlite") };
}

/**
 * Each read through the index as it is now, then the same read with no index (every file read, and the rows built
 * again): the same output and exit code.
 */
async function sameAsEveryFile(m: M, cwd: string, index: string): Promise<void> {
	const reads = [
		["issue", "show", UID(42), "--json"],
		["issue", "show", UID(31), "--json"],
		["issue", "show", "ATL-31", "--json"],
		["context", UID(42), "--json"],
		["context", "ATL-42", "--json"],
	];
	const indexed = [];
	for (const args of reads) indexed.push(await m.run(args, cwd));
	expect(existsSync(index)).toBe(true);
	rmSync(index);
	for (const [i, args] of reads.entries()) {
		const full = await m.run(args, cwd);
		expect({ args, code: indexed[i]?.code, stdout: indexed[i]?.stdout }).toStrictEqual({
			args,
			code: full.code,
			stdout: full.stdout,
		});
	}
}

function edit(path: string, from: string, to: string): void {
	const text = readFileSync(path, "utf8");
	expect(text).toContain(from);
	writeFileSync(path, text.replace(from, to));
}

describe("finding issues by UID through the index (SHIP-300.3)", () => {
	it("gives what reading every file gives after a hand edit, a rename and a copied UID", async () => {
		const { m, atlas: root, index } = await atlas();
		await sameAsEveryFile(m, root, index);

		// A hand edit: ATL-31 gets a new title and now waits on ATL-9, so ATL-9 blocks it.
		edit(
			join(root, ISSUES, ATL31),
			'title: "Design the session flow"',
			`title: "Design the session flow, edited"\nblocked_by:\n  - "${UID(9)}"`,
		);
		await sameAsEveryFile(m, root, index);

		// A rename: ATL-31's file gets another name.
		renameSync(join(root, ISSUES, ATL31), join(root, ISSUES, "ATL-31-session-flow.md"));
		await sameAsEveryFile(m, root, index);

		// A UID copied into another file: ATL-9 now says it is ATL-31.
		edit(join(root, ISSUES, ATL9), `uid: "${UID(9)}"`, `uid: "${UID(31)}"`);
		const shown = await m.run(["issue", "show", UID(31), "--json"], root);
		expect(JSON.parse(shown.stdout).error.code).toBe("identity.ambiguous_id");
		await sameAsEveryFile(m, root, index);
	});

	it("gives what reading every file gives after a Git checkout rewrites and renames issue files", async () => {
		const { m, atlas: root, index } = await atlas();
		git(m, root, "init", "-q", "-b", "main");
		git(m, root, "add", "-A");
		git(m, root, "commit", "-q", "-m", "atlas");
		git(m, root, "checkout", "-q", "-b", "other");
		edit(join(root, ISSUES, ATL31), "status: in_progress", "status: done");
		git(m, root, "mv", join(ISSUES, ATL31), join(ISSUES, "ATL-31-flow.md"));
		git(m, root, "commit", "-q", "-am", "other");
		git(m, root, "checkout", "-q", "main");

		await sameAsEveryFile(m, root, index);
		git(m, root, "checkout", "-q", "other");
		await sameAsEveryFile(m, root, index);
		git(m, root, "checkout", "-q", "main");
		await sameAsEveryFile(m, root, index);
	});
});
