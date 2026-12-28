import { spawn } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type {
	AddProjectResult,
	IssueClaim,
	IssueCreate,
	IssueEdit,
	IssueShow,
	ViewEdit,
	ViewRemove,
	ViewSave,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { diedAt } from "./crash-point.ts";
import { failed, machine, type Run, revisionIn, snapshot, success } from "./harness.ts";
import { alive, bin, serviceFiles, shipfr, startService, until } from "./service-harness.ts";

// SHIP-12.3 (SHIP-67, SHIP-12 AC 3): a real `shipfr` process killed at any step of an issue write leaves the issue
// consistent, and the next write settles it: a retry with the same key gives one file and exactly one receipt. The
// processes run `test/crash-entry.ts`, the real app with a test-only way to SIGKILL itself at a named step; the
// retries run the built binary, as a person would.

type M = ReturnType<typeof machine>;

const entry = fileURLToPath(new URL("./crash-entry.ts", import.meta.url));
const ISSUES = [".shipfr", "issues"];
const ATL_42 = "ATL-42-add-email-sign-in.md";
const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";
const POINTS = ["journaled", "temp", "renamed", "receipt"] as const;

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

/** Runs `entry` (the built binary by default) without blocking, so tests can run at once. */
function run(
	m: M,
	args: readonly string[],
	cwd: string,
	{ crash, via = bin }: { crash?: string; via?: string } = {},
): Promise<Run & { signal: NodeJS.Signals | null }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [via, ...args], {
			cwd,
			env: childEnv({
				PATH: process.env.PATH,
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
				...(crash === undefined ? {} : { SHIPFR_TEST_CRASH: crash }),
			}),
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.once("error", reject);
		// On close, not exit: a killed process's last line on standard error may still be in the pipe at its exit.
		child.once("close", (code, signal) => resolve({ code: code ?? -1, signal, stdout, stderr }));
	});
}

async function registered() {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	return { m, atlas };
}

const names = (atlas: string): string[] => readdirSync(join(atlas, ...ISSUES)).sort();
const temps = (atlas: string): string[] => names(atlas).filter((name) => name.startsWith("."));
const read = (atlas: string, name: string): string =>
	readFileSync(join(atlas, ...ISSUES, name), "utf8");

/** What runtime.sqlite holds: every receipt's key and state, and how many journal entries are left. */
function runtime(m: M): { receipts: { key: string; state: string }[]; writes: number } {
	const db = new DatabaseSync(join(m.data, "runtime.sqlite"), { readOnly: true });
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

/** Kills a write at `point` and checks the process died there, leaving its journal entry. */
async function killed(m: M, args: readonly string[], cwd: string, point: string): Promise<void> {
	const crashed = await run(m, args, cwd, { crash: point, via: entry });
	expect(diedAt(crashed, point, process.platform), JSON.stringify(crashed)).toBe(true);
	expect(runtime(m).writes).toBe(1);
}

describe("a write killed mid-way, retried with the same key", () => {
	describe.each(POINTS)("at %s", (point) => {
		it("issue create: one new file, complete, and exactly one receipt", async () => {
			const { m, atlas } = await registered();
			const before = names(atlas);
			const args = [
				"issue",
				"create",
				"--title",
				"Pack the tent",
				"--idempotency-key",
				KEY,
				"--json",
			];
			await killed(m, args, atlas, point);

			const retry = await run(m, args, atlas);
			expect(retry.code, retry.stdout).toBe(0);
			const created = success<IssueCreate>(retry).data;
			expect(created.issue).toMatchObject({ id: "ATL-44", title: "Pack the tent", status: "todo" });
			expect(names(atlas)).toStrictEqual([...before, "ATL-44-pack-the-tent.md"].sort());
			expect(read(atlas, "ATL-44-pack-the-tent.md")).toContain('title: "Pack the tent"');
			expect(temps(atlas)).toStrictEqual([]);
			expect(runtime(m)).toStrictEqual({ receipts: [{ key: KEY, state: "done" }], writes: 0 });

			// Once more: the same result, nothing written.
			const again = await run(m, args, atlas);
			expect(success<IssueCreate>(again).data).toStrictEqual(created);
			expect(names(atlas)).toHaveLength(before.length + 1);
			expect(runtime(m).receipts).toHaveLength(1);
		});

		it("issue edit: the change applied once, the rest of the file as it was, and exactly one receipt", async () => {
			const { m, atlas } = await registered();
			const original = read(atlas, ATL_42);
			const args = [
				"issue",
				"edit",
				"ATL-42",
				"--status",
				"in_progress",
				"--idempotency-key",
				KEY,
				"--json",
			];
			await killed(m, args, atlas, point);

			const retry = await run(m, args, atlas);
			expect(retry.code, retry.stdout).toBe(0);
			const edited = success<IssueEdit>(retry).data;
			expect(edited).toMatchObject({ change: "replaced", previous_status: "todo" });
			const expected = original.replace("status: todo", "status: in_progress");
			expect(read(atlas, ATL_42)).toBe(expected);
			expect(temps(atlas)).toStrictEqual([]);
			expect(runtime(m)).toStrictEqual({ receipts: [{ key: KEY, state: "done" }], writes: 0 });

			const again = await run(m, args, atlas);
			expect(success<IssueEdit>(again).data).toStrictEqual(edited);
			expect(read(atlas, ATL_42)).toBe(expected);
		});
	});
});

const VIEWS = [".shipfr", "views"];
const views = (atlas: string): string[] => readdirSync(join(atlas, ...VIEWS)).sort();
const readView = (atlas: string, name: string): string =>
	readFileSync(join(atlas, ...VIEWS, name), "utf8");

// ADR 0031: a saved view's save, edit and remove are journaled writes like an issue's.
describe("a view write killed mid-way, retried with the same key", () => {
	describe.each(POINTS)("at %s", (point) => {
		it("view save: one new file, complete, and exactly one receipt", async () => {
			const { m, atlas } = await registered();
			const args = ["view", "save", "--name", "Open work", "--status", "todo"];
			const keyed = [...args, "--idempotency-key", KEY, "--json"];
			await killed(m, keyed, atlas, point);

			const retry = await run(m, keyed, atlas);
			expect(retry.code, retry.stdout).toBe(0);
			const saved = success<ViewSave>(retry).data;
			expect(saved.view).toMatchObject({ id: "view-1", name: "Open work" });
			expect(views(atlas)).toStrictEqual(["view-1-open-work.md"]);
			expect(readView(atlas, "view-1-open-work.md")).toContain("query:\n  status: [todo]\n");
			expect(runtime(m)).toStrictEqual({ receipts: [{ key: KEY, state: "done" }], writes: 0 });

			const again = await run(m, keyed, atlas);
			expect(success<ViewSave>(again).data).toStrictEqual(saved);
			expect(views(atlas)).toStrictEqual(["view-1-open-work.md"]);
		});

		it("view edit: the change applied once, the rest of the file as it was, and exactly one receipt", async () => {
			const { m, atlas } = await registered();
			expect((await run(m, ["view", "save", "--name", "Mine", "--label", "web"], atlas)).code).toBe(
				0,
			);
			const original = readView(atlas, "view-1-mine.md");
			const args = ["view", "edit", "view-1", "--layout", "board", "--idempotency-key", KEY];
			await killed(m, [...args, "--json"], atlas, point);

			const retry = await run(m, [...args, "--json"], atlas);
			expect(retry.code, retry.stdout).toBe(0);
			const edited = success<ViewEdit>(retry).data;
			expect(edited.changes).toStrictEqual([{ field: "layout", previous: null, value: "board" }]);
			const expected = original.replace(/\n---\n$/, "\nlayout: board\n---\n");
			expect(readView(atlas, "view-1-mine.md")).toBe(expected);
			expect(runtime(m)).toStrictEqual({ receipts: [{ key: KEY, state: "done" }], writes: 0 });

			const again = await run(m, [...args, "--json"], atlas);
			expect(success<ViewEdit>(again).data).toStrictEqual(edited);
			expect(readView(atlas, "view-1-mine.md")).toBe(expected);
		});
	});

	describe.each(["journaled", "receipt"] as const)("at %s", (point) => {
		it("view remove: the file gone once, and the resend answers as the first would have", async () => {
			const { m, atlas } = await registered();
			expect((await run(m, ["view", "save", "--name", "Gone"], atlas)).code).toBe(0);
			expect((await run(m, ["view", "save", "--name", "Kept"], atlas)).code).toBe(0);
			const shown = await run(m, ["view", "show", "view-1", "--json"], atlas);
			const { revision } = success<{ view: { revision: string } }>(shown).data.view;
			// The revision it read, given again with the resend, as a resend gives its first input.
			const args = [
				"view",
				"remove",
				"view-1",
				"--expected-revision",
				revision,
				"--idempotency-key",
				KEY,
				"--json",
			];
			await killed(m, args, atlas, point);

			const retry = await run(m, args, atlas);
			expect(retry.code, retry.stdout).toBe(0);
			const removed = success<ViewRemove>(retry).data;
			expect(removed).toMatchObject({ change: "removed", view: { id: "view-1", name: "Gone" } });
			expect(views(atlas)).toStrictEqual(["view-2-kept.md"]);
			expect(runtime(m)).toStrictEqual({ receipts: [{ key: KEY, state: "done" }], writes: 0 });

			const again = await run(m, args, atlas);
			expect(success<ViewRemove>(again).data).toStrictEqual(removed);
			expect(views(atlas)).toStrictEqual(["view-2-kept.md"]);
		});
	});
});

describe("an interrupted write", () => {
	it("without a key is settled by the next write to the project", async () => {
		const { m, atlas } = await registered();
		const original = read(atlas, ATL_42);
		await killed(m, ["issue", "edit", "ATL-42", "--status", "done"], atlas, "renamed");
		expect(temps(atlas)).toStrictEqual([]);
		const next = await run(m, ["issue", "edit", "ATL-43", "--status", "review"], atlas);
		expect(next.code, next.stderr).toBe(0);
		expect(read(atlas, ATL_42)).toBe(original.replace("status: todo", "status: done"));
		expect(runtime(m)).toStrictEqual({ receipts: [], writes: 0 });
	});

	it("is settled forward even after limits.document_bytes is lowered below its file (ADR 0033)", async () => {
		const { m, atlas } = await registered();
		mkdirSync(join(atlas, "docs"), { recursive: true });
		writeFileSync(join(atlas, "docs", "guide.md"), "# Guide\n");
		expect((await run(m, ["doc", "mount", "docs"], atlas)).code).toBe(0);
		const body = `# Guide\n\n${"Long text. ".repeat((900 * 1024) / 11)}\n`;
		writeFileSync(join(m.home, "guide.md"), body);
		await killed(
			m,
			[
				...["doc", "update", "docs/guide.md", "--body-file", join(m.home, "guide.md")],
				...["--expected-revision", await revisionIn(m, "doc", "docs/guide.md", atlas)],
			],
			atlas,
			"renamed",
		);
		expect(readFileSync(join(atlas, "docs", "guide.md"), "utf8")).toBe(body);
		// Lowered while the write is open: its file is now over the limit.
		expect((await run(m, ["settings", "set", "limits.document_bytes", "512KiB"], atlas)).code).toBe(
			0,
		);
		const next = await run(m, ["issue", "edit", "ATL-43", "--status", "review"], atlas);
		expect(next.code, next.stderr).toBe(0);
		// Settled forward and ended, not rolled back or blocked: recovery reads up to the highest limit.
		expect(readFileSync(join(atlas, "docs", "guide.md"), "utf8")).toBe(body);
		expect(readdirSync(join(atlas, "docs")).filter((name) => name.startsWith("."))).toStrictEqual(
			[],
		);
		expect(runtime(m)).toStrictEqual({ receipts: [], writes: 0 });
	});

	it("with a key answers its own result after the limit is lowered below its file, not not_found (ADR 0033)", async () => {
		const { m, atlas } = await registered();
		mkdirSync(join(atlas, "docs"), { recursive: true });
		// 900 KB, under the default limit: a small keyed append to it, killed once its file is in place.
		const guide = `# Guide\n\n${"Long text. ".repeat((900 * 1024) / 11)}\n\n## Notes\n\nFirst.\n`;
		writeFileSync(join(atlas, "docs", "guide.md"), guide);
		expect((await run(m, ["doc", "mount", "docs"], atlas)).code).toBe(0);
		const shown = await run(m, ["doc", "show", "docs/guide.md", "--json"], atlas);
		const { revision } = success<{ document: { revision: string } }>(shown).data.document;
		writeFileSync(join(m.home, "note.md"), "Second.\n");
		// The revision it read, given as a resend gives its first input again.
		const args = [
			"doc",
			"append",
			"docs/guide.md",
			"--heading",
			"Notes",
			"--body-file",
			join(m.home, "note.md"),
			"--expected-revision",
			revision,
			"--idempotency-key",
			KEY,
			"--json",
		];
		await killed(m, args, atlas, "renamed");
		const appended = readFileSync(join(atlas, "docs", "guide.md"), "utf8");
		expect(appended).toContain("First.\n\nSecond.\n");
		expect((await run(m, ["settings", "set", "limits.document_bytes", "512KiB"], atlas)).code).toBe(
			0,
		);
		// The resend settles the write forward and answers from the receipt it records: the document as written.
		const retry = await run(m, args, atlas);
		expect(retry.code, retry.stdout).toBe(0);
		const answered = success<{ change: string; document: { path: string; size: number } }>(
			retry,
		).data;
		expect(answered).toMatchObject({
			change: "updated",
			document: { path: "docs/guide.md", size: Buffer.byteLength(appended) },
		});
		expect(readFileSync(join(atlas, "docs", "guide.md"), "utf8")).toBe(appended);
		expect(runtime(m)).toStrictEqual({ receipts: [{ key: KEY, state: "done" }], writes: 0 });
		// Once more: the same answer, nothing written.
		expect(success(await run(m, args, atlas)).data).toStrictEqual(answered);
	});

	it("whose file then changed in an editor is left alone; that issue waits, others don't (AC 4)", async () => {
		const { m, atlas } = await registered();
		const args = [
			"issue",
			"edit",
			"ATL-42",
			"--status",
			"done",
			"--idempotency-key",
			KEY,
			"--json",
		];
		await killed(m, args, atlas, "temp");
		expect(temps(atlas)).toHaveLength(1);
		// A person edits the file before ShipFR runs again.
		const third = read(atlas, ATL_42).replace("title: ", "title: Edited ");
		writeFileSync(join(atlas, ...ISSUES, ATL_42), third);

		const retry = await run(m, args, atlas);
		expect(retry.code).toBe(4);
		const refused = failed(retry).error;
		expect(refused).toMatchObject({
			code: "conflict.write_interrupted",
			category: "recovery_required",
			details: { file: `.shipfr/issues/${ATL_42}`, operation: "issue.edit", idempotency_key: KEY },
		});
		expect(refused.message).toContain("ATL-42");
		expect(read(atlas, ATL_42)).toBe(third);
		expect(temps(atlas)).toStrictEqual([]);
		// Any other write to ATL-42 waits too.
		const other = await run(m, ["issue", "edit", "ATL-42", "--priority", "high", "--json"], atlas);
		expect(failed(other).error.code).toBe("conflict.write_interrupted");
		// Other issues and new issues are writable.
		expect((await run(m, ["issue", "edit", "ATL-43", "--status", "done"], atlas)).code).toBe(0);
		expect((await run(m, ["issue", "create", "--title", "New"], atlas)).code).toBe(0);

		// The way out the error names: an edit with the current revision, here changing nothing.
		const current = String(refused.details?.current_revision);
		const hint = refused.hint ?? "";
		expect(hint).toContain(`--expected-revision ${current.slice(0, 19)}`);
		const seen = await run(
			m,
			["issue", "edit", "ATL-42", "--expected-revision", current.slice(0, 19), "--json"],
			atlas,
		);
		expect(seen.code, seen.stdout).toBe(0);
		expect(success<IssueEdit>(seen).data.change).toBe("unchanged");
		expect(read(atlas, ATL_42)).toBe(third);
		expect((await run(m, ["issue", "edit", "ATL-42", "--priority", "high"], atlas)).code).toBe(0);
		expect(runtime(m).writes).toBe(0);
	});
});

describe("a service killed mid-write", () => {
	it("is settled by the retry after it, which nothing reports as a change (ADR 0006)", async () => {
		const { m, atlas } = await registered();
		const original = read(atlas, ATL_42);
		const crashing = await startService(m, { SHIPFR_TEST_CRASH: "renamed" }, entry);
		cleanups.push(() => {
			if (alive(crashing.pid)) process.kill(crashing.pid, "SIGKILL");
		});
		const args = [
			"issue",
			"edit",
			"ATL-42",
			"--status",
			"review",
			"--idempotency-key",
			KEY,
			"--json",
		];
		const lost = await run(m, args, atlas);
		expect(lost.code).toBe(6);
		expect(failed(lost).error.code).toBe("service.unavailable");
		await until(() => !alive(crashing.pid));
		expect(runtime(m).writes).toBe(1);

		// A new service; a client follows it from its start.
		await startService(m);
		const record = serviceFiles(m).read();
		if (record === null) throw new Error("no service");
		const { createServiceClient } = await import("@shipfr/client");
		const events: string[] = [];
		const controller = new AbortController();
		cleanups.push(() => controller.abort());
		let ready = false;
		void createServiceClient({ address: record.address, token: record.token }).subscribe({
			onEvent: (event) => {
				if (event.type === "ready") ready = true;
				if (event.type === "change") events.push(`${event.kind} ${event.origin}`);
			},
			signal: controller.signal,
			retryMs: 50,
		});
		await until(() => ready);

		const retry = await run(m, args, atlas);
		expect(retry.code, retry.stdout).toBe(0);
		expect(success<IssueEdit>(retry).meta.warnings[0]?.code).toBe("idempotency.replayed");
		expect(read(atlas, ATL_42)).toBe(original.replace("status: todo", "status: review"));
		expect(temps(atlas)).toStrictEqual([]);
		expect(runtime(m)).toStrictEqual({ receipts: [{ key: KEY, state: "done" }], writes: 0 });
		// Long enough for the watcher (its waits are 300 ms): recovery changed nothing a client must hear of.
		await new Promise((resolve) => setTimeout(resolve, 900));
		expect(events).toStrictEqual([]);
		// The stream is live: the next write is reported once.
		expect(shipfr(["issue", "edit", "ATL-43", "--status", "done"], atlas, m).code).toBe(0);
		await until(() => events.length > 0);
		expect(events).toStrictEqual(["issue.edited shipfr"]);
	});
});

// SHIP-262: the service settles what a killed write left when it starts, with no further write to the project; reads
// before it leave everything as the crash left it.
describe("a write killed mid-way, then the service started", () => {
	/** The project's claim epochs as runtime.sqlite keeps them. */
	function epochs(m: M): unknown[] {
		const db = new DatabaseSync(join(m.data, "runtime.sqlite"), { readOnly: true });
		try {
			return db
				.prepare("SELECT epoch, reason FROM claim_epochs")
				.all()
				.map((row) => ({ ...row }));
		} finally {
			db.close();
		}
	}

	it.each([
		["renamed", "finished"],
		["temp", "rolled back"],
	] as const)("at %s: %s by the start alone, the epoch moved on", async (point, outcome) => {
		const { m, atlas } = await registered();
		const original = read(atlas, "ATL-43-show-trip-dates-in-the-header.md");
		const claimed = await run(m, ["issue", "claim", "ATL-42", "--actor", "alice", "--json"], atlas);
		expect(success<IssueClaim>(claimed).data.claim).toMatchObject({ actor: "alice", epoch: 1 });
		const args = [
			"issue",
			"edit",
			"ATL-43",
			"--status",
			"review",
			"--idempotency-key",
			KEY,
			"--json",
		];
		await killed(m, args, atlas, point);
		const left = {
			files: names(atlas),
			text: read(atlas, "ATL-43-show-trip-dates-in-the-header.md"),
		};

		// Reads in-process see the file as the crash left it, and settle nothing (SHIP-45).
		for (const command of [
			["issue", "show", "ATL-43", "--json"],
			["issue", "list", "--json"],
			["project", "show", "--json"],
		]) {
			expect((await run(m, command, atlas)).code).toBe(0);
		}
		expect(names(atlas)).toStrictEqual(left.files);
		expect(read(atlas, "ATL-43-show-trip-dates-in-the-header.md")).toBe(left.text);
		expect(runtime(m).writes).toBe(1);
		expect(epochs(m)).toStrictEqual([]);

		// Starting the service settles it; nothing else runs.
		await startService(m);
		expect(read(atlas, "ATL-43-show-trip-dates-in-the-header.md")).toBe(
			outcome === "finished" ? original.replace("status: todo", "status: review") : original,
		);
		expect(temps(atlas)).toStrictEqual([]);
		expect(runtime(m)).toStrictEqual({
			receipts: outcome === "finished" ? [{ key: KEY, state: "done" }] : [],
			writes: 0,
		});
		expect(epochs(m)).toStrictEqual([{ epoch: 2, reason: "recovery" }]);
		expect(readFileSync(serviceFiles(m).log, "utf8")).toContain(
			"settled 1 interrupted write in ATL",
		);
		// Through the service: alice's claim from before the crash is over.
		const shown = await run(m, ["issue", "show", "ATL-42", "--json"], atlas);
		expect(success<IssueShow>(shown).data.claim).toBeNull();
		const stale = await run(
			m,
			["issue", "edit", "ATL-42", "--status", "done", "--actor", "alice", "--json"],
			atlas,
		);
		expect(failed(stale).error).toMatchObject({
			code: "conflict.claim_lost",
			details: { reason: "reset" },
		});
		// The retry is answered as the settled write left it: replayed, or written once.
		const retry = await run(m, args, atlas);
		expect(retry.code, retry.stdout).toBe(0);
		expect(success<IssueEdit>(retry).meta.warnings.map((w) => w.code)).toStrictEqual(
			outcome === "finished" ? ["idempotency.replayed"] : [],
		);
		expect(read(atlas, "ATL-43-show-trip-dates-in-the-header.md")).toBe(
			original.replace("status: todo", "status: review"),
		);
	});
});

// SHIP-357.6 (ADR 0034, call 7): `project add --fork` killed at each step, then `project add` in the folder, a service
// start, or the project's next write.
describe("a fork killed mid-way", () => {
	const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
	const DESCRIPTOR = [".shipfr", "project.md"];

	async function copy() {
		const { m, atlas } = await registered();
		const folder = join(m.home, "copy", "atlas");
		mkdirSync(join(m.home, "copy"));
		cpSync(atlas, folder, { recursive: true });
		return { m, atlas, folder, registry: readFileSync(m.registryPath), original: snapshot(atlas) };
	}
	const descriptor = (folder: string): string => readFileSync(join(folder, ...DESCRIPTOR), "utf8");
	const shipfrTemps = (folder: string): string[] =>
		readdirSync(join(folder, ".shipfr")).filter((name) => name.startsWith("."));

	it.each(["journaled", "temp"])(
		"at %s, before the descriptor: the folder is still a copy, settled and asked again",
		async (point) => {
			const { m, atlas, folder, registry, original } = await copy();
			await killed(m, ["project", "add", "--fork", "--json"], folder, point);
			// The original's whole tree, not only its descriptor, is as it was.
			expect(snapshot(atlas)).toStrictEqual(original);
			expect(descriptor(folder)).toBe(descriptor(atlas));

			const asked = await run(m, ["project", "add", "--json"], folder);
			expect(failed(asked).error.code).toBe("project.copy_found");
			expect(runtime(m).writes).toBe(0);
			expect(shipfrTemps(folder)).toStrictEqual([]);
			expect(descriptor(folder)).toBe(descriptor(atlas));
			expect(readFileSync(m.registryPath)).toStrictEqual(registry);
		},
	);

	it("at renamed, before the registry: a service start leaves it; project add registers and settles it", async () => {
		const { m, atlas, folder, registry, original } = await copy();
		await killed(m, ["project", "add", "--fork", "--json"], folder, "renamed");
		expect(snapshot(atlas)).toStrictEqual(original);
		const forked = descriptor(folder);
		expect(forked).toContain(`forked_from:\n  - uid: "${ATLAS_UID}"\n`);
		expect(readFileSync(m.registryPath)).toStrictEqual(registry);

		// Not registered, so nothing resolves it and a start leaves its entry, as any unregistered project's.
		await startService(m);
		expect(runtime(m).writes).toBe(1);

		const added = await run(m, ["project", "add", "--json"], folder);
		expect(success<AddProjectResult>(added).data).toMatchObject({
			outcome: "registered",
			project: { path: folder },
		});
		expect(runtime(m).writes).toBe(0);
		expect(descriptor(folder)).toBe(forked);
		expect(shipfrTemps(folder)).toStrictEqual([]);
		const shown = await run(m, ["issue", "show", "ATL-42", "--json"], folder);
		const codes = success<IssueShow>(shown).data.issue.diagnostics.map((d) => d.code);
		expect(codes).not.toContain("validation.project_mismatch");
		expect(descriptor(atlas)).not.toBe(forked);
		expect(snapshot(atlas)).toStrictEqual(original);
	});

	it("two forks of one folder at once: one forks, the other finds it no longer a copy (review r1)", async () => {
		const { m, atlas, folder, original } = await copy();
		const [first, second] = await Promise.all([
			run(m, ["project", "add", "--fork", "--json"], folder),
			run(m, ["project", "add", "--fork", "--json"], folder),
		]);
		const outcomes = [first, second].map((r) =>
			r.code === 0 ? success<AddProjectResult>(r).data.outcome : failed(r).error.code,
		);
		expect(outcomes.filter((o) => o === "forked")).toHaveLength(1);
		const registry = m.registry() as { projects: { uid: string; path: string }[] };
		expect(registry.projects.map((p) => p.path)).toStrictEqual([atlas, folder]);
		expect(descriptor(folder).match(/^ {2}- uid: /gm)).toHaveLength(1);
		expect(runtime(m).writes).toBe(0);
		expect(snapshot(atlas)).toStrictEqual(original);
	});

	it("at receipt, registered: the project's next write ends the entry", async () => {
		const { m, atlas, folder, original } = await copy();
		await killed(m, ["project", "add", "--fork", "--json"], folder, "receipt");
		expect(snapshot(atlas)).toStrictEqual(original);
		const again = await run(m, ["project", "add", "--json"], folder);
		expect(success<AddProjectResult>(again).data.outcome).toBe("already_registered");
		const created = await run(m, ["issue", "create", "--title", "In the fork", "--json"], folder);
		expect(created.code, created.stderr).toBe(0);
		expect(runtime(m).writes).toBe(0);
	});
});
