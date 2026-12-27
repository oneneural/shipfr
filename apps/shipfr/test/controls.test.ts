import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	ControlAck,
	ControlCreate,
	ControlList,
	ControlShow,
	Envelope,
	ExecutionStart,
	IssueClaim,
	NextIssue,
	Outcome,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { diedAt } from "./crash-point.ts";
import { machine } from "./harness.ts";
import { turn } from "./racing.ts";
import { bin, serviceFiles, shipfr, startService } from "./service-harness.ts";

// SHIP-335.4, ADR 0030: cancel and retry are control files a runner acknowledges, from the CLI and the service's
// HTTP API. The tests run the built binary: the files as written, the states, a write killed at each step of its
// journal (test/crash-entry.ts) and sent again, two acknowledgements at once, and that no control path touches a
// process. They also cover the PR 213 review's dispatch-key cases: a keyed start killed after its claim, before its
// journal entry, and the key on MCP's issue_next and the service's claimIssue and nextIssue.

type M = ReturnType<typeof machine>;

const entry = fileURLToPath(new URL("./crash-entry.ts", import.meta.url));
const POINTS = ["journaled", "temp", "renamed", "receipt"] as const;
const HERDR = ["--runner", "herdr", "--controls", "cancel,retry"];

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

async function registered(): Promise<{ m: M; atlas: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	await m.run(["project", "add"], atlas);
	return { m, atlas };
}

function run<T>(
	args: readonly string[],
	cwd: string,
	m: M,
	actor = "ship-cl",
): { code: number; envelope: Envelope<T> } {
	const ran = shipfr([...args, "--json"], cwd, m, { SHIPFR_ACTOR: actor });
	return { code: ran.code ?? -1, envelope: JSON.parse(ran.stdout) as Envelope<T> };
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

function errorOf(envelope: Envelope<unknown>) {
	if (envelope.ok) throw new Error(`expected a failure: ${JSON.stringify(envelope.data)}`);
	return envelope.error;
}

function background(
	m: M,
	args: readonly string[],
	cwd: string,
	actor: string,
	{ crash, via = bin }: { crash?: string; via?: string } = {},
): Promise<{ code: number; signal: NodeJS.Signals | null; stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [via, ...args], {
			cwd,
			env: childEnv({
				PATH: process.env.PATH,
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
				SHIPFR_ACTOR: actor,
				...(crash === undefined ? {} : { SHIPFR_TEST_CRASH: crash }),
			}),
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.once("error", reject);
		// On close, not exit: the line a killed process ends with may still be in the pipe at its exit.
		child.once("close", (code, signal) => resolve({ code: code ?? -1, signal, stdout, stderr }));
	});
}

const controlsFolder = (atlas: string): string => join(atlas, ".shipfr", "controls");
const controls = (atlas: string): string[] =>
	existsSync(controlsFolder(atlas))
		? readdirSync(controlsFolder(atlas))
				.filter((name) => !name.startsWith("."))
				.sort()
		: [];
const controlText = (atlas: string, name: string): string =>
	readFileSync(join(controlsFolder(atlas), name), "utf8");
const executions = (atlas: string): string[] => {
	const folder = join(atlas, ".shipfr", "executions");
	return existsSync(folder)
		? readdirSync(folder)
				.filter((name) => !name.startsWith("."))
				.sort()
		: [];
};
const executionText = (atlas: string, name: string): string =>
	readFileSync(join(atlas, ".shipfr", "executions", name), "utf8");

async function mcp(m: M, cwd: string, actor: string): Promise<Client> {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", "--actor", actor],
		cwd,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
		}),
		stderr: "pipe",
	});
	const client = new Client({ name: "controls-test", version: "0" });
	await client.connect(transport);
	agents.push(client);
	return client;
}

describe("cancel and retry from the CLI (AC-1, AC-2)", () => {
	it("writes a cancel and its acknowledgement, the first winning, and shows done after a release naming it", async () => {
		const { m, atlas } = await registered();
		data(
			run<ExecutionStart>(["execution", "start", "ATL-42", ...HERDR], atlas, m, "claude-2")
				.envelope,
		);
		const made = data(
			run<ControlCreate>(
				["execution", "cancel", "ATL-42", "--reason", "The tests hang on the port clash."],
				atlas,
				m,
				"dana",
			).envelope,
		);
		expect(made.control).toMatchObject({
			id: "ATL-42-e1-c1",
			kind: "cancel",
			state: "pending",
			runner: { name: "herdr", supports: true },
		});
		expect(controlText(atlas, "ATL-42-e1-c1.md")).toMatch(
			/^---\nschema_version: 1\nuid: "[0-9a-f-]{36}"\nid: "ATL-42-e1-c1"\nproject_uid: "[0-9a-f-]{36}"\nissue_uid: "[0-9a-f-]{36}"\nexecution_uid: "[0-9a-f-]{36}"\nkind: cancel\nactor: "dana"\nvia: "cli"\ncreated_at: "[0-9T:-]+Z"\nseal: "hmac-sha256:[0-9a-f]{64}"\n---\nThe tests hang on the port clash.\n$/,
		);
		const pending = data(run<ControlList>(["control", "list", "--pending"], atlas, m).envelope);
		expect(pending.controls.map((one) => one.id)).toEqual(["ATL-42-e1-c1"]);
		const human = shipfr(["control", "show", "ATL-42-e1-c1"], atlas, m);
		expect(human.stdout).toContain("ATL-42-e1-c1  pending  cancel");
		expect(human.stdout).toContain("Waiting for herdr to acknowledge it");

		const acked = data(
			run<ControlAck>(
				["control", "ack", "atl-42-e1-c1", "--accept", "--runner", "herdr"],
				atlas,
				m,
				"herdr",
			).envelope,
		);
		expect(acked.control).toMatchObject({ state: "accepted", ack: { outcome: "accepted" } });
		expect(controlText(atlas, "ATL-42-e1-c1-ack.md")).toMatch(
			/^---\nschema_version: 1\nuid: "[0-9a-f-]{36}"\nid: "ATL-42-e1-c1-ack"\nproject_uid: "[0-9a-f-]{36}"\nissue_uid: "[0-9a-f-]{36}"\ncontrol_uid: "[0-9a-f-]{36}"\noutcome: accepted\nrunner: "herdr"\nactor: "herdr"\nvia: "cli"\ncreated_at: "[0-9T:-]+Z"\nseal: "hmac-sha256:[0-9a-f]{64}"\n---\n$/,
		);
		const second = run(
			["control", "ack", "ATL-42-e1-c1", "--refuse", "--reason", "Busy."],
			atlas,
			m,
			"other",
		);
		expect(second.code).toBe(4);
		expect(errorOf(second.envelope)).toMatchObject({
			code: "control.acknowledged",
			details: { id: "ATL-42-e1-c1", ack: { actor: "herdr" } },
		});

		const released = run(
			["issue", "release", "ATL-42", "--control", "ATL-42-e1-c1"],
			atlas,
			m,
			"claude-2",
		);
		expect(released.code).toBe(0);
		expect(executionText(atlas, "ATL-42-e1.md")).toContain(
			"- Reason: released\n- Control: ATL-42-e1-c1\n",
		);
		const shown = data(run<ControlShow>(["control", "show", "ATL-42-e1-c1"], atlas, m).envelope);
		expect(shown.control.state).toBe("done");
		expect(controls(atlas)).toEqual(["ATL-42-e1-c1-ack.md", "ATL-42-e1-c1.md"]);
	});

	it("shows unsupported at once for an attempt without a runner, and refuses a cancel of an ended one", async () => {
		const { m, atlas } = await registered();
		data(run<ExecutionStart>(["execution", "start", "ATL-42"], atlas, m).envelope);
		const made = data(
			run<ControlCreate>(["execution", "cancel", "ATL-42-e1"], atlas, m, "dana").envelope,
		);
		expect(made.control).toMatchObject({ state: "unsupported", runner: null });
		const again = run(["execution", "cancel", "ATL-42-e1"], atlas, m, "dana");
		expect(again.code).toBe(4);
		expect(errorOf(again.envelope)).toMatchObject({
			code: "conflict.control_pending",
			details: { id: "ATL-42-e1-c1" },
		});
		expect(run(["issue", "release", "ATL-42"], atlas, m).code).toBe(0);
		const ended = run(["execution", "cancel", "ATL-42-e1"], atlas, m, "dana");
		expect(errorOf(ended.envelope).code).toBe("execution.ended");
		expect(run(["control", "show", "ATL-42-e1-c9"], atlas, m).code).toBe(3);
		expect(run(["control", "ack", "ATL-42-e1-c1"], atlas, m).code).toBe(2);
	});

	it("shows a retry done once a start takes its ID as the dispatch key, the earlier attempt kept", async () => {
		const { m, atlas } = await registered();
		data(
			run<ExecutionStart>(["execution", "start", "ATL-43", ...HERDR], atlas, m, "claude-2")
				.envelope,
		);
		const retry = data(
			run<ControlCreate>(
				["execution", "retry", "ATL-43", "--reason", "Start from main."],
				atlas,
				m,
				"dana",
			).envelope,
		).control;
		expect(retry).toMatchObject({ id: "ATL-43-e1-c1", kind: "retry", state: "pending" });
		data(
			run(["control", "ack", retry.id, "--accept", "--runner", "herdr"], atlas, m, "herdr")
				.envelope,
		);
		expect(
			run(["issue", "release", "ATL-43", "--control", retry.id], atlas, m, "claude-2").code,
		).toBe(0);
		const next = data(
			run<ExecutionStart>(
				[
					"execution",
					"start",
					"ATL-43",
					...HERDR,
					"--dispatch-key",
					retry.id,
					"--retry-of",
					"ATL-43-e1",
				],
				atlas,
				m,
				"claude-3",
			).envelope,
		);
		expect(next.execution).toMatchObject({ id: "ATL-43-e2", retry_of: "ATL-43-e1" });
		const shown = data(run<ControlShow>(["control", "show", retry.id], atlas, m).envelope).control;
		expect(shown).toMatchObject({ state: "done", retried_by: "ATL-43-e2" });
		expect(executions(atlas)).toEqual(["ATL-43-e1.md", "ATL-43-e2.md"]);
	});

	it("lets the asker withdraw, and refuses another's withdrawal outside a terminal", async () => {
		const { m, atlas } = await registered();
		data(
			run<ExecutionStart>(["execution", "start", "ATL-42", ...HERDR], atlas, m, "claude-2")
				.envelope,
		);
		data(run(["execution", "cancel", "ATL-42"], atlas, m, "dana").envelope);
		const other = run(["control", "ack", "ATL-42-e1-c1", "--withdraw"], atlas, m, "eli");
		expect(other.code).toBe(5);
		expect(errorOf(other.envelope).code).toBe("control.person_required");
		const own = data(
			run<ControlAck>(["control", "ack", "ATL-42-e1-c1", "--withdraw"], atlas, m, "dana").envelope,
		);
		expect(own.control.state).toBe("withdrawn");
		const next = data(
			run<ControlCreate>(["execution", "cancel", "ATL-42"], atlas, m, "dana").envelope,
		);
		expect(next.control.id).toBe("ATL-42-e1-c2");
	});
});

describe("controls through the service (AC-3)", () => {
	it("cancels, lists, shows and acknowledges through the token routes, and refuses a token call as the page", async () => {
		const { m, atlas } = await registered();
		const service = await startService(m);
		const token = serviceFiles(m).read()?.token ?? "";
		const post = async <T>(method: string, body: object): Promise<Outcome<T>> => {
			const response = await fetch(`${service.address}/v1/${method}`, {
				method: "POST",
				headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
				body: JSON.stringify({ scope: { cwd: atlas }, ...body }),
			});
			return (await response.json()) as Outcome<T>;
		};
		data(
			run<ExecutionStart>(["execution", "start", "ATL-42", ...HERDR], atlas, m, "claude-2")
				.envelope,
		);
		const made = await post<ControlCreate>("cancelExecution", {
			ref: "ATL-42",
			reason: "Stop.",
			author: { actor: "ci", via: "http" },
			idempotency_key: "k-1",
		});
		expect(made).toMatchObject({
			ok: true,
			value: { control: { id: "ATL-42-e1-c1", state: "pending" } },
		});
		const resent = await post<ControlCreate>("cancelExecution", {
			ref: "ATL-42",
			reason: "Stop.",
			author: { actor: "ci", via: "http" },
			idempotency_key: "k-1",
		});
		expect(resent).toMatchObject({ ok: true, value: { control: { id: "ATL-42-e1-c1" } } });
		expect(controls(atlas)).toEqual(["ATL-42-e1-c1.md"]);
		const listed = await post<ControlList>("listControls", { state: ["pending"] });
		expect(listed).toMatchObject({ ok: true, value: { controls: [{ id: "ATL-42-e1-c1" }] } });
		const acked = await post<ControlAck>("ackControl", {
			id: "ATL-42-e1-c1",
			outcome: "accepted",
			runner: "herdr",
			author: { actor: "herdr", via: "http" },
		});
		expect(acked).toMatchObject({ ok: true, value: { control: { state: "accepted" } } });
		const shown = await post<ControlShow>("showControl", { id: "ATL-42-e1-c1" });
		expect(shown).toMatchObject({ ok: true, value: { control: { ack: { runner: "herdr" } } } });
		const web = await post("ackControl", {
			id: "ATL-42-e1-c1",
			outcome: "withdrawn",
			author: { actor: "ci", via: "web" },
		});
		expect(web).toMatchObject({ ok: false, error: { code: "invalid_input" } });
	});

	it("takes a dispatch key on claimIssue and nextIssue, and over MCP on issue_next", async () => {
		const { m, atlas } = await registered();
		const service = await startService(m);
		const token = serviceFiles(m).read()?.token ?? "";
		const holder = { token: randomBytes(32).toString("base64url"), actor: "ci", via: "http" };
		const post = async <T>(method: string, body: object): Promise<Outcome<T>> => {
			const response = await fetch(`${service.address}/v1/${method}`, {
				method: "POST",
				headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
				body: JSON.stringify({ scope: { cwd: atlas }, holder, ...body }),
			});
			return (await response.json()) as Outcome<T>;
		};
		const claim = { ref: "ATL-42", start: true, dispatch_key: "http-claim" };
		expect(await post<IssueClaim>("claimIssue", claim)).toMatchObject({
			ok: true,
			value: { execution: { change: "started", execution: { dispatch_key: "http-claim" } } },
		});
		expect(await post<IssueClaim>("claimIssue", claim)).toMatchObject({
			ok: true,
			value: { execution: { change: "unchanged", dispatched: true } },
		});
		const next = { claim: true, start: true, dispatch_key: "http-next" };
		const first = await post<NextIssue>("nextIssue", next);
		expect(first).toMatchObject({ ok: true, value: { execution: { change: "started" } } });
		const again = await post<NextIssue>("nextIssue", next);
		expect(again).toMatchObject({ ok: true, value: { execution: { dispatched: true } } });
		if (!first.ok || !again.ok) throw new Error("unreachable");
		expect(again.value.execution?.execution.id).toBe(first.value.execution?.execution.id);
		expect(
			await post("nextIssue", { dispatch_key: "a".repeat(201), claim: true, start: true }),
		).toMatchObject({ ok: false, error: { code: "invalid_input" } });
		const taken = first.value.issue?.id ?? "";
		expect(await post("releaseClaim", { ref: taken })).toMatchObject({ ok: true });

		const agent = await mcp(m, atlas, "ship-mcp");
		const call = async (): Promise<Envelope<NextIssue>> =>
			(
				await agent.callTool({
					name: "issue_next",
					arguments: { claim: true, start: true, dispatch_key: "mcp-next" },
				})
			).structuredContent as unknown as Envelope<NextIssue>;
		const one = data(await call());
		expect(one.execution).toMatchObject({
			change: "started",
			execution: { dispatch_key: "mcp-next" },
		});
		const two = data(await call());
		expect(two.execution).toMatchObject({
			dispatched: true,
			execution: { id: one.execution?.execution.id },
		});
	});
});

describe("controls across kills and races (AC-3)", () => {
	// ATL-43, since the fixture's ATL-42 is marked blocked, and a retry on it would show blocked.
	for (const point of POINTS) {
		it(`gives at most one control after a cancel killed at ${point} and sent again with its key`, async () => {
			const { m, atlas } = await registered();
			data(
				run<ExecutionStart>(["execution", "start", "ATL-43", ...HERDR], atlas, m, "claude-2")
					.envelope,
			);
			const args = [
				"execution",
				"cancel",
				"ATL-43",
				"--idempotency-key",
				`kill-${point}`,
				"--json",
			];
			const killed = await background(m, args, atlas, "dana", { crash: point, via: entry });
			expect(diedAt(killed, point, process.platform), killed.stderr).toBe(true);
			// Settling the killed write moves the project to its next claim epoch, which ends the attempt.
			const resent = JSON.parse(
				(await background(m, args, atlas, "dana")).stdout,
			) as Envelope<ControlCreate>;
			if (point === "journaled" || point === "temp") {
				expect(resent).toMatchObject({ ok: false, error: { code: "execution.ended" } });
				expect(controls(atlas)).toEqual([]);
			} else {
				// The resend gives the answer the write would have given; the attempt has ended since.
				expect(data(resent).control).toMatchObject({ id: "ATL-43-e1-c1", state: "pending" });
				const shown = run<ControlShow>(["control", "show", "ATL-43-e1-c1"], atlas, m);
				expect(data(shown.envelope).control.state).toBe("done");
				expect(controls(atlas)).toEqual(["ATL-43-e1-c1.md"]);
			}
			const retry = ["execution", "retry", "ATL-43-e1", "--idempotency-key", `retry-${point}`];
			const asked = data(run<ControlCreate>(retry, atlas, m, "dana").envelope).control.id;
			const ack = [
				"control",
				"ack",
				asked,
				"--accept",
				"--idempotency-key",
				`ack-${point}`,
				"--json",
			];
			const ackKilled = await background(m, ack, atlas, "herdr", { crash: point, via: entry });
			expect(diedAt(ackKilled, point, process.platform), ackKilled.stderr).toBe(true);
			const acked = data(
				JSON.parse((await background(m, ack, atlas, "herdr")).stdout) as Envelope<ControlAck>,
			);
			expect(acked.control).toMatchObject({ id: asked, state: "accepted" });
			expect(controls(atlas).filter((name) => name.startsWith(`${asked}-ack`))).toEqual([
				`${asked}-ack.md`,
			]);
		});
	}

	it("lets one of two acknowledgements at once win, the other naming it", async () => {
		const { m, atlas } = await registered();
		data(
			run<ExecutionStart>(["execution", "start", "ATL-42", ...HERDR], atlas, m, "claude-2")
				.envelope,
		);
		data(run(["execution", "cancel", "ATL-42"], atlas, m, "dana").envelope);
		const [a, b] = await Promise.all([
			turn(() =>
				background(m, ["control", "ack", "ATL-42-e1-c1", "--accept", "--json"], atlas, "herdr"),
			),
			turn(() =>
				background(
					m,
					["control", "ack", "ATL-42-e1-c1", "--refuse", "--reason", "No.", "--json"],
					atlas,
					"other",
				),
			),
		]);
		const answers = [a, b].map((one) => JSON.parse(one.stdout) as Envelope<ControlAck>);
		expect(answers.filter((one) => one.ok)).toHaveLength(1);
		const lost = answers.find((one) => !one.ok);
		expect(lost === undefined ? null : errorOf(lost).code).toBe("control.acknowledged");
		expect(controls(atlas)).toEqual(["ATL-42-e1-c1-ack.md", "ATL-42-e1-c1.md"]);
	});

	it("makes a keyed start's file again with the resend's runner after a kill between its claim and its journal entry", async () => {
		const ways = {
			start: ["execution", "start", "ATL-42"],
			claim: ["issue", "claim", "ATL-42", "--start"],
			next: ["issue", "next", "--claim", "--start"],
		};
		for (const [how, way] of Object.entries(ways)) {
			const { m, atlas } = await registered();
			const args = [...way, ...HERDR, "--dispatch-key", `claimed-${how}`, "--json"];
			const killed = await background(m, args, atlas, "ship-k", { crash: "claimed", via: entry });
			expect(diedAt(killed, "claimed", process.platform), `${how}: ${killed.stderr}`).toBe(true);
			expect(executions(atlas), how).toEqual([]);
			const resent = await background(m, args, atlas, "ship-k");
			expect(resent.code, `${how}: ${resent.stdout}`).toBe(0);
			const [name] = executions(atlas);
			expect(executions(atlas), how).toHaveLength(1);
			const text = executionText(atlas, name ?? "");
			expect(text, how).toContain(`dispatch_key: "claimed-${how}"`);
			expect(text, how).toContain('runner:\n  name: "herdr"');
			const once = await background(m, args, atlas, "ship-k");
			expect(JSON.stringify(JSON.parse(once.stdout)), how).toContain('"dispatched":true');
			expect(executions(atlas), how).toEqual([name]);
		}
	});
});

describe("no control path touches a process (AC-3)", () => {
	it("has no spawn, exec or kill in the control code", () => {
		const root = fileURLToPath(new URL("../../../", import.meta.url));
		const sources = [
			"packages/core/src/controls.ts",
			"packages/core/src/control-writes.ts",
			"packages/core/src/control-reads.ts",
			"packages/cli/src/commands/control.ts",
			"packages/cli/src/human/control.ts",
			"packages/contracts/src/control.ts",
		];
		for (const source of sources) {
			const text = readFileSync(join(root, source), "utf8");
			expect(text, source).not.toMatch(
				/child_process|\bspawn(Sync)?\(|(?<!\.)\bexec(File|Sync)?\(|\.kill\(|process\.kill/,
			);
		}
	});
});
