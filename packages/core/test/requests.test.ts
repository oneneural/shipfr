import type {
	AskRequestInput,
	ClaimHolder,
	Outcome,
	RequestAuthor,
	ShipfrError,
} from "@shipfr/contracts";
import { resolutionSealMessage } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	resealedAs,
	uid,
} from "./memory-ports.ts";

// SHIP-333.1, ADR 0029: a request to a person is one file in `.shipfr/requests/`, and its resolution one file beside
// it, sealed, created under a fixed name so the first answer wins.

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
const CORD_MCP: RequestAuthor = { actor: "cord", via: "mcp codex", agent: "ship-cord" };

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

const decision = (extra: Partial<AskRequestInput> = {}): AskRequestInput => ({
	scope,
	ref: "ATL-1",
	kind: "decision",
	title: "Which threshold flags a stale index?",
	options: [
		{ key: "1m", label: "After 1 minute" },
		{ key: "5m", label: "After 5 minutes", description: "Fewer false alarms on slow disks" },
	],
	body: "The indicator shows when the index is behind the files.",
	to: "jo",
	author: ASKER,
	...extra,
});

const question = (extra: Partial<AskRequestInput> = {}): AskRequestInput => ({
	scope,
	ref: "ATL-1",
	kind: "question",
	title: "Which screenshots go in the release notes?",
	author: ASKER,
	...extra,
});

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

/** A request file as a person or another tool wrote it. */
function requestText(id: string, changes: Record<string, unknown> = {}): string {
	const data: Record<string, unknown> = {
		schema_version: 1,
		uid: uid(700 + Number(id.split("-q")[1])),
		id,
		project_uid: ATLAS_UID,
		issue_uid: uid(1),
		kind: "question",
		title: "Hand-written question",
		answer_by: "person",
		actor: "dana",
		via: "cli",
		created_at: "2026-12-07T09:00:00Z",
		...changes,
	};
	for (const name of Object.keys(data)) if (data[name] === undefined) delete data[name];
	const lines = Object.entries(data).map(([name, v]) => `${name}: ${JSON.stringify(v)}`);
	return `---\n${lines.join("\n")}\n---\n`;
}

describe("asking", () => {
	it("writes one new file in ADR 0029's key order, naming the asker's live execution, and leaves the issue file", async () => {
		const { api, content } = atlas();
		value(await api.claimIssue({ scope, ref: "ATL-1", holder: AGENT, start: true }));
		const before = new TextDecoder().decode(content.issueBytes(ROOT, "ATL-1-one.md"));
		const asked = value(await api.askRequest(decision()));
		expect(asked.request).toMatchObject({
			id: "ATL-1-q1",
			file: ".shipfr/requests/ATL-1-q1.md",
			issue: { uid: uid(1), id: "ATL-1" },
			kind: "decision",
			answer_by: "person",
			to: "jo",
			execution: "ATL-1-e1",
			state: "pending",
			resolution: null,
			valid: true,
		});
		expect(content.requestText(ROOT, "ATL-1-q1.md")).toBe(
			[
				"---",
				"schema_version: 1",
				'uid: "019b3fa1-2ce8-7000-8000-0000000f0002"',
				'id: "ATL-1-q1"',
				`project_uid: "${ATLAS_UID}"`,
				`issue_uid: "${uid(1)}"`,
				"kind: decision",
				'title: "Which threshold flags a stale index?"',
				"options:",
				'  - key: "1m"',
				'    label: "After 1 minute"',
				'  - key: "5m"',
				'    label: "After 5 minutes"',
				'    description: "Fewer false alarms on slow disks"',
				"answer_by: person",
				'to: "jo"',
				'execution: "ATL-1-e1"',
				'actor: "dana"',
				'agent: "ship-cl"',
				'via: "mcp claude-code"',
				`session: "${SESSION}"`,
				'created_at: "2026-12-07T10:00:00Z"',
				"---",
				"The indicator shows when the index is behind the files.",
				"",
			].join("\n"),
		);
		expect(new TextDecoder().decode(content.issueBytes(ROOT, "ATL-1-one.md"))).toBe(before);
		expect(content.requestWrites).toStrictEqual([{ name: "ATL-1-q1.md", locked: true }]);
		// The answer's revision is the file's.
		expect(asked.request.revision).toBe(
			value(await api.showRequest({ scope, id: "ATL-1-q1" })).request.revision,
		);
	});

	it("names no execution for someone who doesn't work on the issue, and numbers each issue's requests apart", async () => {
		const { api, content } = atlas();
		value(await api.claimIssue({ scope, ref: "ATL-1", holder: AGENT, start: true }));
		const other = value(await api.askRequest(question({ author: CORD_MCP })));
		expect(other.request).toMatchObject({ id: "ATL-1-q1", execution: null });
		expect(value(await api.askRequest(question({ ref: "atl-2" }))).request.id).toBe("ATL-2-q1");
		expect(value(await api.askRequest(question())).request.id).toBe("ATL-1-q2");
		// A resolution file never takes a request's number.
		content.requestFile(ROOT, "ATL-1-q7-resolution.md", "---\n---\n");
		expect(value(await api.askRequest(question())).request.id).toBe("ATL-1-q3");
	});

	it("refuses bad values before reading anything", async () => {
		const { api, content } = atlas();
		const cases: [Partial<AskRequestInput>, string][] = [
			[{ title: "  " }, "title"],
			[{ title: "two\nlines" }, "title"],
			[{ title: "x".repeat(201) }, "title"],
			[{ options: [{ key: "a", label: "A" }] }, "options"],
			[
				{
					options: [
						{ key: "A", label: "A" },
						{ key: "b", label: "B" },
					],
				},
				"options.key",
			],
			[
				{
					options: [
						{ key: "a", label: "A" },
						{ key: "a", label: "B" },
					],
				},
				"options.key",
			],
			[
				{
					options: [
						{ key: "a", label: "" },
						{ key: "b", label: "B" },
					],
				},
				"options.label",
			],
			[{ answer_by: "everyone" as never }, "answer_by"],
			[{ body: "x".repeat(16 * 1024 + 1) }, "body"],
			[{ author: { actor: "", via: "cli" } }, "author.actor"],
		];
		for (const [extra, field] of cases) {
			expect(error(await api.askRequest(decision(extra))).details).toMatchObject({ field });
		}
		expect(
			error(await api.askRequest(question({ options: [{ key: "a", label: "A" }] }))).details,
		).toMatchObject({ field: "options" });
		expect(error(await api.askRequest(decision({ ref: "ATL-9" }))).code).toBe("not_found.issue");
		expect(content.requestWrites).toHaveLength(0);
	});

	it("keeps both requests when two are asked at once, numbered q1 and q2", async () => {
		const { api, content, ports } = atlas();
		ports.locks.queue = true;
		const [first, second] = await Promise.all([
			api.askRequest(question()),
			api.askRequest(decision()),
		]);
		expect(value(first).request.id).toBe("ATL-1-q1");
		expect(value(second).request.id).toBe("ATL-1-q2");
		expect(content.requestWrites.every((w) => w.locked)).toBe(true);
	});

	it("takes the next number when a file of that name appears before it is written", async () => {
		const { api, content } = atlas();
		let raced = false;
		content.duringRequestCreate = (root, name) => {
			if (raced) return;
			raced = true;
			content.requestFile(root, name, requestText("ATL-1-q1"));
		};
		expect(value(await api.askRequest(question())).request.id).toBe("ATL-1-q2");
	});

	it("gives up with conflict.request_exists when every number it tries appears first", async () => {
		const { api, content } = atlas();
		content.duringRequestCreate = (root, name) => {
			content.requestFile(root, name, requestText(name.slice(0, -3)));
		};
		const lost = error(await api.askRequest(question()));
		expect(lost.code).toBe("conflict.request_exists");
		expect(lost.details).toMatchObject({ file: ".shipfr/requests/ATL-1-q3.md" });
	});

	it("answers a resend with the same idempotency key with the first request, writing once", async () => {
		const { api, content } = atlas();
		const key = "0b5c2f4e-7a1d-4c3b-9e8f-1122334455aa";
		const first = value(await api.askRequest(question({ idempotency_key: key })));
		const again = value(await api.askRequest(question({ idempotency_key: key })));
		expect(again.request.id).toBe(first.request.id);
		expect(content.requestWrites).toHaveLength(1);
		expect(
			error(await api.askRequest(question({ idempotency_key: key, title: "Another" }))).code,
		).toBe("conflict.idempotency_reused");
	});

	it("still asks when claims can't be read, without an execution", async () => {
		const { api, ports } = atlas();
		ports.runtime.unreadable = "runtime.sqlite is locked";
		expect(value(await api.askRequest(question())).request.execution).toBeNull();
	});
});

describe("answering", () => {
	async function asked(
		kind: "decision" | "question" = "decision",
		extra: Partial<AskRequestInput> = {},
	) {
		const setup = atlas();
		const made = value(
			await setup.api.askRequest(kind === "decision" ? decision(extra) : question(extra)),
		);
		return { ...setup, request: made.request, revision: made.request.revision as string };
	}

	it("writes a sealed resolution beside the request, and the request reads as answered", async () => {
		const { api, content, ports, tick, revision } = await asked();
		tick(60_000);
		const answered = value(
			await api.answerRequest({
				scope,
				id: "atl-1-q01",
				request_revision: revision,
				option: "5m",
				body: "Slow disks are common.",
				author: JO_TERMINAL,
			}),
		);
		expect(answered.request).toMatchObject({
			id: "ATL-1-q1",
			state: "answered",
			resolution: {
				id: "ATL-1-q1-resolution",
				file: ".shipfr/requests/ATL-1-q1-resolution.md",
				outcome: "answered",
				option: "5m",
				option_label: "After 5 minutes",
				actor: "jo",
				via: "terminal",
				created_at: "2026-12-07T10:01:00Z",
				body: "Slow disks are common.",
				counts: true,
				fault: null,
			},
		});
		const text = content.requestText(ROOT, "ATL-1-q1-resolution.md");
		expect(text).toMatch(
			new RegExp(
				[
					"^---",
					"schema_version: 1",
					'uid: "019b3fa1-2ce8-7000-8000-0000000f0002"',
					'id: "ATL-1-q1-resolution"',
					`project_uid: "${ATLAS_UID}"`,
					`issue_uid: "${uid(1)}"`,
					'request_uid: "019b3fa1-2ce8-7000-8000-0000000f0001"',
					`request_revision: "${revision}"`,
					"outcome: answered",
					'option: "5m"',
					'actor: "jo"',
					'via: "terminal"',
					'created_at: "2026-12-07T10:01:00Z"',
					'seal: "hmac-sha256:[0-9a-f]{64}"',
					"---",
					"Slow disks are common.",
					"$",
				].join("\n"),
			),
		);
		expect(ports.seals.sealed[0]).toMatch(/^shipfr-request-resolution-seal-v1\n/);
		const shown = value(
			await api.showRequest({ scope, id: "019B3FA1-2CE8-7000-8000-0000000F0001" }),
		);
		expect(shown.request.state).toBe("answered");
	});

	it("answers a copied request beside its own file, never into the request its id names", async () => {
		const { api, content } = atlas();
		content.requestFile(ROOT, "ATL-1-q1.md", requestText("ATL-1-q1"));
		// A copy of q1 saved as q2, with a new uid but q1's id: a warning, not an error.
		content.requestFile(ROOT, "ATL-1-q2.md", requestText("ATL-1-q1", { uid: uid(752) }));
		const copy = value(await api.showRequest({ scope, id: uid(752) })).request;
		expect(copy.diagnostics.map((d) => d.code)).toContain("identity.file_name_mismatch");
		const answered = value(
			await api.answerRequest({
				scope,
				id: uid(752),
				request_revision: copy.revision ?? "",
				body: "The copy's answer.",
				author: JO_TERMINAL,
			}),
		);
		expect(answered.request.resolution).toMatchObject({
			id: "ATL-1-q2-resolution",
			file: ".shipfr/requests/ATL-1-q2-resolution.md",
			counts: true,
		});
		expect([...(content.requests.get(ROOT)?.keys() ?? [])].sort()).toStrictEqual([
			"ATL-1-q1.md",
			"ATL-1-q2-resolution.md",
			"ATL-1-q2.md",
		]);
		expect(value(await api.showRequest({ scope, id: uid(752) })).request.state).toBe("answered");
		expect(value(await api.showRequest({ scope, id: uid(701) })).request.state).toBe("pending");
	});

	it("keeps an answer whose request changed since, flagged, with the key chosen and no edited label", async () => {
		const { api, content, revision } = await asked();
		value(
			await api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: revision,
				option: "5m",
				author: JO_TERMINAL,
			}),
		);
		const before = value(await api.showRequest({ scope, id: "ATL-1-q1" })).request;
		expect(before.resolution).toMatchObject({
			option: "5m",
			option_label: "After 5 minutes",
			request_changed: false,
		});
		// Someone edits the request by hand after the answer: the option the person chose now reads differently.
		const text = content.requestText(ROOT, "ATL-1-q1.md");
		content.requestFile(ROOT, "ATL-1-q1.md", text.replace("After 5 minutes", "After 50 minutes"));
		const after = value(await api.showRequest({ scope, id: "ATL-1-q1" })).request;
		expect(after.state).toBe("answered");
		expect(after.resolution).toMatchObject({
			option: "5m",
			option_label: null,
			request_revision: revision,
			request_changed: true,
			counts: true,
		});
		expect(after.resolution?.diagnostics).toMatchObject([
			{ code: "request.changed_since_answer", severity: "warning" },
		]);
		expect(after.resolution?.diagnostics[0]?.message).toContain("`5m`");
	});

	it("reads line endings alone as no change, whichever the answer was given on (SHIP-579)", async () => {
		const crlf = (text: string): string => text.replaceAll("\n", "\r\n");
		for (const [shown, now] of [
			[(text: string) => text, crlf],
			[crlf, (text: string) => text],
		] as const) {
			const { api, content } = await asked();
			const text = content.requestText(ROOT, "ATL-1-q1.md");
			content.requestFile(ROOT, "ATL-1-q1.md", shown(text));
			const seen = value(await api.showRequest({ scope, id: "ATL-1-q1" })).request;
			const input = { scope, id: "ATL-1-q1", option: "5m", author: JO_TERMINAL };
			value(await api.answerRequest({ ...input, request_revision: seen.revision ?? "" }));
			const answer = content.requestText(ROOT, "ATL-1-q1-resolution.md");

			content.requestFile(ROOT, "ATL-1-q1.md", now(text));
			content.requestFile(ROOT, "ATL-1-q1-resolution.md", now(answer));
			const same = value(await api.showRequest({ scope, id: "ATL-1-q1" })).request;
			expect(same.revision).not.toBe(seen.revision);
			expect(same.resolution).toMatchObject({
				option_label: "After 5 minutes",
				request_changed: false,
				request_revision: seen.revision,
				counts: true,
				diagnostics: [],
			});

			// Another word with them, or a line more, is a change.
			for (const edited of [
				text.replace("After 5 minutes", "After 50 minutes"),
				text.replace("\n---\n", "\n---\n\n"),
			]) {
				content.requestFile(ROOT, "ATL-1-q1.md", now(edited));
				const other = value(await api.showRequest({ scope, id: "ATL-1-q1" })).request;
				expect(other.resolution).toMatchObject({ option_label: null, request_changed: true });
			}
		}
	});

	it("lets the first answer win: a second is request.resolved naming the first, and writes nothing", async () => {
		const { api, content, revision } = await asked();
		value(
			await api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: revision,
				option: "5m",
				author: JO_TERMINAL,
			}),
		);
		const late = error(
			await api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: revision,
				option: "1m",
				author: { actor: "lee", via: "web" },
			}),
		);
		expect(late).toMatchObject({
			code: "request.resolved",
			details: {
				id: "ATL-1-q1",
				state: "answered",
				resolution: { actor: "jo", via: "terminal", option: "5m", counts: true },
			},
		});
		expect(late.message).toContain("already answered by jo (terminal)");
		expect(content.requestWrites.map((w) => w.name)).toStrictEqual([
			"ATL-1-q1.md",
			"ATL-1-q1-resolution.md",
		]);
	});

	it("lets the first answer win when another writer creates the resolution between the check and the write", async () => {
		const { api, content, revision } = await asked();
		content.duringRequestCreate = (root, name) => {
			if (name !== "ATL-1-q1-resolution.md") return;
			content.duringRequestCreate = undefined;
			content.requestFile(
				root,
				name,
				"---\nschema_version: 1\noutcome: answered\nactor: lee\nvia: web\n---\nOne minute.\n",
			);
		};
		const late = error(
			await api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: revision,
				option: "5m",
				author: JO_TERMINAL,
			}),
		);
		expect(late.code).toBe("request.resolved");
		// The winner is a file ShipFR can't vouch for: it doesn't count, and the hint says to move it away.
		expect(late.details).toMatchObject({ resolution: { counts: false, fault: "invalid" } });
		expect(late.hint).toContain("move .shipfr/requests/ATL-1-q1-resolution.md out of its folder");
		expect(content.requestText(ROOT, "ATL-1-q1-resolution.md")).toContain("One minute.");
	});

	it("refuses an answer to a request changed since it was shown with conflict.stale_revision", async () => {
		const { api, content, revision } = await asked();
		content.requestFile(
			ROOT,
			"ATL-1-q1.md",
			`${content.requestText(ROOT, "ATL-1-q1.md")}More context.\n`,
		);
		const stale = error(
			await api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: revision,
				option: "5m",
				author: JO_TERMINAL,
			}),
		);
		const now = value(await api.showRequest({ scope, id: "ATL-1-q1" })).request.revision;
		expect(stale).toMatchObject({
			code: "conflict.stale_revision",
			details: { field: "request", current_revision: now },
		});
		expect(content.requests.get(ROOT)?.has("ATL-1-q1-resolution.md")).toBe(false);
	});

	it("needs a person for an answer_by person request, and refuses the asker", async () => {
		const { api, content, revision } = await asked();
		for (const via of ["cli", "mcp codex", "elicitationx"]) {
			const refused = error(
				await api.answerRequest({
					scope,
					id: "ATL-1-q1",
					request_revision: revision,
					option: "5m",
					author: { actor: "cord", via },
				}),
			);
			expect(refused).toMatchObject({ code: "request.person_required", details: { via } });
		}
		const own = error(
			await api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: revision,
				option: "5m",
				// The same agent profile under another actor name is still the asker.
				author: { actor: "someone", via: "terminal", agent: "ship-cl" },
			}),
		);
		expect(own.code).toBe("request.own_request");
		expect(own.message).toContain("ship-cl asked ATL-1-q1");
		expect(content.requestWrites).toHaveLength(1);
		// MCP elicitation is a person's surface: the person at the asking agent's client, never the asker's own answer,
		// even under the asker's name (an agent run without SHIPFR_ACTOR acts as the OS user).
		const inline = value(
			await api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: revision,
				option: "1m",
				author: { actor: ASKER.actor, via: "elicitation claude-code" },
			}),
		);
		expect(inline.request.state).toBe("answered");
	});

	it.each(["web", "terminal", "elicitation claude-code"])(
		"takes a person's answer via %s under the asker's own name, and counts it when read again",
		async (via) => {
			// An agent started without a name of its own asks under the OS user's, the person who answers it (SHIP-560).
			for (const answer_by of ["person", "anyone"] as const) {
				const { api, revision } = await asked("question", { answer_by });
				const answered = value(
					await api.answerRequest({
						scope,
						id: "ATL-1-q1",
						request_revision: revision,
						body: "The board and the list.",
						author: { actor: ASKER.actor, via },
					}),
				);
				expect(answered.request.state).toBe("answered");
				const shown = value(await api.showRequest({ scope, id: "ATL-1-q1" })).request;
				expect(shown).toMatchObject({
					state: "answered",
					actor: ASKER.actor,
					resolution: { actor: ASKER.actor, via, counts: true, fault: null, diagnostics: [] },
				});
			}
		},
	);

	it.each(["cli", "mcp claude-code"])(
		"refuses the asker's own answer via %s, naming where a person answers",
		async (via) => {
			for (const answer_by of ["person", "anyone"] as const) {
				const { api, content, revision } = await asked("question", { answer_by });
				const own = error(
					await api.answerRequest({
						scope,
						id: "ATL-1-q1",
						request_revision: revision,
						body: "The board and the list.",
						author: { actor: ASKER.actor, via },
					}),
				);
				expect(own).toMatchObject({
					code: "request.own_request",
					message: `dana asked ATL-1-q1, so it can't answer it through ${via}. Nothing was written.`,
					details: { id: "ATL-1-q1", via },
				});
				expect(own.hint).toContain("the web inbox (`shipfr open`)");
				expect(own.hint).toContain(
					"`shipfr request answer ATL-1-q1` in a terminal, without --json",
				);
				// The withdrawal names the revision this answer named, so it works without a terminal.
				expect(own.hint).toMatch(
					/`shipfr request withdraw ATL-1-q1 --expected-revision sha256:[0-9a-f]{64}`/,
				);
				expect(own.hint?.includes("--actor or SHIPFR_ACTOR")).toBe(answer_by === "anyone");
				expect(content.requestWrites).toHaveLength(1);
			}
		},
	);

	it("never counts a stored answer the asker gave from a program", async () => {
		// Another agent's answer counts; the same file under a request that agent asked is the asker's own.
		const { api, content, revision } = await asked("question", { answer_by: "anyone" });
		value(
			await api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: revision,
				body: "The board and the list.",
				author: CORD_MCP,
			}),
		);
		const text = content.requestText(ROOT, "ATL-1-q1.md");
		content.requestFile(ROOT, "ATL-1-q1.md", text.replace('actor: "dana"', 'actor: "cord"'));
		const shown = value(await api.showRequest({ scope, id: "ATL-1-q1" })).request;
		expect(shown).toMatchObject({
			state: "pending",
			resolution: { counts: false, fault: "own_request" },
		});
	});

	it("lets anyone answer an answer_by anyone request, an agent through MCP included", async () => {
		const { api, revision } = await asked("question", { answer_by: "anyone" });
		const answered = value(
			await api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: revision,
				body: "The board and the list.",
				author: CORD_MCP,
			}),
		);
		expect(answered.request).toMatchObject({
			state: "answered",
			resolution: { via: "mcp codex", agent: "ship-cord", counts: true },
		});
	});

	it("checks the answer fits: an option of a decision, text for a question", async () => {
		const decided = await asked();
		const answer = (extra: object) =>
			decided.api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: decided.revision,
				author: JO_TERMINAL,
				...extra,
			});
		expect(error(await answer({})).details).toMatchObject({
			field: "option",
			allowed: ["1m", "5m"],
		});
		expect(error(await answer({ option: "10m" })).details).toMatchObject({ field: "option" });
		expect(error(await answer({ option: "Bad Key" })).details).toMatchObject({ field: "option" });
		const asked2 = await asked("question");
		const reply = (extra: object) =>
			asked2.api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: asked2.revision,
				author: JO_TERMINAL,
				...extra,
			});
		expect(error(await reply({})).details).toMatchObject({ field: "body" });
		expect(error(await reply({ option: "a" })).details).toMatchObject({ field: "option" });
		expect(error(await reply({ body: "x", request_revision: "sha256:1" })).details).toMatchObject({
			field: "request_revision",
		});
		expect(
			error(
				await asked2.api.answerRequest({
					scope,
					id: "ATL-1-q9",
					request_revision: asked2.revision,
					body: "x",
					author: JO_TERMINAL,
				}),
			).code,
		).toBe("not_found.request");
		expect(error(await reply({ id: "not a request", body: "x" })).details).toMatchObject({
			field: "id",
		});
	});

	it("answers a resend with the same idempotency key with the first answer, writing once", async () => {
		const { api, content, revision } = await asked();
		const key = "0b5c2f4e-7a1d-4c3b-9e8f-1122334455bb";
		const input = {
			scope,
			id: "ATL-1-q1",
			request_revision: revision,
			option: "5m",
			author: JO_TERMINAL,
			idempotency_key: key,
		};
		const first = value(await api.answerRequest(input));
		const again = value(await api.answerRequest(input));
		expect(again.request.resolution?.uid).toBe(first.request.resolution?.uid);
		expect(content.requestWrites).toHaveLength(2);
	});

	it("refuses to answer a request whose file breaks the format", async () => {
		const { api, content } = atlas();
		content.requestFile(ROOT, "ATL-1-q1.md", requestText("ATL-1-q1", { kind: "decision" }));
		const shown = value(await api.showRequest({ scope, id: "ATL-1-q1" }));
		expect(shown.request.valid).toBe(false);
		expect(shown.request.diagnostics.map((d) => d.code)).toContain("validation.missing_key");
		const refused = error(
			await api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: shown.request.revision as string,
				option: "a",
				author: JO_TERMINAL,
			}),
		);
		expect(refused.code).toBe("validation.failed");
	});
});

describe("withdrawing", () => {
	it("is the asker's, or a person's from the web or a terminal", async () => {
		const { api } = atlas();
		const first = value(await api.askRequest(question())).request;
		const refused = error(
			await api.withdrawRequest({
				scope,
				id: first.id,
				request_revision: first.revision as string,
				author: CORD_MCP,
			}),
		);
		expect(refused.code).toBe("request.person_required");
		const own = value(
			await api.withdrawRequest({
				scope,
				id: first.id,
				request_revision: first.revision as string,
				reason: "Found it in the design notes.",
				author: ASKER,
			}),
		);
		expect(own.request).toMatchObject({
			state: "withdrawn",
			resolution: {
				outcome: "withdrawn",
				option: null,
				body: "Found it in the design notes.",
				counts: true,
			},
		});
		const second = value(await api.askRequest(question())).request;
		const dismissed = value(
			await api.withdrawRequest({
				scope,
				id: second.id,
				request_revision: second.revision as string,
				author: { actor: "jo", via: "web" },
			}),
		);
		expect(dismissed.request.state).toBe("withdrawn");
		// A withdrawn request can't be answered afterwards.
		expect(
			error(
				await api.answerRequest({
					scope,
					id: second.id,
					request_revision: second.revision as string,
					body: "x",
					author: JO_TERMINAL,
				}),
			).details,
		).toMatchObject({ state: "withdrawn" });
	});
});

describe("withdrawing when agents and their person share one login name", () => {
	const S2 = "019b3fa1-2ce8-7000-8000-000000000b02";
	const PLAIN: RequestAuthor = { actor: "dana", via: "mcp claude-code", session: SESSION };
	const withdraw = (
		api: ReturnType<typeof atlas>["api"],
		request: { readonly id: string; readonly revision: string | null },
		author: RequestAuthor,
	) =>
		api.withdrawRequest({
			scope,
			id: request.id,
			request_revision: request.revision as string,
			author,
		});

	it.each([
		["another agent", ASKER, { ...ASKER, agent: "codex-1", session: S2 }],
		["an agent with no profile", ASKER, { ...PLAIN, session: S2 }],
		["a shell, which any agent has", ASKER, { actor: "dana", via: "cli" }],
		["another session, neither with a profile", PLAIN, { ...PLAIN, session: S2 }],
		["an agent, of what was asked on the CLI", { actor: "dana", via: "cli" }, ASKER],
	] as const)("is refused to %s", async (_name, asker, by) => {
		const { api, content } = atlas();
		const asked = value(await api.askRequest(question({ author: asker }))).request;
		const refused = error(await withdraw(api, asked, by));
		expect(refused.code).toBe("request.person_required");
		expect(refused.hint).toContain("in a terminal");
		expect(content.requestWrites).toHaveLength(1);
		expect(value(await api.showRequest({ scope, id: asked.id })).request.state).toBe("pending");
	});

	it.each([
		["the same profile in a new session", ASKER, { ...ASKER, session: S2 }],
		["the same session with no profile", PLAIN, PLAIN],
		[
			"the CLI, of what was asked on the CLI",
			{ actor: "dana", via: "cli" },
			{ actor: "dana", via: "cli" },
		],
		["the person in a terminal", ASKER, { actor: "dana", via: "terminal" }],
		["the person on the page", PLAIN, { actor: "dana", via: "web" }],
	] as const)("is taken from %s, and still counts when read again", async (_name, asker, by) => {
		const { api } = atlas();
		const asked = value(await api.askRequest(question({ author: asker }))).request;
		expect(value(await withdraw(api, asked, by)).request.state).toBe("withdrawn");
		expect(value(await api.showRequest({ scope, id: asked.id })).request).toMatchObject({
			state: "withdrawn",
			resolution: { counts: true, fault: null },
		});
	});
});

describe("reading requests", () => {
	it("lists newest first, by issue and by state", async () => {
		const { api, tick } = atlas();
		const q1 = value(await api.askRequest(question())).request;
		tick(1000);
		value(await api.askRequest(decision({ ref: "ATL-2" })));
		tick(1000);
		value(await api.askRequest(question({ title: "Third" })));
		value(
			await api.answerRequest({
				scope,
				id: q1.id,
				request_revision: q1.revision as string,
				body: "Yes.",
				author: JO_TERMINAL,
			}),
		);
		const all = value(await api.listRequests({ scope }));
		expect(all.requests.map((r) => [r.id, r.state])).toStrictEqual([
			["ATL-1-q2", "pending"],
			["ATL-2-q1", "pending"],
			["ATL-1-q1", "answered"],
		]);
		expect(
			value(await api.listRequests({ scope, issue: "atl-1" })).requests.map((r) => r.id),
		).toStrictEqual(["ATL-1-q2", "ATL-1-q1"]);
		expect(
			value(await api.listRequests({ scope, state: ["answered"] })).requests.map((r) => r.id),
		).toStrictEqual(["ATL-1-q1"]);
		expect(error(await api.listRequests({ scope, state: ["open" as never] })).code).toBe(
			"invalid_input",
		);
	});

	it("never counts a resolution it can't vouch for: unsealed, edited, from another machine, or by the wrong surface", async () => {
		const { api, content, ports } = atlas();
		const q = value(await api.askRequest(question())).request;
		value(
			await api.answerRequest({
				scope,
				id: q.id,
				request_revision: q.revision as string,
				body: "Yes.",
				author: JO_TERMINAL,
			}),
		);
		const sealed = content.requestText(ROOT, "ATL-1-q1-resolution.md");
		const judged = async () => value(await api.showRequest({ scope, id: q.id })).request;
		// Edited by hand: the seal no longer fits.
		content.requestFile(ROOT, "ATL-1-q1-resolution.md", sealed.replace("Yes.", "No."));
		expect(await judged()).toMatchObject({
			state: "pending",
			resolution: { counts: false, fault: "bad_seal" },
		});
		// Written without a seal.
		content.requestFile(ROOT, "ATL-1-q1-resolution.md", sealed.replace(/seal: .*\n/, ""));
		const unsealed = await judged();
		expect(unsealed).toMatchObject({
			state: "pending",
			resolution: { counts: false, fault: "no_seal" },
		});
		expect(unsealed.resolution?.diagnostics.map((d) => d.code)).toContain(
			"request.resolution_ignored",
		);
		// The key is gone.
		content.requestFile(ROOT, "ATL-1-q1-resolution.md", sealed);
		ports.seals.key = null;
		expect(await judged()).toMatchObject({ state: "pending", resolution: { fault: "no_key" } });
		ports.seals.key = ports.seals.next;
		expect((await judged()).state).toBe("answered");
	});

	it("counts an earlier release's withdrawal as the asker's own only when it may be", async () => {
		const other = "019b3fa1-2ce8-7000-8000-000000000b02";
		const plain = { actor: "dana", via: "mcp claude-code", session: SESSION };
		for (const [asker, by, state] of [
			[ASKER, { ...ASKER, session: other }, "withdrawn"],
			// A restart, or another agent: nobody can tell, so an agent's own stays withdrawn.
			[plain, { ...plain, session: other }, "withdrawn"],
			[ASKER, { ...ASKER, agent: "codex-1", session: other }, "pending"],
			[ASKER, { ...plain, session: other }, "pending"],
			[ASKER, { actor: "dana", via: "cli" }, "pending"],
		] as const) {
			const { api, content, ports } = atlas();
			const q = value(await api.askRequest(question({ author: asker }))).request;
			value(
				await api.withdrawRequest({
					scope,
					id: q.id,
					request_revision: q.revision as string,
					author: { actor: "dana", via: "web" },
				}),
			);
			const file = "ATL-1-q1-resolution.md";
			const older = await resealedAs(
				ports.seals,
				content.requestText(ROOT, file),
				by,
				resolutionSealMessage,
			);
			content.requestFile(ROOT, file, older);
			const read = value(await api.showRequest({ scope, id: q.id })).request;
			expect(read, JSON.stringify(by)).toMatchObject({
				state,
				resolution:
					state === "withdrawn"
						? { counts: true, fault: null }
						: { counts: false, fault: "not_a_person", actor: "dana" },
			});
			expect(content.requestText(ROOT, file)).toBe(older);
		}
	});

	it("never counts a resolution naming another request or issue, and says which key is wrong", async () => {
		const { api, content } = atlas();
		const q = value(await api.askRequest(question())).request;
		value(
			await api.answerRequest({
				scope,
				id: q.id,
				request_revision: q.revision as string,
				body: "Yes.",
				author: JO_TERMINAL,
			}),
		);
		const sealed = content.requestText(ROOT, "ATL-1-q1-resolution.md");
		const judged = async () => value(await api.showRequest({ scope, id: q.id })).request;
		for (const [key, written, other] of [
			["request_uid", q.uid as string, uid(790)],
			["issue_uid", uid(1), uid(2)],
		] as const) {
			content.requestFile(
				ROOT,
				"ATL-1-q1-resolution.md",
				sealed.replace(`${key}: "${written}"`, `${key}: "${other}"`),
			);
			const shown = await judged();
			expect(shown).toMatchObject({
				state: "pending",
				resolution: { counts: false, fault: "invalid" },
			});
			// One error on the key, and no note: the file is invalid, so its seal isn't judged.
			expect(shown.resolution?.diagnostics.map((d) => [d.code, d.severity, d.key])).toStrictEqual([
				["validation.bad_value", "error", key],
			]);
		}
		content.requestFile(ROOT, "ATL-1-q1-resolution.md", sealed);
		expect((await judged()).state).toBe("answered");
	});

	it("lists a malformed request with its problems", async () => {
		const { api, content } = atlas();
		content.requestFile(
			ROOT,
			"ATL-1-q1.md",
			requestText("ATL-1-q2", {
				answer_by: "nobody",
				options: [
					{ key: "a", label: "A" },
					{ key: "b", label: "B" },
				],
			}),
		);
		const [listed] = value(await api.listRequests({ scope })).requests;
		expect(listed?.valid).toBe(false);
		expect(listed?.diagnostics.map((d) => d.code)).toEqual(
			expect.arrayContaining(["validation.bad_value", "identity.file_name_mismatch"]),
		);
	});

	it("reads a question's empty options as none, and a decision's as too few (ADR 0001, ADR 0029)", async () => {
		const { api, content } = atlas();
		const one = [{ key: "a", label: "A" }];
		content.requestFile(ROOT, "ATL-1-q1.md", requestText("ATL-1-q1", { options: [] }));
		content.requestFile(
			ROOT,
			"ATL-1-q2.md",
			requestText("ATL-1-q2", { kind: "decision", options: [] }),
		);
		content.requestFile(
			ROOT,
			"ATL-1-q3.md",
			requestText("ATL-1-q3", { kind: "decision", options: one }),
		);
		content.requestFile(ROOT, "ATL-1-q4.md", requestText("ATL-1-q4", { kind: "decision" }));
		const { requests } = value(await api.listRequests({ scope }));
		const read = (id: string) => {
			const found = requests.find((request) => request.id === id);
			return [found?.valid, found?.options, found?.diagnostics.map((d) => [d.code, d.key])];
		};
		expect(read("ATL-1-q1")).toStrictEqual([true, [], []]);
		expect(read("ATL-1-q2")).toStrictEqual([false, [], [["validation.bad_value", "options"]]]);
		expect(read("ATL-1-q3")).toStrictEqual([false, [], [["validation.bad_value", "options"]]]);
		expect(read("ATL-1-q4")).toStrictEqual([false, [], [["validation.missing_key", "options"]]]);

		// The question is answered in text, as one without options.
		const answered = value(
			await api.answerRequest({
				scope,
				id: "ATL-1-q1",
				request_revision: requests.find((request) => request.id === "ATL-1-q1")?.revision ?? "",
				body: "Yes.",
				author: JO_TERMINAL,
			}),
		);
		expect(answered.request).toMatchObject({ state: "answered", options: [] });
	});

	it("says when the folder can't be read", async () => {
		const { api, content } = atlas();
		content.unlistableRequests.set(ROOT, "permission denied");
		expect(error(await api.listRequests({ scope })).code).toBe("io.failure");
	});

	// SHIP-410.2: the web app asks this of every project on every page.
	it("reads only the issues its requests are named for", async () => {
		const { api, content } = atlas();
		content.issueReads.length = 0;
		expect(value(await api.listRequests({ scope })).requests).toStrictEqual([]);
		expect(content.issueReads).toStrictEqual([]);

		value(await api.askRequest(question()));
		content.issueReads.length = 0;
		expect(value(await api.listRequests({ scope })).requests).toMatchObject([
			{ id: "ATL-1-q1", issue: { uid: uid(1), id: "ATL-1" } },
		]);
		expect(content.issueReads).toStrictEqual(["ATL-1-one.md"]);
	});

	it("finds an issue that has a new ID since it was asked, and says the one it was asked under when it is gone", async () => {
		const { api, content } = atlas();
		value(await api.askRequest(question()));
		content.issues.get(ROOT)?.delete("ATL-1-one.md");
		content.issue(ROOT, "ATL-9-one.md", issueText(1).replace('"ATL-1"', '"ATL-9"'));
		const shown = async () => value(await api.listRequests({ scope })).requests[0]?.issue;
		expect(await shown()).toStrictEqual({ uid: uid(1), id: "ATL-9" });
		content.issues.get(ROOT)?.delete("ATL-9-one.md");
		expect(await shown()).toStrictEqual({ uid: uid(1), id: "ATL-1" });
	});

	it("says when the issues can't be read, with requests or without", async () => {
		const { api, content } = atlas();
		content.unlistable.set(ROOT, "permission denied");
		expect(error(await api.listRequests({ scope })).code).toBe("io.failure");
	});
});

describe("a request write that stopped mid-way", () => {
	const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-1122334455cc";
	const stopped = (): PortFailure =>
		new PortFailure({ code: "store.locked", message: "the process stopped here" });

	it("is rolled forward by the next write when it landed: a resend gets the planned answer, written once", async () => {
		const { api, content, ports } = atlas();
		ports.runtime.endFailure = stopped();
		expect(error(await api.askRequest(question({ idempotency_key: KEY }))).code).toBe(
			"store.locked",
		);
		ports.runtime.endFailure = undefined;
		expect([...ports.runtime.writes.values()]).toMatchObject([
			{ operation: "request.ask", file: "ATL-1-q1.md", expectedRevision: null },
		]);
		const again = value(await api.askRequest(question({ idempotency_key: KEY })));
		expect(again.request).toMatchObject({ id: "ATL-1-q1", state: "pending" });
		expect(content.requestWrites).toHaveLength(1);
		expect(content.settled).toMatchObject([{ file: "ATL-1-q1.md", direction: "forward" }]);
	});

	it("is rolled back when it never landed, and the resend writes it once", async () => {
		const { api, content, ports } = atlas();
		ports.runtime.endFailure = stopped();
		await api.askRequest(question({ idempotency_key: KEY }));
		ports.runtime.endFailure = undefined;
		content.requests.get(ROOT)?.delete("ATL-1-q1.md");
		const again = value(await api.askRequest(question({ idempotency_key: KEY })));
		expect(again.request.id).toBe("ATL-1-q1");
		expect(content.settled).toMatchObject([{ direction: "back" }]);
		expect(content.requestWrites).toHaveLength(2);
	});

	it("rolls an answer forward too, so its resend never answers twice", async () => {
		const { api, content, ports } = atlas();
		const q = value(await api.askRequest(question())).request;
		ports.runtime.endFailure = stopped();
		const input = {
			scope,
			id: q.id,
			request_revision: q.revision as string,
			body: "Yes.",
			author: JO_TERMINAL,
			idempotency_key: KEY,
		};
		expect(error(await api.answerRequest(input)).code).toBe("store.locked");
		ports.runtime.endFailure = undefined;
		const again = value(await api.answerRequest(input));
		expect(again.request).toMatchObject({ state: "answered", resolution: { body: "Yes." } });
		expect(content.requestWrites.map((w) => w.name)).toStrictEqual([
			"ATL-1-q1.md",
			"ATL-1-q1-resolution.md",
		]);
		expect(content.settled).toMatchObject([
			{ file: "ATL-1-q1-resolution.md", direction: "forward" },
		]);
	});
});
