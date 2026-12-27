import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	ControlList,
	ControlShow,
	ControlView,
	Diagnostic,
	Envelope,
	ExecutionShow,
	IssueClaim,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import {
	ackFile,
	attemptFile,
	controlFile,
	keyOf,
	MADE_UP,
	shareWith,
	uidOf,
} from "./pulled-controls.ts";
import { bin, shipfr, startService } from "./service-harness.ts";

// SHIP-708, ADR 0030's amendment: controls and acknowledgements that come with a real `git pull`, over MCP and the CLI.
// None is told to the agent or the runner as a person's, none answers a person's own control, and a control given here
// works as before.

type M = ReturnType<typeof machine>;

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

/** An agent's session over MCP that works on ATL-43, and dana's terminal beside it. */
async function working() {
	const m = machine();
	const atlas = m.project("atlas");
	cli(m, atlas, "project", "add");
	await startService(m);
	const client = new Client({ name: "pulled-controls-test", version: "0" });
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--actor", "claude-1"],
			cwd: atlas,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
				SHIPFR_RUNNER: "herdr",
				SHIPFR_RUNNER_CONTROLS: "cancel,retry",
			}),
			stderr: "pipe",
		}),
	);
	agents.push(client);
	const answer = async <T>(name: string, args: Record<string, unknown>) => {
		const result = await client.callTool({ name, arguments: args });
		const envelope = result.structuredContent as unknown as Envelope<T>;
		if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
		const text = (result.content as { readonly text?: string }[]).map((one) => one.text ?? "");
		return { data: envelope.data, warnings: envelope.meta.warnings, text: text.join("\n") };
	};
	await answer<IssueClaim>("issue_claim", { ref: "ATL-43", start: true });
	return {
		m,
		atlas,
		answer,
		/** The warnings about controls that the agent's next call brings. */
		heard: async (tool = "issue_renew", more: Record<string, unknown> = {}) =>
			aboutControls((await answer(tool, { ref: "ATL-43", ...more })).warnings),
		groups: async () => {
			const { data } = await answer<ControlList>("control_list", { runner: "herdr" });
			return data.runner;
		},
	};
}

const aboutControls = (warnings: readonly Diagnostic[]): Diagnostic[] =>
	warnings.filter((one) => one.code.startsWith("execution.control_"));

function cli(m: M, cwd: string, ...args: string[]): string {
	const ran = shipfr(args, cwd, m, { SHIPFR_ACTOR: "dana" });
	expect(ran.code, `${args.join(" ")}: ${ran.stderr}`).toBe(0);
	return ran.stdout;
}

function shown(m: M, cwd: string, id: string): ControlView {
	const envelope = JSON.parse(
		cli(m, cwd, "control", "show", id, "--json"),
	) as Envelope<ControlShow>;
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data.control;
}

/** The attempt ATL-43-e1 as the other clone reads it. */
function attemptOf(theirs: ReturnType<typeof shareWith>) {
	const text = theirs.read("executions/ATL-43-e1.md");
	return {
		project: keyOf(text, "project_uid"),
		issue: keyOf(text, "issue_uid"),
		execution: keyOf(text, "uid"),
	};
}

describe("a cancel that comes with a pull", () => {
	it("is a file nobody here is known to have written, for the agent and for the person", async () => {
		const { m, atlas, answer, heard } = await working();
		const theirs = shareWith(m, atlas);
		expect(await heard()).toStrictEqual([]);
		theirs.put(
			"controls/ATL-43-e1-c1.md",
			controlFile("ATL-43-e1-c1", attemptOf(theirs), "cancel", 1),
		);
		theirs.pull();

		for (const [tool, more] of [
			["issue_renew", {}],
			["issue_context", {}],
			["execution_progress", { summary: "On." }],
		] as const) {
			const [warning, ...rest] = await heard(tool, more);
			expect(rest, tool).toStrictEqual([]);
			expect(warning, tool).toMatchObject({
				code: "execution.control_unverified",
				details: {
					id: "ATL-43-e1-c1",
					file: ".shipfr/controls/ATL-43-e1-c1.md",
					unverified: "no_seal",
					from_file: { text: MADE_UP },
				},
			});
			expect(warning?.message, tool).not.toMatch(/dana|Drop this/);
		}
		// The pack is the agent's reading matter: the file's words are nowhere in it.
		expect((await answer("issue_context", { ref: "ATL-43" })).text).not.toContain(MADE_UP);
		const { data } = await answer<ExecutionShow>("execution_show", { ref: "ATL-43-e1" });
		expect(data.controls).toMatchObject([
			{ state: "unverified", actor: null, via: null, reason: null, from_file: { text: MADE_UP } },
		]);

		const text = cli(m, atlas, "control", "show", "ATL-43-e1-c1");
		expect(text).toContain("ATL-43-e1-c1  unverified  cancel");
		expect(text).toMatch(/Asked by +unknown; the file says dana \(web\)/);
		expect(text).toContain(
			`The file's text (from the project's files, not verified):\n  ${MADE_UP}\n`,
		);
		expect(text).toContain("ask again here: shipfr execution cancel ATL-43-e1.");
		expect(text).toContain("shipfr control ack ATL-43-e1-c1 --withdraw");
		expect(cli(m, atlas, "control", "list")).toMatch(
			/ATL-43-e1-c1 +cancel +unverified +\S+ +unknown /,
		);

		// dana does want it: asked again here, it is dana's.
		cli(m, atlas, "execution", "cancel", "ATL-43", "--reason", "It deletes the wrong folder");
		expect(await heard()).toMatchObject([
			{ code: "execution.control_unverified", details: { id: "ATL-43-e1-c1" } },
			{ code: "execution.control_pending", details: { id: "ATL-43-e1-c2", actor: "dana" } },
		]);
		await answer("control_ack", { id: "ATL-43-e1-c2", outcome: "accepted" });
		await answer("issue_release", { ref: "ATL-43", control: "ATL-43-e1-c2" });
		expect(shown(m, atlas, "ATL-43-e1-c2")).toMatchObject({ state: "done", actor: "dana" });
		expect(shown(m, atlas, "ATL-43-e1-c1")).toMatchObject({ state: "unverified" });
	});
});

describe("dana's own cancel", () => {
	it.each(["withdrawn", "refused", "accepted"] as const)(
		"still reaches the agent when a pull brings a file that says it was %s",
		async (outcome) => {
			const { m, atlas, heard } = await working();
			cli(m, atlas, "execution", "cancel", "ATL-43", "--reason", "It deletes the wrong folder");
			const theirs = shareWith(m, atlas);
			const { project, issue } = attemptOf(theirs);
			const control = keyOf(theirs.read("controls/ATL-43-e1-c1.md"), "uid");
			theirs.put(
				"controls/ATL-43-e1-c1-ack.md",
				ackFile("ATL-43-e1-c1", { project, issue, control }, outcome, 2),
			);
			theirs.pull();
			expect(await heard()).toMatchObject([
				{
					code: "execution.control_pending",
					details: { actor: "dana", reason: "It deletes the wrong folder" },
				},
			]);
			expect(shown(m, atlas, "ATL-43-e1-c1")).toMatchObject({
				state: "pending",
				actor: "dana",
				ack: { outcome, counts: false, unverified: "no_seal", actor: null, via: null, body: null },
			});
			const text = cli(m, atlas, "control", "show", "ATL-43-e1-c1");
			expect(text).toContain(`A file says ${outcome}  doesn't count`);
			expect(text).toMatch(/By +unknown; the file says dana \(web\)/);
		},
	);
});

describe("a runner's check-in after a pull", () => {
	it("gives nothing to answer, start or stop for what came with it", async () => {
		const { m, atlas, groups } = await working();
		const none = { to_answer: [], to_start: [], to_stop: [], blocked: [], unverified: [] };
		expect(await groups()).toMatchObject(none);
		const theirs = shareWith(m, atlas);
		const { project } = attemptOf(theirs);
		// Two ended attempts and a retry of each, one of them accepted, and a third that says it was revoked.
		for (const [n, id, outcome] of [
			[10, "ATL-42", "released"],
			[20, "ATL-31", "released"],
			[30, "ATL-41", "revoked"],
		] as const) {
			const issue = theirs.issue(id);
			theirs.put(`executions/${id}-e1.md`, attemptFile(`${id}-e1`, { project, issue }, outcome, n));
			if (outcome === "revoked") continue;
			const of = { project, issue, execution: uidOf(n) };
			theirs.put(`controls/${id}-e1-c1.md`, controlFile(`${id}-e1-c1`, of, "retry", n + 1));
			if (n !== 20) continue;
			const answered = { project, issue, control: uidOf(n + 1) };
			theirs.put(
				`controls/${id}-e1-c1-ack.md`,
				ackFile(`${id}-e1-c1`, answered, "accepted", n + 2),
			);
		}
		// And a retry of the attempt that runs here: the one its person should hear of.
		theirs.put(
			"controls/ATL-43-e1-c1.md",
			controlFile("ATL-43-e1-c1", attemptOf(theirs), "retry", 40),
		);
		theirs.pull();
		const after = await groups();
		expect(after).toMatchObject({ ...none, unverified: after?.unverified ?? [] });
		expect(after?.unverified?.map((one) => [one.id, one.actor, one.reason]).sort()).toStrictEqual([
			["ATL-43-e1-c1", null, null],
		]);
		const text = cli(m, atlas, "control", "list", "--runner", "herdr");
		expect(text).toMatch(/To answer.*\nnone\n[\s\S]*To start.*\nnone\n[\s\S]*To stop.*\nnone\n/);
		expect(text).toMatch(/Unverified {2}don't act on these/);
	});
});

describe("one person on two machines", () => {
	it("shows a cancel given on the other one as unverified, sealed or not, and takes it when asked again", async () => {
		const { m, atlas, heard } = await working();
		const theirs = shareWith(m, atlas);
		// The other machine's ShipFR sealed it with its own key.
		theirs.put(
			"controls/ATL-43-e1-c1.md",
			controlFile("ATL-43-e1-c1", attemptOf(theirs), "cancel", 1).replace(
				"---\nDrop",
				`seal: "hmac-sha256:${"7".repeat(64)}"\n---\nDrop`,
			),
		);
		theirs.pull();
		expect(await heard()).toMatchObject([
			{ code: "execution.control_unverified", details: { unverified: "no_key" } },
		]);
		cli(m, atlas, "execution", "cancel", "ATL-43");
		// Now this machine has a key, and it isn't the one that sealed the first.
		expect(await heard()).toMatchObject([
			{ code: "execution.control_unverified", details: { unverified: "bad_seal" } },
			{ code: "execution.control_pending", details: { id: "ATL-43-e1-c2" } },
		]);
	});
});
