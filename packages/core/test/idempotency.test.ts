import type {
	CreateIssueInput,
	EditIssueInput,
	IssueCreate,
	IssueEdit,
	Outcome,
	ShipfrError,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { canonicalRequest } from "../src/idempotency.ts";
import { createShipfr, PortFailure } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	RESEARCH_UID,
} from "./memory-ports.ts";

// SHIP-36: a write with an idempotency key applies at most once; a repeat gets the first result.

const ROOT = "/dev/atlas";
const OTHER = "/dev/research";
const decoder = new TextDecoder();

function atlas(files: Record<string, string> = {}) {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.descriptor(OTHER, descriptorText(RESEARCH_UID, "RES", "Research"))
		.folder(`${ROOT}/src`);
	for (const [name, text] of Object.entries(files)) content.issue(ROOT, name, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with(
			{ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" },
			{ uid: RESEARCH_UID, path: OTHER, added_at: "2026-11-01T09:00:00Z" },
		),
	);
	const api = createShipfr(ports);
	const create = (
		input: Omit<CreateIssueInput, "scope">,
		cwd = ROOT,
	): Promise<Outcome<IssueCreate>> => api.createIssue({ scope: { cwd }, ...input });
	const edit = (input: Omit<EditIssueInput, "scope">): Promise<Outcome<IssueEdit>> =>
		api.editIssue({ scope: { cwd: ROOT }, ...input });
	const names = (root = ROOT): string[] => [...(content.issues.get(root)?.keys() ?? [])].sort();
	const text = (name: string): string => decoder.decode(content.issueBytes(ROOT, name));
	return { ports, content, create, edit, names, text };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

const ONE = "ATL-1-one.md";
const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";

describe("a keyed create", () => {
	it("run twice writes one file and returns the first result again, marked as replayed", async () => {
		const { create, names, ports, content } = atlas();
		const first = await create({ title: "Add sign-in", idempotency_key: KEY });
		const second = await create({ title: "Add sign-in", idempotency_key: KEY });
		expect(names()).toStrictEqual(["ATL-1-add-sign-in.md"]);
		expect(content.issueCreates).toHaveLength(1);
		expect(value(second)).toStrictEqual(value(first));
		if (!first.ok || !second.ok) throw new Error("expected both to succeed");
		expect(first.warnings).toStrictEqual([]);
		expect(second.warnings).toStrictEqual([
			{
				code: "idempotency.replayed",
				severity: "warning",
				message: `Already done: this is the result of the first call with the idempotency key "${KEY}". Nothing was written.`,
			},
		]);
		// The replay publishes nothing: nothing changed.
		expect(ports.events.changes).toHaveLength(1);
		// The key was taken under the project lock.
		expect(ports.runtime.keys.get(KEY)).toMatchObject({ state: "done", locked: true });
	});

	it("matches the same call made from another folder of the project", async () => {
		const { create, names } = atlas();
		value(await create({ title: "Add sign-in", idempotency_key: KEY }));
		const again = await create({ title: "Add sign-in", idempotency_key: KEY }, `${ROOT}/src`);
		expect(again.ok && again.warnings[0]?.code).toBe("idempotency.replayed");
		expect(names()).toHaveLength(1);
	});

	it("with other values, another project or another operation is conflict.idempotency_reused and writes nothing", async () => {
		const { create, edit, names, ports } = atlas({ [ONE]: issueText(1) });
		value(await create({ title: "Add sign-in", idempotency_key: KEY }));
		const before = names();
		const writes = ports.content.writes;

		const other = error(await create({ title: "Add sign-up", idempotency_key: KEY }));
		expect(other).toMatchObject({
			code: "conflict.idempotency_reused",
			details: {
				idempotency_key: KEY,
				operation: "issue.create",
				created_at: "2026-11-29T12:34:56.789Z",
			},
		});
		expect(other.message).toContain("for a different request");
		// A value written differently is another request: keys compare the input as given.
		const status = error(
			await create({ title: "Add sign-in", status: "To Do", idempotency_key: KEY }),
		);
		expect(status.code).toBe("conflict.idempotency_reused");
		const project = error(await create({ title: "Add sign-in", idempotency_key: KEY }, OTHER));
		expect(project.code).toBe("conflict.idempotency_reused");
		const operation = error(await edit({ ref: "ATL-1", status: "done", idempotency_key: KEY }));
		expect(operation).toMatchObject({ code: "conflict.idempotency_reused" });
		expect(operation.message).toContain("for a different issue.create");

		expect(names()).toStrictEqual(before);
		expect(names(OTHER)).toStrictEqual([]);
		expect(ports.content.writes).toBe(writes);
		expect(ports.content.issueWrites).toHaveLength(0);
	});

	it("whose first attempt stopped mid-way is conflict.idempotency_pending and writes nothing", async () => {
		const { create, names, ports } = atlas();
		ports.runtime.keys.set(KEY, {
			operation: "issue.create",
			projectUid: ATLAS_UID,
			request: canonicalRequest("issue.create", ATLAS_UID, { title: "Add sign-in" }),
			state: "pending",
			receipt: null,
			createdAt: "2026-11-29T12:00:00.000Z",
			locked: true,
		});
		const pending = error(await create({ title: "Add sign-in", idempotency_key: KEY }));
		expect(pending).toMatchObject({
			code: "conflict.idempotency_pending",
			details: { idempotency_key: KEY, created_at: "2026-11-29T12:00:00.000Z" },
		});
		expect(names()).toStrictEqual([]);
		expect(ports.runtime.keys.get(KEY)?.state).toBe("pending");
	});

	it("that wrote nothing frees the key, so the caller can retry with it", async () => {
		const { create, names, ports, content } = atlas();
		content.unlistable.set(ROOT, "EACCES");
		expect(error(await create({ title: "Add sign-in", idempotency_key: KEY })).code).not.toBe(
			"conflict.idempotency_pending",
		);
		expect(ports.runtime.keys.has(KEY)).toBe(false);
		content.unlistable.delete(ROOT);
		value(await create({ title: "Add sign-in", idempotency_key: KEY }));
		expect(names()).toHaveLength(1);
		expect(ports.runtime.calls).toStrictEqual([
			`interrupted ${ATLAS_UID}`,
			`reserve ${KEY}`,
			`release ${KEY}`,
			`interrupted ${ATLAS_UID}`,
			`reserve ${KEY}`,
			"begin issue.create ATL-1-add-sign-in.md",
			"end 1 with receipt",
		]);
		expect(ports.runtime.keys.get(KEY)?.state).toBe("done");
	});

	it("whose write fails in the writer frees the key and reports the failure", async () => {
		const { create, ports, content } = atlas();
		const failing = new PortFailure({ code: "io.failure", message: "disk full" });
		content.beforeIssueCreate = () => {
			throw failing;
		};
		expect(error(await create({ title: "Add sign-in", idempotency_key: KEY }))).toMatchObject({
			code: "io.failure",
		});
		expect(ports.runtime.keys.has(KEY)).toBe(false);
	});

	it("keeps a failure that came after the file was written as the receipt", async () => {
		const { create, names, ports, content } = atlas();
		const created = content.createIssueFile.bind(content);
		content.createIssueFile = async (root, name, file, journal) => {
			const write = await created(root, name, file, journal);
			content.unlistable.set(root, "EIO");
			return write;
		};
		const first = error(await create({ title: "Add sign-in", idempotency_key: KEY }));
		content.unlistable.delete(ROOT);
		const again = error(await create({ title: "Add sign-in", idempotency_key: KEY }));
		expect(again).toStrictEqual(first);
		expect(names()).toHaveLength(1);
		expect(ports.runtime.keys.get(KEY)?.state).toBe("done");
	});

	it("rejects a key with characters outside the rule, before taking the lock", async () => {
		const { create, ports } = atlas();
		for (const bad of ["", "has space", "x".repeat(129), "naïve", "a/b"]) {
			expect(error(await create({ title: "T", idempotency_key: bad }))).toMatchObject({
				code: "invalid_input",
				details: { idempotency_key: bad },
			});
		}
		expect(
			value(await create({ title: "T", idempotency_key: "A-z_0.9:x".repeat(14) })).issue.id,
		).toBe("ATL-1");
		expect(ports.locks.taken).toHaveLength(1);
	});

	it("a runtime store that can't be used stops every write and nothing is written", async () => {
		const { create, names, ports } = atlas();
		ports.runtime.failure = new PortFailure({
			code: "store.runtime_invalid",
			message: "damaged",
		});
		expect(error(await create({ title: "T", idempotency_key: KEY })).code).toBe(
			"store.runtime_invalid",
		);
		expect(names()).toStrictEqual([]);
		// Without a key too: every write is journaled (SHIP-67).
		expect(error(await create({ title: "T" })).code).toBe("store.runtime_invalid");
		expect(names()).toStrictEqual([]);
		expect(ports.runtime.calls).toStrictEqual([
			`interrupted ${ATLAS_UID}`,
			`interrupted ${ATLAS_UID}`,
		]);
	});
});

describe("a keyed edit", () => {
	it("run again after another change returns the first result and leaves the newer file alone", async () => {
		const { edit, text, content, ports } = atlas({ [ONE]: issueText(1) });
		const first = value(await edit({ ref: "ATL-1", status: "in_progress", idempotency_key: KEY }));
		// Someone else changes the issue after the first edit landed.
		content.issue(ROOT, ONE, issueText(1, { status: "review" }));
		const after = text(ONE);
		const again = await edit({ ref: "ATL-1", status: "in_progress", idempotency_key: KEY });
		expect(value(again)).toStrictEqual(first);
		expect(first.revision).not.toBe(first.previous_revision);
		expect(text(ONE)).toBe(after);
		expect(ports.content.issueWrites).toHaveLength(1);
	});

	it("that found every value already set is a receipt too", async () => {
		const { edit, content, ports } = atlas({ [ONE]: issueText(1, { status: "done" }) });
		const first = value(await edit({ ref: "ATL-1", status: "done", idempotency_key: KEY }));
		expect(first.change).toBe("unchanged");
		content.issue(ROOT, ONE, issueText(1));
		const again = value(await edit({ ref: "ATL-1", status: "done", idempotency_key: KEY }));
		expect(again).toStrictEqual(first);
		expect(ports.content.issueWrites).toHaveLength(0);
	});

	it("with a stale revision frees the key: read again, then retry with the same key", async () => {
		const { edit, ports } = atlas({ [ONE]: issueText(1) });
		const stale = error(
			await edit({
				ref: "ATL-1",
				status: "done",
				expected_revision: "sha256:000000000000",
				idempotency_key: KEY,
			}),
		);
		expect(stale.code).toBe("conflict.stale_revision");
		expect(ports.runtime.keys.has(KEY)).toBe(false);
		const current = stale.details?.current_revision as string;
		value(
			await edit({
				ref: "ATL-1",
				status: "done",
				expected_revision: current,
				idempotency_key: KEY,
			}),
		);
		expect(ports.runtime.keys.get(KEY)?.state).toBe("done");
	});
});

describe("canonicalRequest", () => {
	it("sorts keys at every level and leaves out scope, the key and absent values", () => {
		const a = canonicalRequest("issue.edit", ATLAS_UID, {
			scope: { cwd: "/a" },
			ref: "ATL-1",
			estimate: { value: 3, unit: "points" },
			idempotency_key: "k1",
			due: undefined,
		});
		const b = canonicalRequest("issue.edit", ATLAS_UID, {
			estimate: { unit: "points", value: 3 },
			ref: "ATL-1",
			scope: { cwd: "/b", project: "ATL" },
			idempotency_key: "k2",
		});
		expect(a).toBe(b);
		expect(a).toBe(
			`{"input":{"estimate":{"unit":"points","value":3},"ref":"ATL-1"},"operation":"issue.edit","project_uid":"${ATLAS_UID}"}`,
		);
	});
});
