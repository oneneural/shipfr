import type { ClaimHolder, Outcome, ShipfrApi, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { appendEntry, createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// ADR 0014, SHIP-277.6: after a restart a new session resumes an execution by its handle, taking its claim at the
// next generation; the old session is fenced out, and no holder token appears in any answer or event.

const ROOT = "/dev/atlas";
const START = Date.parse("2026-12-03T10:00:00.000Z");
const MINUTE = 60_000;
const OLD_SESSION = "019b3fa1-2ce8-7000-8000-000000000a01";
const NEW_SESSION = "019b3fa1-2ce8-7000-8000-000000000a02";

/** The session before the restart, and the one after: the same profile, a new token and session. */
const BEFORE: ClaimHolder = {
	token: "a".repeat(43),
	actor: "dana",
	via: "mcp claude-code",
	agent: "ship-cl",
	session: OLD_SESSION,
};
const AFTER: ClaimHolder = {
	token: "c".repeat(43),
	actor: "dana",
	via: "mcp claude-code",
	agent: "ship-cl",
	session: NEW_SESSION,
};
const TOKENS = [BEFORE.token, AFTER.token, "b".repeat(43), "d".repeat(43)];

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
		content,
		tick: (ms: number) => {
			now += ms;
		},
		start: (holder: ClaimHolder, lease_minutes?: number) =>
			api.startExecution({
				scope,
				ref: "ATL-42",
				holder,
				...(lease_minutes === undefined ? {} : { lease_minutes }),
			}),
		resume: (holder: ClaimHolder, ref = "ATL-42-e1") => api.resumeExecution({ scope, ref, holder }),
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

/** Fails when any token appears in what was said. */
function expectNoToken(said: unknown): void {
	const text = JSON.stringify(said);
	for (const token of TOKENS) expect(text).not.toContain(token);
}

describe("resuming an execution", () => {
	it("gives the new session the claim at the next generation and appends a Resumed entry", async () => {
		const t = atlas();
		value(await t.start(BEFORE, 30));
		t.tick(5 * MINUTE);
		const outcome = await t.resume(AFTER, "atl-42-E1");
		const resumed = value(outcome);
		expect(resumed.change).toBe("resumed");
		expect(resumed.issue).toMatchObject({ uid: uid(42), id: "ATL-42" });
		expect(resumed.claim).toMatchObject({
			actor: "dana",
			via: "mcp claude-code",
			agent: "ship-cl",
			session: NEW_SESSION,
			generation: 2,
			claimed_at: new Date(START + 5 * MINUTE).toISOString(),
			// The claim's own lease length, from now.
			expires_at: new Date(START + 35 * MINUTE).toISOString(),
		});
		expect(resumed.execution).toMatchObject({
			id: "ATL-42-e1",
			state: "running",
			session: NEW_SESSION,
			// The generation it started under, as the file says.
			generation: 1,
			entries: 1,
		});
		expect(resumed.entries[0]).toMatchObject({
			kind: "resumed",
			n: 1,
			facts: {
				At: at(5 * MINUTE),
				Session: NEW_SESSION,
				Actor: "dana",
				Via: "mcp claude-code",
				Generation: "2",
			},
		});
		expect(t.file()).toContain(
			`\n## Resumed 1\n\n- At: ${at(5 * MINUTE)}\n- Session: ${NEW_SESSION}\n- Actor: dana\n- Via: mcp claude-code\n- Generation: 2\n`,
		);
		expect(t.ports.runtime.executions.get(uid(0x501))).toMatchObject({
			generation: 2,
			session: NEW_SESSION,
			agent: "ship-cl",
		});
		const shown = value(await t.api.showIssue({ scope: t.scope, ref: "ATL-42" }));
		expect(shown.claim).toMatchObject({ session: NEW_SESSION, generation: 2 });
		expect(shown.execution).toMatchObject({ id: "ATL-42-e1", session: NEW_SESSION });
		const kinds = t.ports.events.changes.map((change) => change.kind);
		expect(kinds.slice(-2)).toStrictEqual(["issue.claimed", "execution.updated"]);
		expect(t.ports.events.changes.at(-1)).toMatchObject({
			agent: "ship-cl",
			session: NEW_SESSION,
			execution: { id: "ATL-42-e1" },
		});
		expect(t.ports.content.executionWrites.every((write) => write.locked)).toBe(true);
		expectNoToken(outcome);
		expectNoToken(t.ports.events.changes);
	});

	it("fences the old session out: its next write is claim_lost, superseded, naming the execution", async () => {
		const t = atlas();
		value(await t.start(BEFORE));
		value(await t.resume(AFTER));
		const renew = error(await t.api.renewClaim({ scope: t.scope, ref: "ATL-42", holder: BEFORE }));
		expect(renew.code).toBe("conflict.claim_lost");
		expect(renew.details).toMatchObject({
			reason: "superseded",
			execution: "ATL-42-e1",
			session: NEW_SESSION,
			your_generation: 1,
			generation: 2,
		});
		const project = value(await t.api.showProject({ cwd: ROOT }));
		const append = error(
			await t.full.locks.withProjectLock(ATLAS_UID, () =>
				appendEntry(t.full, project, {
					ref: "ATL-42",
					holder: BEFORE,
					entry: { kind: "Progress", facts: [], text: "A late write." },
				}),
			),
		);
		expect(append.code).toBe("conflict.claim_lost");
		expect(append.details).toMatchObject({ reason: "superseded", execution: "ATL-42-e1" });
		expect(t.file()).not.toContain("A late write.");
		const shown = value(await t.api.showIssue({ scope: t.scope, ref: "ATL-42" }));
		const move = error(
			await t.api.editIssue({
				scope: t.scope,
				ref: "ATL-42",
				expected_revision: shown.issue.revision ?? "",
				status: "in_progress",
				holder: BEFORE,
			}),
		);
		expect(move.code).toBe("conflict.claim_lost");
		expect(move.details).toMatchObject({ reason: "superseded", execution: "ATL-42-e1" });
		// The new session writes on.
		value(
			await t.full.locks.withProjectLock(ATLAS_UID, () =>
				appendEntry(t.full, project, {
					ref: "ATL-42",
					holder: AFTER,
					entry: { kind: "Progress", facts: [], text: "After the restart." },
				}),
			),
		);
		expect(t.file()).toContain("After the restart.");
		expectNoToken([renew, append, move]);
	});

	it("changes nothing when the session already holds it", async () => {
		const t = atlas();
		value(await t.start(BEFORE));
		value(await t.resume(AFTER));
		const before = t.file();
		const writes = t.ports.content.executionWrites.length;
		const again = value(await t.resume(AFTER, uid(0x501)));
		expect(again.change).toBe("unchanged");
		expect(again.claim.generation).toBe(2);
		expect(t.file()).toBe(before);
		expect(t.ports.content.executionWrites).toHaveLength(writes);
	});

	it("is refused for another profile, or without one for another actor, and writes nothing", async () => {
		const t = atlas();
		value(await t.start(BEFORE));
		const other = error(await t.resume({ ...AFTER, agent: "ship-cx" }));
		expect(other.code).toBe("execution.wrong_agent");
		expect(other.details).toMatchObject({ agent: "ship-cl" });
		const { agent: _agent, ...noProfile } = AFTER;
		expect(error(await t.resume(noProfile)).code).toBe("execution.wrong_agent");
		expect(t.file()).not.toContain("## Resumed");
		expect(value(await t.api.showIssue({ scope: t.scope, ref: "ATL-42" })).claim?.session).toBe(
			OLD_SESSION,
		);

		// An execution started without a profile goes with its actor.
		const cli: ClaimHolder = { token: "b".repeat(43), actor: "ship-cx", via: "cli" };
		value(await t.api.startExecution({ scope: t.scope, ref: "ATL-43", holder: cli }));
		const stranger = error(
			await t.resume({ token: "d".repeat(43), actor: "dana", via: "cli" }, "ATL-43-e1"),
		);
		expect(stranger.code).toBe("execution.wrong_agent");
		expect(stranger.details).toMatchObject({ agent: null, actor: "ship-cx" });
		const same = value(
			await t.resume({ token: "d".repeat(43), actor: "ship-cx", via: "cli" }, "ATL-43-e1"),
		);
		expect(same.change).toBe("resumed");
		expect(same.claim.generation).toBe(2);
		expect(t.file("ATL-43-e1.md")).toContain("## Resumed 1\n\n- At: ");
		expect(t.file("ATL-43-e1.md")).not.toContain("- Session:");
		expectNoToken([other, stranger, same]);
	});

	it("refuses an ended execution with its outcome", async () => {
		const t = atlas();
		value(await t.start(BEFORE));
		value(await t.api.releaseClaim({ scope: t.scope, ref: "ATL-42", holder: BEFORE }));
		const refused = error(await t.resume(AFTER));
		expect(refused.code).toBe("execution.ended");
		expect(refused.details).toMatchObject({ outcome: "released" });
		expect(refused.hint).toContain("shipfr execution start ATL-42");
	});

	it("closes an expired execution it finds, and doesn't revive it", async () => {
		const t = atlas();
		value(await t.start(BEFORE, 10));
		t.tick(11 * MINUTE);
		const refused = error(await t.resume(AFTER));
		expect(refused.code).toBe("execution.ended");
		expect(refused.details).toMatchObject({
			outcome: "expired",
			ended_at: new Date(START + 10 * MINUTE).toISOString(),
		});
		expect(t.file()).toContain("outcome: expired\n");
		expect(t.file()).toContain("- Reason: expired\n");
		expect(t.ports.runtime.executions.get(uid(0x501))).toMatchObject({ outcome: "expired" });
		expect(value(await t.api.showIssue({ scope: t.scope, ref: "ATL-42" })).claim).toBeNull();
		// The next session claims again, which opens a new execution.
		expect(value(await t.start(AFTER)).execution.id).toBe("ATL-42-e2");
	});

	it("names what is wrong with a handle: missing, an issue, orphaned", async () => {
		const t = atlas();
		value(await t.start(BEFORE));
		const missing = error(await t.resume(AFTER, "ATL-42-e9"));
		expect(missing.code).toBe("not_found.execution");
		expect(missing.details).toMatchObject({ reason: "missing" });
		const issue = error(await t.resume(AFTER, "ATL-42"));
		expect(issue.code).toBe("invalid_input");
		// A file this machine's runtime store has no row for: started elsewhere.
		t.content.execution(
			ROOT,
			"ATL-43-e1.md",
			t
				.file()
				.replaceAll(uid(0x501), uid(0x777))
				.replaceAll("ATL-42-e1", "ATL-43-e1")
				.replaceAll(uid(42), uid(43)),
		);
		const orphaned = error(await t.resume(AFTER, "ATL-43-e1"));
		expect(orphaned.code).toBe("not_found.execution");
		expect(orphaned.details).toMatchObject({ reason: "orphaned" });
		expect(t.file()).not.toContain("## Resumed");
		expectNoToken([missing, issue, orphaned]);
	});
});
