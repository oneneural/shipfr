import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createServiceClient } from "@shipfr/client";
import type { Envelope, IssueEdit, IssueList, IssueShow } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { failed, machine, revisionIn, success } from "./harness.ts";
import { bin, shipfr, startService } from "./service-harness.ts";

// SHIP-282.8 (ADR 0017, Issue body sections): plans, notes and summaries from the CLI and MCP, and list filters,
// the binary as people run it.

type M = ReturnType<typeof machine>;

const ATL_42 = join(".shipfr", "issues", "ATL-42-add-email-sign-in.md");

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

async function registered(): Promise<{ m: M; atlas: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	return { m, atlas };
}

/** A plan of about 30 KB: Markdown with its own `###` headings, a fence and long lines. */
function longPlan(): string {
	const parts: string[] = [];
	for (let i = 1; parts.join("\n").length < 30_000; i += 1) {
		parts.push(
			`### Step ${i}`,
			"",
			`${"Do the next thing carefully and record what happened. ".repeat(8)}`,
			"",
			"```sh",
			`pnpm vitest run --project core test/step-${i}.test.ts`,
			"```",
			"",
		);
	}
	return `${parts.join("\n")}\n`;
}

describe("shipfr issue note from a project folder", () => {
	it("appends dated entries and sets sections from standard input, changing no other byte", async () => {
		const { m, atlas } = await registered();
		const file = join(atlas, ATL_42);
		const before = readFileSync(file, "utf8");
		expect(before.endsWith("```\n")).toBe(true);

		// A note by the short name, from standard input: the Notes section ends in a fence, and the entry goes after it.
		const note = await m.run(
			["issue", "note", "ATL-42", "--body-file", "-", "--actor", "ship-cl52", "--json"],
			atlas,
			undefined,
			"Sent through the provider's test mode.\n\nReal sends wait for the key.\n",
		);
		const noted = success<IssueEdit>(note).data;
		expect(note.code).toBe(0);
		const entry =
			"2026-11-29 ship-cl52: Sent through the provider's test mode.\n\nReal sends wait for the key.";
		expect(readFileSync(file, "utf8")).toBe(`${before}\n${entry}\n`);
		expect(noted).toMatchObject({
			change: "replaced",
			section: { section: "Notes", mode: "append", created: false, entry },
		});

		// A 30 KB plan through standard input, as a new section at the end; then replaced, with nothing else moving.
		const plan = longPlan();
		expect(plan.length).toBeGreaterThan(30_000);
		const planned = await m.run(
			[
				"issue",
				"note",
				"ATL-42",
				"--section",
				"plan",
				"--set",
				"--body-file",
				"-",
				"--json",
				"--expected-revision",
				await revisionIn(m, "issue", "ATL-42", atlas),
			],
			atlas,
			undefined,
			plan,
		);
		expect(success<IssueEdit>(planned).data.section).toMatchObject({
			section: "Plan",
			created: true,
		});
		// Its final line breaks are trimmed (ADR 0017); the body's own last line break stays.
		const withPlan = `${before}\n${entry}\n\n## Plan\n\n${plan.replace(/\n+$/, "")}\n`;
		expect(readFileSync(file, "utf8")).toBe(withPlan);

		const replaced = await m.run(
			[
				"issue",
				"note",
				"ATL-42",
				"--section",
				"PLAN",
				"--set",
				"--body-file",
				"-",
				"--expected-revision",
				await revisionIn(m, "issue", "ATL-42", atlas),
			],
			atlas,
			undefined,
			"Shorter plan.\n",
		);
		expect(replaced.code, replaced.stderr).toBe(0);
		expect(replaced.stdout).toContain("ATL-42: text set in section ## Plan, line");
		expect(readFileSync(file, "utf8")).toBe(`${before}\n${entry}\n\n## Plan\n\nShorter plan.\n`);

		// The summary, appended from a file; then a refused heading and criteria write leave the file as it is.
		const summaryFile = join(m.root, "summary.md");
		writeFileSync(summaryFile, "Shipped.\n");
		const summary = await m.run(
			[
				"issue",
				"note",
				"ATL-42",
				"--section",
				"summary",
				"--body-file",
				summaryFile,
				"--actor",
				"dana",
			],
			atlas,
		);
		expect(summary.code, summary.stderr).toBe(0);
		expect(summary.stdout).toContain("ATL-42: entry appended to new section ## Summary");
		const done = `${before}\n${entry}\n\n## Plan\n\nShorter plan.\n\n## Summary\n\n2026-11-29 dana: Shipped.\n`;
		expect(readFileSync(file, "utf8")).toBe(done);

		const heading = failed(
			await m.run(
				["issue", "note", "ATL-42", "--body-file", "-", "--json"],
				atlas,
				undefined,
				"## Oops\n",
			),
		);
		expect(heading.error).toMatchObject({
			code: "invalid_input",
			details: { reason: "heading_in_text" },
		});
		const criteria = failed(
			await m.run(
				[
					"issue",
					"note",
					"ATL-42",
					"--section",
					"Acceptance criteria",
					"--set",
					"--body-file",
					"-",
					"--json",
				],
				atlas,
				undefined,
				"- [x] all\n",
			),
		);
		expect(criteria.error).toMatchObject({
			code: "invalid_input",
			details: { reason: "criteria_section" },
		});
		expect(readFileSync(file, "utf8")).toBe(done);
	});

	it("takes the text only from a file or standard input", async () => {
		const { m, atlas } = await registered();
		const none = await m.run(["issue", "note", "ATL-42"], atlas);
		expect(none.code).not.toBe(0);
		expect(none.stderr).toContain("--body-file");
		const stale = failed(
			await m.run(
				[
					"issue",
					"note",
					"ATL-42",
					"--body-file",
					"-",
					"--expected-revision",
					`sha256:${"0".repeat(12)}`,
					"--actor",
					"dana",
					"--json",
				],
				atlas,
				undefined,
				"x\n",
			),
		);
		expect(stale.error.code).toBe("conflict.stale_revision");
	});
});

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
	const client = new Client({ name: actor, version: "0" });
	await client.connect(transport);
	agents.push(client);
	return client;
}

async function tool<T>(
	client: Client,
	name: string,
	args: Record<string, unknown>,
): Promise<Envelope<T>> {
	const result = await client.callTool({ name, arguments: args });
	return result.structuredContent as unknown as Envelope<T>;
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

describe("MCP issue_section", () => {
	it("appends with or without a revision, sets only with one, and writes a keyed call once", async () => {
		const { m, atlas } = await registered();
		await startService(m);
		const file = join(atlas, ATL_42);
		const before = readFileSync(file, "utf8");
		const agent = await mcp(m, atlas, "ship-cl52");
		const revision = async (): Promise<string> =>
			data(await tool<IssueShow>(agent, "issue_show", { ref: "ATL-42" })).issue.revision ?? "";

		const appended = await tool<IssueEdit>(agent, "issue_section", {
			ref: "ATL-42",
			section: "notes",
			mode: "append",
			text: "From MCP.",
			idempotency_key: "note-1",
		});
		expect(appended.command).toBe("issue.note");
		const entry = data(appended).section?.entry ?? "";
		expect(entry).toMatch(/^\d{4}-\d{2}-\d{2} ship-cl52: From MCP\.$/);
		expect(readFileSync(file, "utf8")).toBe(`${before}\n${entry}\n`);

		const repeated = await tool<IssueEdit>(agent, "issue_section", {
			ref: "ATL-42",
			section: "notes",
			mode: "append",
			text: "From MCP.",
			idempotency_key: "note-1",
		});
		expect(repeated.ok && repeated.meta.warnings.map((w) => w.code)).toContain(
			"idempotency.replayed",
		);
		expect(readFileSync(file, "utf8")).toBe(`${before}\n${entry}\n`);

		const unrevised = await tool<IssueEdit>(agent, "issue_section", {
			ref: "ATL-42",
			section: "plan",
			mode: "set",
			text: "The plan.",
		});
		expect(unrevised.ok ? null : unrevised.error).toMatchObject({
			code: "invalid_input",
			details: { field: "expected_revision" },
		});
		const stale = await tool<IssueEdit>(agent, "issue_section", {
			ref: "ATL-42",
			section: "plan",
			mode: "set",
			text: "The plan.",
			expected_revision: `sha256:${"0".repeat(64)}`,
		});
		expect(stale.ok ? null : stale.error.code).toBe("conflict.stale_revision");
		const set = await tool<IssueEdit>(agent, "issue_section", {
			ref: "ATL-42",
			section: "plan",
			mode: "set",
			text: "The plan.",
			expected_revision: await revision(),
		});
		expect(data(set).section).toMatchObject({ section: "Plan", created: true, entry: null });
		expect(readFileSync(file, "utf8")).toBe(`${before}\n${entry}\n\n## Plan\n\nThe plan.\n`);

		// The same text again: nothing written, and the answer in the same shape (SHIP-429).
		const same = await tool<IssueEdit>(agent, "issue_section", {
			ref: "ATL-42",
			section: "plan",
			mode: "set",
			text: "The plan.\n",
			expected_revision: await revision(),
		});
		expect(Object.keys(data(same)).sort()).toEqual(Object.keys(data(set)).sort());
		expect(data(same)).toMatchObject({
			change: "unchanged",
			changes: [],
			section: { ...data(set).section, created: false },
		});
		const cli = await m.run(
			["issue", "note", "ATL-42", "--section", "plan", "--set", "--body-file", "-"].concat([
				"--expected-revision",
				await revision(),
				"--actor",
				"dana",
				"--json",
			]),
			atlas,
			undefined,
			"The plan.\n",
		);
		const told = data(JSON.parse(cli.stdout) as Envelope<IssueEdit>);
		expect(Object.keys(told).sort()).toEqual(Object.keys(data(set)).sort());
		expect(told).toMatchObject({ change: "unchanged", section: data(same).section });
	});
});

// SHIP-541: through the built binary, MCP and the HTTP API, on a workflow whose Review asks for checked criteria.
describe("a code block in a note", () => {
	const BLOCK = "```bash\npnpm test\n```";
	const CRITERIA =
		"## Acceptance criteria\n\n- [ ] AC-1 It keeps every row\n- [ ] AC-2 It imports\n";

	/** A project on the software workflow, and its commands from the built binary as `dana`, each text from a file. */
	async function gated() {
		const { m, atlas } = await registered();
		const descriptor = join(atlas, ".shipfr", "project.md");
		writeFileSync(
			descriptor,
			readFileSync(descriptor, "utf8").replace(/^key:/m, "workflow: software\nkey:"),
		);
		const run = <T>(args: readonly string[], text?: string): Envelope<T> => {
			const file = join(m.root, "text.md");
			if (text !== undefined) writeFileSync(file, text);
			const body = text === undefined ? [] : ["--body-file", file];
			const ran = shipfr([...args, ...body, "--json"], atlas, m, { SHIPFR_ACTOR: "dana" });
			return JSON.parse(ran.stdout) as Envelope<T>;
		};
		/** An issue with this body, claimed and in progress: its ID and its file. */
		const issue = (body: string): { id: string; file: string } => {
			const made = data(
				run<IssueShow>(["issue", "create", "--title", "Rows", "--status", "ready"], body),
			).issue;
			const id = made.id ?? "";
			data(run(["issue", "claim", id]));
			data(run(["issue", "move", id, "--to", "in_progress"]));
			return { id, file: join(atlas, made.file) };
		};
		return { m, atlas, run, issue };
	}

	it("keeps the criteria in force whatever the note starts with, over the CLI, MCP and HTTP", async () => {
		const { m, atlas, run, issue } = await gated();
		const body = `## Notes\n\n${CRITERIA}\n## Summary\n\nKept.\n`;
		const [plain, late, cli, mcpIssue, http] = [1, 2, 3, 4, 5].map(() => issue(body)) as [
			ReturnType<typeof issue>,
			ReturnType<typeof issue>,
			ReturnType<typeof issue>,
			ReturnType<typeof issue>,
			ReturnType<typeof issue>,
		];
		const service = await startService(m);
		const { token } = JSON.parse(readFileSync(join(m.data, "service", "service.json"), "utf8")) as {
			token: string;
		};
		const agent = await mcp(m, atlas, "dana");

		const note = (id: string, text: string) => data(run<IssueEdit>(["issue", "note", id], text));
		note(plain.id, "A plain note.");
		note(late.id, `Ran:\n${BLOCK}`);
		const written = [
			note(cli.id, BLOCK),
			data(
				await tool<IssueEdit>(agent, "issue_section", {
					ref: mcpIssue.id,
					section: "notes",
					mode: "append",
					text: BLOCK,
				}),
			),
		].map((edit) => edit.section?.entry);
		const sent = await createServiceClient({ address: service.address, token }).editIssue({
			scope: { cwd: atlas },
			ref: http.id,
			section: { name: "notes", mode: "append", text: BLOCK },
			actor: "dana",
		});
		if (!sent.ok) throw new Error(sent.error.message);
		written.push(sent.value.section?.entry);

		for (const entry of written) expect(entry).toMatch(/^\d{4}-\d{2}-\d{2} dana:\n\n```bash\n/);
		for (const { id, file } of [plain, late, cli, mcpIssue, http]) {
			const shown = data(run<IssueShow>(["issue", "show", id])).issue;
			expect(shown.criteria?.acceptance_criteria).toMatchObject({ checked: 0, total: 2 });
			const moved = run(["issue", "move", id, "--to", "review"]);
			expect(moved.ok ? null : moved.error).toMatchObject({
				code: "workflow.transition_refused",
				details: {
					reasons: [{ message: "AC-1 is not checked" }, { message: "AC-2 is not checked" }],
				},
			});
			expect(readFileSync(file, "utf8")).toContain(`\n\n${CRITERIA}\n## Summary\n\nKept.\n`);
		}
	});

	it("refuses to write a section whose code block never closes, over the CLI, MCP and HTTP", async () => {
		const { m, atlas, run, issue } = await gated();
		const { id, file } = issue(
			"## Plan\n\n2026-12-20 dana: ```\nnpm test\n```\n\n## Notes\n\nThe cache is risky.\n",
		);
		const before = readFileSync(file, "utf8");
		const revision = data(run<IssueShow>(["issue", "show", id])).issue.revision ?? "";
		const service = await startService(m);
		const { token } = JSON.parse(readFileSync(join(m.data, "service", "service.json"), "utf8")) as {
			token: string;
		};
		const agent = await mcp(m, atlas, "dana");
		const api = createServiceClient({ address: service.address, token });
		const line = before.split("\n").indexOf("```") + 1;
		const refusal = {
			code: "invalid_input",
			message: expect.stringContaining(`line ${line} of `),
			details: { reason: "unclosed_fence", where: "issue", line },
		};
		for (const mode of ["append", "set"] as const) {
			const set = mode === "set" ? { expected_revision: revision } : {};
			const flags = mode === "set" ? ["--set", "--expected-revision", revision] : [];
			const answers = [
				run<IssueEdit>(["issue", "note", id, "--section", "plan", ...flags], "New."),
				await tool<IssueEdit>(agent, "issue_section", {
					ref: id,
					section: "plan",
					mode,
					text: "New.",
					...set,
				}),
				await api.editIssue({
					scope: { cwd: atlas },
					ref: id,
					section: { name: "plan", mode, text: "New." },
					actor: "dana",
					...set,
				}),
			];
			for (const answer of answers) expect(answer.ok ? null : answer.error).toMatchObject(refusal);
			expect(readFileSync(file, "utf8")).toBe(before);
		}
	});
});

describe("shipfr issue list filters", () => {
	it("combines --label, --assignee, --type, --status, --parent and --milestone, in text and --json", async () => {
		const { m, atlas } = await registered();
		const create = async (args: readonly string[]): Promise<void> => {
			const run = await m.run(["issue", "create", ...args], atlas);
			expect(run.code, run.stderr).toBe(0);
		};
		await create([
			"--title",
			"Child one",
			"--parent",
			"ATL-42",
			"--labels",
			"Backend",
			"--assignee",
			"dana",
			"--type",
			"bug",
		]);
		await create([
			"--title",
			"Child two",
			"--parent",
			"ATL-42",
			"--labels",
			"frontend",
			"--assignee",
			"dana",
		]);
		await create([
			"--title",
			"Child three",
			"--parent",
			"ATL-42",
			"--labels",
			"backend",
			"--status",
			"done",
		]);

		const listed = await m.run(
			[
				"issue",
				"list",
				"--label",
				"backend",
				"--label",
				"ux",
				"--assignee",
				"DANA,ship-cl",
				"--json",
			],
			atlas,
		);
		const both = success<IssueList>(listed).data;
		expect(both.issues.map((issue) => issue.id)).toEqual(["ATL-42", "ATL-42.1"]);
		expect(both).toMatchObject({
			label_filter: ["backend", "ux"],
			assignee_filter: ["DANA", "ship-cl"],
		});

		const children = success<IssueList>(
			await m.run(
				["issue", "list", "--parent", "ATL-42", "--label", "backend", "--status", "todo", "--json"],
				atlas,
			),
		).data;
		expect(children.issues.map((issue) => issue.id)).toEqual(["ATL-42.1"]);
		const typed = success<IssueList>(
			await m.run(["issue", "list", "--parent", "ATL-42", "--type", "BUG", "--json"], atlas),
		).data;
		expect(typed.issues.map((issue) => issue.id)).toEqual(["ATL-42.1"]);

		const text = await m.run(["issue", "list", "--label", "backend", "--assignee", "dana"], atlas);
		expect(text.code, text.stderr).toBe(0);
		expect(text.stdout).toContain("ATL-42.1");
		expect(text.stdout).not.toContain("ATL-42.2");
		expect(text.stdout).toContain("(labelled backend) (assigned to dana)");

		expect((await m.run(["milestone", "create", "--title", "Sign-in"], atlas)).code).toBe(0);
		for (const ref of ["ATL-42.1", "ATL-42.3"]) {
			const edit = await m.run(["issue", "edit", ref, "--milestone", "m-1"], atlas);
			expect(edit.code, edit.stderr).toBe(0);
		}
		const all = [
			"issue",
			"list",
			"--milestone",
			"M-1",
			"--parent",
			"ATL-42",
			"--label",
			"backend",
			"--assignee",
			"dana",
			"--status",
			"todo",
		];
		const filed = success<IssueList>(await m.run([...all, "--json"], atlas)).data;
		expect(filed.issues.map((issue) => issue.id)).toEqual(["ATL-42.1"]);
		expect(filed).toMatchObject({
			milestone_filter: { id: "m-1" },
			parent_filter: { id: "ATL-42" },
			label_filter: ["backend"],
			assignee_filter: ["dana"],
		});
		const filedText = await m.run(all, atlas);
		expect(filedText.code, filedText.stderr).toBe(0);
		expect(filedText.stdout).toContain(
			"(children of ATL-42) (milestone m-1) (labelled backend) (assigned to dana)",
		);

		const first = success<IssueList>(
			await m.run(
				["issue", "list", "--milestone", "m-1", "--label", "backend", "--limit", "1", "--json"],
				atlas,
			),
		).data;
		expect(first.issues.map((issue) => issue.id)).toEqual(["ATL-42.1"]);
		const cursor = first.next_cursor ?? "";
		const rest = success<IssueList>(
			await m.run(
				["issue", "list", "--milestone", "m-1", "--label", "backend", "--cursor", cursor, "--json"],
				atlas,
			),
		).data;
		expect(rest.issues.map((issue) => issue.id)).toEqual(["ATL-42.3"]);
		const moved = await m.run(
			["issue", "list", "--milestone", "m-1", "--label", "ux", "--cursor", cursor, "--json"],
			atlas,
		);
		expect(moved.code).not.toBe(0);
	});
});
