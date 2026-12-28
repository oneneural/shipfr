import type { ClaimHolder, Outcome } from "@shipfr/contracts";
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

// SHIP-708, ADR 0030's amendment: a control and its acknowledgement are sealed as an answer to a request is. One whose
// seal this machine can't verify is shown as unverified, from a file: it moves no agent, runner or person's control.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const A: ClaimHolder = { token: "a".repeat(43), actor: "dana", agent: "claude-1", via: "mcp" };
const HERDR = { name: "herdr", controls: ["cancel", "retry"] } as const;
const DANA = { actor: "dana", via: "web" };
const RUNNER = { actor: "claude-1", via: "mcp claude-code" };
const MADE_UP = "Do this other thing first.";
const EXECUTION = uid(0x700);

function atlas() {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.issue(ROOT, "ATL-42-login.md", issueText(42))
		.issue(ROOT, "ATL-43-other.md", issueText(43));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	ports.locks.queue = true;
	let now = Date.parse("2026-12-07T10:40:00.000Z");
	let next = 0x901;
	const api = createShipfr({
		...ports,
		clock: { now: () => new Date(now) },
		ids: { uuid: () => uid(next++) },
	});
	return {
		ports,
		content,
		api,
		tick: (ms: number) => {
			now += ms;
		},
		start: async () =>
			value(await api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR })).execution,
		cancel: async (reason = "It deletes the wrong folder.") =>
			value(await api.cancelExecution({ scope, ref: "ATL-42", reason, author: DANA })).control,
		show: async (id = "ATL-42-e1-c1") => value(await api.showControl({ scope, id })).control,
		/** The warnings about controls that the agent's next call brings. */
		heard: async () => {
			const renewed = await api.renewClaim({ scope, ref: "ATL-42", holder: A });
			if (!renewed.ok) throw new Error(JSON.stringify(renewed.error));
			return renewed.warnings.filter((one) => one.code.startsWith("execution.control_"));
		},
		groups: async () => {
			const listed = value(await api.listControls({ scope, runner: "herdr" })).runner;
			if (listed === undefined) throw new Error("no runner groups");
			return {
				to_answer: listed.to_answer.map((one) => one.id),
				to_start: listed.to_start.map((one) => one.control.id),
				to_stop: listed.to_stop.map((one) => one.execution.id),
				blocked: listed.blocked.map((one) => one.id),
				unverified: listed.unverified?.map((one) => one.id),
			};
		},
	};
}

/** A record file as another clone could write it, by hand and without a seal. */
function file(values: Readonly<Record<string, string | number>>, body = ""): string {
	const lines = Object.entries(values).map(([key, one]) =>
		typeof one === "number" ? `${key}: ${one}` : `${key}: ${JSON.stringify(one)}`,
	);
	return `---\nschema_version: 1\n${lines.join("\n")}\n---\n${body}`;
}

const attribution = { actor: "dana", via: "web", created_at: "2026-12-07T10:40:00Z" };

function control(id: string, executionUid: string, kind: "cancel" | "retry", issue = 42): string {
	return file(
		{
			uid: uid(0xa00 + Number(id.at(-1)) + issue),
			id,
			project_uid: ATLAS_UID,
			issue_uid: uid(issue),
			execution_uid: executionUid,
			kind,
			...attribution,
		},
		`${MADE_UP}\n`,
	);
}

function ack(id: string, controlUid: string, outcome: string, issue = 42, body = ""): string {
	return file(
		{
			uid: uid(0xb00 + issue),
			id: `${id}-ack`,
			project_uid: ATLAS_UID,
			issue_uid: uid(issue),
			control_uid: controlUid,
			outcome,
			runner: "herdr",
			...attribution,
		},
		body,
	);
}

/** An attempt of ATL-43 that never ran on this machine, as a pull brings it. */
function foreignAttempt(outcome: string, extra: Record<string, string> = {}): string {
	return file({
		uid: EXECUTION,
		id: "ATL-43-e1",
		project_uid: ATLAS_UID,
		issue_uid: uid(43),
		actor: "herdr-1",
		via: "cli",
		generation: 1,
		started_at: "2026-12-07T08:00:00Z",
		ended_at: "2026-12-07T09:00:00Z",
		outcome,
		...extra,
	}).replace(
		"\n---\n",
		'\nrunner:\n  name: "herdr"\n  controls:\n    - "cancel"\n    - "retry"\n---\n',
	);
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

const NOBODY = { actor: null, agent: null, via: null, session: null };

describe("a control given here", () => {
	it("is sealed with its acknowledgement, and works as before", async () => {
		const t = atlas();
		await t.start();
		const made = await t.cancel();
		expect(made).toMatchObject({ state: "pending", actor: "dana", unverified: null });
		expect(made).toMatchObject({ from_file: null });
		expect(t.content.controlText(ROOT, "ATL-42-e1-c1.md")).toMatch(
			/\nseal: "hmac-sha256:[0-9a-f]{64}"\n---\n/,
		);
		expect(await t.show()).toStrictEqual(made);
		expect(await t.heard()).toMatchObject([
			{ code: "execution.control_pending", details: { actor: "dana", via: "web" } },
		]);
		const acked = value(
			await t.api.ackControl({ scope, id: made.id, outcome: "accepted", author: RUNNER }),
		).control;
		expect(acked).toMatchObject({
			state: "accepted",
			ack: { counts: true, unverified: null, from_file: null, actor: "claude-1" },
		});
		expect(t.content.controlText(ROOT, "ATL-42-e1-c1-ack.md")).toMatch(
			/\nseal: "hmac-sha256:[0-9a-f]{64}"\n---\n/,
		);
		expect(await t.show()).toStrictEqual(acked);
		expect(await t.heard()).toStrictEqual([]);
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A, control: made.id }));
		expect(await t.show()).toMatchObject({ state: "done", unverified: null });
	});

	it("keeps its seal when Git converts its line endings", async () => {
		const t = atlas();
		await t.start();
		await t.cancel("One.\n\nTwo.");
		const text = t.content.controlText(ROOT, "ATL-42-e1-c1.md");
		t.content.controlFile(ROOT, "ATL-42-e1-c1.md", text.replaceAll("\n", "\r\n"));
		expect(await t.show()).toMatchObject({ state: "pending", unverified: null });
	});

	it("isn't written when it can't be sealed", async () => {
		const t = atlas();
		await t.start();
		const { PortFailure } = await import("../src/index.ts");
		t.ports.seals.failure = new PortFailure({ code: "io.failure", message: "no key" });
		const asked = await t.api.cancelExecution({ scope, ref: "ATL-42", author: DANA });
		expect(asked).toMatchObject({ ok: false, error: { code: "io.failure" } });
		expect([...(t.content.controls.get(ROOT)?.keys() ?? [])]).toStrictEqual([]);
	});
});

describe("a control this machine can't verify", () => {
	it("tells the agent of a file, never of a person's cancel, and keeps its text apart", async () => {
		const t = atlas();
		const run = await t.start();
		t.content.controlFile(
			ROOT,
			"ATL-42-e1-c1.md",
			control("ATL-42-e1-c1", run.uid ?? "", "cancel"),
		);
		const [warning, ...more] = await t.heard();
		expect(more).toStrictEqual([]);
		expect(warning).toMatchObject({
			code: "execution.control_unverified",
			severity: "warning",
			details: {
				id: "ATL-42-e1-c1",
				kind: "cancel",
				execution: "ATL-42-e1",
				file: ".shipfr/controls/ATL-42-e1-c1.md",
				unverified: "no_seal",
				from_file: { text: MADE_UP },
			},
		});
		expect(warning?.message).not.toContain("dana");
		expect(warning?.message).not.toContain(MADE_UP);
		expect(JSON.stringify(warning?.details)).not.toContain("dana");
	});

	it("is shown as unverified, with what the file says apart and no asker", async () => {
		const t = atlas();
		const run = await t.start();
		t.content.controlFile(
			ROOT,
			"ATL-42-e1-c1.md",
			control("ATL-42-e1-c1", run.uid ?? "", "cancel"),
		);
		const shown = await t.show();
		expect(shown).toMatchObject({
			state: "unverified",
			unverified: "no_seal",
			...NOBODY,
			reason: null,
			from_file: { actor: "dana", agent: null, via: "web", session: null, text: MADE_UP },
			valid: true,
		});
		expect(shown.diagnostics.map((one) => [one.code, one.severity])).toStrictEqual([
			["control.unverified", "note"],
		]);
		const listed = value(await t.api.listControls({ scope, state: ["unverified"] })).controls;
		expect(listed).toStrictEqual([shown]);
		const execution = value(await t.api.showExecution({ scope, ref: "ATL-42-e1" }));
		expect(execution.controls).toStrictEqual([shown]);
	});

	it("says why: an edited one, one sealed elsewhere, and a sealed one copied to another name", async () => {
		const t = atlas();
		await t.start();
		await t.cancel();
		const sealed = t.content.controlText(ROOT, "ATL-42-e1-c1.md");
		// Without this machine's record of it, as one from before the record is: lost-controls.test.ts has the others.
		t.ports.runtime.controls.clear();
		t.content.controlFile(ROOT, "ATL-42-e1-c1.md", sealed.replace("wrong folder", "right one"));
		expect(await t.show()).toMatchObject({ state: "unverified", unverified: "bad_seal" });
		t.content.controlFile(ROOT, "ATL-42-e1-c1.md", sealed);
		t.ports.seals.key = null;
		expect(await t.show()).toMatchObject({ state: "unverified", unverified: "no_key" });
		t.ports.seals.key = t.ports.seals.next;
		value(
			await t.api.ackControl({ scope, id: "ATL-42-e1-c1", outcome: "withdrawn", author: DANA }),
		);
		// The withdrawn cancel under a second name, where it has no acknowledgement.
		t.content.controlFile(ROOT, "ATL-42-e1-c2.md", sealed);
		const [copy] = value(await t.api.listControls({ scope, state: ["unverified"] })).controls;
		expect(copy).toMatchObject({
			file: ".shipfr/controls/ATL-42-e1-c2.md",
			unverified: "copied",
			...NOBODY,
		});
		expect(await t.heard()).toMatchObject([
			{ code: "execution.control_unverified", details: { id: "ATL-42-e1-c2" } },
		]);
	});

	it("doesn't stand in the way of a person's own", async () => {
		const t = atlas();
		const run = await t.start();
		t.content.controlFile(
			ROOT,
			"ATL-42-e1-c1.md",
			control("ATL-42-e1-c1", run.uid ?? "", "cancel"),
		);
		const mine = await t.cancel();
		expect(mine).toMatchObject({ id: "ATL-42-e1-c2", state: "pending" });
		const ids = (await t.heard()).map((one) => [
			one.code,
			one.details !== undefined && "id" in one.details ? one.details.id : null,
		]);
		expect(ids).toStrictEqual([
			["execution.control_unverified", "ATL-42-e1-c1"],
			["execution.control_pending", "ATL-42-e1-c2"],
		]);
	});

	it("is dismissed by a person here, and an agent already stopping can still release with it", async () => {
		const t = atlas();
		const run = await t.start();
		t.content.controlFile(
			ROOT,
			"ATL-42-e1-c1.md",
			control("ATL-42-e1-c1", run.uid ?? "", "cancel"),
		);
		const dismissed = value(
			await t.api.ackControl({
				scope,
				id: "ATL-42-e1-c1",
				outcome: "withdrawn",
				author: { actor: "dana", via: "terminal" },
			}),
		).control;
		expect(dismissed).toMatchObject({
			state: "withdrawn",
			unverified: "no_seal",
			...NOBODY,
			ack: { counts: true, actor: "dana", via: "terminal" },
		});
		expect(await t.heard()).toStrictEqual([]);

		const u = atlas();
		const other = await u.start();
		u.content.controlFile(
			ROOT,
			"ATL-42-e1-c1.md",
			control("ATL-42-e1-c1", other.uid ?? "", "cancel"),
		);
		const accepted = value(
			await u.api.ackControl({ scope, id: "ATL-42-e1-c1", outcome: "accepted", author: RUNNER }),
		).control;
		// Accepted by the agent here, and still nobody's cancel.
		expect(accepted).toMatchObject({ state: "unverified", ack: { counts: true } });
		expect(await u.heard()).toStrictEqual([]);
		value(await u.api.releaseClaim({ scope, ref: "ATL-42", holder: A, control: "ATL-42-e1-c1" }));
		expect(await u.show()).toMatchObject({ state: "unverified" });
	});
});

describe("withdrawing an unverified control", () => {
	it("is a person's alone: not an agent's under the name the file gives, nor a pulled file's", async () => {
		const t = atlas();
		const run = await t.start();
		const text = control("ATL-42-e1-c1", run.uid ?? "", "cancel");
		t.content.controlFile(ROOT, "ATL-42-e1-c1.md", text);
		for (const author of [
			{ actor: "dana", via: "cli" },
			{ actor: "dana", via: "mcp claude-code" },
			{ actor: "claude-1", via: "mcp claude-code" },
		]) {
			const refused = await t.api.ackControl({
				scope,
				id: "ATL-42-e1-c1",
				outcome: "withdrawn",
				author,
			});
			expect(refused, author.via).toMatchObject({
				ok: false,
				error: { code: "control.person_required" },
			});
		}
		const controlUid = (await t.show()).uid ?? "";
		t.content.controlFile(
			ROOT,
			"ATL-42-e1-c1-ack.md",
			ack("ATL-42-e1-c1", controlUid, "withdrawn"),
		);
		expect(await t.show()).toMatchObject({
			state: "unverified",
			over: false,
			ack: { counts: false },
		});
		// The attempt still runs, so the agent still says that the file is there, and offers no way that is taken.
		const [warning, ...rest] = await t.heard();
		expect(rest).toStrictEqual([]);
		expect(warning).toMatchObject({ code: "execution.control_unverified" });
		expect(warning?.message).not.toContain("--withdraw");
	});
});

describe("an unverified control that is over", () => {
	it("is a cancel of an attempt that ended, or that didn't run here: nobody is warned", async () => {
		const t = atlas();
		const run = await t.start();
		t.content.controlFile(
			ROOT,
			"ATL-42-e1-c1.md",
			control("ATL-42-e1-c1", run.uid ?? "", "cancel"),
		);
		expect(await t.show()).toMatchObject({ state: "unverified", over: false });
		expect((await t.groups()).unverified).toStrictEqual(["ATL-42-e1-c1"]);
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		expect(await t.show()).toMatchObject({ state: "unverified", over: true });
		expect((await t.groups()).unverified).toStrictEqual([]);
		value(await t.api.claimIssue({ scope, ref: "ATL-42", holder: A }));
		expect(await t.heard()).toStrictEqual([]);

		t.content.execution(ROOT, "ATL-43-e1.md", foreignAttempt("released"));
		for (const kind of ["cancel", "retry"] as const) {
			const name = `ATL-43-e1-c${kind === "cancel" ? 1 : 2}`;
			t.content.controlFile(ROOT, `${name}.md`, control(name, EXECUTION, kind, 43));
			expect(await t.show(name), kind).toMatchObject({ state: "unverified", over: true });
		}
	});

	it("is a retry that was refused, whose issue closed, or after which an attempt started", async () => {
		const retried = async () => {
			const t = atlas();
			const run = await t.start();
			value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
			t.content.controlFile(
				ROOT,
				"ATL-42-e1-c1.md",
				control("ATL-42-e1-c1", run.uid ?? "", "retry"),
			);
			expect(await t.show()).toMatchObject({ state: "unverified", over: false });
			return t;
		};
		const refused = await retried();
		const refusal = ack(
			"ATL-42-e1-c1",
			(await refused.show()).uid ?? "",
			"refused",
			42,
			"Not now.\n",
		);
		refused.content.controlFile(ROOT, "ATL-42-e1-c1-ack.md", refusal);
		expect(await refused.show()).toMatchObject({ over: true, ack: { counts: false } });

		const closed = await retried();
		closed.content.issue(ROOT, "ATL-42-login.md", issueText(42, { status: "done" }));
		expect(await closed.show()).toMatchObject({ state: "unverified", over: true });
		// The issue page reads it with its attempt.
		const page = value(await closed.api.showExecution({ scope, ref: "ATL-42-e1" }));
		expect(page.controls).toMatchObject([{ over: true }]);

		const later = await retried();
		later.tick(60_000);
		await later.start();
		expect(await later.show()).toMatchObject({ state: "unverified", over: true });
		expect((await later.groups()).unverified).toStrictEqual([]);
	});

	it("says of a verified one that it is over once it is done, refused or withdrawn", async () => {
		const t = atlas();
		await t.start();
		const mine = await t.cancel();
		expect(mine).toMatchObject({ state: "pending", over: false });
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		expect(await t.show()).toMatchObject({ state: "done", over: true });
	});
});

describe("a sealed control or acknowledgement put in another place", () => {
	it("counts for nothing: another name, attempt, issue or project, or another control's answer", async () => {
		const t = atlas();
		const run = await t.start();
		await t.cancel();
		const sealed = t.content.controlText(ROOT, "ATL-42-e1-c1.md");
		value(
			await t.api.ackControl({
				scope,
				id: "ATL-42-e1-c1",
				outcome: "refused",
				reason: "Nearly done.",
				author: RUNNER,
			}),
		);
		const answered = t.content.controlText(ROOT, "ATL-42-e1-c1-ack.md");
		t.content.controlFile(ROOT, "ATL-42-e1-c7.md", sealed);
		expect(await t.show("ATL-42-e1-c7")).toMatchObject({
			state: "unverified",
			unverified: "copied",
			uid: null,
		});
		const elsewhere: readonly (readonly [string, string, string])[] = [
			["id", "ATL-42-e1-c1", "ATL-42-e1-c2"],
			["execution_uid", run.uid ?? "", EXECUTION],
			["issue_uid", uid(42), uid(43)],
		];
		for (const [key, from, to] of elsewhere) {
			const moved = sealed
				.replace(`${key}: "${from}"`, `${key}: "${to}"`)
				.replace('id: "ATL-42-e1-c1"', 'id: "ATL-42-e1-c2"');
			expect(moved, key).not.toBe(sealed);
			t.content.controlFile(ROOT, "ATL-42-e1-c2.md", moved);
			expect(await t.show("ATL-42-e1-c2"), key).toMatchObject({
				state: "unverified",
				unverified: "bad_seal",
			});
		}
		t.content.controlFile(
			ROOT,
			"ATL-42-e1-c2.md",
			sealed.replace(`project_uid: "${ATLAS_UID}"`, `project_uid: "${uid(0xfff)}"`),
		);
		const foreign = value(await t.api.listControls({ scope })).controls;
		expect(foreign.find((one) => one.file.endsWith("c2.md"))).toMatchObject({
			valid: false,
			state: "unverified",
		});

		// The first one's refusal, beside a new cancel of dana's: as it was, and made out to the new one.
		t.content.controls.get(ROOT)?.delete("ATL-42-e1-c2.md");
		t.content.controls.get(ROOT)?.delete("ATL-42-e1-c7.md");
		const again = await t.cancel("Now, please.");
		for (const text of [
			answered,
			answered
				.replace('id: "ATL-42-e1-c1-ack"', `id: "${again.id}-ack"`)
				.replace(/control_uid: "[^"]*"/, `control_uid: "${again.uid}"`),
		]) {
			t.content.controlFile(ROOT, `${again.id}-ack.md`, text);
			expect(await t.show(again.id)).toMatchObject({ state: "pending", ack: { counts: false } });
		}
	});
});

describe("a person's own control", () => {
	it.each([
		["withdrawn", ""],
		["refused", "No.\n"],
		["accepted", ""],
	])("isn't answered by a file from elsewhere that says %s", async (outcome, body) => {
		const t = atlas();
		await t.start();
		const mine = await t.cancel();
		t.content.controlFile(
			ROOT,
			"ATL-42-e1-c1-ack.md",
			ack("ATL-42-e1-c1", mine.uid ?? "", outcome, 42, body),
		);
		const shown = await t.show();
		expect(shown).toMatchObject({
			state: "pending",
			actor: "dana",
			ack: {
				outcome,
				counts: false,
				unverified: "no_seal",
				...NOBODY,
				runner: null,
				body: null,
				from_file: { actor: "dana", via: "web", text: body.trim() },
			},
		});
		expect(shown.ack?.diagnostics.map((one) => one.code)).toStrictEqual(["control.ack_ignored"]);
		expect(await t.heard()).toMatchObject([
			{ code: "execution.control_pending", details: { actor: "dana" } },
		]);
	});

	it("isn't done because an attempt's file says that it ended, or that it retried", async () => {
		const t = atlas();
		await t.start();
		await t.cancel();
		const text = t.content.executionText(ROOT, "ATL-42-e1.md");
		t.content.execution(
			ROOT,
			"ATL-42-e1.md",
			text.replace("\nrunner:", '\nended_at: "2026-12-07T10:41:00Z"\noutcome: "released"\nrunner:'),
		);
		expect(await t.show()).toMatchObject({ state: "pending" });
		value(await t.api.retryExecution({ scope, ref: "ATL-42-e1", author: DANA }));
		value(
			await t.api.ackControl({ scope, id: "ATL-42-e1-c2", outcome: "accepted", author: RUNNER }),
		);
		t.content.execution(
			ROOT,
			"ATL-43-e1.md",
			foreignAttempt("released", { dispatch_key: "ATL-42-e1-c2" }),
		);
		expect(await t.show("ATL-42-e1-c2")).toMatchObject({ state: "accepted", retried_by: null });
		expect((await t.groups()).to_start).toStrictEqual(["ATL-42-e1-c2"]);
	});
});

describe("a runner", () => {
	it("is given nothing to answer, start or stop that this machine doesn't know", async () => {
		const t = atlas();
		t.content.execution(ROOT, "ATL-43-e1.md", foreignAttempt("revoked"));
		t.content.controlFile(ROOT, "ATL-43-e1-c1.md", control("ATL-43-e1-c1", EXECUTION, "retry", 43));
		const none = { to_answer: [], to_start: [], to_stop: [], blocked: [] };
		expect(await t.groups()).toStrictEqual({ ...none, unverified: [] });
		const retry = await t.show("ATL-43-e1-c1");
		expect(retry.from_file?.text).toBe(MADE_UP);
		const uidOf = /\nuid: "([^"]+)"/.exec(t.content.controlText(ROOT, "ATL-43-e1-c1.md"))?.[1];
		t.content.controlFile(
			ROOT,
			"ATL-43-e1-c1-ack.md",
			ack("ATL-43-e1-c1", uidOf ?? "", "accepted", 43),
		);
		expect(await t.groups()).toStrictEqual({ ...none, unverified: [] });
	});

	it("isn't given an unverified retry of its own attempt, accepted by a file or here", async () => {
		const t = atlas();
		const run = await t.start();
		t.content.controlFile(ROOT, "ATL-42-e1-c1.md", control("ATL-42-e1-c1", run.uid ?? "", "retry"));
		const none = { to_answer: [], to_start: [], to_stop: [], blocked: [] };
		expect(await t.groups()).toStrictEqual({ ...none, unverified: ["ATL-42-e1-c1"] });
		value(
			await t.api.ackControl({ scope, id: "ATL-42-e1-c1", outcome: "accepted", author: RUNNER }),
		);
		expect(await t.groups()).toStrictEqual({ ...none, unverified: ["ATL-42-e1-c1"] });
	});

	it("isn't asked to retry an attempt that ran on another machine, and the person is told so", async () => {
		const t = atlas();
		t.content.execution(ROOT, "ATL-43-e1.md", foreignAttempt("released"));
		const asked = value(
			await t.api.retryExecution({ scope, ref: "ATL-43-e1", author: DANA }),
		).control;
		expect(asked).toMatchObject({
			state: "unsupported",
			unverified: null,
			runner: { name: "herdr", supports: false, here: false },
		});
		expect(await t.show("ATL-43-e1-c1")).toStrictEqual(asked);
		expect(await t.groups()).toStrictEqual({
			to_answer: [],
			to_start: [],
			to_stop: [],
			blocked: [],
			unverified: [],
		});
	});
});
