import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope, ExecutionPost, ExecutionShow } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, shipfr } from "./service-harness.ts";

// SHIP-277.4, ADR 0014: progress reports and handoffs posted to the live execution from the CLI (a body from a file
// or standard input) and MCP, refused without the live claim, and read back by the next session with execution show.

type M = ReturnType<typeof machine>;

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

/** Runs the built binary as `actor`, with `input` on standard input. */
function run(
	args: readonly string[],
	cwd: string,
	m: M,
	options: { readonly actor?: string; readonly input?: string } = {},
): { code: number | null; stdout: string; stderr: string } {
	const result = spawnSync(process.execPath, [bin, ...args], {
		cwd,
		env: childEnv({
			PATH: process.env.PATH,
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
			SHIPFR_ACTOR: options.actor ?? "ship-cl",
		}),
		encoding: "utf8",
		input: options.input ?? "",
		timeout: 30_000,
	});
	return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

function json<T>(
	args: readonly string[],
	cwd: string,
	m: M,
	options: { readonly actor?: string; readonly input?: string } = {},
): Envelope<T> {
	return JSON.parse(run([...args, "--json"], cwd, m, options).stdout) as Envelope<T>;
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

const HANDOFF = `The session's context is nearly full, so a fresh session takes over.

### Done

- The links table and the public route. AC-1 is checked.

### Remaining

- AC-2 and AC-4: revoking a link, and the message a revoked link shows.

### Files

- src/share/links.ts
- src/routes/shared-trip.ts

### Decisions

- A revoked link says "This trip is no longer shared".

### Checks run

- \`pnpm test src/share\`: 14 passed.

### Problems

- The trip page test is slow.

### Next step

Add the revoke button to the trip page.

### Open input

Which copy should the revoked-link page use?
`;

describe("shipfr execution progress and handoff (AC1, AC2)", () => {
	it("posts progress from flags, a file and standard input, and a handoff the next session reads", async () => {
		const { m, atlas } = await registered();
		data(json(["execution", "start", "ATL-42"], atlas, m));

		const flagged = data(
			json<ExecutionPost>(
				[
					"execution",
					"progress",
					"ATL-42",
					"--phase",
					"plan",
					"--summary",
					"Read the issue and the trip page.",
					"--link",
					"ATL-46",
					"--link",
					"https://github.com/acme/atlas/pull/88",
				],
				atlas,
				m,
			),
		);
		expect(flagged).toMatchObject({
			opened: false,
			claim: { actor: "ship-cl", via: "cli" },
			execution: { id: "ATL-42-e1", state: "running", entries: 1 },
			entry: { kind: "progress", n: 1, facts: { Phase: "plan" } },
		});

		const file = join(atlas, "..", "progress.md");
		writeFileSync(file, "The public route works (AC-1).\n\n### Blocker\n\nA 404, or a message?\n");
		const fromFile = data(
			json<ExecutionPost>(
				["execution", "progress", "ATL-42-e1", "--phase", "build", "--body-file", file],
				atlas,
				m,
			),
		);
		expect(fromFile.execution.state).toBe("waiting");
		expect(fromFile.entry.fields).toStrictEqual({ Blocker: "A 404, or a message?" });

		const fromStdin = run(["execution", "progress", "ATL-42", "--body-file", "-"], atlas, m, {
			input: "Answered in review: a message.\n",
		});
		expect(fromStdin.code).toBe(0);
		expect(fromStdin.stdout).toContain("Progress 3 posted to ATL-42-e1 on ATL-42  running");

		const handoff = run(
			[
				"execution",
				"handoff",
				"ATL-42",
				"--branch",
				"atl-42-share-links",
				"--revision",
				"4f2c9e1",
				"--body-file",
				"-",
			],
			atlas,
			m,
			{ input: HANDOFF },
		);
		expect(handoff.code).toBe(0);
		expect(handoff.stdout).toContain("Handoff 1 posted to ATL-42-e1 on ATL-42  waiting");

		const text = readFileSync(join(atlas, ".shipfr", "executions", "ATL-42-e1.md"), "utf8");
		expect(text).toMatch(
			/\n## Handoff 1\n\n- At: \S+Z\n- Branch: atl-42-share-links\n- Revision: 4f2c9e1\n\nThe session's context/,
		);
		expect(text.endsWith("### Open input\n\nWhich copy should the revoked-link page use?\n")).toBe(
			true,
		);

		// The next session: execution show by the issue gives the last handoff in full.
		const shown = data(json<ExecutionShow>(["execution", "show", "ATL-42"], atlas, m));
		expect(shown.execution).toMatchObject({ state: "waiting", entries: 4, diagnostics: [] });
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
		expect(shown.last_handoff?.facts).toMatchObject({
			Branch: "atl-42-share-links",
			Revision: "4f2c9e1",
		});
		const human = run(["execution", "show", "ATL-42"], atlas, m);
		expect(human.stdout).toContain("Last handoff");
		for (const section of ["Done", "Remaining", "Files", "Checks run", "Next step", "Open input"]) {
			expect(human.stdout).toMatch(new RegExp(`\\n {2}${section}\\n`));
		}
		expect(human.stdout).toContain("Add the revoke button to the trip page.");
	});

	it("refuses a post without the live claim (AC3) and text that breaks the file, writing nothing", async () => {
		const { m, atlas } = await registered();
		data(json(["execution", "start", "ATL-42"], atlas, m));
		const path = join(atlas, ".shipfr", "executions", "ATL-42-e1.md");
		const before = readFileSync(path, "utf8");

		const held = json(["execution", "progress", "ATL-42", "--summary", "Not mine."], atlas, m, {
			actor: "ship-cx",
		});
		expect(held.ok || held.error).toMatchObject({
			code: "conflict.claim_held",
			details: { actor: "ship-cl" },
		});
		expect(
			run(["execution", "progress", "ATL-42", "--summary", "x"], atlas, m, { actor: "ship-cx" })
				.code,
		).toBe(4);

		const broken = json(
			["execution", "progress", "ATL-42", "--summary", "Fine.\n\n## Progress 9"],
			atlas,
			m,
		);
		expect(broken.ok || broken.error).toMatchObject({
			code: "invalid_input",
			details: { field: "summary", line: 3 },
		});
		const missing = run(["execution", "handoff", "ATL-42", "--body-file", "-"], atlas, m, {
			input: "### Done\n\nD\n",
		});
		expect(missing.code).toBe(2);
		expect(missing.stderr).toContain("Remaining is required in a handoff.");
		expect(readFileSync(path, "utf8")).toBe(before);

		data(json(["issue", "release", "ATL-42"], atlas, m));
		const lost = json(["execution", "progress", "ATL-42", "--summary", "Late."], atlas, m);
		expect(lost.ok || lost.error).toMatchObject({
			code: "conflict.claim_lost",
			details: { reason: "released" },
		});
		const ended = json(["execution", "progress", "ATL-42-e1", "--summary", "Late."], atlas, m);
		expect(ended.ok || ended.error).toMatchObject({ code: "execution.ended" });
		expect(readFileSync(path, "utf8")).not.toContain("Late.");
	});
});

describe("over MCP (AC1, AC2)", () => {
	it("execution_progress and execution_handoff append under the session's claim, attributed to it", async () => {
		const { m, atlas } = await registered();
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--actor", "dana"],
			cwd: atlas,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
			}),
			stderr: "pipe",
		});
		const client = new Client({ name: "claude-code", version: "0" });
		await client.connect(transport);
		agents.push(client);
		const call = async <T>(name: string, args: Record<string, unknown>): Promise<Envelope<T>> => {
			const result = await client.callTool({ name, arguments: args });
			return result.structuredContent as unknown as Envelope<T>;
		};

		// No claim yet: refused with the reason, and nothing is opened.
		const refused = await call("execution_progress", { ref: "ATL-42", summary: "Too soon." });
		expect(refused.ok || refused.error).toMatchObject({
			code: "conflict.claim_lost",
			details: { reason: "never" },
		});

		data(await call("issue_claim", { ref: "ATL-42" }));
		const progress = await call<ExecutionPost>("execution_progress", {
			ref: "ATL-42",
			phase: "build",
			summary: "The route works.",
			links: ["ATL-46"],
			idempotency_key: "p-1",
		});
		expect(data(progress)).toMatchObject({
			opened: true,
			execution: { id: "ATL-42-e1", via: "mcp claude-code", state: "running", entries: 1 },
		});
		expect(progress.ok && progress.meta.attribution).toMatchObject({
			actor: "dana",
			via: "mcp claude-code",
		});
		const again = await call<ExecutionPost>("execution_progress", {
			ref: "ATL-42",
			phase: "build",
			summary: "The route works.",
			links: ["ATL-46"],
			idempotency_key: "p-1",
		});
		expect(again.ok && again.meta.warnings.map((w) => w.code)).toStrictEqual([
			"idempotency.replayed",
		]);

		data(
			await call("execution_handoff", {
				ref: "ATL-42-e1",
				branch: "atl-42",
				done: "The route.",
				remaining: "The revoke button.",
				next_step: "Add the button.",
				checks_run: ["pnpm test: 14 passed"],
			}),
		);
		const shown = data(await call<ExecutionShow>("execution_show", { ref: "ATL-42" }));
		expect(shown.execution.entries).toBe(2);
		expect(shown.last_handoff).toMatchObject({
			kind: "handoff",
			n: 1,
			facts: { Branch: "atl-42" },
			fields: {
				Done: "The route.",
				Remaining: "The revoke button.",
				"Checks run": "- pnpm test: 14 passed",
				"Next step": "Add the button.",
			},
		});
		shipfr(["service", "stop"], atlas, m);
	});
});
