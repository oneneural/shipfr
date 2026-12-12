import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { ActivityList, Envelope, IssueCreate, IssueEdit, IssueShow } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, shipfr } from "./service-harness.ts";

// SHIP-329.6 (ADR 0026, Reopening): a move out of Done writes a `reopened` review with the move and states the
// consequences, the same from `issue move`, `issue edit --status` and MCP's `issue_move`; activity says reopened; from
// the binary as people and agents run it.

type M = ReturnType<typeof machine>;
type W = { m: M; atlas: string; ref: string };

const REVIEWS = join(".shipfr", "reviews");

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

function cli<T>(w: { m: M; atlas: string }, args: readonly string[], actor = "dana"): Envelope<T> {
	const run = shipfr([...args, "--json"], w.atlas, w.m, { SHIPFR_ACTOR: actor });
	return JSON.parse(run.stdout) as Envelope<T>;
}

function human(w: { m: M; atlas: string }, args: readonly string[], code = 0): string {
	const run = shipfr(args, w.atlas, w.m, { SHIPFR_ACTOR: "dana" });
	expect(run.code, run.stderr).toBe(code);
	return run.stdout + run.stderr;
}

const reviewFiles = (atlas: string): string[] =>
	existsSync(join(atlas, REVIEWS)) ? readdirSync(join(atlas, REVIEWS)).sort() : [];

/** Atlas (the simple workflow) with a new issue Done whose two criteria CI observed. */
async function done(): Promise<W> {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	const w = { m, atlas };
	const created = data(
		cli<IssueCreate>(w, [
			"issue",
			"create",
			"--title",
			"Share a trip by link",
			"--ac",
			"A signed-out visitor opens the link",
			"--ac",
			"The owner revokes the link",
		]),
	);
	const ref = created.issue.id ?? "";
	data(
		cli(w, ["issue", "evidence", ref, "--ac", "1,2", "--passed", "--source", "ci: run 812"], "ci"),
	);
	data(cli(w, ["issue", "move", ref, "--to", "done"]));
	// Evidence counts as stale only when recorded before the reopen's second.
	await new Promise((resolve) => setTimeout(resolve, 1100));
	return { m, atlas, ref };
}

describe("a reopen from the CLI (ADR 0026)", () => {
	it("checks it, then writes the reopened review with the move and prints what it does", async () => {
		const w = await done();
		const { ref } = w;
		expect(human(w, ["issue", "move", ref, "--to", "in_progress", "--check"])).toContain(
			[
				`${ref} can move from Done to In Progress, reopening it. Nothing was written (--check).`,
			].join("\n"),
		);
		expect(reviewFiles(w.atlas)).toStrictEqual([]);

		const said = human(w, [
			"issue",
			"move",
			ref,
			"--to",
			"in_progress",
			"--reason",
			"The revoked link still shows the title.",
		]);
		expect(said).toContain("Reopened, moving it from Done to In Progress.");
		expect(said).toContain(`Recorded  ${ref}-r1  .shipfr/reviews/${ref}-r1.md`);
		expect(said).toContain("Reason    The revoked link still shows the title.");
		expect(said).toContain(
			[
				"What the reopen does",
				`  - ${ref}-ev1 is now stale (reopened) and no longer counts: Done needs new evidence`,
				"  - The plan has no approval to keep",
				"  - The issue has no claim, and the reopen takes none",
				"  - No record was edited or deleted",
			].join("\n"),
		);
		expect(reviewFiles(w.atlas)).toStrictEqual([`${ref}-r1.md`]);
		const review = readFileSync(join(w.atlas, REVIEWS, `${ref}-r1.md`), "utf8");
		expect(review).toContain("decision: reopened\n");
		expect(review).toContain("move:\n  from: done\n  to: in_progress\n");
		expect(review).toContain('reason: "The revoked link still shows the title."\n');
		expect(review).toContain('actor: "dana"\nvia: cli\n');

		// The issue shows the reopen among its reviews and its evidence stale (reopened).
		const shown = data(cli<IssueShow>(w, ["issue", "show", ref]));
		expect(shown.reviews?.reviews.map((r) => [r.id, r.decision, r.standing])).toStrictEqual([
			[`${ref}-r1`, "reopened", "verified"],
		]);
		expect(
			shown.evidence?.criteria.map((c) => [c.id, c.current, c.stale[0]?.reasons]),
		).toStrictEqual([
			["AC-1", null, ["reopened"]],
			["AC-2", null, ["reopened"]],
		]);
		const text = human(w, ["issue", "show", ref]);
		expect(text).toContain(`${ref}-r1  reopened Done to In Progress  verified  dana (cli)`);
		expect(text).toContain("  Reason   The revoked link still shows the title.");
		expect(text).toContain(`AC-1  stale  ${ref}-ev1: the issue was reopened`);

		// Activity says reopened, with the review.
		const activity = data(cli<ActivityList>(w, ["activity"]));
		expect(activity.entries[0]).toMatchObject({
			kind: "issue.moved",
			move: { from: "done", to: "in_progress" },
			review: { id: `${ref}-r1`, decision: "reopened" },
		});
		expect(human(w, ["activity"])).toContain(
			`reopened ${ref}, moving it from Done to In Progress (${ref}-r1)`,
		);
	});

	it("gives issue edit --status the same answer, and refuses a reason for a move that isn't a reopen", async () => {
		const w = await done();
		const edited = data(cli<IssueEdit>(w, ["issue", "edit", w.ref, "--status", "todo"]));
		expect(edited.reopen).toMatchObject({
			review: `${w.ref}-r1`,
			reason: null,
			evidence: [`${w.ref}-ev1`],
			approvals: [],
			claim: null,
		});
		const refused = cli(w, ["issue", "move", w.ref, "--to", "in_progress", "--reason", "x"]);
		expect(refused.ok ? refused : refused.error).toMatchObject({
			code: "invalid_input",
			details: { field: "reopen.reason" },
		});
		expect(reviewFiles(w.atlas)).toStrictEqual([`${w.ref}-r1.md`]);
	});
});

describe("a reopen over MCP (ADR 0026)", () => {
	it("issue_move takes a reopen_reason and answers the same consequences", async () => {
		const w = await done();
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--actor", "ship-cl"],
			cwd: w.atlas,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: w.m.home,
				SHIPFR_HOME: w.m.data,
				NO_COLOR: "1",
			}),
			stderr: "pipe",
		});
		const client = new Client({ name: "claude-code", version: "0" });
		await client.connect(transport);
		agents.push(client);
		const call = async <T>(name: string, args: Record<string, unknown>): Promise<Envelope<T>> =>
			(await client.callTool({ name, arguments: args }))
				.structuredContent as unknown as Envelope<T>;
		const revision = data(await call<IssueShow>("issue_show", { ref: w.ref })).issue.revision;
		const moved = data(
			await call<IssueEdit>("issue_move", {
				ref: w.ref,
				to: "in_progress",
				reopen_reason: "CI found a regression.",
				expected_revision: revision,
				idempotency_key: "m-1",
			}),
		);
		expect(moved.reopen).toMatchObject({
			review: `${w.ref}-r1`,
			reason: "CI found a regression.",
			evidence: [`${w.ref}-ev1`],
			consequences: [
				`${w.ref}-ev1 is now stale (reopened) and no longer counts: Done needs new evidence`,
				"The plan has no approval to keep",
				"The issue has no claim, and the reopen takes none",
				"No record was edited or deleted",
			],
		});
		const review = readFileSync(join(w.atlas, REVIEWS, `${w.ref}-r1.md`), "utf8");
		expect(review).toContain('actor: "ship-cl"\n');
		expect(review).toContain('via: "mcp claude-code"\n');
	});
});
