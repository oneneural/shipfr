import {
	type ClaimHolder,
	DEFAULT_RETENTION,
	type Outcome,
	type Retention,
	type ShipfrApi,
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
	uid,
} from "./memory-ports.ts";

// ADR 0014, SHIP-277.4: an agent posts progress reports and a handoff to its live execution, under its live claim,
// which each post renews; text that would break the file's entries is refused.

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

function atlas(retention: Partial<Retention> = {}) {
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
	const api: ShipfrApi = createShipfr({
		...ports,
		clock,
		ids,
		retention: { current: () => ({ ...DEFAULT_RETENTION, ...retention }) },
	});
	const scope = { cwd: ROOT };
	return {
		ports,
		api,
		scope,
		tick: (ms: number) => {
			now += ms;
		},
		start: (holder: ClaimHolder = A, ref = "ATL-42") => api.startExecution({ scope, ref, holder }),
		file: (name = "ATL-42-e1.md") => content.executionText(ROOT, name),
		has: (name: string) => content.executions.get(ROOT)?.has(name) === true,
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
const iso = (ms: number): string => new Date(START + ms).toISOString();

describe("posting progress", () => {
	it("refuses a link outside the project under retention.transcripts refuse, writing nothing (ADR 0033)", async () => {
		const t = atlas({ transcripts: "refuse" });
		value(await t.start());
		const before = t.file();
		const post = (links: readonly string[], body?: string) =>
			t.api.postProgress({
				scope: t.scope,
				ref: "ATL-42",
				holder: A,
				...(body === undefined ? { summary: "Built it.", links } : { body }),
			});
		expect(error(await post(["ATL-46", "/home/dana/.claude/session.jsonl"]))).toMatchObject({
			code: "retention.transcript_refused",
			details: { field: "links", index: 1 },
		});
		// A link in the body's own Links section is refused alike.
		expect(
			error(await post([], "Built it.\n\n### Links\n\n- file:///tmp/agent.log\n")),
		).toMatchObject({
			code: "retention.transcript_refused",
			details: { field: "links", index: 0 },
		});
		expect(t.file()).toBe(before);
		value(await post(["ATL-46", "https://github.com/acme/atlas/pull/88"]));
		const kept = atlas();
		value(await kept.start());
		value(
			await kept.api.postProgress({
				scope: kept.scope,
				ref: "ATL-42",
				holder: A,
				summary: "Built it.",
				links: ["~/logs/session.jsonl"],
			}),
		);
		expect(kept.file()).toContain("~/logs/session.jsonl");
	});

	it("refuses a handoff file outside the project under retention.transcripts refuse, writing nothing", async () => {
		const t = atlas({ transcripts: "refuse" });
		value(await t.start());
		const before = t.file();
		const handoff = (files: readonly string[]) =>
			t.api.postHandoff({
				scope: t.scope,
				ref: "ATL-42",
				holder: A,
				done: "D",
				remaining: "R",
				next_step: "N",
				files,
			});
		for (const outside of ["../notes/session.md", "~/logs/run.txt", "C:run.log"]) {
			expect(error(await handoff(["src/app.ts", outside]))).toMatchObject({
				code: "retention.transcript_refused",
				details: { field: "files", index: 1 },
			});
		}
		expect(t.file()).toBe(before);
		value(await handoff(["src/app.ts", "docs/../README.md"]));
		expect(t.file()).toContain("docs/../README.md");
	});

	it("appends a Progress entry under the claim, renews its lease, and says the execution waits on a blocker", async () => {
		const t = atlas();
		value(await t.start());
		t.tick(30 * MINUTE);
		const posted = value(
			await t.api.postProgress({
				scope: t.scope,
				ref: "ATL-42",
				holder: A,
				phase: "build",
				summary: "The public route serves a shared trip without signing in (AC-1).\n",
				links: ["ATL-46", " https://github.com/acme/atlas/pull/88 "],
				blocker: "Should a revoked link say the trip is no longer shared, or answer 404?",
			}),
		);
		expect(t.file().split("---\n").at(-1)).toBe(
			[
				"",
				"## Progress 1",
				"",
				`- At: ${at(30 * MINUTE)}`,
				"- Phase: build",
				"",
				"The public route serves a shared trip without signing in (AC-1).",
				"",
				"### Links",
				"",
				"- ATL-46",
				"- https://github.com/acme/atlas/pull/88",
				"",
				"### Blocker",
				"",
				"Should a revoked link say the trip is no longer shared, or answer 404?",
				"",
			].join("\n"),
		);
		expect(posted.opened).toBe(false);
		expect(posted.claim.expires_at).toBe(iso(90 * MINUTE));
		expect(posted.execution).toMatchObject({
			id: "ATL-42-e1",
			state: "waiting",
			entries: 1,
			last_update: at(30 * MINUTE),
		});
		expect(posted.entry).toStrictEqual({
			kind: "progress",
			n: 1,
			at: at(30 * MINUTE),
			facts: { At: at(30 * MINUTE), Phase: "build" },
			text: "The public route serves a shared trip without signing in (AC-1).",
			fields: {
				Links: "- ATL-46\n- https://github.com/acme/atlas/pull/88",
				Blocker: "Should a revoked link say the trip is no longer shared, or answer 404?",
			},
		});
		const kinds = t.ports.events.changes.map((change) => change.kind);
		expect(kinds.slice(-2)).toStrictEqual(["issue.claim_renewed", "execution.updated"]);
		expect(t.ports.events.changes.at(-1)).toMatchObject({
			kind: "execution.updated",
			actor: "dana",
			agent: "ship-cl",
			session: SESSION,
			execution: { id: "ATL-42-e1", file: ".shipfr/executions/ATL-42-e1.md" },
		});
	});

	it("takes the execution's ID (any case) or UID, and numbers each kind from the file", async () => {
		const t = atlas();
		value(await t.start());
		for (const ref of ["atl-42-E1", uid(0x501), "ATL-42"]) {
			value(await t.api.postProgress({ scope: t.scope, ref, holder: A, summary: `By ${ref}.` }));
		}
		value(
			await t.api.postHandoff({
				scope: t.scope,
				ref: "ATL-42-e1",
				holder: A,
				done: "D",
				remaining: "R",
				next_step: "N",
			}),
		);
		expect(t.file()).toContain("## Progress 3\n");
		expect(t.file()).toContain("## Handoff 1\n");
		const shown = value(await t.api.showExecution({ scope: t.scope, ref: "ATL-42" }));
		expect(shown.execution.state).toBe("running");
		expect(shown.entries.map((entry) => `${entry.kind} ${entry.n}`)).toStrictEqual([
			"handoff 1",
			"progress 3",
			"progress 2",
			"progress 1",
		]);
	});

	it("reads the summary and fields from a body in the entry's own shape", async () => {
		const t = atlas();
		value(await t.start());
		const posted = value(
			await t.api.postProgress({
				scope: t.scope,
				ref: "ATL-42",
				holder: A,
				phase: "plan",
				body: "Read the issue.\r\n\r\n#### A small heading is fine\r\n\r\n### links\r\n\r\n- ATL-46\r\n* docs/plan.md\r\n",
			}),
		);
		expect(posted.entry.fields).toStrictEqual({ Links: "- ATL-46\n- docs/plan.md" });
		expect(posted.entry.text).toBe("Read the issue.\n\n#### A small heading is fine");
	});

	it("opens an execution first when the caller holds the claim and none is live (call 9)", async () => {
		const t = atlas();
		value(await t.api.claimIssue({ scope: t.scope, ref: "ATL-42", holder: A }));
		expect(t.has("ATL-42-e1.md")).toBe(false);
		const posted = value(
			await t.api.postProgress({ scope: t.scope, ref: "ATL-42", holder: A, summary: "Started." }),
		);
		expect(posted.opened).toBe(true);
		expect(posted.execution).toMatchObject({ id: "ATL-42-e1", state: "running", entries: 1 });
		expect(t.file()).toContain("generation: 1\n");
		expect(t.file()).toContain("## Progress 1\n");
		expect(t.ports.events.changes.map((change) => change.kind)).toContain("execution.started");
	});
});

describe("posting a handoff", () => {
	it("records every section in ADR 0014's order, and execution show gives it as the last handoff", async () => {
		const t = atlas();
		value(await t.start());
		t.tick(50 * MINUTE);
		const posted = value(
			await t.api.postHandoff({
				scope: t.scope,
				ref: "ATL-42",
				holder: A,
				branch: "atl-44-share-links",
				revision: "4f2c9e1",
				summary: "The session's context is nearly full, so a fresh session takes over.",
				next_step: "Add the revoke button to the trip page, then the revoked-link message.",
				done: "- The links table and the public route. AC-1 is checked.",
				remaining: "- AC-2 and AC-4: revoking a link, and the message a revoked link shows.",
				files: ["src/share/links.ts", "src/routes/shared-trip.ts"],
				decisions:
					'- A revoked link says "This trip is no longer shared" rather than answering 404 (Dana, in review).',
				checks_run: ["`pnpm test src/share`: 14 passed."],
				problems: "- The trip page test is slow (about 4 s) because it builds the whole map.",
				open_input: "Which copy should the revoked-link page use?",
			}),
		);
		expect(t.file().split("---\n").at(-1)).toBe(
			[
				"",
				"## Handoff 1",
				"",
				`- At: ${at(50 * MINUTE)}`,
				"- Branch: atl-44-share-links",
				"- Revision: 4f2c9e1",
				"",
				"The session's context is nearly full, so a fresh session takes over.",
				"",
				"### Done",
				"",
				"- The links table and the public route. AC-1 is checked.",
				"",
				"### Remaining",
				"",
				"- AC-2 and AC-4: revoking a link, and the message a revoked link shows.",
				"",
				"### Files",
				"",
				"- src/share/links.ts",
				"- src/routes/shared-trip.ts",
				"",
				"### Decisions",
				"",
				'- A revoked link says "This trip is no longer shared" rather than answering 404 (Dana, in review).',
				"",
				"### Checks run",
				"",
				"- `pnpm test src/share`: 14 passed.",
				"",
				"### Problems",
				"",
				"- The trip page test is slow (about 4 s) because it builds the whole map.",
				"",
				"### Next step",
				"",
				"Add the revoke button to the trip page, then the revoked-link message.",
				"",
				"### Open input",
				"",
				"Which copy should the revoked-link page use?",
				"",
			].join("\n"),
		);
		expect(posted.execution.state).toBe("waiting");
		expect(posted.claim.expires_at).toBe(iso(110 * MINUTE));
		const shown = value(await t.api.showExecution({ scope: t.scope, ref: "ATL-42" }));
		expect(shown.last_handoff).toStrictEqual(posted.entry);
		expect(Object.keys(shown.last_handoff?.fields ?? {})).toStrictEqual([
			"Done",
			"Remaining",
			"Files",
			"Decisions",
			"Checks run",
			"Problems",
			"Next step",
			"Open input",
		]);
	});

	it("reads a handoff body in the entry's own shape, field names in any case", async () => {
		const t = atlas();
		value(await t.start());
		const body = [
			"Context is full.",
			"",
			"### Done",
			"",
			"The route.",
			"",
			"### remaining",
			"The revoke button.",
			"",
			"### Checks run",
			"",
			"- `pnpm test`: 14 passed.",
			"",
			"### Next step",
			"",
			"```ts",
			"### not a field inside a fence",
			"```",
		].join("\n");
		const posted = value(
			await t.api.postHandoff({ scope: t.scope, ref: "ATL-42", holder: A, branch: "b1", body }),
		);
		expect(posted.entry.facts).toStrictEqual({ At: at(0), Branch: "b1" });
		expect(posted.entry.text).toBe("Context is full.");
		expect(posted.entry.fields).toStrictEqual({
			Done: "The route.",
			Remaining: "The revoke button.",
			"Checks run": "- `pnpm test`: 14 passed.",
			"Next step": "```ts\n### not a field inside a fence\n```",
		});
	});

	it("needs done, remaining and next step", async () => {
		const t = atlas();
		value(await t.start());
		const refused = error(
			await t.api.postHandoff({
				scope: t.scope,
				ref: "ATL-42",
				holder: A,
				done: "D",
				next_step: "N",
			}),
		);
		expect(refused).toMatchObject({ code: "invalid_input", details: { field: "remaining" } });
		expect(t.file()).not.toContain("## Handoff");
	});
});

describe("without the live claim", () => {
	it("refuses someone else's claim with conflict.claim_held, and writes nothing", async () => {
		const t = atlas();
		value(await t.start());
		const before = t.file();
		const refused = error(
			await t.api.postProgress({ scope: t.scope, ref: "ATL-42", holder: B, summary: "Not mine." }),
		);
		expect(refused.code).toBe("conflict.claim_held");
		expect(refused.message).toBe(
			`ATL-42 is claimed by dana (mcp claude-code) until ${iso(60 * MINUTE)}, so nothing was written to its execution.`,
		);
		expect(refused.details).toMatchObject({ actor: "dana", agent: "ship-cl", session: SESSION });
		expect(t.file()).toBe(before);
	});

	it("refuses a lapsed claim with conflict.claim_lost and its reason, and opens nothing", async () => {
		const t = atlas();
		value(await t.start());
		t.tick(61 * MINUTE);
		const before = t.file();
		const expired = error(
			await t.api.postHandoff({
				scope: t.scope,
				ref: "ATL-42-e1",
				holder: A,
				done: "D",
				remaining: "R",
				next_step: "N",
			}),
		);
		expect(expired.code).toBe("conflict.claim_lost");
		expect(expired.details).toMatchObject({ reason: "expired" });
		expect(t.file()).toBe(before);

		const never = error(
			await t.api.postProgress({ scope: t.scope, ref: "ATL-43", holder: A, summary: "Hi." }),
		);
		expect(never).toMatchObject({ code: "conflict.claim_lost", details: { reason: "never" } });
		expect(t.has("ATL-43-e1.md")).toBe(false);
	});

	it("refuses a post to an execution that ended, even under a new claim", async () => {
		const t = atlas();
		value(await t.start());
		value(await t.api.releaseClaim({ scope: t.scope, ref: "ATL-42", holder: A }));
		value(await t.start());
		const refused = error(
			await t.api.postProgress({ scope: t.scope, ref: "ATL-42-e1", holder: A, summary: "Late." }),
		);
		expect(refused).toMatchObject({ code: "execution.ended", details: { outcome: "released" } });
		expect(t.file()).not.toContain("Late.");
		expect(t.file("ATL-42-e2.md")).not.toContain("Late.");
		expect(
			error(
				await t.api.postProgress({ scope: t.scope, ref: "ATL-42-e9", holder: A, summary: "?" }),
			),
		).toMatchObject({ code: "not_found.execution", details: { reason: "missing" } });
	});
});

describe("text that would break the file", () => {
	const cases: [string, Record<string, unknown>, Record<string, unknown>][] = [
		["a level-2 heading", { summary: "Fine.\n\n## Progress 9" }, { field: "summary", line: 3 }],
		[
			"a level-3 heading in a field",
			{ summary: "S", blocker: "a\n### b" },
			{ field: "blocker", line: 2 },
		],
		["a setext heading", { summary: "Title\n---\nmore" }, { field: "summary", line: 2 }],
		["an open fence", { summary: "S\n\n```js\nlet a;" }, { field: "summary", line: 3 }],
		["a level-2 heading in a body", { body: "Text\n## Other" }, { field: "body", line: 2 }],
		["an unknown body field", { body: "Text\n\n### Notes\nx" }, { field: "body", line: 3 }],
		[
			"a list body field with prose",
			{ body: "T\n\n### Links\n\nsome prose" },
			{ field: "body", line: 5 },
		],
		["a body with a summary", { body: "T", summary: "S" }, { field: "summary" }],
		["a link with a line break", { summary: "S", links: ["a\nb"] }, { field: "links" }],
		["a long phase", { summary: "S", phase: "p".repeat(201) }, { field: "phase", max: 200 }],
		["a long link", { summary: "S", links: ["l".repeat(501)] }, { field: "links", max: 500 }],
		[
			"101 links",
			{ summary: "S", links: Array.from({ length: 101 }, (_, i) => `L${i}`) },
			{ field: "links", count: 101 },
		],
		["an entry over 64 KiB", { summary: "x".repeat(65 * 1024) }, { field: "entry" }],
		["no summary", { phase: "build" }, { field: "summary" }],
	];
	for (const [name, input, details] of cases) {
		it(`refuses ${name} with invalid_input, and writes nothing`, async () => {
			const t = atlas();
			value(await t.start());
			const before = t.file();
			const refused = error(
				await t.api.postProgress({ scope: t.scope, ref: "ATL-42", holder: A, ...input }),
			);
			expect(refused.code).toBe("invalid_input");
			expect(refused.details).toMatchObject(details);
			expect(t.file()).toBe(before);
		});
	}

	it("keeps headings inside fenced code and headings of level 4 and below", async () => {
		const t = atlas();
		value(await t.start());
		const summary = "Done.\n\n```md\n## inside\n```\n\n#### Fine\n\n- item\n---\nafter a rule";
		value(await t.api.postProgress({ scope: t.scope, ref: "ATL-42", holder: A, summary }));
		const shown = value(await t.api.showExecution({ scope: t.scope, ref: "ATL-42" }));
		expect(shown.entries[0]?.text).toBe(summary);
		expect(shown.execution.diagnostics).toStrictEqual([]);
	});
});

describe("idempotency", () => {
	it("appends once for a resend with the same key, and refuses the key for other input", async () => {
		const t = atlas();
		value(await t.start());
		const ask = {
			scope: t.scope,
			ref: "ATL-42",
			holder: A,
			summary: "Once.",
			idempotency_key: "p-1",
		};
		const first = value(await t.api.postProgress(ask));
		const again = await t.api.postProgress({ ...ask, holder: { ...A, token: "c".repeat(43) } });
		expect(again.ok && again.warnings.map((w) => w.code)).toStrictEqual(["idempotency.replayed"]);
		expect(value(again)).toStrictEqual(first);
		expect(t.file().match(/## Progress/g)).toHaveLength(1);
		const reused = error(await t.api.postProgress({ ...ask, summary: "Other." }));
		expect(reused.code).toBe("conflict.idempotency_reused");
	});

	it("answers a resend after a crash once the entry was in place, without appending again", async () => {
		const t = atlas();
		value(await t.start());
		const runtime = t.ports.runtime;
		const endWrite = runtime.endWrite.bind(runtime);
		const completeKey = runtime.completeKey.bind(runtime);
		let killed = false;
		// The process dies right after the append's rename: nothing more reaches the runtime store.
		t.ports.content.duringAppend = () => {
			killed = true;
		};
		runtime.endWrite = (id, end) =>
			killed ? Promise.reject(new Error("killed")) : endWrite(id, end);
		runtime.completeKey = (key, receipt) =>
			killed ? Promise.reject(new Error("killed")) : completeKey(key, receipt);
		const ask = {
			scope: t.scope,
			ref: "ATL-42",
			holder: A,
			summary: "Before the crash.",
			idempotency_key: "p-2",
		};
		expect((await t.api.postProgress(ask)).ok).toBe(false);
		expect(t.file()).toContain("Before the crash.");
		killed = false;
		t.ports.content.duringAppend = undefined;

		const again = await t.api.postProgress(ask);
		expect(again.ok && again.warnings.map((w) => w.code)).toStrictEqual(["idempotency.replayed"]);
		expect(value(again)).toMatchObject({
			opened: false,
			execution: { id: "ATL-42-e1", entries: 1 },
			entry: { kind: "progress", n: 1, text: "Before the crash." },
		});
		expect(t.file().match(/## Progress/g)).toHaveLength(1);
	});
});
