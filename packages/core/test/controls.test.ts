import type { ClaimHolder, Outcome, ShipfrError } from "@shipfr/contracts";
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
	uid,
} from "./memory-ports.ts";

// SHIP-335.4, ADR 0030: cancel and retry are control files in `.shipfr/controls/`, answered by an acknowledgement file
// beside each, first answer winning by name. States are derived on read; ShipFR never touches a process.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const A: ClaimHolder = { token: "a".repeat(43), actor: "dana", via: "cli" };
const HERDR = { name: "herdr", controls: ["cancel", "retry"] } as const;
const ASKER = { actor: "lee", via: "web" };
const RUNNER = { actor: "claude-2", via: "mcp claude-code" };

function atlas(content = seeded()) {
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
		api,
		content,
		tick: (ms: number) => {
			now += ms;
		},
		controls: () => [...(content.controls.get(ROOT)?.keys() ?? [])].sort(),
		control: (name: string) => content.controlText(ROOT, name),
		execution: (name: string) => content.executionText(ROOT, name),
	};
}

function seeded(): MemoryContent {
	return new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.issue(ROOT, "ATL-42-login.md", issueText(42))
		.issue(ROOT, "ATL-43-other.md", issueText(43));
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected a failure, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

/** A file's seal: what it covers is tested in control-seals.test.ts. */
function sealOf(text: string): string {
	return /\nseal: "(hmac-sha256:[0-9a-f]{64})"\n/.exec(text)?.[1] ?? "no seal";
}

describe("cancel and retry write control files (SHIP-335.4)", () => {
	it("writes a cancel exactly as ADR 0030 shows, pending for a runner that lists it", async () => {
		const t = atlas();
		const started = value(
			await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }),
		);
		const made = value(
			await t.api.cancelExecution({
				scope,
				ref: "ATL-42-e1",
				reason: "The tests hang on the port clash.",
				author: ASKER,
			}),
		);
		expect(made.control).toMatchObject({
			id: "ATL-42-e1-c1",
			file: ".shipfr/controls/ATL-42-e1-c1.md",
			issue: { id: "ATL-42" },
			execution: { id: "ATL-42-e1", uid: started.execution.uid },
			kind: "cancel",
			state: "pending",
			runner: { name: "herdr", supports: true },
			reason: "The tests hang on the port clash.",
			ack: null,
		});
		const text = t.control("ATL-42-e1-c1.md");
		expect(text).toBe(
			[
				"---",
				"schema_version: 1",
				`uid: "${made.control.uid}"`,
				'id: "ATL-42-e1-c1"',
				`project_uid: "${ATLAS_UID}"`,
				`issue_uid: "${made.issue.uid}"`,
				`execution_uid: "${started.execution.uid}"`,
				"kind: cancel",
				'actor: "lee"',
				'via: "web"',
				'created_at: "2026-12-07T10:40:00Z"',
				`seal: "${sealOf(text)}"`,
				"---",
				"The tests hang on the port clash.",
				"",
			].join("\n"),
		);
		expect(t.content.controlWrites).toStrictEqual([{ name: "ATL-42-e1-c1.md", locked: true }]);
		expect(t.ports.events.changes.at(-1)).toMatchObject({
			kind: "control.created",
			issue: { id: "ATL-42", file: "ATL-42-login.md" },
			control: { id: "ATL-42-e1-c1", file: ".shipfr/controls/ATL-42-e1-c1.md", state: "pending" },
		});
		// The execution file is never touched.
		expect(t.execution("ATL-42-e1.md")).not.toContain("ATL-42-e1-c1");
	});

	it("shows a control the runner doesn't list, or an attempt without a runner, as unsupported at once", async () => {
		const t = atlas();
		value(
			await t.api.startExecution({
				scope,
				ref: "ATL-42",
				holder: A,
				runner: { name: "herdr", controls: ["retry"] },
			}),
		);
		const cancel = value(
			await t.api.cancelExecution({ scope, ref: "ATL-42", author: ASKER }),
		).control;
		expect(cancel).toMatchObject({
			state: "unsupported",
			runner: { name: "herdr", supports: false },
		});
		const plain = atlas();
		value(await plain.api.startExecution({ scope, ref: "ATL-42", holder: A }));
		const retry = value(
			await plain.api.retryExecution({ scope, ref: "ATL-42-e1", author: ASKER }),
		).control;
		expect(retry).toMatchObject({ id: "ATL-42-e1-c1", state: "unsupported", runner: null });
	});

	it("shows a cancel then a release as done, with the control in the Ended entry", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await t.api.cancelExecution({ scope, ref: "ATL-42", author: ASKER }));
		t.tick(1_000);
		const acked = value(
			await t.api.ackControl({
				scope,
				id: "atl-42-e1-c1",
				outcome: "accepted",
				runner: "herdr",
				author: RUNNER,
			}),
		);
		expect(acked.control).toMatchObject({
			state: "accepted",
			ack: { id: "ATL-42-e1-c1-ack", outcome: "accepted", runner: "herdr", counts: true },
		});
		t.tick(1_000);
		const released = value(
			await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A, control: "ATL-42-e1-c1" }),
		);
		expect(released.execution).toMatchObject({ change: "ended" });
		expect(t.execution("ATL-42-e1.md")).toContain(
			"## Ended\n\n- At: 2026-12-07T10:40:02Z\n- Reason: released\n- Control: ATL-42-e1-c1\n",
		);
		const shown = value(await t.api.showControl({ scope, id: "ATL-42-e1-c1" }));
		expect(shown.control.state).toBe("done");
		// Without an acknowledgement, a cancel whose attempt ended is done too.
		const u = atlas();
		value(await u.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await u.api.cancelExecution({ scope, ref: "ATL-42", author: ASKER }));
		u.tick(1_000);
		value(await u.api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		expect(value(await u.api.showControl({ scope, id: "ATL-42-e1-c1" })).control.state).toBe(
			"done",
		);
	});

	it("shows a retry then a start keyed by its ID as done, the earlier attempt kept", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		const retry = value(
			await t.api.retryExecution({
				scope,
				ref: "ATL-42-e1",
				reason: "Start from main.",
				author: ASKER,
			}),
		).control;
		expect(retry).toMatchObject({ kind: "retry", state: "pending", retried_by: null });
		value(await t.api.ackControl({ scope, id: retry.id, outcome: "accepted", author: RUNNER }));
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		const next = value(
			await t.api.startExecution({
				scope,
				ref: "ATL-42",
				holder: A,
				runner: HERDR,
				dispatch_key: retry.id,
				retry_of: "ATL-42-e1",
			}),
		);
		expect(next.execution).toMatchObject({ id: "ATL-42-e2", dispatch_key: "ATL-42-e1-c1" });
		const shown = value(await t.api.showControl({ scope, id: retry.id })).control;
		expect(shown).toMatchObject({ state: "done", retried_by: "ATL-42-e2" });
		const attempts = value(await t.api.listExecutions({ scope, issue: "ATL-42" }));
		expect(attempts.executions.map((one) => one.id).sort()).toStrictEqual([
			"ATL-42-e1",
			"ATL-42-e2",
		]);
		// A runner that sees the accepted retry twice starts it once.
		const again = value(
			await t.api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: retry.id }),
		);
		expect(again).toMatchObject({ dispatched: true, execution: { id: "ATL-42-e2" } });
	});
});

describe("acknowledgements (SHIP-335.4)", () => {
	it("writes the acknowledgement as ADR 0030 shows; the first wins and a second names it", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		const made = value(await t.api.retryExecution({ scope, ref: "ATL-42", author: ASKER })).control;
		t.tick(72_000);
		const acked = value(
			await t.api.ackControl({
				scope,
				id: made.id,
				outcome: "accepted",
				runner: "herdr",
				author: RUNNER,
			}),
		);
		const text = t.control("ATL-42-e1-c1-ack.md");
		expect(text).toBe(
			[
				"---",
				"schema_version: 1",
				`uid: "${acked.control.ack?.uid}"`,
				'id: "ATL-42-e1-c1-ack"',
				`project_uid: "${ATLAS_UID}"`,
				`issue_uid: "${made.issue.uid}"`,
				`control_uid: "${made.uid}"`,
				"outcome: accepted",
				'runner: "herdr"',
				'actor: "claude-2"',
				'via: "mcp claude-code"',
				'created_at: "2026-12-07T10:41:12Z"',
				`seal: "${sealOf(text)}"`,
				"---",
				"",
			].join("\n"),
		);
		expect(t.ports.events.changes.at(-1)).toMatchObject({
			kind: "control.acknowledged",
			control: {
				id: "ATL-42-e1-c1",
				uid: made.uid,
				file: ".shipfr/controls/ATL-42-e1-c1-ack.md",
				state: "accepted",
			},
		});
		const second = error(
			await t.api.ackControl({
				scope,
				id: made.id,
				outcome: "refused",
				reason: "Busy.",
				author: { actor: "other", via: "cli" },
			}),
		);
		expect(second).toMatchObject({
			code: "control.acknowledged",
			details: { id: "ATL-42-e1-c1", state: "accepted", ack: { actor: "claude-2" } },
		});
		expect(t.controls()).toStrictEqual(["ATL-42-e1-c1-ack.md", "ATL-42-e1-c1.md"]);
	});

	it("loses a race for the name to the acknowledgement that landed first", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		const made = value(
			await t.api.cancelExecution({ scope, ref: "ATL-42", author: ASKER }),
		).control;
		const first = value(
			await t.api.ackControl({ scope, id: made.id, outcome: "accepted", author: RUNNER }),
		);
		const text = t.control("ATL-42-e1-c1-ack.md");
		t.content.controls.get(ROOT)?.delete("ATL-42-e1-c1-ack.md");
		// Given elsewhere at the same moment: this machine has no record of it.
		t.ports.runtime.answers.clear();
		t.content.duringControlCreate = (root, name) => {
			if (name === "ATL-42-e1-c1-ack.md") t.content.controlFile(root, name, text);
		};
		const lost = error(
			await t.api.ackControl({
				scope,
				id: made.id,
				outcome: "refused",
				reason: "No.",
				author: { actor: "other", via: "cli" },
			}),
		);
		expect(lost).toMatchObject({ code: "control.acknowledged", details: { state: "accepted" } });
		expect(t.control("ATL-42-e1-c1-ack.md")).toBe(text);
		expect(first.control.state).toBe("accepted");
	});

	it("needs a reason to refuse, and the asker or a person to withdraw", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		const made = value(
			await t.api.cancelExecution({ scope, ref: "ATL-42", author: { actor: "bot", via: "cli" } }),
		).control;
		expect(
			error(await t.api.ackControl({ scope, id: made.id, outcome: "refused", author: RUNNER })),
		).toMatchObject({ code: "invalid_input", details: { field: "reason" } });
		expect(
			error(await t.api.ackControl({ scope, id: made.id, outcome: "withdrawn", author: RUNNER })),
		).toMatchObject({ code: "control.person_required" });
		expect(t.controls()).toStrictEqual(["ATL-42-e1-c1.md"]);
		const withdrawn = value(
			await t.api.ackControl({
				scope,
				id: made.id,
				outcome: "withdrawn",
				author: { actor: "bot", via: "cli" },
			}),
		);
		expect(withdrawn.control).toMatchObject({ state: "withdrawn", ack: { counts: true } });
		// Withdrawn, the attempt can be asked again: the next number.
		const again = value(await t.api.cancelExecution({ scope, ref: "ATL-42", author: ASKER }));
		expect(again.control.id).toBe("ATL-42-e1-c2");
	});

	it("doesn't count an acknowledgement file that breaks the rules", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		const made = value(
			await t.api.cancelExecution({ scope, ref: "ATL-42", author: ASKER }),
		).control;
		t.content.controlFile(
			ROOT,
			"ATL-42-e1-c1-ack.md",
			`---\nschema_version: 1\nuid: "${uid(0xabc)}"\nid: "ATL-42-e1-c1-ack"\nproject_uid: "${ATLAS_UID}"\nissue_uid: "${made.issue.uid}"\ncontrol_uid: "${made.uid}"\noutcome: refused\nactor: "x"\nvia: "cli"\ncreated_at: "2026-12-07T10:41:00Z"\n---\n`,
		);
		const shown = value(await t.api.showControl({ scope, id: made.id })).control;
		expect(shown).toMatchObject({ state: "pending", ack: { outcome: "refused", counts: false } });
		expect(shown.ack?.diagnostics.map((one) => one.code)).toContain("control.ack_ignored");
		expect(
			error(await t.api.ackControl({ scope, id: made.id, outcome: "accepted", author: RUNNER }))
				.code,
		).toBe("control.acknowledged");
	});
});

describe("refusals, lists and resends (SHIP-335.4)", () => {
	it("refuses a cancel of an ended attempt, a second open one, and an unknown attempt or control", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		const first = value(await t.api.cancelExecution({ scope, ref: "ATL-42", author: ASKER }));
		expect(
			error(await t.api.cancelExecution({ scope, ref: "ATL-42-e1", author: ASKER })),
		).toMatchObject({
			code: "conflict.control_pending",
			details: { id: first.control.id, state: "pending" },
		});
		// A retry beside the pending cancel is another kind: allowed.
		value(await t.api.retryExecution({ scope, ref: "ATL-42-e1", author: ASKER }));
		value(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		expect(
			error(await t.api.cancelExecution({ scope, ref: "ATL-42-e1", author: ASKER })).code,
		).toBe("execution.ended");
		expect(
			error(await t.api.cancelExecution({ scope, ref: "ATL-42-e9", author: ASKER })).code,
		).toBe("not_found.execution");
		expect(error(await t.api.cancelExecution({ scope, ref: "ATL-43", author: ASKER })).code).toBe(
			"not_found.execution",
		);
		expect(error(await t.api.showControl({ scope, id: "ATL-42-e1-c9" })).code).toBe(
			"not_found.control",
		);
		expect(error(await t.api.showControl({ scope, id: "nope" })).code).toBe("invalid_input");
		expect(
			error(
				await t.api.ackControl({ scope, id: "ATL-42-e1-c9", outcome: "accepted", author: RUNNER }),
			).code,
		).toBe("not_found.control");
	});

	it("lists a project's controls newest first, by issue, attempt and state", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await t.api.startExecution({ scope, ref: "ATL-43", holder: A }));
		value(await t.api.cancelExecution({ scope, ref: "ATL-42", author: ASKER }));
		t.tick(1_000);
		value(await t.api.retryExecution({ scope, ref: "ATL-43", author: ASKER }));
		const all = value(await t.api.listControls({ scope }));
		expect(all.controls.map((one) => [one.id, one.state])).toStrictEqual([
			["ATL-43-e1-c1", "unsupported"],
			["ATL-42-e1-c1", "pending"],
		]);
		const byIssue = value(await t.api.listControls({ scope, issue: "atl-42" }));
		expect(byIssue.controls.map((one) => one.id)).toStrictEqual(["ATL-42-e1-c1"]);
		const byAttempt = value(await t.api.listControls({ scope, execution: "ATL-43-e1" }));
		expect(byAttempt.controls.map((one) => one.id)).toStrictEqual(["ATL-43-e1-c1"]);
		const pending = value(await t.api.listControls({ scope, state: ["pending"] }));
		expect(pending.controls.map((one) => one.id)).toStrictEqual(["ATL-42-e1-c1"]);
		expect(error(await t.api.listControls({ scope, state: ["late" as "pending"] })).code).toBe(
			"invalid_input",
		);
	});

	it("returns a resend's first answer with the same idempotency key, and numbers again on a lost race", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		const key = "0a6b8f1e-9c4d-4e1a-8f00-000000000001";
		const first = value(
			await t.api.cancelExecution({ scope, ref: "ATL-42", author: ASKER, idempotency_key: key }),
		);
		const again = value(
			await t.api.cancelExecution({ scope, ref: "ATL-42", author: ASKER, idempotency_key: key }),
		);
		expect(again.control.id).toBe(first.control.id);
		expect(t.controls()).toStrictEqual(["ATL-42-e1-c1.md"]);
		// Another program takes c1's name while ShipFR creates it: the retry is numbered again, as c2.
		const u = atlas();
		value(await u.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		const tried: string[] = [];
		u.content.duringControlCreate = (root, name) => {
			tried.push(name);
			if (name === "ATL-42-e1-c1.md") u.content.controlFile(root, name, "taken");
		};
		const made = value(await u.api.retryExecution({ scope, ref: "ATL-42", author: ASKER }));
		expect(tried).toStrictEqual(["ATL-42-e1-c1.md", "ATL-42-e1-c2.md"]);
		expect(made.control).toMatchObject({ id: "ATL-42-e1-c2", kind: "retry" });
		expect(u.control("ATL-42-e1-c1.md")).toBe("taken");
		expect(u.control("ATL-42-e1-c2.md")).toContain('id: "ATL-42-e1-c2"');
		expect(u.content.controlWrites.map((write) => write.name)).toStrictEqual(["ATL-42-e1-c2.md"]);
	});

	it("gives up with conflict.control_exists when every name it numbers is taken while it creates it", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		const tried: string[] = [];
		t.content.duringControlCreate = (root, name) => {
			tried.push(name);
			t.content.controlFile(root, name, "taken");
		};
		const refused = error(await t.api.cancelExecution({ scope, ref: "ATL-42", author: ASKER }));
		expect(refused).toMatchObject({
			code: "conflict.control_exists",
			details: { file: ".shipfr/controls/ATL-42-e1-c3.md" },
		});
		expect(tried).toStrictEqual(["ATL-42-e1-c1.md", "ATL-42-e1-c2.md", "ATL-42-e1-c3.md"]);
		expect(t.content.controlWrites).toStrictEqual([]);
		expect(t.ports.events.changes.some((change) => change.kind === "control.created")).toBe(false);
	});

	it("acknowledges a renamed control so that the answer counts, named from the control's id", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await t.api.cancelExecution({ scope, ref: "ATL-42", author: ASKER }));
		// Renamed by hand: the frontmatter id is still ATL-42-e1-c1.
		const files = t.content.controls.get(ROOT);
		const bytes = files?.get("ATL-42-e1-c1.md");
		if (files === undefined || bytes === undefined) throw new Error("no control");
		files.delete("ATL-42-e1-c1.md");
		files.set("atl-42-e1-c1.md", bytes);
		// Still the attempt's open cancel: a second is refused, naming it.
		expect(
			error(await t.api.cancelExecution({ scope, ref: "ATL-42", author: ASKER })),
		).toMatchObject({ code: "conflict.control_pending", details: { id: "ATL-42-e1-c1" } });
		const acked = value(
			await t.api.ackControl({
				scope,
				id: "ATL-42-e1-c1",
				outcome: "accepted",
				runner: "herdr",
				author: RUNNER,
			}),
		);
		expect(acked.control).toMatchObject({
			id: "ATL-42-e1-c1",
			state: "accepted",
			ack: { id: "ATL-42-e1-c1-ack", outcome: "accepted", counts: true },
		});
		expect(t.controls()).toStrictEqual(["atl-42-e1-c1-ack.md", "atl-42-e1-c1.md"]);
		expect(t.control("atl-42-e1-c1-ack.md")).toContain('id: "ATL-42-e1-c1-ack"');
		const shown = value(await t.api.showControl({ scope, id: "ATL-42-e1-c1" })).control;
		expect(shown).toMatchObject({ state: "accepted", ack: { counts: true } });
		expect(shown.ack?.diagnostics.map((d) => [d.code, d.severity])).toStrictEqual([
			["identity.file_name_mismatch", "warning"],
		]);
		// The list reads the renamed file as show does, by the attempt too.
		for (const filter of [{}, { execution: "ATL-42-e1" }, { issue: "ATL-42" }]) {
			const listed = value(await t.api.listControls({ scope, ...filter })).controls;
			expect(
				listed.map((one) => [one.id, one.file, one.state]),
				JSON.stringify(filter),
			).toStrictEqual([["ATL-42-e1-c1", ".shipfr/controls/atl-42-e1-c1.md", "accepted"]]);
		}
		// A second answer names the first, which counts.
		expect(
			error(
				await t.api.ackControl({
					scope,
					id: "ATL-42-e1-c1",
					outcome: "refused",
					reason: "No.",
					author: RUNNER,
				}),
			),
		).toMatchObject({ code: "control.acknowledged" });
	});

	it("refuses a release naming a control that was refused or withdrawn", async () => {
		for (const outcome of ["refused", "withdrawn"] as const) {
			const t = atlas();
			value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
			value(await t.api.cancelExecution({ scope, ref: "ATL-42", author: ASKER }));
			value(
				await t.api.ackControl({
					scope,
					id: "ATL-42-e1-c1",
					outcome,
					...(outcome === "refused" ? { reason: "Nearly done." } : {}),
					author: outcome === "refused" ? RUNNER : ASKER,
				}),
			);
			expect(
				error(
					await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A, control: "ATL-42-e1-c1" }),
				),
				outcome,
			).toMatchObject({
				code: "invalid_input",
				details: { field: "control", id: "ATL-42-e1-c1", outcome },
			});
			expect(value(await t.api.showIssue({ scope, ref: "ATL-42" })).claim, outcome).not.toBeNull();
		}
		// A retry still open is answered by a release, as a cancel is.
		const u = atlas();
		value(await u.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await u.api.retryExecution({ scope, ref: "ATL-42", author: ASKER }));
		value(await u.api.releaseClaim({ scope, ref: "ATL-42", holder: A, control: "ATL-42-e1-c1" }));
		expect(u.execution("ATL-42-e1.md")).toContain("- Control: ATL-42-e1-c1\n");
	});

	it("refuses a release naming a control on a paused project, and releases without one", async () => {
		const content = seeded();
		const ports = memoryPorts(
			content,
			new MemoryRegistry().with({
				uid: ATLAS_UID,
				path: ROOT,
				added_at: "2026-11-01T09:00:00Z",
				git: { common_dir: `${ROOT}/.git`, branch: "refs/heads/main" },
			}),
		);
		const main = ports.git.add(ROOT, `${ROOT}/.git`, "main");
		const api = createShipfr(ports);
		value(await api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await api.cancelExecution({ scope, ref: "ATL-42", author: ASKER }));
		MemoryGit.switch(main, "feature-x");
		const refused = error(
			await api.releaseClaim({ scope, ref: "ATL-42", holder: A, control: "ATL-42-e1-c1" }),
		);
		expect(refused).toMatchObject({
			code: "conflict.branch_switched",
			details: { field: "control" },
		});
		expect(refused.message).toContain("can't name one now");
		expect(value(await api.showIssue({ scope, ref: "ATL-42" })).claim).not.toBeNull();
		value(await api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		expect(value(await api.showIssue({ scope, ref: "ATL-42" })).claim).toBeNull();
	});

	it("refuses a cancel when the runtime store can't tell whether the attempt ended", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		t.ports.runtime.unreadable = "database is locked";
		expect(
			error(await t.api.cancelExecution({ scope, ref: "ATL-42-e1", author: ASKER })),
		).toMatchObject({
			code: "store.runtime_invalid",
			details: { execution: "ATL-42-e1" },
		});
		expect(t.controls()).toStrictEqual([]);
		// Once it can be read, the cancel is written.
		t.ports.runtime.unreadable = undefined;
		expect(
			value(await t.api.cancelExecution({ scope, ref: "ATL-42-e1", author: ASKER })).control.id,
		).toBe("ATL-42-e1-c1");
	});

	it("refuses a release naming a control of another attempt, or none", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR }));
		value(await t.api.startExecution({ scope, ref: "ATL-43", holder: A, runner: HERDR }));
		value(await t.api.cancelExecution({ scope, ref: "ATL-43", author: ASKER }));
		expect(
			error(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A, control: "ATL-43-e1-c1" })),
		).toMatchObject({ code: "invalid_input", details: { field: "control" } });
		expect(
			error(await t.api.releaseClaim({ scope, ref: "ATL-42", holder: A, control: "ATL-42-e1-c4" }))
				.code,
		).toBe("not_found.control");
		expect(
			error(
				await t.api.renewClaim({
					scope,
					ref: "ATL-42",
					holder: A,
					control: "ATL-42-e1-c1",
				} as Parameters<typeof t.api.renewClaim>[0]),
			).code,
		).toBe("invalid_input");
		// Still claimed: nothing was released.
		expect(value(await t.api.showIssue({ scope, ref: "ATL-42" })).claim).not.toBeNull();
	});
});
