import type {
	CreateIssueInput,
	EditIssueInput,
	IssueCreate,
	IssueEdit,
	Outcome,
	ShipfrError,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure, settleOnStart } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryGit,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// SHIP-67: every issue write is journaled; the next write to the project settles one that stopped mid-way.

const ROOT = "/dev/atlas";
const decoder = new TextDecoder();
const ONE = "ATL-1-one.md";
const TWO = "ATL-2-two.md";
const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";
const stopped = (): PortFailure =>
	new PortFailure({ code: "store.locked", message: "the process stopped here" });

function atlas(files: Record<string, string> = { [ONE]: issueText(1), [TWO]: issueText(2) }) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	for (const [name, text] of Object.entries(files)) content.issue(ROOT, name, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api = createShipfr(ports);
	const create = (input: Omit<CreateIssueInput, "scope">): Promise<Outcome<IssueCreate>> =>
		api.createIssue({ scope: { cwd: ROOT }, ...input });
	const edit = (input: Omit<EditIssueInput, "scope">): Promise<Outcome<IssueEdit>> =>
		api.editIssue({ scope: { cwd: ROOT }, ...input });
	const names = (): string[] => [...(content.issues.get(ROOT)?.keys() ?? [])].sort();
	const text = (name: string): string => decoder.decode(content.issueBytes(ROOT, name));
	const entries = () => [...ports.runtime.writes.values()];
	return { ports, content, runtime: ports.runtime, create, edit, names, text, entries };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

/** A write whose file landed and whose process stopped before the entry ended: its entry stays open. */
async function landedThenStopped<T>(
	f: ReturnType<typeof atlas>,
	write: () => Promise<Outcome<T>>,
): Promise<void> {
	f.runtime.endFailure = stopped();
	expect(error(await write()).code).toBe("store.locked");
	f.runtime.endFailure = undefined;
	expect(f.entries()).toHaveLength(1);
}

describe("every issue write", () => {
	it("is recorded under the lock before the file is touched, and the entry ends with the write", async () => {
		const f = atlas();
		value(await f.create({ title: "Add sign-in" }));
		value(await f.edit({ ref: "ATL-1", status: "done" }));
		expect(f.runtime.calls).toStrictEqual([
			`interrupted ${ATLAS_UID}`,
			"begin issue.create ATL-3-add-sign-in.md",
			"end 1",
			`interrupted ${ATLAS_UID}`,
			// A status change is fenced under the lock, before the write (SHIP-39).
			`fence ${uid(1)} locked`,
			"begin issue.edit ATL-1-one.md",
			"end 2",
		]);
		expect(f.entries()).toStrictEqual([]);
	});

	it("records what it writes: operation, key, issue, expected and new revision, temporary files", async () => {
		const f = atlas();
		f.runtime.endFailure = stopped();
		const before = f.content.readIssueFile(ROOT, ONE);
		await f.edit({ ref: "ATL-1", status: "done", idempotency_key: KEY });
		const read = await before;
		if (read.kind !== "read") throw new Error("expected the file");
		expect(f.entries()).toMatchObject([
			{
				projectUid: ATLAS_UID,
				operation: "issue.edit",
				key: KEY,
				issueUid: "019b3fa1-2ce8-7000-8000-000000000001",
				issueId: "ATL-1",
				file: ONE,
				expectedRevision: read.source.revision,
				newRevision: (f.content.plans[0] ?? { newRevision: "" }).newRevision,
				temps: [`.${ONE}.1.0000000a.tmp`],
				state: "open",
				locked: true,
			},
		]);
	});

	it("that fails before reaching the file ends its entry and frees its key", async () => {
		const f = atlas();
		f.content.failAfterBegin = new PortFailure({ code: "io.failure", message: "disk full" });
		expect(error(await f.edit({ ref: "ATL-1", status: "done", idempotency_key: KEY })).code).toBe(
			"io.failure",
		);
		expect(f.entries()).toStrictEqual([]);
		expect(f.runtime.keys.has(KEY)).toBe(false);
		expect(f.text(ONE)).toBe(issueText(1));
	});

	it("whose create numbers again ends the first attempt's entry", async () => {
		const f = atlas();
		f.content.beforeIssueCreate = (root, name) => {
			if (name.startsWith("ATL-3")) f.content.issue(root, "ATL-3-raced.md", issueText(3));
		};
		const created = value(await f.create({ title: "Raced" }));
		expect(created.issue.id).toBe("ATL-4");
		expect(f.entries()).toStrictEqual([]);
		expect(f.runtime.calls.filter((call) => call.startsWith("end"))).toStrictEqual([
			"end 1",
			"end 2",
		]);
	});
});

describe("the next write settles one that stopped mid-way", () => {
	it("an edit that landed is rolled forward: the retry gets the receipt the write would have returned", async () => {
		const normal = atlas();
		const expected = value(
			await normal.edit({ ref: "ATL-1", status: "done", idempotency_key: KEY }),
		);
		const f = atlas();
		await landedThenStopped(f, () =>
			f.edit({ ref: "ATL-1", status: "done", idempotency_key: KEY }),
		);
		const landed = f.text(ONE);
		const again = await f.edit({ ref: "ATL-1", status: "done", idempotency_key: KEY });
		expect(value(again)).toStrictEqual(expected);
		expect(again.ok && again.warnings.map((w) => w.code)).toStrictEqual(["idempotency.replayed"]);
		expect(f.text(ONE)).toBe(landed);
		expect(f.content.issueWrites).toHaveLength(1);
		expect(f.content.settled).toMatchObject([{ file: ONE, direction: "forward" }]);
		expect(f.entries()).toStrictEqual([]);
		expect(f.runtime.keys.get(KEY)?.state).toBe("done");
		// Recovery tells no one: the file holds the bytes it held.
		expect(f.ports.events.changes.filter((c) => c.kind === "issue.edited")).toHaveLength(1);
	});

	it("an edit that never landed is rolled back: the key is free and the retry writes once", async () => {
		const f = atlas();
		await landedThenStopped(f, () =>
			f.edit({ ref: "ATL-1", status: "done", idempotency_key: KEY }),
		);
		// As if the process stopped before its rename: the file still has the revision the write expected.
		f.content.issue(ROOT, ONE, issueText(1));
		const again = value(await f.edit({ ref: "ATL-1", status: "done", idempotency_key: KEY }));
		expect(again.change).toBe("replaced");
		expect(f.content.settled).toMatchObject([{ file: ONE, direction: "back" }]);
		expect(f.text(ONE)).toBe(issueText(1, { status: "done" }));
		expect(f.entries()).toStrictEqual([]);
		expect(f.runtime.keys.get(KEY)?.state).toBe("done");
	});

	it("an unkeyed write is settled by the next write, keyed or not", async () => {
		const f = atlas();
		await landedThenStopped(f, () => f.edit({ ref: "ATL-1", status: "done" }));
		value(await f.edit({ ref: "ATL-2", status: "review" }));
		expect(f.content.settled).toMatchObject([{ file: ONE, direction: "forward" }]);
		expect(f.entries()).toStrictEqual([]);
	});

	it("a create that landed is rolled forward and its receipt read back", async () => {
		const normal = atlas();
		const expected = value(await normal.create({ title: "Add sign-in", idempotency_key: KEY }));
		const f = atlas();
		await landedThenStopped(f, () => f.create({ title: "Add sign-in", idempotency_key: KEY }));
		const again = await f.create({ title: "Add sign-in", idempotency_key: KEY });
		expect(value(again)).toStrictEqual(expected);
		expect(f.names()).toStrictEqual([ONE, TWO, "ATL-3-add-sign-in.md"]);
		expect(f.content.settled).toMatchObject([
			{ file: "ATL-3-add-sign-in.md", direction: "forward" },
		]);
	});

	it("a create that never landed is rolled back, and the retry creates it once", async () => {
		const f = atlas();
		await landedThenStopped(f, () => f.create({ title: "Add sign-in", idempotency_key: KEY }));
		f.content.issues.get(ROOT)?.delete("ATL-3-add-sign-in.md");
		value(await f.create({ title: "Add sign-in", idempotency_key: KEY }));
		expect(f.names()).toStrictEqual([ONE, TWO, "ATL-3-add-sign-in.md"]);
		expect(f.content.settled).toMatchObject([{ direction: "back" }]);
		expect(f.content.issueCreates).toHaveLength(2);
	});

	it("a failure of the receipt after the write is settled forward by the next write", async () => {
		const f = atlas();
		await landedThenStopped(f, () => f.create({ title: "Add sign-in", idempotency_key: KEY }));
		const again = value(await f.create({ title: "Add sign-in", idempotency_key: KEY }));
		expect(again.issue.id).toBe("ATL-3");
		expect(f.content.issueCreates).toHaveLength(1);
	});
});

describe("a file that changed to a third revision meanwhile", () => {
	async function blocked(change: (f: ReturnType<typeof atlas>) => void) {
		const f = atlas();
		await landedThenStopped(f, () =>
			f.edit({ ref: "ATL-1", status: "done", idempotency_key: KEY }),
		);
		change(f);
		return f;
	}
	const third = issueText(1, { title: '"Changed in an editor"' });

	it("is left as it is, and writes to that issue fail naming it and how to go on", async () => {
		const f = await blocked((f) => f.content.issue(ROOT, ONE, third));
		const failure = error(await f.edit({ ref: "ATL-1", priority: "high" }));
		expect(failure).toMatchObject({
			code: "conflict.write_interrupted",
			details: {
				file: `.shipfr/issues/${ONE}`,
				issue_uid: "019b3fa1-2ce8-7000-8000-000000000001",
				operation: "issue.edit",
				idempotency_key: KEY,
			},
		});
		expect(failure.message).toContain("ATL-1");
		expect(failure.hint).toMatch(/shipfr issue edit ATL-1 --expected-revision sha256:[0-9a-f]{12}/);
		expect(f.text(ONE)).toBe(third);
		expect(f.entries()).toMatchObject([{ state: "blocked" }]);
		expect(f.content.settled).toMatchObject([{ file: ONE, direction: "back" }]);
		// The key stays pending (no one can tell whether its write applied); a retry with it hears why.
		expect(f.runtime.keys.get(KEY)?.state).toBe("pending");
		expect(
			error(await f.edit({ ref: "ATL-1", status: "done", idempotency_key: KEY })),
		).toMatchObject({
			code: "conflict.write_interrupted",
			details: { idempotency_key: KEY, file: `.shipfr/issues/${ONE}` },
		});
	});

	it("leaves other issues and new issues writable", async () => {
		const f = await blocked((f) => f.content.issue(ROOT, ONE, third));
		value(await f.edit({ ref: "ATL-2", status: "done" }));
		value(await f.create({ title: "New" }));
		expect(f.entries()).toMatchObject([{ state: "blocked", file: ONE }]);
	});

	it("follows the issue when its file is renamed", async () => {
		const f = await blocked((f) => {
			f.content.issues.get(ROOT)?.delete(ONE);
			f.content.issue(ROOT, "ATL-1-renamed.md", third);
		});
		expect(error(await f.edit({ ref: "ATL-1", priority: "high" })).code).toBe(
			"conflict.write_interrupted",
		);
	});

	it("is cleared by an edit naming its current revision, even one that changes nothing", async () => {
		const f = await blocked((f) => f.content.issue(ROOT, ONE, third));
		const failure = error(await f.edit({ ref: "ATL-1", priority: "high" }));
		const current = String(failure.details?.current_revision);
		// An old revision doesn't clear it.
		const old = String(failure.details?.expected_revision);
		expect(error(await f.edit({ ref: "ATL-1", expected_revision: old })).code).toBe(
			"conflict.write_interrupted",
		);
		const seen = value(await f.edit({ ref: "ATL-1", expected_revision: current.slice(0, 19) }));
		expect(seen.change).toBe("unchanged");
		expect(f.text(ONE)).toBe(third);
		expect(f.entries()).toStrictEqual([]);
		value(await f.edit({ ref: "ATL-1", priority: "high" }));
	});

	it("is cleared by an edit naming its current revision that makes a change", async () => {
		const f = await blocked((f) => f.content.issue(ROOT, ONE, third));
		const current = String(
			error(await f.edit({ ref: "ATL-1", priority: "high" })).details?.current_revision,
		);
		const edited = value(
			await f.edit({ ref: "ATL-1", priority: "high", expected_revision: current }),
		);
		expect(edited.change).toBe("replaced");
		expect(f.entries()).toStrictEqual([]);
	});

	it("is blocked too when an issue ShipFR was creating holds other bytes", async () => {
		const f = atlas();
		await landedThenStopped(f, () => f.create({ title: "Add sign-in", idempotency_key: KEY }));
		f.content.issue(ROOT, "ATL-3-add-sign-in.md", issueText(3));
		expect(error(await f.edit({ ref: "ATL-3", status: "done" })).code).toBe(
			"conflict.write_interrupted",
		);
		value(await f.edit({ ref: "ATL-2", status: "done" }));
	});
});

describe("an edit with only an expected revision", () => {
	it("changes nothing when the revision matches, and is stale when it doesn't", async () => {
		const f = atlas();
		const read = await f.content.readIssueFile(ROOT, ONE);
		if (read.kind !== "read") throw new Error("expected the file");
		expect(
			value(await f.edit({ ref: "ATL-1", expected_revision: read.source.revision })).change,
		).toBe("unchanged");
		expect(
			error(await f.edit({ ref: "ATL-1", expected_revision: `sha256:${"0".repeat(64)}` })).code,
		).toBe("conflict.stale_revision");
		expect(error(await f.edit({ ref: "ATL-1" })).code).toBe("invalid_input");
		expect(f.content.issueWrites).toHaveLength(0);
	});
});

// SHIP-262: the service settles every project's open entries when it starts, with no write to the project.
describe("settling when the service starts", () => {
	const HOLDER = { token: "a".repeat(43), actor: "agent-a", via: "cli" };

	it("finishes a write that landed, moves the claim epoch on and ends the claims from before", async () => {
		const f = atlas();
		const api = createShipfr(f.ports);
		value(await api.claimIssue({ scope: { cwd: ROOT }, ref: "ATL-2", holder: HOLDER }));
		await landedThenStopped(f, () =>
			f.edit({ ref: "ATL-1", status: "done", idempotency_key: KEY }),
		);
		const landed = f.text(ONE);
		const changes = f.ports.events.changes.length;
		f.runtime.calls.length = 0;

		expect(await settleOnStart(f.ports)).toStrictEqual([
			{ kind: "settled", project: "ATL", uid: ATLAS_UID, settled: 1, blocked: 0, warnings: [] },
		]);
		expect(f.text(ONE)).toBe(landed);
		expect(f.content.settled).toMatchObject([{ file: ONE, direction: "forward" }]);
		expect(f.entries()).toStrictEqual([]);
		expect(f.runtime.keys.get(KEY)?.state).toBe("done");
		expect(f.runtime.epochs.get(ATLAS_UID)).toMatchObject({ epoch: 2, reason: "recovery" });
		expect(f.ports.events.changes.slice(changes).map((c) => c.kind)).toStrictEqual([
			"project.claims_reset",
		]);
		expect(f.runtime.calls.slice(0, 2)).toStrictEqual([
			"open projects",
			`interrupted ${ATLAS_UID}`,
		]);
		// The retry with the key is answered from the receipt, and writes nothing.
		const again = await f.edit({ ref: "ATL-1", status: "done", idempotency_key: KEY });
		expect(again.ok && again.warnings.map((w) => w.code)).toStrictEqual(["idempotency.replayed"]);
		expect(f.content.issueWrites).toHaveLength(1);
	});

	it("rolls back a write that never landed and frees its key", async () => {
		const f = atlas();
		await landedThenStopped(f, () =>
			f.edit({ ref: "ATL-1", status: "done", idempotency_key: KEY }),
		);
		f.content.issue(ROOT, ONE, issueText(1));
		expect(await settleOnStart(f.ports)).toMatchObject([{ kind: "settled", settled: 1 }]);
		expect(f.content.settled).toMatchObject([{ file: ONE, direction: "back" }]);
		expect(f.text(ONE)).toBe(issueText(1));
		expect(f.entries()).toStrictEqual([]);
		expect(f.runtime.keys.has(KEY)).toBe(false);
	});

	it("blocks an issue whose file changed meanwhile, as the next write would", async () => {
		const f = atlas();
		await landedThenStopped(f, () => f.edit({ ref: "ATL-1", status: "done" }));
		f.content.issue(ROOT, ONE, issueText(1, { status: "review" }));
		expect(await settleOnStart(f.ports)).toMatchObject([
			{ kind: "settled", settled: 1, blocked: 1 },
		]);
		expect(f.text(ONE)).toBe(issueText(1, { status: "review" }));
		expect(f.entries()).toMatchObject([{ state: "blocked" }]);
		// Nothing left open: the next start settles nothing more.
		expect(await settleOnStart(f.ports)).toStrictEqual([]);
	});

	it("does nothing when no write is open: no lock, no rotation, no runtime write", async () => {
		const f = atlas();
		await landedThenStopped(f, () => f.edit({ ref: "ATL-1", status: "done" }));
		f.content.issue(ROOT, ONE, issueText(1, { status: "review" }));
		await settleOnStart(f.ports);
		f.runtime.calls.length = 0;
		const taken = f.ports.locks.taken.length;
		expect(await settleOnStart(f.ports)).toStrictEqual([]);
		expect(f.runtime.calls).toStrictEqual(["open projects"]);
		expect(f.ports.locks.taken).toHaveLength(taken);
	});

	it("leaves a project that isn't registered, can't be read or is paused for its next write", async () => {
		const f = atlas();
		const git = f.ports.git.add(ROOT, `${ROOT}/.git`, "main");
		await landedThenStopped(f, () => f.edit({ ref: "ATL-1", status: "done" }));
		const openEntry = (projectUid: string): void => {
			f.runtime.interrupted({
				projectUid,
				operation: "issue.edit",
				key: null,
				issueUid: null,
				issueId: null,
				file: "X-1-x.md",
				expectedRevision: "sha256:1",
				newRevision: "sha256:2",
				temps: [],
				planned: null,
				startedAt: "2026-12-03T09:00:00.000Z",
			});
		};
		const unregistered = "019b0000-0000-7000-8000-00000000dead";
		const gone = "019b0000-0000-7000-8000-0000000000bb";
		f.ports.registry.with({ uid: gone, path: "/dev/gone", added_at: "2026-11-01T09:00:00Z" });
		openEntry(unregistered);
		openEntry(gone);

		MemoryGit.switch(git, "feature-x");
		const results = await settleOnStart(f.ports);
		expect(results).toHaveLength(3);
		expect(results).toContainEqual(
			expect.objectContaining({
				kind: "skipped",
				project: "ATL",
				reason: expect.stringContaining("feature-x"),
			}),
		);
		expect(results).toContainEqual({
			kind: "skipped",
			project: unregistered,
			uid: unregistered,
			reason: "not registered",
		});
		expect(results).toContainEqual(
			expect.objectContaining({ kind: "skipped", project: "/dev/gone", uid: gone }),
		);
		expect(f.entries().filter((e) => e.state === "open")).toHaveLength(3);
		expect(f.runtime.epochs.size).toBe(0);

		// Back on its branch, the project is settled at the next start.
		MemoryGit.switch(git, "main");
		expect(await settleOnStart(f.ports)).toContainEqual(
			expect.objectContaining({ kind: "settled", project: "ATL", settled: 1 }),
		);
	});

	it("goes on with the other projects when one fails", async () => {
		const f = atlas();
		await landedThenStopped(f, () => f.edit({ ref: "ATL-1", status: "done" }));
		const stuck = "019b0000-0000-7000-8000-0000000000aa";
		f.ports.registry.with({ uid: stuck, path: "/dev/stuck", added_at: "2026-11-01T09:00:00Z" });
		f.content.descriptor("/dev/stuck", descriptorText(stuck, "STK", "Stuck"));
		f.runtime.interrupted({
			projectUid: stuck,
			operation: "issue.edit",
			key: null,
			issueUid: null,
			issueId: null,
			file: "STK-1-x.md",
			expectedRevision: "sha256:1",
			newRevision: "sha256:2",
			temps: [],
			planned: null,
			startedAt: "2026-12-03T09:00:00.000Z",
		});
		const locks = f.ports.locks;
		const held: typeof locks = Object.assign(Object.create(Object.getPrototypeOf(locks)), locks, {
			withProjectLock: <T>(uid: string, work: () => Promise<T>): Promise<T> =>
				uid === stuck
					? Promise.reject(new PortFailure({ code: "store.locked", message: "Stuck is locked." }))
					: locks.withProjectLock(uid, work),
		});
		const results = await settleOnStart({ ...f.ports, locks: held });
		expect(results).toHaveLength(2);
		expect(results).toContainEqual({
			kind: "skipped",
			project: "/dev/stuck",
			uid: stuck,
			// Said as a log may say it (ADR 0033): the message, then the class and code.
			reason: "Stuck is locked. (PortFailure, store.locked)",
		});
		expect(results).toContainEqual({
			kind: "settled",
			project: "ATL",
			uid: ATLAS_UID,
			settled: 1,
			blocked: 0,
			warnings: [],
		});
	});
});
