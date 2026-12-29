import { createHash } from "node:crypto";
import type {
	AddEvidenceInput,
	Change,
	ClaimHolder,
	Outcome,
	ShipfrError,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// SHIP-329.3, ADR 0026: evidence on acceptance criteria is one append-only file each in `.shipfr/evidence/`, its
// provenance derived from the issue's live claim and execution, and stale when the plan or a criterion changes.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const PLAN = "1. Add a share token.\n2. Render the trip read-only.";
const sha = (text: string): string =>
	`sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
const REV = sha(PLAN);
const SESSION = "019b3fa1-2ce8-7000-8000-000000000a01";
const AC1 = "A signed-out visitor opens the link";
const AC2 = "The owner revokes the link";
const AGENT: ClaimHolder = {
	token: "a".repeat(43),
	actor: "dana",
	via: "mcp claude-code",
	agent: "ship-cl",
	session: SESSION,
};
const CI = { actor: "ci", via: "cli" } as const;

function body(plan: string | null = PLAN, ac1 = AC1, ac2 = `- [ ] AC-2 ${AC2}`): string {
	return [
		...(plan === null ? [] : ["## Plan", "", plan, ""]),
		"## Acceptance criteria",
		"",
		`- [x] AC-1 ${ac1}`,
		ac2,
		"",
	].join("\n");
}

const withBody = (text: string): string => issueText(1).replace("Body of 1.\n", text);

function atlas(issue = withBody(body())) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	content.issue(ROOT, "ATL-1-one.md", issue);
	const events: Change[] = [];
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	let n = 0;
	let now = Date.parse("2026-12-06T10:00:00Z");
	const api = createShipfr({
		...ports,
		events: { publish: (change) => events.push(change) },
		clock: { now: () => new Date(now) },
		ids: {
			uuid: () => {
				n += 1;
				return `019b3fa1-2ce8-7000-8000-0000000e${String(n).padStart(4, "0")}`;
			},
		},
	});
	return {
		api,
		content,
		ports,
		events,
		tick: (ms: number) => {
			now += ms;
		},
		edit: (text: string) => content.issue(ROOT, "ATL-1-one.md", withBody(text)),
	};
}

const record = (extra: Partial<AddEvidenceInput> = {}): AddEvidenceInput => ({
	scope,
	ref: "ATL-1",
	criteria: ["AC-1"],
	outcome: "passed",
	source: "pnpm vitest run test/share-link.test.ts",
	author: CI,
	...extra,
});

/** An evidence file as a person or another tool wrote it. */
function evidenceText(id: string, changes: Record<string, unknown> = {}): string {
	const data: Record<string, unknown> = {
		schema_version: 1,
		uid: uid(800 + Number(id.split("-ev")[1])),
		id,
		project_uid: ATLAS_UID,
		issue_uid: uid(1),
		criteria: [{ id: "AC-1", text_sha256: sha(AC1) }],
		plan_revision: REV,
		outcome: "passed",
		provenance: "observed",
		source: "ci: run 812",
		actor: "ci",
		via: "cli",
		created_at: "2026-12-06T09:00:00Z",
		...changes,
	};
	for (const name of Object.keys(data)) if (data[name] === undefined) delete data[name];
	const lines = Object.entries(data).map(([name, value]) => `${name}: ${JSON.stringify(value)}`);
	return `---\n${lines.join("\n")}\n---\n\nRun 812 passed.\n`;
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("recording evidence", () => {
	it("writes one new file in ADR 0026's key order with the criteria digests and plan revision, leaving the issue file", async () => {
		const { api, content, events } = atlas();
		const before = new TextDecoder().decode(content.issueBytes(ROOT, "ATL-1-one.md"));
		const added = value(
			await api.addEvidence(
				record({
					criteria: ["ac-2", "1"],
					artifact: "https://ci.example.com/runs/812",
					commit: "4F1E2AB",
					body: "14 passed.\r\n",
				}),
			),
		);
		expect(added.evidence).toMatchObject({
			id: "ATL-1-ev1",
			file: ".shipfr/evidence/ATL-1-ev1.md",
			criteria: [
				{ id: "AC-1", text_sha256: sha(AC1), stale: [] },
				{ id: "AC-2", text_sha256: sha(AC2), stale: [] },
			],
			plan_revision: REV,
			outcome: "passed",
			provenance: "observed",
			source: "pnpm vitest run test/share-link.test.ts",
			artifact: "https://ci.example.com/runs/812",
			execution: null,
			commit: "4f1e2ab",
			actor: "ci",
			via: "cli",
			created_at: "2026-12-06T10:00:00Z",
			body: "14 passed.\n",
			valid: true,
		});
		expect(added.criteria.map((c) => [c.id, c.current?.id])).toStrictEqual([
			["AC-1", "ATL-1-ev1"],
			["AC-2", "ATL-1-ev1"],
		]);
		const text = content.evidenceText(ROOT, "ATL-1-ev1.md");
		const keys = text
			.split("\n---\n")[0]
			?.split("\n")
			.slice(1)
			.filter((line) => !line.startsWith(" "))
			.map((line) => line.split(":")[0]);
		expect(keys).toStrictEqual([
			"schema_version",
			"uid",
			"id",
			"project_uid",
			"issue_uid",
			"criteria",
			"plan_revision",
			"outcome",
			"provenance",
			"source",
			"artifact",
			"commit",
			"actor",
			"via",
			"created_at",
		]);
		expect(text).toContain(`criteria:\n  - id: "AC-1"\n    text_sha256: "${sha(AC1)}"\n`);
		expect(text.endsWith("---\n14 passed.\n")).toBe(true);
		expect(new TextDecoder().decode(content.issueBytes(ROOT, "ATL-1-one.md"))).toBe(before);
		expect(events).toMatchObject([
			{
				kind: "evidence.added",
				origin: "shipfr",
				actor: "ci",
				issue: { id: "ATL-1", file: "ATL-1-one.md" },
				evidence: {
					id: "ATL-1-ev1",
					file: ".shipfr/evidence/ATL-1-ev1.md",
					outcome: "passed",
					provenance: "observed",
					criteria: ["AC-1", "AC-2"],
				},
			},
		]);
	});

	it("writes plan_revision null for an issue with no plan", async () => {
		const { api, content } = atlas(withBody(body(null)));
		const added = value(await api.addEvidence(record()));
		expect(added.evidence.plan_revision).toBeNull();
		expect(content.evidenceText(ROOT, "ATL-1-ev1.md")).toContain("plan_revision: null\n");
		expect(added.criteria[0]?.current?.id).toBe("ATL-1-ev1");
	});

	it("derives self_reported for the claim holder and its live execution, and refuses it asking for observed", async () => {
		const { api, content } = atlas();
		value(await api.claimIssue({ scope, ref: "ATL-1", holder: AGENT, start: true }));
		const own = { actor: "dana", via: "mcp claude-code", agent: "ship-cl", session: SESSION };
		const added = value(await api.addEvidence(record({ author: own })));
		expect(added.evidence).toMatchObject({
			provenance: "self_reported",
			execution: "ATL-1-e1",
			agent: "ship-cl",
			session: SESSION,
		});
		// The same profile under another actor name is still the issue's own worker.
		const sameAgent = value(
			await api.addEvidence(record({ author: { actor: "someone", via: "cli", agent: "ship-cl" } })),
		);
		expect(sameAgent.evidence.provenance).toBe("self_reported");
		const refused = error(await api.addEvidence(record({ author: own, observed: true })));
		expect(refused).toMatchObject({
			code: "invalid_input",
			details: { field: "observed", reason: "self_reported" },
		});
		// Anyone else is observed, asked or not.
		const ci = value(await api.addEvidence(record({ observed: true })));
		expect(ci.evidence).toMatchObject({ provenance: "observed", execution: null });
		expect(content.evidenceWrites.map((w) => w.name)).toStrictEqual([
			"ATL-1-ev1.md",
			"ATL-1-ev2.md",
			"ATL-1-ev3.md",
		]);
	});

	describe("the issue's own worker, by its newest attempt or claim", () => {
		const S2 = "019b3fa1-2ce8-7000-8000-000000000a02";
		const OTHER: ClaimHolder = {
			token: "b".repeat(43),
			actor: "dana",
			via: "mcp codex",
			agent: "codex-1",
			session: S2,
		};
		const as = ({ token: _token, ...author }: ClaimHolder) => author;
		const claim = async (t: ReturnType<typeof atlas>, holder: ClaimHolder, start = true) =>
			value(await t.api.claimIssue({ scope, ref: "ATL-1", holder, ...(start ? { start } : {}) }));
		const recorded = async (
			t: ReturnType<typeof atlas>,
			author: NonNullable<AddEvidenceInput["author"]>,
		) => value(await t.api.addEvidence(record({ author }))).evidence;
		const release = async (t: ReturnType<typeof atlas>, holder: ClaimHolder) =>
			value(await t.api.releaseClaim({ scope, ref: "ATL-1", holder }));

		it.each([
			["a release", (t: ReturnType<typeof atlas>) => release(t, AGENT)],
			[
				"a revoke",
				async (t: ReturnType<typeof atlas>) =>
					value(await t.api.revokeClaim({ scope, ref: "ATL-1", actor: "jo" })),
			],
			["the end of its lease", async (t: ReturnType<typeof atlas>) => t.tick(10 * 3_600_000)],
			[
				"a reset of the claims",
				async (t: ReturnType<typeof atlas>) =>
					value(await t.api.resetClaims({ scope, actor: "jo" })),
			],
		] as const)("reports itself after %s, with an attempt or without", async (_name, end) => {
			for (const start of [true, false]) {
				const t = atlas();
				await claim(t, AGENT, start);
				await end(t);
				const refused = error(
					await t.api.addEvidence(record({ author: as(AGENT), observed: true })),
				);
				expect(refused).toMatchObject({
					code: "invalid_input",
					details: { field: "observed", reason: "self_reported" },
				});
				expect(refused.message).not.toContain("holds the issue's claim");
				// Also in a new session of its profile. It has no live execution to name.
				expect(await recorded(t, { ...as(AGENT), session: S2 })).toMatchObject({
					provenance: "self_reported",
					execution: null,
				});
				// Another profile observes, though both run under the person's login name; so does the person.
				for (const author of [
					as(OTHER),
					{ actor: "dana", via: "web" },
					{ actor: "dana", via: "terminal" },
					CI,
				]) {
					expect(await recorded(t, author), JSON.stringify(author)).toMatchObject({
						provenance: "observed",
						execution: null,
					});
				}
				// The plain CLI under that name may be the agent's own shell.
				expect((await recorded(t, { actor: "dana", via: "cli" })).provenance).toBe("self_reported");
			}
		});

		it("lets the person observe an agent that still works under their login name", async () => {
			const t = atlas();
			await claim(t, AGENT);
			for (const via of ["web", "terminal"]) {
				expect(await recorded(t, { actor: "dana", via })).toMatchObject({
					provenance: "observed",
					execution: null,
				});
			}
			const { agent: _agent, ...noProfile } = as(AGENT);
			expect((await recorded(t, noProfile)).provenance).toBe("self_reported");
		});

		it("keeps an agent without a profile its own worker after a restart", async () => {
			const t = atlas();
			const { agent: _agent, ...plain } = AGENT;
			await claim(t, plain);
			await release(t, plain);
			expect((await recorded(t, as(plain))).provenance).toBe("self_reported");
			expect((await recorded(t, { ...as(plain), session: S2 })).provenance).toBe("self_reported");
			expect((await recorded(t, { actor: "dana", via: "web" })).provenance).toBe("observed");
		});

		it("is a person who claimed by hand, also on the page", async () => {
			const t = atlas();
			await claim(t, { token: "c".repeat(43), actor: "dana", via: "cli" }, false);
			for (const via of ["cli", "web", "terminal"]) {
				expect((await recorded(t, { actor: "dana", via })).provenance).toBe("self_reported");
			}
		});

		it("is the next worker once it started, and the one before observes", async () => {
			const t = atlas();
			await claim(t, AGENT);
			await release(t, AGENT);
			// A claim alone doesn't free who ran the newest attempt; its holder is a worker too.
			await claim(t, OTHER, false);
			expect(await recorded(t, as(AGENT))).toMatchObject({
				provenance: "self_reported",
				execution: null,
			});
			expect((await recorded(t, as(OTHER))).provenance).toBe("self_reported");
			await claim(t, OTHER);
			expect((await recorded(t, as(AGENT))).provenance).toBe("observed");
			expect(await recorded(t, as(OTHER))).toMatchObject({
				provenance: "self_reported",
				execution: "ATL-1-e2",
			});
		});
	});

	it("refuses a criterion the issue lacks, has removed or has twice with not_found.criterion, writing nothing", async () => {
		const { api, content, edit } = atlas();
		expect(error(await api.addEvidence(record({ criteria: ["AC-9"] })))).toMatchObject({
			code: "not_found.criterion",
			details: { id: "AC-9", reason: "missing" },
		});
		edit(body(PLAN, AC1, `- [ ] AC-2 ~~${AC2}~~`));
		expect(error(await api.addEvidence(record({ criteria: ["AC-2"] })))).toMatchObject({
			code: "not_found.criterion",
			details: { id: "AC-2", reason: "removed" },
		});
		edit(body(PLAN, AC1, `- [ ] AC-1 ${AC2}`));
		expect(error(await api.addEvidence(record({ criteria: ["AC-1"] })))).toMatchObject({
			code: "not_found.criterion",
			details: { id: "AC-1", reason: "duplicate" },
		});
		expect(content.evidenceWrites).toHaveLength(0);
	});

	it("refuses bad values before reading anything", async () => {
		const { api, content } = atlas();
		const field = async (extra: Partial<AddEvidenceInput>): Promise<unknown> =>
			error(await api.addEvidence(record(extra))).details?.field;
		expect(await field({ criteria: [] })).toBe("criteria");
		expect(await field({ criteria: ["DOD-1"] })).toBe("criteria");
		expect(await field({ outcome: "maybe" as never })).toBe("outcome");
		expect(await field({ source: "  " })).toBe("source");
		expect(await field({ source: "two\nlines" })).toBe("source");
		expect(await field({ artifact: "../outside.log" })).toBe("artifact");
		expect(await field({ artifact: "/etc/passwd" })).toBe("artifact");
		expect(await field({ artifact: "ftp://example.com/x" })).toBe("artifact");
		expect(await field({ commit: "xyz" })).toBe("commit");
		expect(await field({ body: "x".repeat(64 * 1024 + 1) })).toBe("body");
		expect(await field({ author: undefined as never })).toBe("author");
		expect(content.evidenceWrites).toHaveLength(0);
	});

	it("keeps both records when two are written at once, numbered ev1 and ev2", async () => {
		const { api, content, ports } = atlas();
		ports.locks.queue = true;
		const [first, second] = await Promise.all([
			api.addEvidence(record()),
			api.addEvidence(record({ criteria: ["AC-2"], outcome: "failed" })),
		]);
		expect(value(first).evidence.id).toBe("ATL-1-ev1");
		expect(value(second).evidence.id).toBe("ATL-1-ev2");
		expect(content.evidenceWrites.every((w) => w.locked)).toBe(true);
	});

	it("takes the next number when a file of that name appears before it is written", async () => {
		const { api, content } = atlas();
		let raced = false;
		content.duringEvidenceCreate = (root, name) => {
			if (raced) return;
			raced = true;
			content.evidenceFile(root, name, evidenceText("ATL-1-ev1"));
		};
		expect(value(await api.addEvidence(record())).evidence.id).toBe("ATL-1-ev2");
	});

	it("answers a resend with the same idempotency key with the first record, writing once", async () => {
		const { api, content } = atlas();
		const key = "0b5c2f4e-7a1d-4c3b-9e8f-1122334455dd";
		const first = value(await api.addEvidence(record({ idempotency_key: key })));
		const again = value(await api.addEvidence(record({ idempotency_key: key })));
		expect(again.evidence.id).toBe(first.evidence.id);
		expect(content.evidenceWrites).toHaveLength(1);
		expect(
			error(await api.addEvidence(record({ idempotency_key: key, outcome: "failed" }))).code,
		).toBe("conflict.idempotency_reused");
	});

	it("writes nothing when claims can't be read, since provenance can't be told", async () => {
		const { api, content, ports } = atlas();
		ports.runtime.unreadable = "runtime.sqlite is locked";
		const refused = error(await api.addEvidence(record()));
		expect(refused.code).toBe("io.failure");
		expect(content.evidenceWrites).toHaveLength(0);
	});
});

describe("what evidence counts for", () => {
	it("goes stale when the plan changes, a criterion is edited or removed, and after a verified reopen", async () => {
		const { api, edit, tick } = atlas();
		value(await api.addEvidence(record({ criteria: ["AC-1", "AC-2"] })));
		const list = async () => value(await api.listEvidence({ scope, ref: "ATL-1" }));
		expect((await list()).criteria.map((c) => c.current?.id)).toStrictEqual([
			"ATL-1-ev1",
			"ATL-1-ev1",
		]);

		// A criterion edited after the evidence: stale for it, still current for the other.
		edit(body(PLAN, `${AC1}, on mobile too`));
		let listed = await list();
		expect(listed.criteria[0]).toMatchObject({
			id: "AC-1",
			current: null,
			stale: [{ id: "ATL-1-ev1", reasons: ["criterion_changed"] }],
		});
		expect(listed.criteria[1]?.current?.id).toBe("ATL-1-ev1");

		// New evidence on the edited text stands; a later plan change makes both stale.
		tick(60_000);
		value(await api.addEvidence(record()));
		listed = await list();
		expect(listed.criteria[0]?.current?.id).toBe("ATL-1-ev2");
		edit(body(`${PLAN}\n3. Expire links.`, `${AC1}, on mobile too`));
		listed = await list();
		expect(listed.criteria[0]).toMatchObject({
			current: null,
			stale: [
				{ id: "ATL-1-ev2", reasons: ["plan_changed"] },
				{ id: "ATL-1-ev1", reasons: ["plan_changed", "criterion_changed"] },
			],
		});
		expect(listed.records[0]?.criteria.map((c) => c.stale)).toStrictEqual([
			["plan_changed", "criterion_changed"],
			["plan_changed"],
		]);

		// Removed: struck through, its evidence is stale and the criterion still listed.
		edit(body(`${PLAN}\n3. Expire links.`, `${AC1}, on mobile too`, `- [ ] AC-2 ~~${AC2}~~`));
		listed = await list();
		expect(listed.criteria[1]).toMatchObject({
			id: "AC-2",
			removed: true,
			current: null,
			stale: [{ reasons: ["plan_changed", "criterion_changed"] }],
		});
	});

	it("keeps older standing records as history, newest first, and keeps the box apart", async () => {
		const { api, tick } = atlas();
		value(await api.addEvidence(record({ outcome: "failed" })));
		tick(1000);
		value(await api.addEvidence(record()));
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.evidence?.criteria).toMatchObject([
			{
				id: "AC-1",
				checked: true,
				current: { id: "ATL-1-ev2", outcome: "passed" },
				history: [{ id: "ATL-1-ev1", outcome: "failed" }],
				stale: [],
			},
			{ id: "AC-2", checked: false, current: null, history: [], stale: [] },
		]);
	});

	it("names a criterion that is gone, and goes stale after a verified reopen only", async () => {
		const { api, content, edit } = atlas();
		content.evidenceFile(
			ROOT,
			"ATL-1-ev1.md",
			evidenceText("ATL-1-ev1", {
				criteria: [
					{ id: "AC-1", text_sha256: sha(AC1) },
					{ id: "AC-3", text_sha256: sha("Gone") },
				],
			}),
		);
		// A reopen without a seal never counts.
		content.review(
			ROOT,
			"ATL-1-r1.md",
			[
				"---",
				"schema_version: 1",
				`uid: "${uid(701)}"`,
				'id: "ATL-1-r1"',
				`project_uid: "${ATLAS_UID}"`,
				`issue_uid: "${uid(1)}"`,
				"decision: reopened",
				"plan_revision: null",
				"move: {from: done, to: in_progress}",
				'actor: "dana"',
				"via: web",
				'created_at: "2026-12-06T09:30:00Z"',
				"---",
				"",
			].join("\n"),
		);
		edit(body());
		const listed = value(await api.listEvidence({ scope, ref: "ATL-1" }));
		expect(listed.criteria.map((c) => [c.id, c.text, c.current?.id ?? null])).toStrictEqual([
			["AC-1", AC1, "ATL-1-ev1"],
			["AC-2", AC2, null],
			["AC-3", null, null],
		]);
		expect(listed.criteria[2]?.stale).toMatchObject([
			{ id: "ATL-1-ev1", reasons: ["criterion_changed"] },
		]);
	});

	it("lists a malformed record with its problems and never counts it", async () => {
		const { api, content } = atlas();
		content.evidenceFile(
			ROOT,
			"ATL-1-ev1.md",
			evidenceText("ATL-1-ev1", { provenance: "trusted", source: undefined }),
		);
		content.evidenceFile(ROOT, "ATL-1-ev2.md", "---\nid: [unclosed\n---\n");
		content.evidenceFile(ROOT, "ATL-1-ev3.md", "permission denied", true);
		const listed = value(await api.listEvidence({ scope, ref: "ATL-1" }));
		expect(listed.criteria[0]?.current).toBeNull();
		expect(listed.records.map((r) => r.valid)).toStrictEqual([false, false, false]);
		const codes = listed.records.flatMap((r) => r.diagnostics.map((d) => d.code));
		expect(codes).toContain("validation.bad_value");
		expect(codes).toContain("validation.missing_key");
		expect(codes).toContain("file.unreadable");
		// The next number passes every name.
		expect(value(await api.addEvidence(record())).evidence.id).toBe("ATL-1-ev4");
	});

	it("shows the issue without its evidence, with a warning, when the folder can't be read", async () => {
		const { api, content } = atlas();
		content.unlistableEvidence.set(ROOT, "permission denied");
		const shown = await api.showIssue({ scope, ref: "ATL-1" });
		expect(shown.ok).toBe(true);
		if (!shown.ok) return;
		expect(shown.value.evidence).toBeUndefined();
		expect(shown.warnings.map((w) => w.code)).toContain("evidence.unreadable");
	});
});

describe("an evidence write that stopped mid-way", () => {
	const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-1122334455ee";
	const stopped = (): PortFailure =>
		new PortFailure({ code: "store.locked", message: "the process stopped here" });

	it("is rolled forward by the next write when it landed: a resend gets the planned answer, written once", async () => {
		const { api, content, ports } = atlas();
		ports.runtime.endFailure = stopped();
		expect(error(await api.addEvidence(record({ idempotency_key: KEY }))).code).toBe(
			"store.locked",
		);
		ports.runtime.endFailure = undefined;
		expect([...ports.runtime.writes.values()]).toMatchObject([
			{ operation: "evidence.add", file: "ATL-1-ev1.md", expectedRevision: null },
		]);
		const again = value(await api.addEvidence(record({ idempotency_key: KEY })));
		expect(again.evidence).toMatchObject({ id: "ATL-1-ev1", provenance: "observed" });
		expect(content.evidenceWrites).toHaveLength(1);
		expect(content.settled).toMatchObject([{ file: "ATL-1-ev1.md", direction: "forward" }]);
	});

	it("is rolled back when it never landed, and the resend writes it once", async () => {
		const { api, content, ports } = atlas();
		ports.runtime.endFailure = stopped();
		await api.addEvidence(record({ idempotency_key: KEY }));
		ports.runtime.endFailure = undefined;
		content.evidence.get(ROOT)?.delete("ATL-1-ev1.md");
		const again = value(await api.addEvidence(record({ idempotency_key: KEY })));
		expect(again.evidence.id).toBe("ATL-1-ev1");
		expect(content.settled).toMatchObject([{ direction: "back" }]);
		expect(content.evidenceWrites).toHaveLength(2);
	});
});

describe("evidence in the context pack", () => {
	it("shows each acceptance criterion's evidence, and the stale records with why", async () => {
		const { api, edit, tick } = atlas();
		value(await api.addEvidence(record({ criteria: ["AC-1", "AC-2"] })));
		tick(1000);
		edit(body(PLAN, AC1, `- [ ] AC-2 ${AC2} and the page says so`));
		const json = value(await api.issueContext({ scope, ref: "ATL-1", format: "json" }));
		const pack = value(await api.issueContext({ scope, ref: "ATL-1" }));
		expect(json.sections?.criteria.acceptance_criteria.items).toMatchObject([
			{
				id: "AC-1",
				evidence: {
					current: { id: "ATL-1-ev1", outcome: "passed", provenance: "observed", actor: "ci" },
					stale: [],
				},
			},
			{
				id: "AC-2",
				evidence: { current: null, stale: [{ id: "ATL-1-ev1", reasons: ["criterion_changed"] }] },
			},
		]);
		expect(pack.markdown).toContain(
			`- [x] AC-1 ${AC1}\n  - Evidence: ATL-1-ev1 passed, observed by ci (pnpm vitest run test/share-link.test.ts)\n`,
		);
		expect(pack.markdown).toContain(
			"  - Evidence: none current\n  - Stale: ATL-1-ev1 (criterion changed)\n",
		);
	});
});

/** A Git link file of ATL-1 (ADR 0028), as another ShipFR wrote it. */
function linkText(id: string, at: string, keys: Record<string, string>): string {
	const data: Record<string, string> = {
		schema_version: "1",
		uid: `"${uid(900 + Number(id.split("-g")[1]))}"`,
		id: `"${id}"`,
		project_uid: `"${ATLAS_UID}"`,
		issue_uid: `"${uid(1)}"`,
		...keys,
		source: "told",
		actor: '"asha"',
		via: '"cli"',
		created_at: `"${at}"`,
	};
	const lines = Object.entries(data).map(([name, text]) => `${name}: ${text}`);
	return `---\n${lines.join("\n")}\n---\n`;
}

const HEAD = "9d81b07c3e5f60c1d2e3f4a5b6c7d8e9f0012345";
const MERGE = "3310adc9e1f0a1b2c3d4e5f60718293a4b5c6d7e";
const branchLink = (id = "ATL-1-g1", at = "2026-12-06T08:00:00Z", head = HEAD): string =>
	linkText(id, at, { kind: "branch", branch: '"atl-1-share"', head: `"${head}"` });
const mergedPr = (id = "ATL-1-g2", at = "2026-12-06T08:30:00Z"): string =>
	linkText(id, at, {
		kind: "pull_request",
		url: '"https://github.com/acme/atlas/pull/812"',
		number: "812",
		state: "merged",
		merge_commit: `"${MERGE}"`,
	});

describe("evidence beside the issue's Git links (ADR 0028, call E)", () => {
	it("shows a record's commit beside the head the branch was linked at when they differ, and stays current", async () => {
		const { api, content } = atlas();
		content.gitLink(ROOT, "ATL-1-g1.md", branchLink());
		const added = value(await api.addEvidence(record({ commit: "4F1E2AB" })));
		const check = {
			link: "ATL-1-g1",
			against: "linked_head",
			commit: HEAD,
			same: false,
			text: "made at 4f1e2ab; branch atl-1-share was linked at 9d81b07",
		};
		expect(added.evidence.commit_check).toEqual(check);
		expect(added.criteria[0]?.current?.commit_check).toEqual(check);
		const listed = value(await api.listEvidence({ scope, ref: "ATL-1" }));
		expect(listed.records[0]?.commit_check).toEqual(check);
		expect(listed.criteria[0]).toMatchObject({
			id: "AC-1",
			current: { id: "ATL-1-ev1", commit_check: check },
			stale: [],
		});
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.evidence?.criteria[0]?.current?.commit_check).toEqual(check);
	});

	it("says nothing more when the commits are the same, either one a prefix, case ignored", async () => {
		const { api, content } = atlas();
		content.gitLink(ROOT, "ATL-1-g1.md", branchLink());
		value(await api.addEvidence(record({ commit: HEAD.slice(0, 10).toUpperCase() })));
		const listed = value(await api.listEvidence({ scope, ref: "ATL-1" }));
		expect(listed.records[0]?.commit_check).toEqual({
			link: "ATL-1-g1",
			against: "linked_head",
			commit: HEAD,
			same: true,
			text: "made at 9d81b07, where branch atl-1-share was linked",
		});
		expect(listed.criteria[0]?.current).not.toHaveProperty("commit_check");
	});

	it("compares with the newest link: a merged pull request's merge commit, or a branch's linked head", async () => {
		const { api, content } = atlas();
		content.gitLink(ROOT, "ATL-1-g1.md", branchLink());
		content.gitLink(ROOT, "ATL-1-g2.md", mergedPr());
		value(await api.addEvidence(record({ commit: "4f1e2ab" })));
		let listed = value(await api.listEvidence({ scope, ref: "ATL-1" }));
		expect(listed.records[0]?.commit_check).toMatchObject({
			link: "ATL-1-g2",
			against: "merge_commit",
			commit: MERGE,
			same: false,
			text: "made at 4f1e2ab; PR #812 was merged as 3310adc",
		});
		// A newer branch link is the newest commit; a commit link names no branch and is passed over.
		content.gitLink(ROOT, "ATL-1-g3.md", branchLink("ATL-1-g3", "2026-12-06T09:30:00Z", "4f1e2ab"));
		content.gitLink(
			ROOT,
			"ATL-1-g4.md",
			linkText("ATL-1-g4", "2026-12-06T09:40:00Z", { kind: "commit", commit: '"abcdef1"' }),
		);
		listed = value(await api.listEvidence({ scope, ref: "ATL-1" }));
		expect(listed.records[0]?.commit_check).toMatchObject({ link: "ATL-1-g3", same: true });
	});

	it("claims no order when the evidence is newer than the head the branch was linked at", async () => {
		// The usual flow: the branch is linked at one commit, work goes on, and evidence is recorded at a later one.
		const { api, content } = atlas();
		content.gitLink(ROOT, "ATL-1-g1.md", branchLink());
		const later = "b2c4e6f80123456789abcdef0123456789abcdef";
		value(await api.addEvidence(record({ commit: later })));
		const listed = value(await api.listEvidence({ scope, ref: "ATL-1" }));
		const text = listed.records[0]?.commit_check?.text ?? "";
		expect(text).toBe("made at b2c4e6f; branch atl-1-share was linked at 9d81b07");
		expect(text).not.toMatch(/\bnow\b|behind|ahead|older|newer/);
		expect(listed.criteria[0]).toMatchObject({ current: { id: "ATL-1-ev1" }, stale: [] });
	});

	it("compares nothing without a commit, without links, or when the only link was removed", async () => {
		const { api, content } = atlas();
		value(await api.addEvidence(record({ commit: "4f1e2ab" })));
		value(await api.addEvidence(record()));
		let listed = value(await api.listEvidence({ scope, ref: "ATL-1" }));
		expect(listed.records.map((one) => one.commit_check)).toEqual([null, null]);
		content.gitLink(ROOT, "ATL-1-g1.md", branchLink());
		content.gitLink(
			ROOT,
			"ATL-1-g2.md",
			linkText("ATL-1-g2", "2026-12-06T08:10:00Z", {
				kind: "branch",
				branch: '"atl-1-share"',
				removed: "true",
			}),
		);
		listed = value(await api.listEvidence({ scope, ref: "ATL-1" }));
		expect(listed.records.map((one) => one.commit_check)).toEqual([null, null]);
	});
});

describe("Git links in the context pack (ADR 0028)", () => {
	it("lists the current links newest first with their proof, and each criterion's commit when it differs", async () => {
		const { api, content } = atlas();
		content.gitLink(ROOT, "ATL-1-g1.md", branchLink());
		content.gitLink(ROOT, "ATL-1-g2.md", mergedPr());
		value(await api.addEvidence(record({ commit: "4f1e2ab" })));
		const pack = value(await api.issueContext({ scope, ref: "ATL-1" }));
		expect(pack.markdown).toContain(
			"## Git links\n\nA branch is not proof of merge: each line says what is known of the link, and what was told is not checked against a Git host.\n\n- ATL-1-g2 PR #812 (https://github.com/acme/atlas/pull/812): merged (told by asha); merge commit 3310adc9e1f0 is not checked (no local repository for it)\n- ATL-1-g1 branch atl-1-share: head 9d81b07c3e5f is not checked (no local repository for it)\n",
		);
		expect(pack.markdown).toContain(
			"  - Commit: made at 4f1e2ab; PR #812 was merged as 3310adc (informational)\n",
		);
		const json = value(await api.issueContext({ scope, ref: "ATL-1", format: "json" }));
		expect(json.sections?.git_links).toMatchObject([
			{
				id: "ATL-1-g2",
				kind: "pull_request",
				target: "PR #812",
				source: { kind: "git_link", path: ".shipfr/git-links/ATL-1-g2.md", included: "whole" },
			},
			{ id: "ATL-1-g1", kind: "branch", target: "branch atl-1-share" },
		]);
		expect(json.sources.filter((one) => one.kind === "git_link").map((one) => one.path)).toEqual([
			".shipfr/git-links/ATL-1-g2.md",
			".shipfr/git-links/ATL-1-g1.md",
		]);
		expect(json.sections?.criteria.acceptance_criteria.items[0]).toMatchObject({
			evidence: { current: { id: "ATL-1-ev1", commit_check: { link: "ATL-1-g2", same: false } } },
		});
	});

	it("fills links newest first, each whole or left out, and names what the budget and the row limit leave out", async () => {
		const { api, content } = atlas();
		for (let n = 1; n <= 55; n++) {
			const minute = String(n).padStart(2, "0");
			content.gitLink(
				ROOT,
				`ATL-1-g${n}.md`,
				linkText(`ATL-1-g${n}`, `2026-12-06T08:${minute}:00Z`, {
					kind: "branch",
					branch: `"atl-1-try-${n}"`,
				}),
			);
		}
		const full = value(await api.issueContext({ scope, ref: "ATL-1" }));
		const budget = full.bytes - 600;
		const pack = value(await api.issueContext({ scope, ref: "ATL-1", budget_bytes: budget }));
		expect(pack.bytes).toBeLessThanOrEqual(budget);
		const shown = [...(pack.markdown ?? "").matchAll(/^- (ATL-1-g\d+) branch /gm)].map((m) => m[1]);
		// The newest 50 are offered; those that fit are the newest of them, in order.
		expect(shown.length).toBeGreaterThan(0);
		expect(shown.length).toBeLessThan(50);
		expect(shown).toEqual(Array.from({ length: shown.length }, (_, i) => `ATL-1-g${55 - i}`));
		const left = pack.omitted.filter((one) => one.section === "git_links");
		expect(left).toHaveLength(50 - shown.length + 1);
		expect(left[0]).toMatchObject({
			ref: `ATL-1-g${55 - shown.length}`,
			reason: "budget",
			read_with: "issue_links ATL-1",
		});
		expect(left.at(-1)).toStrictEqual({
			section: "git_links",
			ref: "ATL-1",
			reason: "limit",
			detail: "5 more",
			bytes: null,
			cut: null,
			read_with: "issue_links ATL-1",
		});
		expect(pack.markdown).toContain(
			`- ATL-1-g${55 - shown.length} (Git link): budget, ${left[0]?.bytes} bytes; read it with issue_links ATL-1\n`,
		);
		expect(pack.markdown).toContain(
			"- ATL-1 (git_links): limit, 5 more; read them with issue_links ATL-1\n",
		);
		const sources = pack.sources.filter((one) => one.kind === "git_link");
		expect(sources).toHaveLength(50);
		expect(sources.filter((one) => one.included === "whole")).toHaveLength(shown.length);
	});

	it("fills the links after the body, so links never push the body out of a tight budget", async () => {
		const bare = value(await atlas().api.issueContext({ scope, ref: "ATL-1" }));
		const { api, content } = atlas();
		for (let n = 1; n <= 30; n++) {
			content.gitLink(
				ROOT,
				`ATL-1-g${n}.md`,
				linkText(`ATL-1-g${n}`, `2026-12-06T08:${String(n).padStart(2, "0")}:00Z`, {
					kind: "branch",
					branch: `"atl-1-try-${n}"`,
				}),
			);
		}
		// Exactly the room the pack takes without links: the body is in whole, and every link is left out.
		const pack = value(await api.issueContext({ scope, ref: "ATL-1", budget_bytes: bare.bytes }));
		expect(pack.omitted.filter((one) => one.section !== "git_links")).toStrictEqual([]);
		expect(pack.omitted.filter((one) => one.section === "git_links")).toHaveLength(30);
		expect(pack.markdown).not.toContain("## Git links");
		expect(pack.markdown).toContain("1. Add a share token.");
	});

	it("has no section when the issue has no current link", async () => {
		const { api } = atlas();
		const pack = value(await api.issueContext({ scope, ref: "ATL-1" }));
		expect(pack.markdown).not.toContain("## Git links");
		const json = value(await api.issueContext({ scope, ref: "ATL-1", format: "json" }));
		expect(json.sections).not.toHaveProperty("git_links");
	});
});
