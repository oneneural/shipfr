import type {
	AskRequestInput,
	ClaimHolder,
	IssueContext,
	Outcome,
	RequestAuthor,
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

// SHIP-333.2, ADR 0029: an agent learns a person's answer without being signalled. Asking and answering are change
// events, a pending request it asked makes its execution `waiting`, and issue show, execution show and resume and the
// context pack carry the issue's requests.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const SESSION = "019b3fa1-2ce8-7000-8000-000000000a01";
const AGENT: ClaimHolder = {
	token: "a".repeat(43),
	actor: "dana",
	via: "mcp claude-code",
	agent: "ship-cl",
	session: SESSION,
};
const ASKER: RequestAuthor = {
	actor: "dana",
	via: "mcp claude-code",
	agent: "ship-cl",
	session: SESSION,
};
const JO_TERMINAL: RequestAuthor = { actor: "jo", via: "terminal" };

function atlas() {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	content.issue(ROOT, "ATL-1-one.md", issueText(1));
	content.issue(ROOT, "ATL-2-two.md", issueText(2));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	let n = 0;
	let now = Date.parse("2026-12-07T10:00:00Z");
	const api = createShipfr({
		...ports,
		clock: { now: () => new Date(now) },
		ids: {
			uuid: () => {
				n += 1;
				return `019b3fa1-2ce8-7000-8000-0000000f${String(n).padStart(4, "0")}`;
			},
		},
	});
	return {
		api,
		content,
		ports,
		tick: (ms: number) => {
			now += ms;
		},
	};
}

const question = (extra: Partial<AskRequestInput> = {}): AskRequestInput => ({
	scope,
	ref: "ATL-1",
	kind: "question",
	title: "Which screenshots go in the release notes?",
	body: "The board and the inbox are ready.",
	author: ASKER,
	...extra,
});

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

describe("request events", () => {
	it("publishes request.created on an ask and request.resolved on an answer, naming the files written", async () => {
		const { api, ports } = atlas();
		const asked = value(await api.askRequest(question()));
		const answered = value(
			await api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: asked.request.revision ?? "",
				body: "The board only.",
				author: JO_TERMINAL,
			}),
		);
		expect(ports.events.changes).toMatchObject([
			{
				kind: "request.created",
				origin: "shipfr",
				issue: { uid: uid(1), id: "ATL-1", file: "ATL-1-one.md" },
				revision: asked.request.revision,
				actor: "dana",
				agent: "ship-cl",
				session: SESSION,
				request: {
					uid: asked.request.uid,
					id: "ATL-1-q1",
					file: ".shipfr/requests/ATL-1-q1.md",
					state: "pending",
				},
			},
			{
				kind: "request.resolved",
				origin: "shipfr",
				issue: { uid: uid(1), id: "ATL-1", file: "ATL-1-one.md" },
				revision: answered.request.resolution?.revision,
				actor: "jo",
				request: {
					uid: asked.request.uid,
					id: "ATL-1-q1",
					file: ".shipfr/requests/ATL-1-q1-resolution.md",
					state: "answered",
				},
			},
		]);
		expect(ports.events.changes).toHaveLength(2);
	});

	it("publishes nothing for a refused answer", async () => {
		const { api, ports } = atlas();
		const asked = value(await api.askRequest(question()));
		const own = await api.answerRequest({
			scope,
			id: "ATL-1-q1",
			request_revision: asked.request.revision ?? "",
			body: "Mine.",
			author: ASKER,
		});
		expect(own.ok).toBe(false);
		expect(ports.events.changes.map((change) => change.kind)).toStrictEqual(["request.created"]);
	});
});

describe("an execution waiting on a request", () => {
	it("is waiting while a request it asked is pending, with the request's title as its blocker, then runs again", async () => {
		const { api, tick } = atlas();
		value(await api.claimIssue({ scope, ref: "ATL-1", holder: AGENT, start: true }));
		tick(60_000);
		const asked = value(await api.askRequest(question()));
		expect(asked.request.execution).toBe("ATL-1-e1");

		const listed = value(await api.listExecutions({ scope }));
		expect(listed.executions[0]).toMatchObject({
			id: "ATL-1-e1",
			state: "waiting",
			blocker: "Which screenshots go in the release notes?",
		});
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.execution).toMatchObject({ id: "ATL-1-e1", state: "waiting" });
		expect(shown.requests?.map((r) => [r.id, r.state])).toStrictEqual([["ATL-1-q1", "pending"]]);
		const execution = value(await api.showExecution({ scope, ref: "ATL-1-e1" }));
		expect(execution.execution).toMatchObject({ state: "waiting", blocker: asked.request.title });
		expect(execution.requests?.map((r) => r.id)).toStrictEqual(["ATL-1-q1"]);

		tick(60_000);
		value(
			await api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: asked.request.revision ?? "",
				body: "The board only.",
				author: JO_TERMINAL,
			}),
		);
		const after = value(await api.listExecutions({ scope }));
		expect(after.executions[0]).toMatchObject({ state: "running", blocker: null });
		// The answer stays in view for the execution that asked: resolved since it started.
		const again = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(again.execution?.state).toBe("running");
		expect(again.requests).toMatchObject([
			{
				id: "ATL-1-q1",
				state: "answered",
				resolution: { body: "The board only.", actor: "jo", via: "terminal", counts: true },
			},
		]);
		const resumed = value(await api.resumeExecution({ scope, ref: "ATL-1-e1", holder: AGENT }));
		expect(resumed.requests).toMatchObject([{ id: "ATL-1-q1", state: "answered" }]);
	});

	it("is not waiting on another execution's request, nor on a request answered already", async () => {
		const { api } = atlas();
		value(await api.claimIssue({ scope, ref: "ATL-1", holder: AGENT, start: true }));
		// Asked by someone who isn't the worker: no execution named.
		const other = value(
			await api.askRequest(question({ author: { actor: "kim", via: "cli" }, ref: "ATL-1" })),
		);
		expect(other.request.execution).toBeNull();
		const listed = value(await api.listExecutions({ scope }));
		expect(listed.executions[0]).toMatchObject({ state: "running", blocker: null });
	});

	it("shows an entry's blocker before the request's title", async () => {
		const { api } = atlas();
		value(await api.claimIssue({ scope, ref: "ATL-1", holder: AGENT, start: true }));
		value(await api.askRequest(question()));
		value(
			await api.postProgress({
				scope,
				ref: "ATL-1",
				holder: AGENT,
				summary: "Waiting on the disk.",
				blocker: "The disk is full.",
			}),
		);
		const listed = value(await api.listExecutions({ scope }));
		expect(listed.executions[0]).toMatchObject({ state: "waiting", blocker: "The disk is full." });
	});
});

describe("the requests issue show carries", () => {
	it("shows every request until a second execution, then those resolved since the one before it started", async () => {
		const { api, tick } = atlas();
		const first = value(await api.askRequest(question({ author: { actor: "kim", via: "cli" } })));
		value(
			await api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: first.request.revision ?? "",
				body: "Old answer.",
				author: JO_TERMINAL,
			}),
		);
		value(
			await api.askRequest(
				question({ title: "Still open?", author: { actor: "kim", via: "cli" } }),
			),
		);
		const idle = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(idle.requests?.map((r) => r.id)).toStrictEqual(["ATL-1-q2", "ATL-1-q1"]);

		// The first execution: no session has run on the issue before, so no answer has been read yet.
		tick(60_000);
		value(await api.claimIssue({ scope, ref: "ATL-1", holder: AGENT, start: true }));
		const live = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(live.requests?.map((r) => r.id)).toStrictEqual(["ATL-1-q2", "ATL-1-q1"]);

		// The second: an answer from before the first execution started is left out; the pending one stays.
		tick(60_000);
		value(await api.releaseClaim({ scope, ref: "ATL-1", holder: AGENT }));
		tick(60_000);
		value(await api.claimIssue({ scope, ref: "ATL-1", holder: AGENT, start: true }));
		const second = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(second.execution?.id).toBe("ATL-1-e2");
		expect(second.requests?.map((r) => r.id)).toStrictEqual(["ATL-1-q2"]);
		// Another issue's requests are never shown.
		const two = value(await api.showIssue({ scope, ref: "ATL-2" }));
		expect(two.requests).toStrictEqual([]);
	});

	it("carries an answer given after the asking session's claim lapsed to the next session", async () => {
		const { api, tick } = atlas();
		value(await api.claimIssue({ scope, ref: "ATL-1", holder: AGENT, start: true }));
		tick(60_000);
		const asked = value(await api.askRequest(question()));
		expect(asked.request.execution).toBe("ATL-1-e1");
		// The session dies; its lease runs out, and a person answers while no session runs.
		tick(2 * 60 * 60_000);
		value(
			await api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: asked.request.revision ?? "",
				body: "The board only.",
				author: JO_TERMINAL,
			}),
		);
		tick(60_000);
		const next: ClaimHolder = {
			...AGENT,
			token: "b".repeat(43),
			session: "019b3fa1-2ce8-7000-8000-000000000a02",
		};
		value(await api.claimIssue({ scope, ref: "ATL-1", holder: next, start: true }));

		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.execution).toMatchObject({ id: "ATL-1-e2", state: "running" });
		expect(shown.requests).toMatchObject([
			{ id: "ATL-1-q1", state: "answered", resolution: { body: "The board only." } },
		]);
		const json = value(
			await api.issueContext({ scope, ref: "ATL-1", format: "json" }),
		) as IssueContext;
		expect(json.sections?.requests).toMatchObject([
			{ id: "ATL-1-q1", state: "answered", resolution: { text: "The board only." } },
		]);
		const markdown = value(await api.issueContext({ scope, ref: "ATL-1" })) as IssueContext;
		expect(markdown.markdown).toContain("The board only.");
		const execution = value(await api.showExecution({ scope, ref: "ATL-1-e2" }));
		expect(execution.requests?.map((r) => [r.id, r.state])).toStrictEqual([
			["ATL-1-q1", "answered"],
		]);
		const resumed = value(await api.resumeExecution({ scope, ref: "ATL-1-e2", holder: next }));
		expect(resumed.requests?.map((r) => r.id)).toStrictEqual(["ATL-1-q1"]);
	});

	it("warns, and still shows the issue, when the requests folder can't be read", async () => {
		const { api, content } = atlas();
		content.unlistableRequests.set(ROOT, "permission denied");
		const shown = await api.showIssue({ scope, ref: "ATL-1" });
		expect(shown.ok).toBe(true);
		if (!shown.ok) return;
		expect(shown.value.requests).toBeUndefined();
		expect(shown.warnings.map((w) => w.code)).toContain("requests.unreadable");
	});
});

describe("the context pack's requests", () => {
	it("carries pending and answered requests, after the handoff, with the answer", async () => {
		const { api, tick } = atlas();
		value(await api.claimIssue({ scope, ref: "ATL-1", holder: AGENT, start: true }));
		tick(1000);
		const asked = value(
			await api.askRequest({
				...question(),
				kind: "decision",
				title: "Which threshold?",
				options: [
					{ key: "1m", label: "After 1 minute" },
					{ key: "5m", label: "After 5 minutes" },
				],
			}),
		);
		value(await api.askRequest(question({ title: "Second question" })));
		tick(1000);
		value(
			await api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: asked.request.revision ?? "",
				option: "5m",
				body: "Slow disks.",
				author: JO_TERMINAL,
			}),
		);
		const json = value(
			await api.issueContext({ scope, ref: "ATL-1", format: "json" }),
		) as IssueContext;
		expect(json.sections?.requests).toMatchObject([
			{ id: "ATL-1-q2", state: "pending", title: "Second question", resolution: null },
			{
				id: "ATL-1-q1",
				kind: "decision",
				state: "answered",
				execution: "ATL-1-e1",
				options: [
					{ key: "1m", label: "After 1 minute" },
					{ key: "5m", label: "After 5 minutes" },
				],
				resolution: {
					outcome: "answered",
					option: "5m",
					option_label: "After 5 minutes",
					actor: "jo",
					via: "terminal",
					text: "Slow disks.",
				},
			},
		]);
		expect(
			json.sources.filter((s) => s.kind === "request").map((s) => [s.path, s.included]),
		).toStrictEqual([
			[".shipfr/requests/ATL-1-q2.md", "whole"],
			[".shipfr/requests/ATL-1-q1.md", "whole"],
		]);

		const markdown = value(await api.issueContext({ scope, ref: "ATL-1" })) as IssueContext;
		const text = markdown.markdown ?? "";
		expect(text).toContain("## Requests");
		expect(text).toContain("### ATL-1-q1");
		expect(text).toContain("Slow disks.");
	});

	it("says that a request changed since its answer, in both forms and as a warning (SHIP-620)", async () => {
		const { api, content } = atlas();
		const asked = value(
			await api.askRequest(
				question({
					kind: "decision",
					title: "What do we do with the old table?",
					options: [
						{ key: "keep", label: "Keep it, only rename it" },
						{ key: "ask", label: "Ask the accountant" },
					],
				}),
			),
		);
		value(
			await api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: asked.request.revision ?? "",
				option: "keep",
				author: JO_TERMINAL,
			}),
		);
		const read = async (format: "json" | "markdown") => {
			const outcome = await api.issueContext({ scope, ref: "ATL-1", format });
			if (!outcome.ok) throw new Error(outcome.error.message);
			return { pack: outcome.value as IssueContext, warnings: outcome.warnings };
		};
		const before = await read("json");
		expect(before.pack.sections?.requests?.[0]?.resolution).toMatchObject({
			option_label: "Keep it, only rename it",
			request_changed: false,
		});
		expect(before.warnings).toStrictEqual([]);

		const text = content.requestText(ROOT, "ATL-1-q1.md");
		content.requestFile(
			ROOT,
			"ATL-1-q1.md",
			text.replace("Keep it, only rename it", "Drop it with every row"),
		);
		const json = await read("json");
		expect(json.pack.sections?.requests?.[0]?.resolution).toMatchObject({
			option: "keep",
			option_label: null,
			request_changed: true,
		});
		const markdown = await read("markdown");
		expect(markdown.pack.markdown).toContain("- Changed since it was answered: ");
		for (const { warnings } of [json, markdown]) {
			expect(warnings).toMatchObject([
				{ code: "request.changed_since_answer", severity: "warning" },
			]);
			expect(warnings[0]?.message).toContain("ATL-1-q1");
		}
	});

	it("has no requests section when the issue has none, and keeps its bytes", async () => {
		const { api } = atlas();
		const json = value(
			await api.issueContext({ scope, ref: "ATL-1", format: "json" }),
		) as IssueContext;
		expect(json.sections?.requests).toBeUndefined();
		const markdown = value(await api.issueContext({ scope, ref: "ATL-1" })) as IssueContext;
		expect(markdown.markdown).not.toContain("## Requests");
	});
});
