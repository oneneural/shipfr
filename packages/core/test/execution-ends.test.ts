import type { ClaimHolder, Outcome, ShipfrApi, ShipfrError } from "@shipfr/contracts";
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

// ADR 0014's amendment, SHIP-747 and SHIP-570: whether an attempt this computer has a record of still runs, and how it
// ended, is the record's to say. Its file, which a `git pull` may have changed, decides nothing. A submit that stopped
// after its file is known by its journal entry, and is finished once.

const ROOT = "/dev/atlas";
const NAME = "ATL-42-e1.md";
const NEXT = "ATL-42-e2.md";
const START = Date.parse("2026-12-28T10:00:00.000Z");
const MINUTE = 60_000;
const PULLED = "2026-12-28T10:01:00Z";

const token = (letter: string): string => letter.repeat(43);
const DANA: ClaimHolder = { token: token("a"), actor: "dana", via: "cli" };
const SAM: ClaimHolder = { token: token("b"), actor: "sam", via: "cli" };

/** What a submit in these tests may say otherwise. */
type SubmitMore = Partial<Parameters<ShipfrApi["submitIssue"]>[0]>;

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
	const api: ShipfrApi = createShipfr({
		...ports,
		clock: { now: () => new Date(now) },
		ids: { uuid: () => uid(next++) },
	});
	const scope = { cwd: ROOT };
	const t = {
		content,
		runtime: ports.runtime,
		api,
		tick: (ms: number) => {
			now += ms;
		},
		start: (holder = DANA, ref = "ATL-42") => api.startExecution({ scope, ref, holder }),
		resume: (holder = DANA) => api.resumeExecution({ scope, ref: "ATL-42-e1", holder }),
		report: (ref = "ATL-42", holder = DANA) =>
			api.postProgress({ scope, ref, holder, summary: "On." }),
		submit: (more: SubmitMore = {}) =>
			api.submitIssue({
				scope,
				ref: "ATL-42",
				holder: DANA,
				summary: "Done.",
				revision: "abc",
				...more,
			}),
		release: (holder = DANA) => api.releaseClaim({ scope, ref: "ATL-42", holder }),
		file: (name = NAME) => content.executionText(ROOT, name),
		names: async () => {
			const listed = await content.listExecutionFiles(ROOT);
			return listed.kind === "read" ? listed.names : [];
		},
		/** What a pull does: the attempt's file has other bytes, and nothing else changed. */
		pull: (change: (text: string) => string) => {
			const before = content.executionText(ROOT, NAME);
			const after = change(before);
			expect(after).not.toBe(before);
			content.execution(ROOT, NAME, after);
		},
		list: async (live?: boolean) =>
			value(await api.listExecutions({ scope, ...(live === undefined ? {} : { live }) }))
				.executions,
		show: (ref = "ATL-42") => api.showExecution({ scope, ref }),
		issue: (ref = "ATL-42") => api.showIssue({ scope, ref }),
		context: () => api.issueContext({ scope, ref: "ATL-42", format: "json" }),
		handoff: () =>
			api.postHandoff({
				scope,
				ref: "ATL-42",
				holder: DANA,
				done: "Half.",
				remaining: "Half.",
				next_step: "Go on.",
			}),
		/**
		 * The process dies before the runtime store's nth claim transaction from now: nothing after it is kept, and the
		 * journal entry of the write it was at stays.
		 */
		killAt: (nth: number) => {
			const { runtime } = ports;
			const updateClaim = runtime.updateClaim.bind(runtime);
			const { endWrite, completeKey, releaseKey } = runtime;
			let calls = 0;
			const dead = () => Promise.reject(new Error("killed"));
			runtime.updateClaim = ((...args: Parameters<typeof updateClaim>) => {
				calls += 1;
				if (calls !== nth) return updateClaim(...args);
				runtime.endWrite = dead;
				runtime.completeKey = dead;
				runtime.releaseKey = dead;
				return dead();
			}) as typeof runtime.updateClaim;
			return () => {
				runtime.updateClaim = updateClaim;
				Object.assign(runtime, { endWrite, completeKey, releaseKey });
			};
		},
		/** A submit that stops between its attempt's file and the runtime store. */
		killedSubmit: async (more: SubmitMore = {}): Promise<void> => {
			const alive = t.killAt(2);
			await t.submit(more).catch(() => undefined);
			alive();
			expect(t.file()).toContain("outcome: submitted");
			expect([...ports.runtime.writes.values()]).toMatchObject([
				{ operation: "execution.append", file: NAME, state: "open" },
			]);
		},
	};
	return t;
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

const warningsOf = <T>(outcome: Outcome<T>) => (outcome.ok ? outcome.warnings : []);
const isMismatch = (one: { readonly code: string }) => one.code === "execution.state_mismatch";
const count = (text: string, what: string): number => text.split(what).length - 1;

const frontmatter =
	(...lines: string[]) =>
	(text: string): string =>
		text.replace(/\n---\n/, `\n${lines.join("\n")}\n---\n`);
const ENDED = frontmatter(`ended_at: "${PULLED}"`, "outcome: released");

const PULLS = [
	["both keys", ENDED, { outcome: "released", ended_at: PULLED }],
	["`outcome` alone", frontmatter("outcome: released"), { outcome: "released", ended_at: null }],
	["`ended_at` alone", frontmatter(`ended_at: "${PULLED}"`), { outcome: null, ended_at: PULLED }],
	[
		"an outcome that is none",
		frontmatter(`ended_at: "${PULLED}"`, "outcome: banana"),
		{ outcome: null, ended_at: PULLED },
	],
	[
		"a whole submit",
		(text: string) =>
			`${frontmatter(`ended_at: "${PULLED}"`, "outcome: submitted")(text)}\n## Submitted\n\n- At: ${PULLED}\n- To: review\n\nNot mine.\n`,
		{ outcome: "submitted", ended_at: PULLED },
	],
] as const;

describe.each(PULLS)("a pull that puts %s in the file of a running attempt", (_, change, from) => {
	it("ends it in no list, and is a warning in each", async () => {
		const t = atlas();
		value(await t.start());
		value(await t.handoff());
		t.pull(change);

		const warning = {
			code: "execution.state_mismatch",
			severity: "warning",
			details: {
				execution: "ATL-42-e1",
				file: `.shipfr/executions/${NAME}`,
				state: "running",
				ended_at: null,
				from_file: from,
			},
		};
		const live = await t.list(true);
		expect(live).toMatchObject([{ id: "ATL-42-e1", state: "running", ended_at: null }]);
		expect(live[0]?.diagnostics.filter(isMismatch)).toMatchObject([warning]);
		expect(await t.list(false)).toStrictEqual([]);
		const issue = await t.issue();
		expect(value(issue).execution).toMatchObject({ id: "ATL-42-e1", state: "running" });
		expect(warningsOf(issue).filter(isMismatch)).toMatchObject([warning]);
		const shown = value(await t.show());
		expect(shown.execution.state).toBe("running");
		expect(shown.execution.diagnostics.filter(isMismatch)).toHaveLength(1);
		expect(JSON.stringify(value(await t.context()))).toContain('"state":"running"');
		// The sentence is ShipFR's own: what the file says stands in the details alone.
		expect(live[0]?.diagnostics.find(isMismatch)?.message).not.toMatch(/released|submitted|10:01/);
	});

	it("leaves its holder reporting on it and resuming it", async () => {
		const t = atlas();
		value(await t.start());
		t.pull(change);
		const before = t.file();

		expect(value(await t.report())).toMatchObject({
			opened: false,
			execution: { id: "ATL-42-e1", state: "running" },
		});
		expect(value(await t.report("ATL-42-e1")).execution.id).toBe("ATL-42-e1");
		// The report goes after the last byte: what the pull brought isn't rewritten.
		expect(t.file().startsWith(before)).toBe(true);
		expect(value(await t.resume()).change).toBe("unchanged");
		const after = value(await t.resume({ ...DANA, token: token("z") }));
		expect(after).toMatchObject({ change: "resumed", execution: { state: "running" } });
		expect(value(await t.start({ ...DANA, token: token("z") }))).toMatchObject({
			change: "unchanged",
			execution: { id: "ATL-42-e1", state: "running" },
		});
		expect(await t.names()).toStrictEqual([NAME]);
	});

	it("is never shown as what ShipFR recorded", async () => {
		const t = atlas();
		value(await t.start());
		t.tick(MINUTE * 2);
		value(await t.report());
		t.pull(change);
		const own = (await t.list())[0];
		expect(own).toMatchObject({
			state: "running",
			last_update: "2026-12-28T10:02:00Z",
			latest: { kind: "progress" },
		});
		const { entries } = value(await t.show("ATL-42-e1"));
		expect(
			entries.filter((entry) => entry.unrecorded === true).map(({ kind }) => kind),
		).toStrictEqual(entries.map(({ kind }) => kind).filter((kind) => kind === "submitted"));
		// Nor once the attempt has its own end: that one alone is unmarked.
		value(await t.submit());
		const after = value(await t.show("ATL-42-e1")).entries.filter(
			({ kind }) => kind === "submitted",
		);
		expect(after[0]).toMatchObject({ text: "Done." });
		expect(after.map((entry) => entry.unrecorded ?? false)).toStrictEqual(
			after.map((_, i) => i > 0),
		);
	});

	it("leaves its holder submitting it, with the submit's own end in the file", async () => {
		const t = atlas();
		value(await t.start());
		t.pull(change);
		t.tick(MINUTE * 5);

		const submitted = await t.submit();
		expect(value(submitted)).toMatchObject({
			opened: false,
			issue: { status: "review" },
			execution: { id: "ATL-42-e1", state: "submitted", ended_at: "2026-12-28T10:05:00Z" },
			entry: { text: "Done." },
			claim: null,
		});
		// It says that it replaced an end, and what stood there.
		const replaced = warningsOf(submitted).filter(isMismatch);
		expect(replaced).toMatchObject([
			{ details: { execution: "ATL-42-e1", state: "submitted", from_file: from } },
		]);
		const stood = [from.outcome, from.ended_at].filter((one) => one !== null).join(", ");
		expect(replaced[0]?.message).toContain(`had ended (${stood})`);
		const text = t.file();
		expect(text).toContain('ended_at: "2026-12-28T10:05:00Z"\n');
		expect(text).toContain("outcome: submitted\n");
		expect(text).toContain("- Revision: abc");
		expect(text).not.toMatch(/^(outcome: (released|banana)|ended_at: "2026-12-28T10:01:00Z")$/m);
		expect(value(await t.show("ATL-42-e1")).execution.diagnostics.filter(isMismatch)).toStrictEqual(
			[],
		);
		expect(await t.names()).toStrictEqual([NAME]);
	});
});

describe("an attempt that ended here", () => {
	it("stays ended as it was, whatever its file says, with a warning", async () => {
		const t = atlas();
		value(await t.start());
		value(await t.release());
		t.pull((text) => text.replace("outcome: released", "outcome: submitted"));
		const [listed] = await t.list();
		// A list of old attempts stays quiet: only the attempt's own page says that its file differs.
		expect(listed).toMatchObject({ state: "released" });
		expect(listed?.diagnostics.filter(isMismatch)).toStrictEqual([]);
		expect(value(await t.show("ATL-42-e1")).execution.diagnostics.filter(isMismatch)).toMatchObject(
			[{ details: { state: "released", from_file: { outcome: "submitted" } } }],
		);
		// Nor does a file without an end bring it back.
		t.pull((text) => text.replace(/^(ended_at|outcome): .*\n/gm, ""));
		expect(await t.list(true)).toStrictEqual([]);
		expect(error(await t.resume())).toMatchObject({
			code: "execution.ended",
			details: { outcome: "released" },
		});
	});

	it("is released with a pulled end in its file: the record's end counts, the file stays", async () => {
		const t = atlas();
		value(await t.start());
		t.pull(ENDED);
		const text = t.file();
		t.tick(MINUTE * 5);
		expect(value(await t.release())).toMatchObject({
			change: "released",
			execution: { change: "ended", execution: { id: "ATL-42-e1", state: "released" } },
		});
		expect(t.file()).toBe(text);
		expect(await t.list()).toMatchObject([
			{ state: "released", ended_at: "2026-12-28T10:05:00.000Z" },
		]);
		expect(value(await t.start()).execution.id).toBe("ATL-42-e2");
	});

	it("expires with a pulled end in its file, and isn't revived", async () => {
		const t = atlas();
		value(await t.start());
		t.pull(ENDED);
		t.tick(MINUTE * 61);
		expect(await t.list()).toMatchObject([{ state: "expired" }]);
		expect(error(await t.resume())).toMatchObject({
			code: "execution.ended",
			details: { outcome: "expired" },
		});
		expect(error(await t.report("ATL-42-e1"))).toMatchObject({ code: "execution.ended" });
	});
});

describe("an attempt this computer has no record of", () => {
	it("goes by its file", async () => {
		const t = atlas();
		value(await t.start());
		t.pull(ENDED);
		t.runtime.executions.clear();
		const [listed] = await t.list();
		expect(listed).toMatchObject({ state: "released", ended_at: PULLED });
		expect(listed?.diagnostics.filter(isMismatch)).toStrictEqual([]);
		expect(error(await t.resume())).toMatchObject({
			code: "execution.ended",
			details: { outcome: "released", ended_at: PULLED },
		});
		expect(error(await t.report("ATL-42-e1"))).toMatchObject({
			code: "execution.ended",
			details: { outcome: "released", ended_at: PULLED },
		});
	});
});

describe("a submit that stopped between its attempt's file and the runtime store", () => {
	it("reads as submitted at once, without a warning", async () => {
		const t = atlas();
		value(await t.start());
		await t.killedSubmit();
		expect(await t.list(true)).toStrictEqual([]);
		const [listed] = await t.list();
		expect(listed).toMatchObject({ state: "submitted", ended_at: "2026-12-28T10:00:00Z" });
		expect(listed?.diagnostics.filter(isMismatch)).toStrictEqual([]);
		expect(value(await t.issue()).execution).toBeNull();
	});

	it("is finished by the same submit, once", async () => {
		const t = atlas();
		value(await t.start());
		await t.killedSubmit();
		expect(value(await t.submit())).toMatchObject({
			move: null,
			opened: false,
			execution: { id: "ATL-42-e1", state: "submitted" },
			entry: { text: "Done." },
			claim: null,
		});
		expect(count(t.file(), "## Submitted")).toBe(1);
		expect(await t.names()).toStrictEqual([NAME]);
		expect(value(await t.issue()).claim).toBeNull();
	});

	it("is finished by the same submit after another write settled it, and keeps the claim if asked", async () => {
		const t = atlas();
		value(await t.start());
		await t.killedSubmit({ keep_claim: true });
		value(await t.start(SAM, "ATL-43"));
		expect(await t.list(false)).toMatchObject([{ id: "ATL-42-e1", state: "submitted" }]);
		expect(value(await t.submit({ keep_claim: true }))).toMatchObject({
			execution: { id: "ATL-42-e1", state: "submitted" },
			claim: { actor: "dana", generation: 1 },
		});
		expect(await t.names()).not.toContain(NEXT);
	});

	it.each([
		["other words", { summary: "Fixed as well." }],
		["another revision", { revision: "def" }],
		["another branch", { branch: "feat/other" }],
	])("is no answer to a submit with %s, which is the next attempt's", async (_, more) => {
		const t = atlas();
		value(await t.start());
		await t.killedSubmit();
		expect(value(await t.submit(more))).toMatchObject({
			opened: true,
			execution: { id: "ATL-42-e2", state: "submitted" },
		});
		expect(count(t.file(), "## Submitted")).toBe(1);
	});

	it("is no answer once the issue was written since: a criterion checked is something new", async () => {
		const t = atlas();
		value(await t.start());
		await t.killedSubmit();
		t.content.modified(ROOT, "ATL-42-login.md", "2026-12-28T10:00:01.000Z");
		expect(value(await t.submit())).toMatchObject({
			opened: true,
			execution: { id: "ATL-42-e2", state: "submitted" },
		});
	});

	it("is recorded by a start, which opens the next attempt", async () => {
		const t = atlas();
		value(await t.start());
		await t.killedSubmit();
		expect(value(await t.start())).toMatchObject({
			change: "started",
			execution: { id: "ATL-42-e2", state: "running" },
		});
		expect(t.runtime.executions.get(uid(0x501))).toMatchObject({ outcome: "submitted" });
		expect(value(await t.report()).execution.id).toBe("ATL-42-e2");
	});

	it("isn't resumed", async () => {
		const t = atlas();
		value(await t.start());
		await t.killedSubmit();
		expect(error(await t.resume({ ...DANA, token: token("z") }))).toMatchObject({
			code: "execution.ended",
			details: { outcome: "submitted" },
		});
	});

	it("is left to its holder when a pull changed the file before the next write", async () => {
		const t = atlas();
		value(await t.start());
		await t.killedSubmit();
		t.pull((text) => text.replace(/^via: /m, "x_note: theirs\nvia: "));
		// Neither revision: nothing says whose end it is, so the record counts and the holder goes on.
		expect(await t.list(true)).toMatchObject([{ id: "ATL-42-e1", state: "running" }]);
		expect(value(await t.submit())).toMatchObject({
			opened: false,
			execution: { id: "ATL-42-e1", state: "submitted" },
			claim: null,
		});
		expect(count(t.file(), "## Submitted")).toBe(1);
		expect(t.file()).toContain("x_note: theirs");
	});

	it("takes no pulled end for its own when a report stopped mid-way", async () => {
		const t = atlas();
		value(await t.start());
		t.pull(ENDED);
		const { endWrite } = t.runtime;
		t.runtime.endWrite = () => Promise.reject(new Error("killed"));
		await t.report().catch(() => undefined);
		t.runtime.endWrite = endWrite;
		expect(t.file()).toContain("## Progress 1");
		expect(value(await t.report()).execution).toMatchObject({ id: "ATL-42-e1", state: "running" });
	});
});

describe("the claim of a write that stopped", () => {
	it("goes on for the writer, and every other claim of the project ends", async () => {
		const t = atlas();
		value(await t.start());
		value(await t.start(SAM, "ATL-43"));
		await t.killedSubmit();
		value(await t.submit());
		expect(error(await t.report("ATL-43", SAM))).toMatchObject({
			code: "conflict.claim_lost",
			details: { reason: "reset" },
		});
	});

	it("ends when its lease is over by then", async () => {
		const t = atlas();
		value(await t.start());
		await t.killedSubmit();
		t.tick(MINUTE * 61);
		expect(error(await t.submit()).code).toBe("conflict.claim_lost");
		// The end it wrote is recorded all the same.
		expect(await t.list()).toMatchObject([{ id: "ATL-42-e1", state: "submitted" }]);
	});

	it("ends when a person reset the project's claims meanwhile", async () => {
		const t = atlas();
		value(await t.start());
		await t.killedSubmit();
		value(await t.api.resetClaims({ scope: { cwd: ROOT }, actor: "sam" }));
		expect(error(await t.submit())).toMatchObject({
			code: "conflict.claim_lost",
			details: { reason: "reset" },
		});
		expect(await t.list()).toMatchObject([{ id: "ATL-42-e1", state: "submitted" }]);
	});

	it("is its new holder's when a resume took it over meanwhile", async () => {
		const t = atlas();
		value(await t.start());
		// The status is written, and the attempt still runs.
		const alive = t.killAt(1);
		await t.submit().catch(() => undefined);
		alive();
		const second = { ...DANA, token: token("z") };
		// The resume stops too, once its entry is in place: two writes to settle, the old holder's and the new one's.
		const { endWrite } = t.runtime;
		let ends = 0;
		t.runtime.endWrite = ((...args: Parameters<typeof endWrite>) => {
			ends += 1;
			return ends === 1 ? endWrite.apply(t.runtime, args) : Promise.reject(new Error("killed"));
		}) as typeof endWrite;
		await t.resume(second).catch(() => undefined);
		t.runtime.endWrite = endWrite;
		expect(t.file()).toContain("## Resumed 1");

		expect(error(await t.submit())).toMatchObject({
			code: "conflict.claim_lost",
			details: { reason: "superseded" },
		});
		expect([...t.runtime.claims.values()]).toMatchObject([
			{ holder: second.token, record: { state: "held", generation: 2 } },
		]);
		expect(value(await t.submit({ holder: second }))).toMatchObject({
			opened: false,
			execution: { id: "ATL-42-e1", state: "submitted" },
		});
	});

	it("ends when it was granted after the write began", async () => {
		const t = atlas();
		value(await t.start());
		await t.killedSubmit();
		const [key, claim] = [...t.runtime.claims][0] ?? [];
		if (key === undefined || claim === undefined) throw new Error("no claim");
		const record = { ...claim.record, claimedAt: "2026-12-28T10:00:00.001Z", actor: "sam" };
		t.runtime.claims.set(key, { record, holder: SAM.token });
		expect(
			error(
				await t.api
					.renewClaim({ scope: { cwd: ROOT }, ref: "ATL-42", holder: SAM })
					.then(() => t.submit({ holder: SAM })),
			),
		).toMatchObject({
			code: "conflict.claim_lost",
			details: { reason: "reset" },
		});
	});
});
