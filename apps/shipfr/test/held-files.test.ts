import { existsSync, readdirSync, readFileSync } from "node:fs";
import { link, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { IssueEdit } from "@shipfr/contracts";
import { type FileOps, retryHeldFiles } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { holdFile, NO_HELD_FILES } from "../../../test/held-file.ts";
import { skipped } from "../../../test/skips.ts";
import { failed, machine, type Run, success } from "./harness.ts";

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
