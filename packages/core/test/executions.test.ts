import type { ClaimHolder, Outcome, ShipfrApi, ShipfrError } from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { appendEntry, createShipfr } from "../src/index.ts";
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

// ADR 0014, SHIP-277.3: claiming to start work opens an execution, one file in .shipfr/executions/, whose liveness
// is the claim's in the runtime store.

const ROOT = "/dev/atlas";
const START = Date.parse("2026-12-03T10:00:00.000Z");
const MINUTE = 60_000;
const SESSION = "019b3fa1-2ce8-7000-8000-000000000a01";

const A: ClaimHolder = {
	token: "a".repeat(43),
	actor: "dana",
	via: "mcp claude-code",
	agent: "ship-cl",
	session: SESSION,
};
const B: ClaimHolder = { token: "b".repeat(43), actor: "ship-cx", via: "cli" };

function atlas() {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.issue(ROOT, "ATL-42-login.md", issueText(42))
		.issue(ROOT, "ATL-43-other.md", issueText(43));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	let now = START;
	let next = 0x501;
	const clock = { now: () => new Date(now) };
	const ids = { uuid: () => uid(next++) };
	const full = { ...ports, clock, ids };
	const api: ShipfrApi = createShipfr(full);
	const scope = { cwd: ROOT };
	return {
		ports,
		full,
		api,
		scope,
		tick: (ms: number) => {
			now += ms;
		},
		start: (holder: ClaimHolder, ref = "ATL-42", lease_minutes?: number) =>
			api.startExecution({
				scope,
				ref,
				holder,
				...(lease_minutes === undefined ? {} : { lease_minutes }),
			}),
		file: (name = "ATL-42-e1.md") => content.executionText(ROOT, name),
	};
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

const at = (ms: number): string => `${new Date(START + ms).toISOString().slice(0, 19)}Z`;

describe("starting an execution", () => {
	it("claims the issue and opens ATL-42-e1: the frontmatter, no entries, under the project lock", async () => {
		const t = atlas();
		const started = value(await t.start(A));
		expect(started.change).toBe("started");
		expect(started.claim?.generation).toBe(1);
		expect(started.execution).toMatchObject({
			uid: uid(0x501),
			id: "ATL-42-e1",
			file: ".shipfr/executions/ATL-42-e1.md",
			issue: { uid: uid(42), id: "ATL-42" },
			agent: "ship-cl",
			actor: "dana",
			via: "mcp claude-code",
			session: SESSION,
			generation: 1,
			started_at: at(0),
			ended_at: null,
			state: "running",
			entries: 0,
			diagnostics: [],
		});
		expect(t.file()).toBe(
			[
				"---",
				"schema_version: 1",
				`uid: "${uid(0x501)}"`,
				'id: "ATL-42-e1"',
				`project_uid: "${ATLAS_UID}"`,
				`issue_uid: "${uid(42)}"`,
				'agent: "ship-cl"',
				'actor: "dana"',
				'via: "mcp claude-code"',
				`session: "${SESSION}"`,
				"generation: 1",
				`started_at: "${at(0)}"`,
				"---",
				"",
			].join("\n"),
		);
		expect(t.ports.content.executionWrites).toStrictEqual([
			{ name: "ATL-42-e1.md", kind: "create", locked: true },
		]);
		expect(t.ports.events.changes.map((c) => c.kind)).toStrictEqual([
			"issue.claimed",
			"execution.started",
		]);
		expect(t.ports.events.changes[1]).toMatchObject({
			execution: { uid: uid(0x501), id: "ATL-42-e1", file: ".shipfr/executions/ATL-42-e1.md" },
			agent: "ship-cl",
			session: SESSION,
			actor: "dana",
		});
	});

	it("leaves out agent and session for the CLI", async () => {
		const t = atlas();
		value(await t.start(B));
		expect(t.file()).not.toContain("agent:");
		expect(t.file()).not.toContain("session:");
		expect(t.file()).toContain('via: "cli"');
	});

	it("returns the caller's live execution as it is, and renews the claim", async () => {
		const t = atlas();
		value(await t.start(A));
		t.tick(10 * MINUTE);
		const again = value(await t.start(A));
		expect(again.change).toBe("unchanged");
		expect(again.execution.id).toBe("ATL-42-e1");
		expect(again.claim?.renewed_at).toBe(new Date(START + 10 * MINUTE).toISOString());
		expect(again.execution.last_update).toBe(new Date(START + 10 * MINUTE).toISOString());
		expect(t.ports.content.executionWrites).toHaveLength(1);
	});

	it("makes the file of a live execution again when it went missing", async () => {
		const t = atlas();
		value(await t.start(A));
		const before = t.file();
		t.ports.content.executions.get(ROOT)?.delete("ATL-42-e1.md");
		const again = value(await t.start(A));
		expect(again.change).toBe("unchanged");
		expect(t.file()).toBe(before);
	});

	it("refuses someone else's live claim with conflict.claim_held and opens nothing", async () => {
		const t = atlas();
		value(await t.start(A));
		const refused = error(await t.start(B));
		expect(refused.code).toBe("conflict.claim_held");
		expect(t.ports.content.executions.get(ROOT)?.size).toBe(1);
	});

	it("opens one on a claim with start, and the IssueClaim names it", async () => {
		const t = atlas();
		const claimed = value(
			await t.api.claimIssue({ scope: t.scope, ref: "ATL-42", holder: A, start: true }),
		);
		expect(claimed.change).toBe("claimed");
		expect(claimed.execution?.change).toBe("started");
		expect(claimed.execution?.execution.id).toBe("ATL-42-e1");
	});

	it("opens nothing on a plain claim, and refuses start on a renewal", async () => {
		const t = atlas();
		value(await t.api.claimIssue({ scope: t.scope, ref: "ATL-42", holder: A }));
		expect(t.ports.content.executions.get(ROOT)).toBeUndefined();
		const refused = error(
			await t.api.renewClaim({ scope: t.scope, ref: "ATL-42", holder: A, start: true } as never),
		);
		expect(refused.code).toBe("invalid_input");
	});

	it("opens one on issue next --claim --start, and refuses start without claim", async () => {
		const t = atlas();
		const next = value(
			await t.api.nextIssue({ scope: t.scope, claim: true, start: true, holder: A }),
		);
		expect(next.execution?.execution.id).toBe(`${next.issue?.id}-e1`);
		expect(error(await t.api.nextIssue({ scope: t.scope, start: true })).code).toBe(
			"invalid_input",
		);
	});

	it("numbers per issue: the next after the highest in names, IDs and this machine's rows", async () => {
		const t = atlas();
		t.ports.content.execution(
			ROOT,
			"ATL-42-e3.md",
			'---\nschema_version: 1\nid: "ATL-42-e3"\n---\n',
		);
		t.ports.content.execution(ROOT, "ATL-43-e9.md", "---\nschema_version: 1\n---\n");
		const started = value(await t.start(A));
		expect(started.execution.id).toBe("ATL-42-e4");
	});

	it("needs a readable ID to name the execution", async () => {
		const t = atlas();
		t.ports.content.issue(ROOT, "ATL-45-no-id.md", issueText(45, { id: null }));
		const refused = error(await t.start(A, uid(45)));
		expect(refused.code).toBe("validation.failed");
	});

	it("returns the first call's claim and execution for a resend with the same key", async () => {
		const t = atlas();
		const first = value(
			await t.api.startExecution({
				scope: t.scope,
				ref: "ATL-42",
				holder: A,
				idempotency_key: "k-1",
			}),
		);
		const again = await t.api.startExecution({
			scope: t.scope,
			ref: "ATL-42",
			holder: { ...A, token: "c".repeat(43) },
			idempotency_key: "k-1",
		});
		expect(value(again).execution.uid).toBe(first.execution.uid);
		expect(again.ok && again.warnings.map((w) => w.code)).toStrictEqual(["idempotency.replayed"]);
	});
});

describe("ending an execution with its claim", () => {
	it("release ends it as released: an Ended entry, ended_at and outcome, in one write", async () => {
		const t = atlas();
		value(await t.start(A));
		t.tick(5 * MINUTE);
		const released = value(await t.api.releaseClaim({ scope: t.scope, ref: "ATL-42", holder: A }));
		expect(released.change).toBe("released");
		expect(released.execution).toMatchObject({
			change: "ended",
			execution: { id: "ATL-42-e1", state: "released", ended_at: at(5 * MINUTE) },
		});
		expect(t.file()).toContain(
			`started_at: "${at(0)}"\nended_at: "${at(5 * MINUTE)}"\noutcome: released\n---\n\n## Ended\n\n- At: ${at(5 * MINUTE)}\n- Reason: released\n`,
		);
		expect(t.ports.events.changes.map((c) => c.kind)).toStrictEqual([
			"issue.claimed",
			"execution.started",
			"issue.claim_released",
			"execution.ended",
		]);
		const show = value(await t.api.showIssue({ scope: t.scope, ref: "ATL-42" }));
		expect(show.execution).toBeNull();
	});

	it("revoke ends it as revoked, by the person who revoked", async () => {
		const t = atlas();
		value(await t.start(A));
		value(await t.api.revokeClaim({ scope: t.scope, ref: "ATL-42", actor: "lee" }));
		expect(t.file()).toContain("outcome: revoked\n");
		expect(t.file()).toContain("- Reason: revoked\n- By: lee\n");
	});

	it("an expiry is derived on read, and recorded by the next claim on the issue", async () => {
		const t = atlas();
		value(await t.start(A, "ATL-42", 30));
		t.tick(31 * MINUTE);
		const listed = value(await t.api.listExecutions({ scope: t.scope }));
		expect(listed.executions[0]).toMatchObject({
			state: "expired",
			ended_at: new Date(START + 30 * MINUTE).toISOString(),
		});
		// Reads never write.
		expect(t.file()).not.toContain("outcome:");
		const started = value(await t.start(B));
		expect(started.execution.id).toBe("ATL-42-e2");
		expect(started.claim?.generation).toBe(2);
		expect(t.file()).toContain(`ended_at: "${at(30 * MINUTE)}"\noutcome: expired\n`);
		expect(t.file()).toContain("- Reason: expired\n");
	});

	it("a reset is derived from the project's claim epoch", async () => {
		const t = atlas();
		value(await t.start(A));
		value(await t.api.resetClaims({ scope: t.scope, actor: "dana" }));
		const shown = value(await t.api.showExecution({ scope: t.scope, ref: "ATL-42-e1" }));
		expect(shown.execution.state).toBe("reset");
		value(await t.api.claimIssue({ scope: t.scope, ref: "ATL-42", holder: B }));
		expect(t.file()).toContain("- Reason: reset\n- By: dana\n");
	});

	it("a paused project still releases, and the next start closes the file", async () => {
		const t = atlas();
		const tree = t.ports.git.add(ROOT, "/dev/atlas/.git");
		value(await t.start(A));
		// A branch switch pauses writes (ADR 0008): the release still ends the claim, and the runtime store keeps the end.
		MemoryGit.switch(tree, "feature-x");
		const released = value(await t.api.releaseClaim({ scope: t.scope, ref: "ATL-42", holder: A }));
		expect(released.change).toBe("released");
		expect(t.file()).not.toContain("outcome:");
		const shown = value(await t.api.showExecution({ scope: t.scope, ref: "ATL-42-e1" }));
		expect(shown.execution.state).toBe("released");
		MemoryGit.switch(tree, "main");
		const next = value(await t.start(B));
		expect(next.execution.id).toBe("ATL-42-e2");
		// The start ran in a work tree of no bound repository: a Workspace entry with no repository or isolation (ADR 0030).
		expect(t.file()).toContain(
			"outcome: released\n---\n\n## Workspace 1\n\n- At: 2026-12-03T10:00:00Z\n- Branch: main\n",
		);
		expect(t.file()).not.toContain("- Repository:");
		expect(t.file()).not.toContain("- Isolation:");
		expect(t.file()).toContain("- Source: checkout\n\n## Ended\n\n");
	});
});

describe("reading executions", () => {
	it("issue show carries the live execution's state and last update", async () => {
		const t = atlas();
		value(await t.start(A));
		t.tick(MINUTE);
		const show = value(await t.api.showIssue({ scope: t.scope, ref: "ATL-42" }));
		expect(show.execution).toStrictEqual({
			uid: uid(0x501),
			id: "ATL-42-e1",
			state: "running",
			agent: "ship-cl",
			actor: "dana",
			session: SESSION,
			last_update: new Date(START).toISOString(),
			runner: null,
			workspace: null,
			overlaps: [],
		});
		const other = value(await t.api.showIssue({ scope: t.scope, ref: "ATL-43" }));
		expect(other.execution).toBeNull();
	});

	it("lists newest first, filtered by issue, profile and liveness, a page at a time", async () => {
		const t = atlas();
		value(await t.start(A));
		value(await t.api.releaseClaim({ scope: t.scope, ref: "ATL-42", holder: A }));
		t.tick(MINUTE);
		value(await t.start(A));
		t.tick(MINUTE);
		value(await t.start(B, "ATL-43"));
		const all = value(await t.api.listExecutions({ scope: t.scope }));
		expect(all.executions.map((e) => [e.id, e.state])).toStrictEqual([
			["ATL-43-e1", "running"],
			["ATL-42-e2", "running"],
			["ATL-42-e1", "released"],
		]);
		expect(all.total).toBe(3);
		const issue = value(await t.api.listExecutions({ scope: t.scope, issue: "atl-42" }));
		expect(issue.executions.map((e) => e.id)).toStrictEqual(["ATL-42-e2", "ATL-42-e1"]);
		const agent = value(
			await t.api.listExecutions({ scope: t.scope, agent: "ship-cl", live: true }),
		);
		expect(agent.executions.map((e) => e.id)).toStrictEqual(["ATL-42-e2"]);
		const page = value(await t.api.listExecutions({ scope: t.scope, limit: 2 }));
		expect(page.executions).toHaveLength(2);
		const rest = value(
			await t.api.listExecutions({ scope: t.scope, limit: 2, cursor: page.next_cursor ?? "" }),
		);
		expect(rest.executions.map((e) => e.id)).toStrictEqual(["ATL-42-e1"]);
		expect(error(await t.api.listExecutions({ scope: t.scope, limit: 101 })).code).toBe(
			"invalid_input",
		);
	});

	it("shows by ID in any case, by UID, or by issue (its live one, else its latest)", async () => {
		const t = atlas();
		value(await t.start(A));
		value(await t.api.releaseClaim({ scope: t.scope, ref: "ATL-42", holder: A }));
		value(await t.start(A));
		expect(
			value(await t.api.showExecution({ scope: t.scope, ref: "atl-42-E1" })).execution.id,
		).toBe("ATL-42-e1");
		expect(value(await t.api.showExecution({ scope: t.scope, ref: uid(0x501) })).execution.id).toBe(
			"ATL-42-e1",
		);
		expect(value(await t.api.showExecution({ scope: t.scope, ref: "ATL-42" })).execution.id).toBe(
			"ATL-42-e2",
		);
		value(await t.api.releaseClaim({ scope: t.scope, ref: "ATL-42", holder: A }));
		expect(value(await t.api.showExecution({ scope: t.scope, ref: "ATL-42" })).execution.id).toBe(
			"ATL-42-e2",
		);
		const none = error(await t.api.showExecution({ scope: t.scope, ref: "ATL-43" }));
		expect(none).toMatchObject({ code: "not_found.execution", details: { reason: "none" } });
		const missing = error(await t.api.showExecution({ scope: t.scope, ref: "ATL-42-e7" }));
		expect(missing).toMatchObject({ code: "not_found.execution", details: { reason: "missing" } });
	});

	it("gives every file that shares a uid or an id with another its identity diagnostic, as issues get (ADR 0037 C10)", async () => {
		const t = atlas();
		value(await t.start(A));
		value(await t.api.releaseClaim({ scope: t.scope, ref: "ATL-42", holder: A }));
		const original = t.file();
		// A copy keeps both; another file keeps the id under its own uid.
		t.ports.content.execution(ROOT, "ATL-42-e1 copy.md", original);
		t.ports.content.execution(
			ROOT,
			"ATL-42-e1-again.md",
			original.replace(`uid: "${uid(0x501)}"`, `uid: "${uid(0x5ff)}"`),
		);
		const codes = (diagnostics: readonly { code: string; severity: string }[]): string[] =>
			diagnostics
				.filter((d) => d.code.startsWith("identity."))
				.map((d) => `${d.code} ${d.severity}`);
		const expected = [
			[
				".shipfr/executions/ATL-42-e1 copy.md",
				["identity.duplicate_uid error", "identity.duplicate_id warning"],
			],
			[".shipfr/executions/ATL-42-e1-again.md", ["identity.duplicate_id warning"]],
			[
				".shipfr/executions/ATL-42-e1.md",
				["identity.duplicate_uid error", "identity.duplicate_id warning"],
			],
		];
		for (const issue of [undefined, "ATL-42"]) {
			const listed = value(
				await t.api.listExecutions({ scope: t.scope, ...(issue === undefined ? {} : { issue }) }),
			);
			expect(
				listed.executions
					.map((e) => [e.file, codes(e.diagnostics)] as const)
					.sort(([a], [b]) => (a < b ? -1 : 1)),
			).toStrictEqual(expected);
		}
		const shown = value(await t.api.showExecution({ scope: t.scope, ref: "ATL-42-e1" }));
		expect(shown.execution.file).toBe(".shipfr/executions/ATL-42-e1.md");
		expect(codes(shown.execution.diagnostics)).toStrictEqual(expected[2]?.[1]);
		expect(
			shown.execution.diagnostics.find((d) => d.code === "identity.duplicate_uid")?.message,
		).toBe(
			`.shipfr/executions/ATL-42-e1 copy.md has the same uid, ${uid(0x501)}. Give the copied file a new uid and id.`,
		);
		const byUid = error(await t.api.showExecution({ scope: t.scope, ref: uid(0x501) }));
		expect(byUid).toMatchObject({ code: "not_found.execution", details: { reason: "duplicate" } });
	});

	it("reads ADR 0014's example: entries newest first, the last handoff in full, submitted", async () => {
		const t = atlas();
		const { readFileSync } = await import("node:fs");
		const example = readFileSync(
			new URL("../../markdown/test/fixtures/format-v1-executions/ATL-44-e1.md", import.meta.url),
		);
		t.ports.content.issue(
			ROOT,
			"ATL-44-share.md",
			issueText(44, { uid: '"019b3fa1-2ce8-7000-8000-000000000044"' }),
		);
		t.ports.content.execution(ROOT, "ATL-44-e1.md", new Uint8Array(example));
		const shown = value(await t.api.showExecution({ scope: t.scope, ref: "ATL-44-e1", limit: 2 }));
		expect(shown.execution).toMatchObject({
			state: "submitted",
			ended_at: "2026-12-03T11:40:00Z",
			entries: 6,
			diagnostics: [],
			last_update: "2026-12-03T11:40:00Z",
		});
		expect(shown.entries.map((e) => e.kind)).toStrictEqual(["submitted", "progress"]);
		expect(shown.next_cursor).not.toBeNull();
		expect(shown.last_handoff?.fields["Next step"]).toBe(
			"Add the revoke button to the trip page, then the revoked-link message.",
		);
		expect(shown.last_handoff?.facts).toStrictEqual({
			At: "2026-12-03T10:50:00Z",
			Branch: "atl-44-share-links",
			Revision: "4f2c9e1",
		});
	});

	it("says where the work is in each summary: the phase, the latest entry and what it waits on (SHIP-314.1)", async () => {
		const t = atlas();
		const { readFileSync } = await import("node:fs");
		const example = readFileSync(
			new URL("../../markdown/test/fixtures/format-v1-executions/ATL-44-e1.md", import.meta.url),
		);
		t.ports.content.issue(
			ROOT,
			"ATL-44-share.md",
			issueText(44, { uid: '"019b3fa1-2ce8-7000-8000-000000000044"' }),
		);
		t.ports.content.execution(ROOT, "ATL-44-e1.md", new Uint8Array(example));
		const ended = value(await t.api.listExecutions({ scope: t.scope })).executions[0];
		// The phase is the newest progress report's; the latest entry is the Submitted, plain and on one line.
		expect(ended).toMatchObject({
			phase: "test",
			latest: {
				kind: "submitted",
				n: null,
				at: "2026-12-03T11:40:00Z",
				text: "Anyone with the link sees the trip read-only, and the owner revokes it from the trip page. AC-3 was removed: links don't expire in this release.",
			},
			blocker: null,
		});

		value(await t.start(A));
		const fresh = value(await t.api.showExecution({ scope: t.scope, ref: "ATL-42" })).execution;
		expect(fresh).toMatchObject({ phase: null, latest: null, blocker: null });
		const posted = value(
			await t.api.postProgress({
				scope: t.scope,
				ref: "ATL-42",
				holder: A,
				phase: "build",
				summary: "The **route** works.\n\nNext, the [page](https://example.com).",
				blocker: "Should a revoked link say so,\nor answer 404?",
			}),
		);
		const waiting = value(await t.api.showExecution({ scope: t.scope, ref: "ATL-42" })).execution;
		// The post's own answer says the same as a read after it.
		expect(posted.execution).toStrictEqual({ ...waiting, revision: posted.execution.revision });
		expect(waiting).toMatchObject({
			state: "waiting",
			phase: "build",
			latest: { kind: "progress", n: 1, text: "The route works. Next, the page." },
			blocker: "Should a revoked link say so, or answer 404?",
		});
		value(
			await t.api.postHandoff({
				scope: t.scope,
				ref: "ATL-42",
				holder: A,
				summary: "Context is full.",
				done: "The route.",
				remaining: "The page.",
				next_step: "Build the page.",
				open_input: "Which page first?",
			}),
		);
		const handed = value(await t.api.showExecution({ scope: t.scope, ref: "ATL-42" })).execution;
		expect(handed).toMatchObject({
			state: "waiting",
			phase: "build",
			latest: { kind: "handoff", n: 1, text: "Context is full." },
			blocker: "Which page first?",
		});
		value(
			await t.api.postProgress({
				scope: t.scope,
				ref: "ATL-42",
				holder: A,
				summary: `${"word ".repeat(100)}end`,
			}),
		);
		const long = value(await t.api.showExecution({ scope: t.scope, ref: "ATL-42" })).execution;
		expect(long.state).toBe("running");
		expect(long.blocker).toBeNull();
		expect(long.latest?.text.length).toBeLessThanOrEqual(281);
		expect(long.latest?.text.endsWith("word…")).toBe(true);
	});

	it("shows an unended execution this machine has no record of as orphaned", async () => {
		const t = atlas();
		t.ports.content.execution(
			ROOT,
			"ATL-42-e1.md",
			[
				"---",
				"schema_version: 1",
				`uid: "${uid(0x777)}"`,
				'id: "ATL-42-e1"',
				`project_uid: "${ATLAS_UID}"`,
				`issue_uid: "${uid(42)}"`,
				'actor: "dana"',
				'via: "cli"',
				"generation: 1",
				'started_at: "2026-12-01T10:00:00Z"',
				"---",
				"",
			].join("\n"),
		);
		const shown = value(await t.api.showExecution({ scope: t.scope, ref: "ATL-42-e1" }));
		expect(shown.execution.state).toBe("orphaned");
		t.ports.runtime.unreadable = "it is locked";
		const unavailable = await t.api.listExecutions({ scope: t.scope });
		expect(unavailable.ok && unavailable.warnings.map((w) => w.code)).toStrictEqual([
			"claims.unavailable",
		]);
	});

	it("reports the entry rules: unknown entries, entries out of order, an end that disagrees", async () => {
		const t = atlas();
		t.ports.content.execution(
			ROOT,
			"ATL-42-e1.md",
			[
				"---",
				"schema_version: 1",
				`uid: "${uid(0x778)}"`,
				'id: "ATL-42-e1"',
				`project_uid: "${ATLAS_UID}"`,
				`issue_uid: "${uid(42)}"`,
				'actor: "dana"',
				'via: "cli"',
				"generation: 1",
				'started_at: "2026-12-01T10:00:00Z"',
				'ended_at: "2026-12-01T11:00:00Z"',
				"outcome: released",
				"colour: blue",
				"---",
				"",
				"## Progress 2",
				"",
				"- At: 2026-12-01T10:05:00Z",
				"- Mood: fine",
				"",
				"Did a thing.",
				"",
				"## Notes",
				"",
				"Mine.",
				"",
				"## Submitted",
				"",
				"- At: 2026-12-01T11:00:00Z",
				"",
				"Done.",
				"",
			].join("\n"),
		);
		const shown = value(await t.api.showExecution({ scope: t.scope, ref: "ATL-42-e1" }));
		expect(shown.execution.diagnostics.map((d) => [d.code, d.severity, d.line])).toStrictEqual([
			["execution.entry_order", "warning", 16],
			["execution.end_mismatch", "warning", 27],
			["metadata.unknown_key", "note", 13],
			["metadata.unknown_key", "note", 16],
			["execution.unknown_entry", "note", 23],
		]);
		expect(shown.execution.state).toBe("released");
	});

	it("marks a frontmatter that breaks the rules invalid", async () => {
		const t = atlas();
		t.ports.content.execution(
			ROOT,
			"ATL-42-e1.md",
			`---\nschema_version: 1\nid: "ATL-42-e1"\nproject_uid: "${uid(9)}"\noutcome: lost\n---\n`,
		);
		const shown = value(await t.api.showExecution({ scope: t.scope, ref: "ATL-42-e1" }));
		const codes = shown.execution.diagnostics.map((d) => d.code);
		expect(codes).toContain("validation.missing_key");
		expect(codes).toContain("validation.project_mismatch");
		expect(codes).toContain("validation.bad_value");
	});
});

describe("an execution write that stopped mid-way", () => {
	it("is settled in .shipfr/executions/ by the next write, which resets the claims, and the next start records it", async () => {
		const t = atlas();
		value(await t.start(A));
		const revision = revisionOf(new TextEncoder().encode(t.file()));
		// An append that died after its rename: the file has the new revision, the journal entry is open.
		t.ports.runtime.interrupted({
			projectUid: ATLAS_UID,
			operation: "execution.append",
			key: null,
			issueUid: uid(42),
			issueId: "ATL-42",
			file: "ATL-42-e1.md",
			expectedRevision: "sha256:0",
			newRevision: revision,
			temps: [".ATL-42-e1.md.1.0000000c.tmp"],
			planned: null,
			startedAt: "2026-12-03T09:59:00.000Z",
		});
		const project = value(await t.api.showProject({ cwd: ROOT }));
		const refused = await t.full.locks.withProjectLock(ATLAS_UID, () =>
			appendEntry(t.full, project, {
				ref: "ATL-42",
				holder: A,
				entry: { kind: "Progress", facts: [], text: "After the stop." },
			}),
		);
		expect(t.ports.content.settled).toContainEqual({
			root: ROOT,
			file: "ATL-42-e1.md",
			temps: [".ATL-42-e1.md.1.0000000c.tmp"],
			direction: "forward",
		});
		// The process that died may have held the claim, so a recovery ends every live claim (ADR 0009).
		expect(error(refused).code).toBe("conflict.claim_lost");
		expect(t.file()).not.toContain("After the stop.");
		const next = value(await t.start(A));
		expect(next.execution.id).toBe("ATL-42-e2");
		expect(t.file()).toContain("outcome: reset\n");
		expect(t.file()).toContain("- Reason: reset\n");
	});
});

describe("concurrent writers to one execution", () => {
	it("keep every entry: two writers append in lock order, numbered from the file", async () => {
		const t = atlas();
		value(await t.start(A));
		t.ports.locks.queue = true;
		// Each append yields between its read and its write, so without the lock the second would overwrite the first.
		// A yield with no duration (SHIP-313): the lock alone decides the order, whatever the machine's load.
		t.ports.content.duringAppend = () => new Promise((resolve) => setImmediate(resolve));
		const detail = {
			uid: ATLAS_UID,
			key: "ATL",
			name: "Atlas",
			path: ROOT,
			state: "ok" as const,
		};
		const projectDetail = value(await t.api.showProject({ cwd: ROOT }));
		expect(projectDetail).toMatchObject(detail);
		const post = (text: string) =>
			t.full.locks.withProjectLock(ATLAS_UID, () =>
				appendEntry(t.full, projectDetail, {
					ref: "ATL-42",
					holder: A,
					entry: { kind: "Progress", facts: [], text },
				}),
			);
		const results = await Promise.all(
			Array.from({ length: 6 }, (_, i) => post(`Checkpoint ${i + 1}.`)),
		);
		for (const result of results) value(result);
		const text = t.file();
		for (let i = 1; i <= 6; i++) {
			expect(text).toContain(`Checkpoint ${i}.`);
			expect(text).toContain(`## Progress ${i}\n`);
		}
		const shown = value(await t.api.showExecution({ scope: t.scope, ref: "ATL-42-e1", limit: 50 }));
		expect(shown.execution.entries).toBe(6);
		expect(shown.execution.diagnostics).toStrictEqual([]);
		expect(t.ports.content.executionWrites.every((write) => write.locked)).toBe(true);
	});

	it("refuses an append from someone without the live claim, and writes nothing", async () => {
		const t = atlas();
		value(await t.start(A));
		const projectDetail = value(await t.api.showProject({ cwd: ROOT }));
		const refused = await appendEntry(t.full, projectDetail, {
			ref: "ATL-42",
			holder: B,
			entry: { kind: "Progress", facts: [], text: "Not mine." },
		});
		expect(error(refused).code).toBe("conflict.claim_held");
		expect(t.file()).not.toContain("Not mine.");
	});

	it("appends to a person's bytes when they edited the file between ShipFR's read and write", async () => {
		const t = atlas();
		value(await t.start(A));
		const projectDetail = value(await t.api.showProject({ cwd: ROOT }));
		let edited = false;
		t.ports.content.duringAppend = (root, name) => {
			if (edited) return;
			edited = true;
			t.ports.content.execution(root, name, `${t.file(name)}\nA note by hand.\n`);
		};
		value(
			await appendEntry(t.full, projectDetail, {
				ref: "ATL-42",
				holder: A,
				entry: { kind: "Progress", facts: [["Phase", "build"]], text: "After the note." },
			}),
		);
		expect(t.file()).toContain("A note by hand.\n\n## Progress 1\n\n- At: ");
		expect(t.file()).toContain("- Phase: build\n\nAfter the note.\n");
	});
});

describe("in a fork (ADR 0034)", () => {
	const FORK_UID = "019b3fa1-2ce8-7000-8000-0000000000f1";

	it("reads an execution carried from the original as orphaned, and a new one starts with its own UID", async () => {
		const t = atlas();
		const started = value(await t.start(A));
		const carried = started.execution.uid;
		t.ports.content.descriptor(
			ROOT,
			descriptorText(FORK_UID, "ATL", "Atlas", [
				"forked_from:",
				`  - uid: "${ATLAS_UID}"`,
				'    at: "2026-12-01T11:00:00Z"',
			]),
		);
		t.ports.registry.entries = [{ uid: FORK_UID, path: ROOT, added_at: "2026-12-01T11:00:00Z" }];

		const shown = value(await t.api.showExecution({ scope: t.scope, ref: started.execution.id }));
		expect(shown.execution.state).toBe("orphaned");
		expect(shown.execution.diagnostics ?? []).toStrictEqual([]);
		const again = value(await t.start(A));
		expect(again.execution.id).not.toBe(started.execution.id);
		expect(again.execution.uid).not.toBe(carried);
		expect(again.execution.state).toBe("running");
	});
});
