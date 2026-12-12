import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	ActivityList,
	Envelope,
	EvidenceAdd,
	EvidenceList,
	IssueCreate,
	IssueShow,
	Outcome,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { failed, machine, revisionIn, success } from "./harness.ts";
import { bin, serviceFiles, startService } from "./service-harness.ts";

// SHIP-329.3 (ADR 0026): evidence on acceptance criteria, one file each in .shipfr/evidence/, recorded from the CLI, a
// token call and MCP, its provenance derived from the issue's live claim, and stale when the plan or a criterion
// changes, from the binary as people and agents run it.

type M = ReturnType<typeof machine>;

const EVIDENCE = join(".shipfr", "evidence");

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

/** Atlas with a new issue that has a plan and two acceptance criteria, AC-1 and AC-2. */
async function withCriteria(): Promise<{ m: M; atlas: string; ref: string; file: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	const created = success<IssueCreate>(
		await m.run(
			[
				"issue",
				"create",
				"--title",
				"Share a trip by link",
				"--ac",
				"A signed-out visitor opens the link",
				"--ac",
				"The owner revokes the link",
				"--json",
			],
			atlas,
		),
	).data;
	const ref = created.issue.id ?? "";
	const read = await revisionIn(m, "issue", ref, atlas);
	const plan = await m.run(
		[
			"issue",
			"note",
			ref,
			"--section",
			"plan",
			"--set",
			"--body-file",
			"-",
			"--expected-revision",
			read,
		],
		atlas,
		undefined,
		"1. Add a share token.\n2. Render the trip read-only.\n",
	);
	expect(plan.code, plan.stderr).toBe(0);
	return { m, atlas, ref, file: join(atlas, created.issue.file) };
}

const evidenceFiles = (atlas: string): string[] =>
	existsSync(join(atlas, EVIDENCE)) ? readdirSync(join(atlas, EVIDENCE)).sort() : [];

describe("evidence from the CLI (ADR 0026)", () => {
	it("records self-reported evidence for the claim holder, observed for anyone else, and refuses the holder's --observed", async () => {
		const { m, atlas, ref } = await withCriteria();
		const asAgent = { SHIPFR_ACTOR: "ship-cl" };
		expect((await m.runWith(asAgent, ["issue", "claim", ref], atlas)).code).toBe(0);

		const own = success<EvidenceAdd>(
			await m.runWith(
				asAgent,
				[
					"issue",
					"evidence",
					ref,
					"--ac",
					"AC-1,2",
					"--passed",
					"--source",
					"pnpm vitest run test/share-link.test.ts",
					"--json",
				],
				atlas,
			),
		).data;
		expect(own.evidence).toMatchObject({
			id: `${ref}-ev1`,
			provenance: "self_reported",
			outcome: "passed",
			actor: "ship-cl",
			via: "cli",
		});

		const refused = failed(
			await m.runWith(
				asAgent,
				[
					"issue",
					"evidence",
					ref,
					"--ac",
					"1",
					"--passed",
					"--source",
					"x",
					"--observed",
					"--json",
				],
				atlas,
			),
		);
		expect(refused.error).toMatchObject({
			code: "invalid_input",
			details: { field: "observed", reason: "self_reported" },
		});

		const ci = await m.run(
			[
				"issue",
				"evidence",
				ref,
				"--ac",
				"AC-1",
				"--failed",
				"--source",
				"ci: GitHub Actions run 812",
				"--artifact",
				"https://github.com/acme/atlas/actions/runs/812",
				"--commit",
				"4f1e2ab",
				"--observed",
				"--actor",
				"ci",
				"--body-file",
				"-",
			],
			atlas,
			undefined,
			"The revoked-link test fails on Firefox.\n",
		);
		expect(ci.code, ci.stderr).toBe(0);
		expect(ci.stdout).toContain(`Recorded evidence on ${ref}`);
		expect(ci.stdout).toContain("failed, observed");
		expect(evidenceFiles(atlas)).toStrictEqual([`${ref}-ev1.md`, `${ref}-ev2.md`]);
		const text = readFileSync(join(atlas, EVIDENCE, `${ref}-ev2.md`), "utf8");
		expect(text).toContain('provenance: observed\nsource: "ci: GitHub Actions run 812"\n');
		expect(text).toContain('artifact: "https://github.com/acme/atlas/actions/runs/812"\n');
		expect(text.endsWith("---\nThe revoked-link test fails on Firefox.\n")).toBe(true);

		// The newest record that stands wins; the older one for AC-1 is history.
		const list = success<EvidenceList>(
			await m.run(["issue", "evidence", ref, "--json"], atlas),
		).data;
		expect(list.criteria.map((c) => [c.id, c.current?.id, c.current?.provenance])).toStrictEqual([
			["AC-1", `${ref}-ev2`, "observed"],
			["AC-2", `${ref}-ev1`, "self_reported"],
		]);
		expect(list.criteria[0]?.history.map((h) => h.id)).toStrictEqual([`${ref}-ev1`]);
		const human = await m.run(["issue", "evidence", ref], atlas);
		expect(human.stdout).toContain("1 of 2 criteria have current evidence that passed");

		// Activity records each.
		const activity = success<ActivityList>(await m.run(["activity", "--json"], atlas)).data;
		expect(
			activity.entries.filter((e) => e.evidence !== null).map((e) => [e.kind, e.evidence?.id]),
		).toStrictEqual([
			["evidence.added", `${ref}-ev2`],
			["evidence.added", `${ref}-ev1`],
		]);
		const lines = await m.run(["activity"], atlas);
		expect(lines.stdout).toContain(
			`recorded evidence on ${ref} AC-1 (${ref}-ev2, failed, observed)`,
		);
	});

	it("goes stale when a criterion is edited after it or the plan changes, and shows a malformed record as invalid", async () => {
		const { m, atlas, ref, file } = await withCriteria();
		expect(
			(
				await m.run(
					[
						"issue",
						"evidence",
						ref,
						"--ac",
						"1,2",
						"--passed",
						"--source",
						"manual",
						"--actor",
						"lee",
					],
					atlas,
				)
			).code,
		).toBe(0);
		// A criterion edited by hand after the evidence.
		writeFileSync(
			file,
			readFileSync(file, "utf8").replace(
				"A signed-out visitor opens the link",
				"A signed-out visitor opens the link on mobile",
			),
		);
		let list = success<EvidenceList>(await m.run(["issue", "evidence", ref, "--json"], atlas)).data;
		expect(list.criteria[0]).toMatchObject({
			id: "AC-1",
			current: null,
			stale: [{ id: `${ref}-ev1`, reasons: ["criterion_changed"] }],
		});
		expect(list.criteria[1]?.current?.id).toBe(`${ref}-ev1`);
		const shown = await m.run(["issue", "show", ref], atlas);
		expect(shown.stdout).toContain(`AC-1  stale  ${ref}-ev1: the criterion changed`);

		// The plan changed: every record is stale for every criterion.
		const read = await revisionIn(m, "issue", ref, atlas);
		expect(
			(
				await m.run(
					[
						"issue",
						"note",
						ref,
						"--section",
						"plan",
						"--set",
						"--body-file",
						"-",
						"--expected-revision",
						read,
					],
					atlas,
					undefined,
					"1. Something else.\n",
				)
			).code,
		).toBe(0);
		list = success<EvidenceList>(await m.run(["issue", "evidence", ref, "--json"], atlas)).data;
		expect(list.criteria[1]?.stale[0]?.reasons).toStrictEqual(["plan_changed"]);

		// A malformed file is listed with its problems and never counts; the issue still shows.
		writeFileSync(join(atlas, EVIDENCE, `${ref}-ev2.md`), "---\nid: [unclosed\n---\n");
		list = success<EvidenceList>(await m.run(["issue", "evidence", ref, "--json"], atlas)).data;
		expect(list.records.map((r) => [r.id, r.valid])).toStrictEqual([
			[`${ref}-ev1`, true],
			[`${ref}-ev2`, false],
		]);
		const show = success<IssueShow>(await m.run(["issue", "show", ref, "--json"], atlas)).data;
		expect(show.evidence?.records).toHaveLength(2);
		// The next record passes every name.
		const next = success<EvidenceAdd>(
			await m.run(
				[
					"issue",
					"evidence",
					ref,
					"--ac",
					"1",
					"--passed",
					"--source",
					"again",
					"--actor",
					"lee",
					"--json",
				],
				atlas,
			),
		).data;
		expect(next.evidence.id).toBe(`${ref}-ev3`);
	});

	it("refuses a criterion the issue lacks, and a recording without --passed or --failed", async () => {
		const { m, atlas, ref } = await withCriteria();
		const missing = failed(
			await m.run(
				[
					"issue",
					"evidence",
					ref,
					"--ac",
					"AC-9",
					"--passed",
					"--source",
					"x",
					"--actor",
					"ci",
					"--json",
				],
				atlas,
			),
		);
		expect(missing.error).toMatchObject({
			code: "not_found.criterion",
			details: { id: "AC-9", reason: "missing" },
		});
		const usage = await m.run(["issue", "evidence", ref, "--ac", "1", "--source", "x"], atlas);
		expect(usage.code).toBe(2);
		expect(evidenceFiles(atlas)).toStrictEqual([]);
	});
});

describe("evidence through the service and MCP (ADR 0026)", () => {
	it("takes a token call's evidence as its author's, and MCP derives provenance from the session", async () => {
		const { m, atlas, ref } = await withCriteria();
		const service = await startService(m);
		const token = serviceFiles(m).read()?.token ?? "";
		const response = await fetch(`${service.address}/v1/addEvidence`, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
			body: JSON.stringify({
				scope: { cwd: atlas },
				ref,
				criteria: ["AC-2"],
				outcome: "passed",
				source: "ci: run 813",
				author: { actor: "ci", via: "cli" },
			}),
		});
		const outcome = (await response.json()) as Outcome<EvidenceAdd>;
		expect(outcome).toMatchObject({
			ok: true,
			value: { evidence: { id: `${ref}-ev1`, provenance: "observed", actor: "ci" } },
		});

		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--actor", "ship-cl53"],
			cwd: atlas,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
			}),
			stderr: "pipe",
		});
		const agent = new Client({ name: "ship-cl53", version: "0" });
		await agent.connect(transport);
		agents.push(agent);
		const call = async <T>(name: string, args: Record<string, unknown>): Promise<Envelope<T>> =>
			(await agent.callTool({ name, arguments: args })).structuredContent as unknown as Envelope<T>;

		// Before it claims, the agent's evidence is observed; once it holds the claim, self-reported.
		const before = await call<EvidenceAdd>("issue_evidence", {
			ref,
			criteria: ["AC-1"],
			outcome: "passed",
			source: "reviewer: read the diff",
		});
		expect(before.ok ? before.data.evidence.provenance : before).toBe("observed");
		const claimed = await call("issue_claim", { ref });
		expect(claimed.ok).toBe(true);
		const own = await call<EvidenceAdd>("issue_evidence", {
			ref,
			criteria: ["AC-1"],
			outcome: "passed",
			source: "pnpm test",
		});
		expect(own.ok ? own.data.evidence : own).toMatchObject({
			provenance: "self_reported",
			actor: "ship-cl53",
		});
		const refused = await call("issue_evidence", {
			ref,
			criteria: ["AC-1"],
			outcome: "passed",
			source: "pnpm test",
			observed: true,
		});
		expect(refused).toMatchObject({
			ok: false,
			error: { code: "invalid_input", details: { reason: "self_reported" } },
		});

		const shown = await call<IssueShow>("issue_show", { ref });
		if (!shown.ok) throw new Error(JSON.stringify(shown.error));
		expect(
			shown.data.evidence?.criteria.map((c) => [c.id, c.current?.id, c.current?.provenance]),
		).toStrictEqual([
			["AC-1", `${ref}-ev3`, "self_reported"],
			["AC-2", `${ref}-ev1`, "observed"],
		]);
		expect(evidenceFiles(atlas)).toStrictEqual([`${ref}-ev1.md`, `${ref}-ev2.md`, `${ref}-ev3.md`]);
	});
});
