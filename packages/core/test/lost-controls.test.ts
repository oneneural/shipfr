import type { ClaimHolder, ControlOutcome, Outcome, ShipfrError } from "@shipfr/contracts";
import { controlAckSealMessage } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryGit,
	MemoryRegistry,
	memoryPorts,
	resealedAs,
	uid,
} from "./memory-ports.ts";

// SHIP-749, ADR 0030's amendment: the runtime store records each cancel, retry and answer given here, and the start a
// retry's key opened. A control asks until it is answered here, and a retry never starts twice, whatever its files do.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const A: ClaimHolder = { token: "a".repeat(43), actor: "dana", agent: "claude-1", via: "mcp" };
const B: ClaimHolder = { token: "b".repeat(43), actor: "dana", agent: "claude-2", via: "mcp" };
const HERDR = { name: "herdr", controls: ["cancel", "retry"] } as const;
const DANA = { actor: "dana", via: "web" };
const RUNNER = { actor: "claude-1", via: "mcp claude-code" };
const E1 = "ATL-42-e1";
const C1 = "ATL-42-e1-c1";

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected a failure, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

async function atlas({ git = false } = {}) {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.issue(ROOT, "ATL-42-login.md", issueText(42));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	ports.locks.queue = true;
	const tree = git ? ports.git.add(ROOT, `${ROOT}/.git`) : null;
	let now = Date.parse("2026-12-07T10:40:00.000Z");
	let next = 0x901;
	const api = createShipfr({
		...ports,
		clock: { now: () => new Date(now) },
		ids: { uuid: () => uid(next++) },
	});
	const files = (kind: "controls" | "executions"): Map<string, Uint8Array | string> =>
		content[kind].get(ROOT) ?? new Map();
	const t = {
		tree,
		ports,
		content,
		api,
		tick: (ms = 1000) => {
			now += ms;
		},
		start: (holder: ClaimHolder, key?: string) =>
			api.startExecution({
				scope,
				ref: "ATL-42",
				holder,
				runner: HERDR,
				...(key === undefined ? {} : { dispatch_key: key }),
			}),
		release: async (holder: ClaimHolder) =>
			value(await api.releaseClaim({ scope, ref: "ATL-42", holder })),
		cancel: async () =>
			value(await api.cancelExecution({ scope, ref: E1, reason: "Port clash", author: DANA }))
				.control.id,
		retry: async (ref = E1) =>
			value(await api.retryExecution({ scope, ref, reason: "Port clash", author: DANA })).control
				.id,
		ack: (id: string, outcome: ControlOutcome) =>
			api.ackControl({
				scope,
				id,
				outcome,
				reason: "It runs",
				author: outcome === "withdrawn" ? DANA : RUNNER,
			}),
		show: async (id = C1) => value(await api.showControl({ scope, id })).control,
		list: async () => value(await api.listControls({ scope })).controls,
		listed: async () => (await t.list()).map((one) => `${one.id} ${one.state}`),
		groups: async () => {
			const { runner } = value(await api.listControls({ scope, runner: "herdr" }));
			if (runner === undefined) throw new Error("no runner groups");
			return {
				answer: runner.to_answer.map((one) => one.id),
				start: runner.to_start.map((one) => one.control.id),
			};
		},
		heard: async (holder: ClaimHolder = A) => {
			const renewed = await api.renewClaim({ scope, ref: "ATL-42", holder });
			if (!renewed.ok) throw new Error(JSON.stringify(renewed.error));
			return renewed.warnings.filter((one) => one.code.startsWith("execution.control_"));
		},
		lose: (kind: "controls" | "executions", id: string) => {
			expect(files(kind).delete(`${id}.md`)).toBe(true);
		},
		put: (id: string, text: string) => {
			content.controlFile(ROOT, `${id}.md`, text);
		},
		text: (id: string) => content.controlText(ROOT, `${id}.md`),
		names: (kind: "controls" | "executions") => [...files(kind).keys()].sort(),
	};
	value(await t.start(A));
	return t;
}

describe("a person's cancel when the agent runs under their login name", () => {
	const S1 = "019b3fa1-2ce8-7000-8000-000000000a01";
	const CLAUDE = { actor: "dana", via: "mcp claude-code", agent: "claude-1", session: S1 };
	const withdraw = (
		t: Awaited<ReturnType<typeof atlas>>,
		author: { readonly actor: string; readonly via: string; readonly agent?: string },
	) => t.api.ackControl({ scope, id: C1, outcome: "withdrawn", author });
	const cancelAs = async (t: Awaited<ReturnType<typeof atlas>>, via: string) =>
		value(await t.api.cancelExecution({ scope, ref: E1, author: { actor: "dana", via } }));

	it.each(["web", "terminal", "cli"])(
		"isn't the agent's to withdraw, given via %s",
		async (via) => {
			const t = await atlas();
			await cancelAs(t, via);
			const { agent: _agent, ...noProfile } = CLAUDE;
			const shell = via === "cli" ? [] : [{ actor: "dana", via: "cli" }];
			for (const author of [CLAUDE, noProfile, ...shell]) {
				const refused = error(await withdraw(t, author));
				expect(refused.code).toBe("control.person_required");
				expect(refused.hint).toContain("in a terminal");
			}
			expect(t.names("controls")).toStrictEqual([`${C1}.md`]);
			expect(await t.show()).toMatchObject({ state: "pending", ack: null });
			expect(await t.heard()).toHaveLength(1);
			// The person takes it back, wherever they gave it.
			value(await withdraw(t, { actor: "dana", via: "terminal" }));
			expect((await t.show()).state).toBe("withdrawn");
		},
	);

	it("is an agent's own to withdraw when that agent asked, also in a new session", async () => {
		const t = await atlas();
		value(await t.api.cancelExecution({ scope, ref: E1, author: CLAUDE }));
		expect(error(await withdraw(t, { ...CLAUDE, agent: "claude-2" })).code).toBe(
			"control.person_required",
		);
		value(await withdraw(t, { ...CLAUDE, session: S1.replace("a01", "a02") } as typeof CLAUDE));
		expect(await t.show()).toMatchObject({ state: "withdrawn", ack: { counts: true } });
	});

	/** The person's control with the withdrawal an earlier release took from the agent, in its file and in the record. */
	const withdrawnBefore = async (kind: "cancel" | "retry" = "cancel") => {
		const t = await atlas();
		if (kind === "cancel") await cancelAs(t, "cli");
		else {
			value(await t.api.retryExecution({ scope, ref: E1, author: { actor: "dana", via: "cli" } }));
		}
		value(await withdraw(t, { actor: "dana", via: "terminal" }));
		const older = await resealedAs(
			t.ports.seals,
			t.text(`${C1}-ack`),
			CLAUDE,
			controlAckSealMessage,
		);
		t.put(`${C1}-ack`, older);
		for (const [uid, row] of t.ports.runtime.answers) {
			t.ports.runtime.answers.set(uid, { ...row, agent: "claude-1", via: "mcp claude-code" });
		}
		return { ...t, older };
	};

	it("stands again when an earlier release let the agent withdraw it, and the attempt runs", async () => {
		const t = await withdrawnBefore();
		const read = await t.show();
		expect(read).toMatchObject({
			state: "pending",
			ack: { outcome: "withdrawn", counts: false, actor: "dana", agent: "claude-1" },
		});
		expect(read.ack?.diagnostics.map((one) => one.code)).toStrictEqual(["control.ack_ignored"]);
		const [warning] = await t.heard();
		expect(warning).toMatchObject({ code: "execution.control_pending", details: { id: C1 } });
		// Its name is taken, so an acknowledgement would be refused: the agent is told to stop and release with it.
		expect(warning?.message).not.toContain(`Acknowledge ${C1}`);
		expect(warning?.message).toContain(`release with control ${C1}`);
		expect(t.text(`${C1}-ack`)).toBe(t.older);
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A, control: C1 }));
		expect((await t.show()).state).toBe("done");
	});

	it("names the file in the way, to the agent and to the person", async () => {
		const t = await withdrawnBefore();
		for (const author of [CLAUDE, { actor: "dana", via: "web" }]) {
			const refused = error(await withdraw(t, author));
			expect(refused.code).toBe("control.acknowledged");
			expect(refused.message).toContain(`.shipfr/controls/${C1}-ack.md`);
			expect(refused.hint).toContain(`move .shipfr/controls/${C1}-ack.md out of its folder`);
		}
	});

	it("stays withdrawn when it is a retry, so an update never starts an agent", async () => {
		const t = await withdrawnBefore("retry");
		const stays = { state: "withdrawn", ack: { counts: true, agent: "claude-1" } };
		expect(await t.show()).toMatchObject(stays);
		expect(await t.heard()).toStrictEqual([]);
		// The record alone says so too, and once the attempt ended.
		t.lose("controls", `${C1}-ack`);
		expect(await t.show()).toMatchObject(stays);
		t.tick();
		await t.release(A);
		expect(await t.show()).toMatchObject(stays);
	});

	it("can be answered once that withdrawal's file is removed, whatever the record says", async () => {
		const t = await withdrawnBefore();
		t.lose("controls", `${C1}-ack`);
		expect(await t.show()).toMatchObject({ state: "pending", ack: null });
		value(await withdraw(t, { actor: "dana", via: "web" }));
		expect((await t.show()).state).toBe("withdrawn");
		// The person's is the answer now, also without its file.
		t.lose("controls", `${C1}-ack`);
		expect(await t.show()).toMatchObject({ state: "withdrawn", ack: { via: "web", counts: true } });
	});

	it("is over when the attempt ended since", async () => {
		const t = await withdrawnBefore();
		t.tick();
		await t.release(A);
		expect(await t.show()).toMatchObject({ state: "done", over: true });
	});
});

describe("a control given here whose file is gone", () => {
	it("asks until it is answered; the answer is a file, and the control's is not put back", async () => {
		const t = await atlas();
		await t.cancel();
		t.lose("controls", C1);
		const lost = await t.show();
		expect(lost).toMatchObject({
			state: "pending",
			actor: "dana",
			via: "web",
			reason: null,
			from_file: null,
			unverified: null,
			missing: "missing",
			valid: true,
			ack: null,
		});
		expect(lost.diagnostics).toStrictEqual([
			{
				code: "control.missing",
				severity: "warning",
				message:
					"dana asked for this cancel on this machine, and the file of that control is missing here, so ShipFR can't say why. It still asks until it is answered. If it isn't wanted any more, withdraw it: `shipfr control ack ATL-42-e1-c1 --withdraw` in a terminal.",
			},
		]);
		expect(await t.groups()).toStrictEqual({ answer: [C1], start: [] });
		expect(value(await t.ack(C1, "accepted")).control).toMatchObject({
			state: "accepted",
			ack: { outcome: "accepted", counts: true },
		});
		expect(t.names("controls")).toStrictEqual([`${C1}-ack.md`]);
		expect(await t.heard()).toStrictEqual([]);
		expect((await t.show()).diagnostics[0]?.message).toContain(
			"It was accepted, so it is over once the attempt ends.",
		);
		expect(error(await t.ack(C1, "refused")).code).toBe("control.acknowledged");
		// The release that answers it still can.
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A, control: C1 }));
		expect(await t.show()).toMatchObject({ state: "done", diagnostics: [] });
		expect(await t.listed()).toStrictEqual([]);
	});

	it("is ended for good by the withdrawal its warning names, also when that file goes too", async () => {
		const t = await atlas();
		await t.cancel();
		t.lose("controls", C1);
		value(await t.ack(C1, "withdrawn"));
		t.lose("controls", `${C1}-ack`);
		expect(await t.show()).toMatchObject({
			state: "withdrawn",
			diagnostics: [],
			ack: { outcome: "withdrawn", counts: true, missing: "missing", body: null, actor: "dana" },
		});
		expect(await t.listed()).toStrictEqual([]);
		expect(await t.heard()).toStrictEqual([]);
		expect(await t.groups()).toStrictEqual({ answer: [], start: [] });
	});

	it("says who asked and that its file was altered, and nothing of what that file says", async () => {
		const t = await atlas();
		await t.cancel();
		t.put(C1, t.text(C1).replace("Port clash", "MADE UP").replace('"dana"', '"MADE UP"'));
		const heard = await t.heard();
		expect(heard).toMatchObject([
			{
				code: "execution.control_pending",
				message: `dana asked to cancel ${E1} (${C1}); the file of that cancel has been altered, so ShipFR can't say why, and it counts all the same. Acknowledge ${C1}: accepted, then stop, then release with control ${C1}; or refused, with a reason.`,
				details: { id: C1, reason: "", actor: "dana", missing: "altered" },
			},
		]);
		expect(JSON.stringify(heard)).not.toContain("MADE UP");
		const shown = await t.show();
		expect(shown).toMatchObject({
			actor: "dana",
			reason: null,
			missing: "altered",
			from_file: { actor: "MADE UP", text: "MADE UP" },
		});
		expect(JSON.stringify({ ...shown, from_file: null })).not.toContain("MADE UP");
		expect(await t.listed()).toStrictEqual([`${C1} pending`]);
	});

	it("counts as it was given again when its file comes back", async () => {
		const t = await atlas();
		await t.cancel();
		const text = t.text(C1);
		t.lose("controls", C1);
		t.put(C1, text);
		expect(await t.show()).toMatchObject({ reason: "Port clash", diagnostics: [] });
		expect("missing" in (await t.show())).toBe(false);
	});

	it("keeps its number: the next one has the next", async () => {
		const t = await atlas();
		await t.cancel();
		value(await t.ack(C1, "withdrawn"));
		t.lose("controls", C1);
		t.lose("controls", `${C1}-ack`);
		expect(await t.cancel()).toBe(`${E1}-c2`);
		t.lose("controls", `${E1}-c2`);
		expect(error(await t.api.cancelExecution({ scope, ref: E1, author: DANA }))).toMatchObject({
			code: "conflict.control_pending",
			details: { id: `${E1}-c2` },
		});
	});

	it("is found by its UID too, and an answer to a copy of it answers only the copy", async () => {
		const t = await atlas();
		await t.cancel();
		const { uid: given } = await t.show();
		t.put(`${E1}-c5`, t.text(C1));
		value(await t.ack(`${E1}-c5`, "withdrawn"));
		t.lose("controls", `${E1}-c5-ack`);
		expect((await t.listed()).sort()).toStrictEqual([`${C1} pending`, `${E1}-c5 withdrawn`]);
		t.lose("controls", C1);
		// Now the copy is the only file that is dana's cancel, so it holds it: nothing is asked twice.
		expect(await t.listed()).toStrictEqual([`${C1} pending`]);
		t.lose("controls", `${E1}-c5`);
		expect(await t.show(given ?? "")).toMatchObject({ id: C1, state: "pending" });
	});

	it("isn't invented by a file from elsewhere: one this machine never gave stays unverified", async () => {
		const t = await atlas();
		await t.cancel();
		const forged = t
			.text(C1)
			.replaceAll(C1, `${E1}-c2`)
			.replace((await t.show()).uid ?? "", uid(0xabc));
		t.put(`${E1}-c2`, forged);
		expect((await t.listed()).sort()).toStrictEqual([`${C1} pending`, `${E1}-c2 unverified`]);
		t.lose("controls", `${E1}-c2`);
		expect(await t.listed()).toStrictEqual([`${C1} pending`]);
	});
});

describe("an edited copy of a control given here", () => {
	it("goes by its file's name: dismissing it never ends the first", async () => {
		const t = await atlas();
		await t.cancel();
		t.put(`${E1}-c5`, t.text(C1).replace("Port clash", "MADE UP"));
		expect((await t.listed()).sort()).toStrictEqual([`${C1} pending`, `${E1}-c5 unverified`]);
		value(await t.ack(`${E1}-c5`, "withdrawn"));
		expect((await t.listed()).sort()).toStrictEqual([`${C1} pending`, `${E1}-c5 withdrawn`]);
		t.lose("controls", C1);
		expect((await t.show()).state).toBe("pending");
		expect((await t.heard()).map((one) => one.code)).toStrictEqual(["execution.control_pending"]);
	});
});

describe("a retry that was started", () => {
	/** A retry of ATL-42-e1, accepted, and the attempt its key started, by another session. */
	async function started() {
		const t = await atlas();
		await t.retry();
		value(await t.ack(C1, "accepted"));
		await t.release(A);
		t.tick();
		expect(await t.groups()).toStrictEqual({ answer: [], start: [C1] });
		expect(value(await t.start(B, C1)).execution.id).toBe("ATL-42-e2");
		return t;
	}

	it.each([
		["the attempt's file is pruned", ["ATL-42-e2"], []],
		["both files are gone", ["ATL-42-e2"], [C1]],
		["every file is gone, as on another branch", ["ATL-42-e1", "ATL-42-e2"], [C1, `${C1}-ack`]],
	] as const)("is never offered again when %s", async (_, attempts, controls) => {
		const t = await started();
		await t.release(B);
		for (const id of attempts) t.lose("executions", id);
		for (const id of controls) t.lose("controls", id);
		expect(await t.groups()).toStrictEqual({ answer: [], start: [] });
		expect(await t.show()).toMatchObject({ state: "done", over: true, retried_by: "ATL-42-e2" });
		const files = t.names("executions");
		const first = {
			claim: null,
			dispatched: true,
			execution: { id: "ATL-42-e2", state: "released", missing: "missing" },
		};
		for (const holder of [A, B]) {
			expect(value(await t.start(holder, C1))).toMatchObject(first);
		}
		const { claim, execution } = value(
			await t.api.nextIssue({ scope, claim: true, start: true, holder: B, dispatch_key: C1 }),
		);
		expect({ claim, ...execution }).toMatchObject(first);
		expect(t.names("executions")).toStrictEqual(files);
	});

	it("answers with its attempt while it runs, and its holder's next start makes the file again", async () => {
		const t = await started();
		t.lose("executions", "ATL-42-e2");
		for (const holder of [A, B]) {
			const again = value(await t.start(holder, C1));
			expect(again).toMatchObject({ dispatched: true, execution: { id: "ATL-42-e2" } });
			expect(again.claim?.actor ?? null).toBe(holder === B ? "dana" : null);
		}
		expect(t.names("executions")).not.toContain("ATL-42-e2.md");
		expect(value(await t.start(B)).execution.id).toBe("ATL-42-e2");
		expect(t.content.executionText(ROOT, "ATL-42-e2.md")).toContain(`dispatch_key: "${C1}"`);
	});

	it("before this record is judged by its file alone, and is offered again when that goes", async () => {
		const t = await started();
		// As a start through an older ShipFR leaves it.
		for (const [uid, one] of t.ports.runtime.starts) {
			if (one.dispatchKey === C1) t.ports.runtime.starts.delete(uid);
		}
		await t.release(B);
		expect(await t.groups()).toStrictEqual({ answer: [], start: [] });
		t.lose("executions", "ATL-42-e2");
		expect(await t.groups()).toStrictEqual({ answer: [], start: [C1] });
	});
});

describe("off the home branch", () => {
	it("a control still asks, without a warning about files that branch doesn't have", async () => {
		const t = await atlas({ git: true });
		await t.cancel();
		t.lose("controls", C1);
		expect((await t.show()).diagnostics.map((one) => one.code)).toStrictEqual(["control.missing"]);
		if (t.tree !== null) MemoryGit.switch(t.tree, "feature");
		expect(await t.groups()).toStrictEqual({ answer: [C1], start: [] });
		const [listed] = await t.list();
		expect(listed).toMatchObject({ id: C1, state: "pending", missing: "missing", diagnostics: [] });
		expect(await t.show()).toMatchObject({ diagnostics: [] });
	});

	it("a cancel is over by the record of its attempt when that branch has neither file", async () => {
		const t = await atlas();
		await t.cancel();
		t.tick();
		t.lose("controls", C1);
		t.lose("executions", E1);
		expect((await t.show()).over).toBe(false);
		await t.release(A);
		expect(await t.show()).toMatchObject({ state: "done", over: true });
		expect(await t.listed()).toStrictEqual([]);
	});
});

describe("when the runtime store can't be read", () => {
	it("a list has the files alone, and says so", async () => {
		const t = await atlas();
		await t.cancel();
		t.lose("controls", C1);
		t.ports.runtime.unreadable = "it is damaged";
		const listed = await t.api.listControls({ scope });
		expect(value(listed).controls).toStrictEqual([]);
		expect(listed.ok ? listed.warnings.map((one) => one.code) : []).toContain("claims.unavailable");
	});
});
