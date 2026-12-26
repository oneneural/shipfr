import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { link, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { IssueCreate, IssueEdit } from "@shipfr/contracts";
import { type FileOps, fileOpsFor, retryHeldFiles } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { type HeldFile, holdFile, holdToSave, NO_HELD_FILES } from "../../../test/held-file.ts";
import { skipped } from "../../../test/skips.ts";
import { spawns } from "../../../test/timeouts.ts";
import { failed, machine, type Run, success } from "./harness.ts";
import { bin } from "./service-harness.ts";

// SHIP-364.4 (ADR 0036, call 8), through the CLI: an issue edit whose file another program holds open fails after the
// held-file bound with io.failure (exit 6) and the hint to close it, the file byte for byte, no temporary file and no
// idempotency receipt; once the file is let go, the same call with the same key lands once. On every system the hold
// is a fake refusal; on Windows also a real one, a PowerShell child holding the file without delete sharing.

type M = ReturnType<typeof machine>;

const ISSUES = [".shipfr", "issues"];
const ATL_42 = "ATL-42-add-email-sign-in.md";
const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-112233445577";
const HINT =
	"Another program may have the file open (an editor, a sync tool or a virus scanner), or the file is read-only or this user may not change it. Close it in that program, or check its permissions, then try again.";
const ARGS = [
	"issue",
	"edit",
	"ATL-42",
	"--status",
	"in_progress",
	"--idempotency-key",
	KEY,
	"--json",
] as const;

async function registered(): Promise<{ m: M; atlas: string; file: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	return { m, atlas, file: join(atlas, ...ISSUES, ATL_42) };
}

const temps = (atlas: string): string[] =>
	readdirSync(join(atlas, ...ISSUES)).filter((name) => name.startsWith("."));

/** What runtime.sqlite holds: every receipt's key and state, and how many journal entries are left. */
function runtime(m: M): { receipts: { key: string; state: string }[]; writes: number } {
	const path = join(m.data, "runtime.sqlite");
	if (!existsSync(path)) return { receipts: [], writes: 0 };
	const db = new DatabaseSync(path, { readOnly: true });
	try {
		const receipts = db.prepare("SELECT key, state FROM receipts ORDER BY key").all() as {
			key: string;
			state: string;
		}[];
		const { n } = db.prepare("SELECT count(*) AS n FROM writes").get() as { n: number };
		return { receipts: receipts.map(({ key, state }) => ({ key, state })), writes: Number(n) };
	} finally {
		db.close();
	}
}

/** The failed edit: exit 6, io.failure with the hint, the file as it was, no temporary file and no receipt. */
function refusedWhileHeld(m: M, atlas: string, run: Run, before: Buffer): void {
	expect(run.code, run.stdout).toBe(6);
	const { error } = failed(run);
	expect(error).toMatchObject({ code: "io.failure", hint: HINT });
	expect(["EPERM", "EACCES", "EBUSY"]).toContain(error.details?.errno);
	expect(readFileSync(join(atlas, ...ISSUES, ATL_42)).equals(before)).toBe(true);
	expect(temps(atlas)).toStrictEqual([]);
	expect(runtime(m)).toStrictEqual({ receipts: [], writes: 0 });
}

/** The same call once the file is let go: the edit lands once, with exactly one receipt, and again answers alike. */
async function landsOnce(m: M, atlas: string, before: Buffer): Promise<void> {
	const retry = await m.run(ARGS, atlas);
	expect(retry.code, retry.stdout).toBe(0);
	const edited = success<IssueEdit>(retry).data;
	expect(edited).toMatchObject({ change: "replaced", previous_status: "todo" });
	const expected = before.toString("utf8").replace("status: todo", "status: in_progress");
	expect(readFileSync(join(atlas, ...ISSUES, ATL_42), "utf8")).toBe(expected);
	expect(temps(atlas)).toStrictEqual([]);
	expect(runtime(m)).toStrictEqual({ receipts: [{ key: KEY, state: "done" }], writes: 0 });
	const again = await m.run(ARGS, atlas);
	expect(success<IssueEdit>(again).data).toStrictEqual(edited);
	expect(readFileSync(join(atlas, ...ISSUES, ATL_42), "utf8")).toBe(expected);
}

describe("an issue file another program holds open", () => {
	it("fails an edit with a key after the bound, writing nothing; let go, the same key lands once", async () => {
		const { m, atlas, file } = await registered();
		const before = readFileSync(file);
		let held = true;
		const refusing = (path: string): void => {
			if (held && path === file) {
				throw Object.assign(new Error(`EBUSY: resource busy or locked, rename '${path}'`), {
					code: "EBUSY",
				});
			}
		};
		const real: FileOps = { open, link, unlink, rename };
		// Windows' calls, the retry included, with a refusal while held and a clock that moves only when it waits.
		let time = 0;
		const ops = retryHeldFiles(
			{
				...real,
				rename: async (from, to) => {
					refusing(to);
					await rename(from, to);
				},
			},
			{
				now: () => time,
				wait: async (ms) => {
					time += ms;
				},
			},
		);
		refusedWhileHeld(m, atlas, await m.run(ARGS, atlas, ops), before);
		held = false;
		await landsOnce(m, atlas, before);
	});

	it.skipIf(NO_HELD_FILES !== undefined)(
		skipped("does the same while a real program holds it on Windows", NO_HELD_FILES),
		async () => {
			const { m, atlas, file } = await registered();
			const before = readFileSync(file);
			const holder = await holdFile(file, "Read");
			try {
				refusedWhileHeld(m, atlas, await m.run(ARGS, atlas), before);
			} finally {
				await holder.release();
			}
			await landsOnce(m, atlas, before);
		},
	);
});

const REAL: FileOps = { open, link, unlink, rename };

/** The atlas issue's text as the person saves it in their editor while ShipFR waits. */
const typed = (before: Buffer): string => `${before.toString("utf8")}\nWhat the person typed.\n`;

describe("an issue file saved in an editor while an edit waits for it (SHIP-495)", () => {
	/** The edit answers a conflict, and the person's text is there; the same edit again keeps both. */
	async function keptBoth(
		m: M,
		atlas: string,
		file: string,
		run: Run,
		text: string,
	): Promise<void> {
		expect(run.code, run.stdout).toBe(4);
		expect(failed(run).error.code).toBe("conflict.stale_revision");
		expect(readFileSync(file, "utf8")).toBe(text);
		expect(temps(atlas)).toStrictEqual([]);
		expect((await m.run(ARGS, atlas)).code).toBe(0);
		expect(readFileSync(file, "utf8")).toBe(text.replace("status: todo", "status: in_progress"));
	}

	it("is a conflict, and the person's text stays", async () => {
		const { m, atlas, file } = await registered();
		const text = typed(readFileSync(file));
		let held = true;
		const ops = retryHeldFiles(
			{
				...REAL,
				rename: async (from, to) => {
					if (held && to === file) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
					await rename(from, to);
				},
			},
			{
				wait: async () => {
					writeFileSync(file, text);
					held = false;
				},
			},
		);
		await keptBoth(m, atlas, file, await m.run(ARGS, atlas, ops), text);
	});

	it.skipIf(NO_HELD_FILES !== undefined)(
		skipped("is the same with a real program that saves it on Windows", NO_HELD_FILES),
		spawns,
		async () => {
			const { m, atlas, file } = await registered();
			const text = typed(readFileSync(file));
			const editor = await holdToSave(file, text);
			let saved: Promise<void> | undefined;
			// Real calls and waits; the first refusal has the editor save. Long enough for a slow runner's PowerShell.
			const ops = fileOpsFor("win32", {
				boundMs: 30_000,
				onRetry: () => {
					saved ??= editor.release();
				},
			});
			const run = await m.run(ARGS, atlas, ops);
			expect(saved).toBeDefined();
			await saved;
			await keptBoth(m, atlas, file, run, text);
		},
	);

	it.skipIf(NO_HELD_FILES !== undefined)(
		skipped("is never lost to the shipfr command itself on Windows", NO_HELD_FILES),
		spawns,
		async () => {
			const { m, atlas, file } = await registered();
			const text = typed(readFileSync(file));
			const editor = await holdToSave(file, text);
			const child = spawn(process.execPath, [bin, ...ARGS], {
				cwd: atlas,
				env: childEnv({
					PATH: process.env.PATH,
					HOME: m.home,
					SHIPFR_HOME: m.data,
					NO_COLOR: "1",
				}),
			});
			let stdout = "";
			child.stdout.on("data", (chunk: Buffer) => {
				stdout += chunk.toString("utf8");
			});
			const exited = once(child, "close");
			// Its temporary file is there: it has looked, and waits for the editor.
			while (temps(atlas).length === 0 && child.exitCode === null)
				await new Promise((resolve) => setTimeout(resolve, 2));
			await editor.release();
			const [code] = (await exited) as [number | null];
			// A conflict; or, when the editor took longer than the second ShipFR waits, a held file. Never ok.
			const { error } = failed({ code: code ?? -1, stdout, stderr: "" });
			expect(["conflict.stale_revision", "io.failure"]).toContain(error.code);
			expect(readFileSync(file, "utf8")).toBe(text);
			expect(temps(atlas)).toStrictEqual([]);
		},
	);
});

describe("a new issue another program holds as it appears (SHIP-496)", () => {
	const CREATE = ["issue", "create", "--title", "Seed", "--json"] as const;

	type Names = Readonly<{ claim: string; path: string }>;

	/** Runs the create with `opened` called once the new file is there, before ShipFR's clean-up. */
	async function created(
		m: M,
		atlas: string,
		opened: (names: Names) => Promise<void>,
		ops: (calls: FileOps) => FileOps,
	): Promise<{ id: string; path: string }> {
		let path = "";
		const run = await m.run(
			CREATE,
			atlas,
			ops({
				...REAL,
				link: async (from, to) => {
					await link(from, to);
					path = to;
					await opened({ claim: from, path: to });
				},
			}),
		);
		expect(run.code, run.stdout).toBe(0);
		const { id } = success<IssueCreate>(run).data.issue;
		if (id === null) throw new Error("the new issue has no ID");
		return { id, path };
	}

	async function editable(m: M, atlas: string, id: string, path: string): Promise<void> {
		const run = await m.run(["issue", "edit", id, "--title", "Edit 0", "--json"], atlas);
		expect(run.code, run.stdout).toBe(0);
		expect(readFileSync(path, "utf8")).toContain("Edit 0");
		expect(statSync(path).nlink).toBe(1);
	}

	// Windows refuses to change only the name a program opened the file by. A scanner sees the temporary name as the file
	// is written, then the issue's: held by both, neither goes, and the file is left with two.
	describe.each([
		{ by: "its temporary name", held: ["claim"], links: 1 },
		{ by: "the issue's name", held: ["path"], links: 1 },
		{ by: "both its names", held: ["claim", "path"], links: 2 },
	] as const)("by $by", ({ held, links }) => {
		const holdAll = (names: Names): Promise<HeldFile[]> =>
			Promise.all(held.map((name) => holdFile(names[name], "Read")));
		const letGo = async (scanners: readonly HeldFile[]): Promise<void> => {
			await Promise.all(scanners.map((each) => each.release()));
		};

		it.skipIf(NO_HELD_FILES !== undefined)(
			skipped("leaves one name once a real scanner lets go of it on Windows", NO_HELD_FILES),
			spawns,
			async () => {
				const { m, atlas } = await registered();
				let scanners: HeldFile[] = [];
				let released: Promise<void> | undefined;
				const { id, path } = await created(
					m,
					atlas,
					async (names) => {
						scanners = await holdAll(names);
					},
					(calls) =>
						fileOpsFor(
							"win32",
							{
								boundMs: 30_000,
								onRetry: () => {
									released ??= letGo(scanners);
								},
							},
							calls,
						),
				);
				expect(released, "the scanner never held it").toBeDefined();
				await released;
				expect(statSync(path).nlink).toBe(1);
				expect(temps(atlas)).toStrictEqual([]);
				await editable(m, atlas, id, path);
			},
		);

		it.skipIf(NO_HELD_FILES !== undefined)(
			skipped(
				"can be edited after a real scanner held it past the create on Windows",
				NO_HELD_FILES,
			),
			spawns,
			async () => {
				const { m, atlas } = await registered();
				let scanners: HeldFile[] = [];
				let made: { id: string; path: string };
				let left: number;
				try {
					made = await created(
						m,
						atlas,
						async (names) => {
							scanners = await holdAll(names);
						},
						(calls) => fileOpsFor("win32", {}, calls),
					);
					left = statSync(made.path).nlink;
				} finally {
					await letGo(scanners);
				}
				expect(left).toBe(links);
				await editable(m, atlas, made.id, made.path);
			},
		);
	});
});
