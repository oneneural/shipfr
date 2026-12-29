import {
	type ClaimHolder,
	type CreateIssueInput,
	DEFAULT_LIMITS,
	type EditIssueInput,
	type IssueCreate,
	type IssueEdit,
	type Outcome,
	type ShipfrError,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";
import { PLANTED } from "./secret-values.ts";

// SHIP-300.6: a dry run makes every check a write makes and writes nothing: no file, journal entry, key, index row
// or change event.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const decoder = new TextDecoder();
const ONE = "ATL-1-one.md";
const KEY = "0b5c7c1e-4a51-4c0e-9d0e-7b7d6c1f3a01";
const A: ClaimHolder = { token: "a".repeat(43), actor: "agent-a", via: "cli" };

function atlas(workflow: string | null = null) {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", workflow === null ? [] : [`workflow: ${workflow}`]),
	);
	// The software preset has no todo: its issue starts ready.
	const status = workflow === "software" ? "ready" : "todo";
	content.issue(ROOT, ONE, issueText(1, { status }, ["labels: [backend]"]));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api = createShipfr(ports);
	const edit = (input: Omit<EditIssueInput, "scope">): Promise<Outcome<IssueEdit>> =>
		api.editIssue({ scope, ...input });
	const create = (input: Omit<CreateIssueInput, "scope">): Promise<Outcome<IssueCreate>> =>
		api.createIssue({ scope, ...input });
	const text = (name: string): string => decoder.decode(content.issueBytes(ROOT, name));
	/** Everything a write leaves: the issue files, journal and key calls, receipts, index commits and events. */
	const traces = () => ({
		one: text(ONE),
		writes: content.issueWrites.length,
		creates: content.issueCreates.length,
		runtime: writesOf(ports.runtime.calls),
		keys: [...ports.runtime.keys.keys()],
		index: ports.index.commits.length,
		events: ports.events.changes.length,
		registry: ports.registry.writes,
	});
	return { api, ports, content, edit, create, text, traces };
}

/** The runtime store's calls but a dry run's peeks and reads, which never open it to write. */
function writesOf(calls: readonly string[]): string[] {
	return calls.filter((call) => !call.startsWith("peek ") && !call.startsWith("read "));
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

const CHANGE = {
	ref: "ATL-1",
	status: "in_progress",
	priority: "high",
	add_labels: ["cli"],
	estimate: { value: 3, unit: "points" },
	criteria: { section: "acceptance_criteria", action: "add", texts: ["Works offline"] },
} as const satisfies Omit<EditIssueInput, "scope">;

describe("an edit's dry run", () => {
	it("answers what the write would, and writes nothing", async () => {
		const t = atlas();
		const before = t.traces();
		const dry = value(await t.edit({ ...CHANGE, dry_run: true }));
		expect(t.traces()).toStrictEqual(before);
		expect(dry.dry_run).toBe(true);
		expect(dry.change).toBe("replaced");
		expect(dry.revision).toBe(dry.previous_revision);

		const wet = value(await t.edit(CHANGE));
		expect(wet.dry_run).toBeUndefined();
		// The same changes and the same issue, but the revision and modification time the write made.
		expect(dry.changes).toStrictEqual(wet.changes);
		expect(dry.criteria).toStrictEqual(wet.criteria);
		expect(dry.move).toStrictEqual(wet.move);
		const { revision: _r, updated_at: _u, ...wouldBe } = dry.issue;
		const { revision: _r2, updated_at: _u2, ...became } = wet.issue;
		expect(wouldBe).toStrictEqual(became);
	});

	it("answers unchanged when the issue already has every value", async () => {
		const t = atlas();
		const before = t.traces();
		const dry = value(await t.edit({ ref: "ATL-1", status: "todo", dry_run: true }));
		expect(dry).toMatchObject({ change: "unchanged", changes: [], dry_run: true });
		expect(t.traces()).toStrictEqual(before);
	});

	it.each<[string, Omit<EditIssueInput, "scope" | "dry_run">, string]>([
		[
			"a stale revision",
			{ ref: "ATL-1", title: "New", expected_revision: "sha256:000000000000" },
			"conflict.stale_revision",
		],
		["a state the workflow lacks", { ref: "ATL-1", status: "shipped" }, "invalid_input"],
		["a missing issue", { ref: "ATL-9", title: "New" }, "not_found.issue"],
		[
			"a document that isn't one",
			{ ref: "ATL-1", add_documents: ["docs/none.md"] },
			"not_found.document",
		],
		["a parent cycle", { ref: "ATL-1", parent: "ATL-1" }, "invalid_input"],
		["a bad value", { ref: "ATL-1", estimate: { value: -1, unit: "points" } }, "invalid_input"],
	])("refuses %s as the write would, writing nothing", async (_what, input, code) => {
		const t = atlas();
		const before = t.traces();
		const dry = error(await t.edit({ ...input, dry_run: true }));
		expect(dry.code).toBe(code);
		expect(t.traces()).toStrictEqual(before);
		expect(error(await t.edit(input)).code).toBe(code);
	});

	it("refuses a move the workflow refuses, with the same reasons", async () => {
		const t = atlas("software");
		const before = t.traces();
		const dry = error(await t.edit({ ref: "ATL-1", status: "review", dry_run: true }));
		expect(t.traces()).toStrictEqual(before);
		const wet = error(await t.edit({ ref: "ATL-1", status: "review" }));
		expect(dry).toStrictEqual(wet);
		expect(dry.code).toBe("workflow.transition_refused");
	});

	it("is fenced by someone else's claim, as the write is", async () => {
		const t = atlas();
		value(await t.api.claimIssue({ scope, ref: "ATL-1", holder: A }));
		const before = t.traces();
		const dry = error(await t.edit({ ref: "ATL-1", status: "in_progress", dry_run: true }));
		expect(dry.code).toBe("conflict.claim_held");
		expect(t.traces()).toStrictEqual(before);
	});

	it("neither records nor replays an idempotency key", async () => {
		const t = atlas();
		const dry = value(
			await t.edit({ ref: "ATL-1", title: "First", idempotency_key: KEY, dry_run: true }),
		);
		expect(dry.dry_run).toBe(true);
		expect(t.ports.runtime.keys.size).toBe(0);
		expect(writesOf(t.ports.runtime.calls)).toStrictEqual([]);
		// The key is still free: the write takes it.
		const wet = value(await t.edit({ ref: "ATL-1", title: "First", idempotency_key: KEY }));
		expect(wet.change).toBe("replaced");
		expect(t.ports.runtime.keys.has(KEY)).toBe(true);
		// A dry run with the used key and other input is not refused as a reused key, nor answered from the receipt.
		const later = value(
			await t.edit({ ref: "ATL-1", title: "Second", idempotency_key: KEY, dry_run: true }),
		);
		expect(later.changes).toStrictEqual([{ field: "title", previous: "First", value: "Second" }]);
		expect(t.text(ONE)).toContain('title: "First"');
	});

	it("refuses dry_run that is not a boolean, and with check", async () => {
		const t = atlas();
		const before = t.traces();
		const bad = error(
			await t.edit({ ref: "ATL-1", title: "x", dry_run: "yes" as unknown as boolean }),
		);
		expect(bad).toMatchObject({ code: "invalid_input", details: { field: "dry_run" } });
		const both = error(
			await t.edit({ ref: "ATL-1", status: "in_progress", check: true, dry_run: true }),
		);
		expect(both).toMatchObject({ code: "invalid_input", details: { field: "dry_run" } });
		expect(t.traces()).toStrictEqual(before);
	});
});

describe("a create's dry run", () => {
	const NEW = {
		title: "Share a trip",
		type: "feature",
		priority: "high",
		labels: ["web"],
		estimate: { value: 2, unit: "days" },
		due: "2026-12-15",
		body: "Why it matters.\n",
		acceptance_criteria: ["The link opens it", "Revoking works"],
	} as const satisfies Omit<CreateIssueInput, "scope">;

	it("answers the issue the write would make, and writes nothing", async () => {
		const t = atlas();
		const before = t.traces();
		const dry = value(await t.create({ ...NEW, dry_run: true }));
		expect(t.traces()).toStrictEqual(before);
		expect(dry.dry_run).toBe(true);
		expect(dry.issue).toMatchObject({
			id: "ATL-2",
			title: "Share a trip",
			state: "ok",
			valid: true,
		});

		const wet = value(await t.create(NEW));
		expect(wet.dry_run).toBeUndefined();
		// The same bytes (same UID and clock here), so the same issue but its modification time.
		const { updated_at: _u, ...wouldBe } = dry.issue;
		const { updated_at: _u2, ...became } = wet.issue;
		expect(wouldBe).toStrictEqual(became);
	});

	it("refuses what the write refuses, writing nothing", async () => {
		const t = atlas("software");
		const before = t.traces();
		expect(error(await t.create({ title: "x", status: "shipped", dry_run: true })).code).toBe(
			"invalid_input",
		);
		expect(error(await t.create({ title: "x", parent: "ATL-9", dry_run: true })).code).toBe(
			"not_found.issue",
		);
		// Created straight into a gated state, its gates fail as a write's would.
		expect(error(await t.create({ title: "x", status: "in_progress", dry_run: true })).code).toBe(
			"workflow.transition_refused",
		);
		expect(t.traces()).toStrictEqual(before);
	});

	it("neither records nor replays an idempotency key", async () => {
		const t = atlas();
		value(await t.create({ title: "x", idempotency_key: KEY, dry_run: true }));
		expect(t.ports.runtime.keys.size).toBe(0);
		expect(writesOf(t.ports.runtime.calls)).toStrictEqual([]);
		const wet = value(await t.create({ title: "x", idempotency_key: KEY }));
		expect(wet.issue.id).toBe("ATL-2");
		const later = value(await t.create({ title: "y", idempotency_key: KEY, dry_run: true }));
		expect(later).toMatchObject({ dry_run: true, issue: { id: "ATL-3", title: "y" } });
	});
});

describe("an edit's links", () => {
	it("name the parent and the prerequisites by ID and title, before and after, dry run or not", async () => {
		const t = atlas();
		t.content.issue(ROOT, "ATL-2-two.md", issueText(2, { title: "Two" }));
		t.content.issue(ROOT, "ATL-3-three.md", issueText(3, { title: "Three" }));
		const two = { resolved: true, id: "ATL-2", title: "Two", status: "todo" };
		const three = { resolved: true, id: "ATL-3", title: "Three", status: "todo" };
		for (const dry_run of [true, false]) {
			const added = value(
				await t.edit({ ref: "ATL-1", parent: "ATL-2", add_blocked_by: ["ATL-3"], dry_run }),
			);
			expect(added.links).toMatchObject([two, three]);
		}
		const moved = value(await t.edit({ ref: "ATL-1", parent: null, remove_blocked_by: ["ATL-3"] }));
		expect(moved.links).toMatchObject([two, three]);
		expect(value(await t.edit({ ref: "ATL-1", title: "Plain" })).links).toBeUndefined();
	});
});

// SHIP-550: what the writer and the journal check last, a dry run checks too.
describe("a dry run of a write that would be refused for a secret or its size", () => {
	const secret = PLANTED.github_token;
	const LIMITS = { ...DEFAULT_LIMITS, document_bytes: 1_200 };
	const LONG = "word ".repeat(500);

	it.each<[string, Omit<EditIssueInput, "scope" | "dry_run">, string]>([
		["a title with a secret", { ref: "ATL-1", title: `Key ${secret}` }, "content.secret"],
		["a label with one", { ref: "ATL-1", add_labels: [`x ${secret}`] }, "content.secret"],
		[
			"a criterion with one",
			{
				ref: "ATL-1",
				criteria: { section: "acceptance_criteria", action: "add", texts: [`Uses ${secret}`] },
			},
			"content.secret",
		],
		[
			"a file over document_bytes",
			{
				ref: "ATL-1",
				criteria: {
					section: "acceptance_criteria",
					action: "add",
					texts: ["One", "Two", "Three"].map((word) => `${word} ${LONG.slice(0, 450).trim()}`),
				},
			},
			"limit.exceeded",
		],
	])("an edit: refuses %s with the write's own error", async (_what, input, code) => {
		const t = atlas();
		t.content.limits = { current: () => LIMITS };
		const before = t.traces();
		const dry = error(await t.edit({ ...input, dry_run: true }));
		expect(dry.code).toBe(code);
		expect(JSON.stringify(dry)).not.toContain(secret);
		expect(t.traces()).toStrictEqual(before);
		expect(error(await t.edit(input))).toStrictEqual(dry);
		expect(t.text(ONE)).toBe(before.one);
	});

	it("an edit: refuses a secret in the review its move would write, and makes no review key", async () => {
		const t = atlas("software");
		const seals = t.ports.seals;
		let sealed = 0;
		const api = createShipfr({
			...t.ports,
			seals: {
				check: seals.check.bind(seals),
				seal: async (message) => {
					sealed += 1;
					return seals.seal(message);
				},
			},
		});
		const move = {
			scope,
			ref: "ATL-1",
			status: "in_progress",
			override: { reason: `Because ${secret}`, via: "terminal" },
			actor: "dana",
		} as const;
		const before = t.traces();
		const dry = error(await api.editIssue({ ...move, dry_run: true }));
		expect(dry).toMatchObject({
			code: "content.secret",
			details: { path: ".shipfr/reviews/ATL-1-r1.md", field: "reason" },
		});
		expect(sealed).toBe(0);
		expect(t.traces()).toStrictEqual(before);
		expect(error(await api.editIssue(move))).toStrictEqual(dry);
		expect(sealed).toBe(1);
	});

	it("an edit: refuses a value that can't be replaced in place, as the write does", async () => {
		const t = atlas();
		t.content.issue(ROOT, ONE, issueText(1, { title: "&t One" }));
		const input = { ref: "ATL-1", title: "New" };
		const wet = await t.edit(input);
		const again = atlas();
		again.content.issue(ROOT, ONE, issueText(1, { title: "&t One" }));
		const dry = await again.edit({ ...input, dry_run: true });
		expect(dry.ok).toBe(wet.ok);
		if (!dry.ok && !wet.ok) expect(dry.error).toStrictEqual(wet.error);
	});

	it("a create: refuses a secret and a size with the write's own error", async () => {
		const t = atlas();
		t.content.limits = { current: () => LIMITS };
		for (const [input, code] of [
			[{ title: `Key ${secret}` }, "content.secret"],
			[{ title: "Long", body: LONG }, "limit.exceeded"],
		] as const) {
			const before = t.traces();
			const dry = error(await t.create({ ...input, dry_run: true }));
			expect(dry.code).toBe(code);
			expect(t.traces()).toStrictEqual(before);
			expect(error(await t.create(input))).toStrictEqual(dry);
			expect(t.content.issueCreates).toStrictEqual([]);
		}
	});

	it("a bulk edit: says which issues would fail, as the bulk does", async () => {
		const t = atlas();
		// The second has the label already, so it would not change.
		t.content.issue(ROOT, "ATL-2-two.md", issueText(2, {}, [`labels: ["${secret}"]`]));
		const input = {
			scope,
			items: [{ ref: "ATL-1" }, { ref: "ATL-2" }],
			change: { add_labels: [secret] },
		};
		const before = t.traces();
		const dry = value(await t.api.bulkEditIssues({ ...input, dry_run: true }));
		expect(t.traces()).toStrictEqual(before);
		expect(dry).toMatchObject({
			dry_run: true,
			items: [{ result: "failed", error: { code: "content.secret" } }, { result: "unchanged" }],
			counts: { failed: 1, unchanged: 1, changed: 0 },
		});
		expect(JSON.stringify([dry.change, dry.items[0]])).not.toContain(secret);
	});

	it("with allow_secret: passes with a warning, and writes nothing", async () => {
		const t = atlas();
		const before = t.traces();
		const outcomes = [
			await t.edit({ ref: "ATL-1", title: `Key ${secret}`, allow_secret: true, dry_run: true }),
			await t.create({ title: `Key ${secret}`, allow_secret: true, dry_run: true }),
		];
		for (const outcome of outcomes) {
			if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
			const [warning] = outcome.warnings.filter((each) => each.code === "content.secret_allowed");
			expect(warning?.message).toContain("would hold a secret");
			expect(JSON.stringify(outcome.warnings)).not.toContain(secret);
		}
		expect(t.traces()).toStrictEqual(before);
	});
});
