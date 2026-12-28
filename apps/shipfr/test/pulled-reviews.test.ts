import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	Envelope,
	EvidenceList,
	IssueContext,
	IssueShow,
	ReviewList,
	ShipfrError,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { reviewed, shareReviews } from "./pulled-reviews.ts";
import { bin } from "./service-harness.ts";

// SHIP-710, ADR 0026's amendment: a decision given on this computer outlives its file. A real `git pull` takes the
// review's file away, or alters it: the plan never reads approved for it, every answer says what is missing and what a
// person does next, and a person decides again in one step.

type M = ReturnType<typeof machine>;

const entry = fileURLToPath(new URL("./crash-entry.ts", import.meta.url));

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

async function mcp(m: M, cwd: string) {
	const client = new Client({ name: "pulled-reviews-test", version: "0" });
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start"],
			cwd,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
			}),
			stderr: "pipe",
		}),
	);
	agents.push(client);
	return async <T>(name: string, args: Record<string, unknown>): Promise<Envelope<T>> =>
		(await client.callTool({ name, arguments: args })).structuredContent as unknown as Envelope<T>;
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

function refusal<T>(envelope: Envelope<T>): Pick<ShipfrError, "code" | "details"> {
	if (envelope.ok) throw new Error(`expected a refusal: ${JSON.stringify(envelope.data)}`);
	return envelope.error;
}

function warned(envelope: Envelope<unknown>): unknown[] {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return (envelope.meta.warnings ?? []).filter((one) => one.code === "review.missing");
}

/** `shipfr` as a person at a terminal of their own runs it, answering yes. */
function person(m: M, cwd: string, ...args: string[]): string {
	const run = spawnSync(process.execPath, [entry, ...args], {
		cwd,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: m.home,
			SHIPFR_HOME: m.data,
			SHIPFR_ACTOR: "dana",
			NO_COLOR: "1",
			SHIPFR_TEST_TTY: "1",
		}),
		input: "yes\n",
		encoding: "utf8",
		timeout: 30_000,
	});
	expect(run.status, `shipfr ${args.join(" ")}\n${run.stdout}\n${run.stderr}`).toBe(0);
	return run.stdout;
}

const R1 = "reviews/ATL-41-r1.md";
const R2 = "reviews/ATL-41-r2.md";
const NEXT =
	"A person decides again: `shipfr issue approve ATL-41` or `shipfr issue request-changes ATL-41 --reason <text>` in a terminal, or the same buttons on the issue's page. If the file comes back as it was, it counts again by itself.";

/** A project whose In Progress needs an approved plan and whose Done needs evidence, and an agent's MCP session. */
async function setup() {
	const m = machine();
	const atlas = m.project("atlas");
	const run = async <T>(...args: string[]): Promise<Envelope<T>> =>
		JSON.parse((await m.runNow([...args, "--json"], atlas)).stdout) as Envelope<T>;
	await reviewed(m, atlas);
	const agent = await mcp(m, atlas);
	const revision = async (): Promise<string> =>
		data(await agent<IssueShow>("issue_show", { ref: "ATL-41" })).issue.revision as string;
	return {
		m,
		atlas,
		run,
		agent,
		dana: (...args: string[]) => person(m, atlas, ...args),
		check: async (to: string) =>
			agent<unknown>("issue_move", {
				ref: "ATL-41",
				to,
				check: true,
				expected_revision: await revision(),
			}),
	};
}

const reasonsOf = (error: Pick<ShipfrError, "details">): readonly Record<string, unknown>[] =>
	error.details?.reasons as readonly Record<string, unknown>[];

describe("a pull that takes away the changes dana requested", () => {
	it.each([
		["removes", "missing", "the file of that review is missing here"],
		["alters", "altered", "the file of that review has been altered"],
	] as const)(
		"%s their review: the approval before it doesn't stand",
		async (how, problem, words) => {
			const { m, atlas, run, agent, dana, check } = await setup();
			dana("issue", "approve", "ATL-41");
			dana("issue", "request-changes", "ATL-41", "--reason", "Keep the old table");
			const theirs = shareReviews(m, atlas);
			const given = theirs.read(R2);
			if (how === "removes") theirs.remove(R2);
			else theirs.put(R2, given.replace("Keep the old table", "Keep the old tables"));
			theirs.pull();
			expect(existsSync(join(atlas, ".shipfr", R2))).toBe(how === "alters");

			// The gate holds and names the review.
			const asked = `dana requested changes to the plan (ATL-41-r2), and ${words}`;
			const refused = refusal(await check("in_progress"));
			expect(refused.code).toBe("workflow.transition_refused");
			expect(reasonsOf(refused)).toStrictEqual([
				{
					code: "plan_approval",
					message: asked,
					problem: "decision_missing",
					state: "changes_requested",
					review: "ATL-41-r2",
					unverified: null,
				},
			]);

			// Every answer says so, and what a person does next.
			const message = `${asked}. The plan stays at changes requested until a person decides again. ${NEXT}`;
			const warning = {
				code: "review.missing",
				severity: "warning",
				message,
				details: {
					review: "ATL-41-r2",
					file: `.shipfr/${R2}`,
					decision: "changes_requested",
					actor: "dana",
					problem,
				},
			};
			const missing = [{ id: "ATL-41-r2", decision: "changes_requested", problem, next: NEXT }];
			const shown = await agent<IssueShow>("issue_show", { ref: "ATL-41" });
			expect(data(shown).reviews).toMatchObject({ state: "changes_requested", missing });
			expect(warned(shown)).toStrictEqual([warning]);
			const plan = await run<ReviewList>("issue", "plan", "ATL-41");
			expect(data(plan)).toMatchObject({ state: "changes_requested", missing });
			expect(warned(plan)).toStrictEqual([warning]);
			const pack = await agent<IssueContext>("issue_context", { ref: "ATL-41" });
			expect(warned(pack)).toStrictEqual([warning]);
			expect(JSON.stringify(data(pack))).toContain(asked);
			for (const args of [
				["issue", "show", "ATL-41"],
				["issue", "plan", "ATL-41"],
			]) {
				const human = await m.runNow(args, atlas);
				const text = `${human.stdout}\n${human.stderr}`.replace(/\s+/g, " ");
				expect(text).toContain(asked);
				expect(text).toContain("shipfr issue approve ATL-41");
			}

			// An agent can't decide for them, nor override what is missing.
			expect(refusal(await run("issue", "approve", "ATL-41")).code).toBe("review.person_required");
			const move = [
				"issue",
				"move",
				"ATL-41",
				"--to",
				"in_progress",
				"--override",
				"--reason",
				"x",
			];
			expect(refusal(await run(...move)).code).toBe("review.person_required");

			// Dana decides again in one step, under a number never used, and the gate follows.
			expect(dana("issue", "approve", "ATL-41").replace(/\s+/g, " ")).toContain(asked);
			expect(existsSync(join(atlas, ".shipfr", "reviews/ATL-41-r3.md"))).toBe(true);
			const after = await agent<IssueShow>("issue_show", { ref: "ATL-41" });
			expect(data(after).reviews).toMatchObject({ state: "approved" });
			expect(data(after).reviews).not.toHaveProperty("missing");
			expect(warned(after)).toStrictEqual([]);
			expect((await check("in_progress")).ok).toBe(true);
		},
	);

	it("counts the review again when the next pull brings it back", async () => {
		const { m, atlas, agent, dana, check } = await setup();
		dana("issue", "approve", "ATL-41");
		dana("issue", "request-changes", "ATL-41", "--reason", "Keep the old table");
		const theirs = shareReviews(m, atlas);
		const given = theirs.read(R2);
		theirs.remove(R2);
		theirs.pull();
		theirs.put(R2, given);
		theirs.pull();
		const shown = await agent<IssueShow>("issue_show", { ref: "ATL-41" });
		expect(warned(shown)).toStrictEqual([]);
		expect(data(shown).reviews).toMatchObject({ state: "changes_requested" });
		expect(reasonsOf(refusal(await check("in_progress")))).toMatchObject([
			{ problem: "changes_requested", review: "ATL-41-r2" },
		]);
	});

	it("says a lost approval is missing, and approves nothing for it", async () => {
		const { m, atlas, agent, dana, check } = await setup();
		dana("issue", "approve", "ATL-41");
		const theirs = shareReviews(m, atlas);
		theirs.remove(R1);
		theirs.pull();
		const shown = await agent<IssueShow>("issue_show", { ref: "ATL-41" });
		expect(data(shown).reviews).toMatchObject({
			state: "unreviewed",
			missing: [{ id: "ATL-41-r1", decision: "approved", problem: "missing", next: NEXT }],
		});
		expect(reasonsOf(refusal(await check("in_progress")))).toMatchObject([
			{ problem: "no_approval", review: null },
			{
				problem: "decision_missing",
				review: "ATL-41-r1",
				message: "dana approved the plan (ATL-41-r1), and the file of that review is missing here",
			},
		]);
	});
});

describe("a branch without the reviews, switched to and back", () => {
	it("names nothing as missing off the home branch, and changes nothing back on it", async () => {
		const { m, atlas, run, agent, dana, check } = await setup();
		const theirs = shareReviews(m, atlas);
		theirs.git("branch", "before");
		dana("issue", "approve", "ATL-41");
		dana("issue", "request-changes", "ATL-41", "--reason", "Keep the old table");
		theirs.commit();
		theirs.git("switch", "-q", "before");
		expect(existsSync(join(atlas, ".shipfr", R2))).toBe(false);
		for (const answer of [
			await agent<IssueShow>("issue_show", { ref: "ATL-41" }),
			await run<ReviewList>("issue", "plan", "ATL-41"),
			await agent<IssueContext>("issue_context", { ref: "ATL-41" }),
		]) {
			expect(warned(answer)).toStrictEqual([]);
			expect(answer.ok && answer.meta.warnings).toMatchObject([
				{ code: "project.branch_switched" },
			]);
			expect(JSON.stringify(answer)).not.toContain('"missing":[');
		}
		theirs.git("switch", "-q", "main");
		const back = await agent<IssueShow>("issue_show", { ref: "ATL-41" });
		expect(warned(back)).toStrictEqual([]);
		expect(data(back).reviews).toMatchObject({ state: "changes_requested" });
		expect(reasonsOf(refusal(await check("in_progress")))).toMatchObject([
			{ problem: "changes_requested" },
		]);
	});
});

describe("a pull that takes away a reopen", () => {
	it.each(["removes", "alters"] as const)(
		"%s its review: the evidence from before it stays stale",
		async (how) => {
			const { m, atlas, run, agent, dana, check } = await setup();
			dana("issue", "approve", "ATL-41");
			const evidence = [
				"issue",
				"evidence",
				"ATL-41",
				"--actor",
				"ci",
				"--ac",
				"AC-1",
				"--passed",
				"--source",
			];
			data(await run(...evidence, "pnpm test"));
			for (const to of ["in_progress", "done"])
				data(await run("issue", "move", "ATL-41", "--to", to));
			// Evidence of the reopen's own second still stands.
			await new Promise((resolve) => setTimeout(resolve, 1100));
			dana("issue", "move", "ATL-41", "--to", "in_progress", "--reason", "Not yet");
			const theirs = shareReviews(m, atlas);
			const text = theirs.read(R2);
			expect(text).toContain("decision: reopened");
			if (how === "removes") theirs.remove(R2);
			else theirs.put(R2, text.replace("Not yet", "Not now"));
			theirs.pull();

			const stale = reasonsOf(refusal(await check("done")));
			expect(stale).toMatchObject([{ code: "evidence", problem: "stale", stale: ["reopened"] }]);
			const shown = await agent<IssueShow>("issue_show", { ref: "ATL-41" });
			const [warning] = warned(shown) as { message: string }[];
			expect(warned(shown)).toHaveLength(1);
			expect(warning?.message).toContain("reopened ATL-41 (ATL-41-r2)");
			// Its way out is new evidence, never a new approval.
			expect(warning?.message).toContain("Record new evidence for AC-1:");
			expect(warning?.message).not.toContain("issue approve");
			expect(warned(await run<ReviewList>("issue", "plan", "ATL-41"))).toStrictEqual(warned(shown));

			data(await run(...evidence, "pnpm test again"));
			expect(data(await run<EvidenceList>("issue", "evidence", "ATL-41")).criteria).toMatchObject([
				{ id: "AC-1", current: { id: "ATL-41-ev2" } },
			]);
			expect(warned(await agent<IssueShow>("issue_show", { ref: "ATL-41" }))).toStrictEqual([]);
			expect((await check("done")).ok).toBe(true);
		},
	);
});

describe("an issue renumbered by hand", () => {
	it("raises no alarm, and its reviews count for the new ID no more than they did", async () => {
		const { atlas, agent, dana } = await setup();
		dana("issue", "approve", "ATL-41");
		const file = join(atlas, ".shipfr", "issues", "ATL-41-plan-the-trip-page.md");
		writeFileSync(file, readFileSync(file, "utf8").replace(/^id: .*$/m, 'id: "ATL-77"'));
		const shown = await agent<IssueShow>("issue_show", { ref: "ATL-77" });
		expect(warned(shown)).toStrictEqual([]);
		expect(data(shown).reviews).toMatchObject({ state: "unreviewed" });
	});
});

describe("a pull that renumbers the issue and renames only the approval with it", () => {
	it("holds the gate for the changes dana requested, named as any other request", async () => {
		const { m, atlas, run, agent, dana } = await setup();
		dana("issue", "approve", "ATL-41");
		dana("issue", "request-changes", "ATL-41", "--reason", "Keep the old table");
		const theirs = shareReviews(m, atlas);
		const issue = "issues/ATL-41-plan-the-trip-page.md";
		theirs.put(
			"issues/ATL-77-plan-the-trip-page.md",
			theirs.read(issue).replace(/^id: .*$/m, 'id: "ATL-77"'),
		);
		theirs.remove(issue);
		theirs.put("reviews/ATL-77-r1.md", theirs.read(R1));
		theirs.pull();

		const shown = await agent<IssueShow>("issue_show", { ref: "ATL-77" });
		expect(data(shown).reviews?.state).toBe("changes_requested");
		// Its file is there as dana left it: nothing is missing.
		expect(warned(shown)).toStrictEqual([]);
		expect(data(shown).reviews).not.toHaveProperty("missing");
		expect(data(await run<ReviewList>("issue", "plan", "ATL-77")).state).toBe("changes_requested");
		const refused = refusal(
			await agent<unknown>("issue_move", {
				ref: "ATL-77",
				to: "in_progress",
				check: true,
				expected_revision: data(shown).issue.revision as string,
			}),
		);
		expect(reasonsOf(refused)).toStrictEqual([
			{
				code: "plan_approval",
				message: "dana requested changes to the plan (ATL-41-r2)",
				problem: "changes_requested",
				state: "changes_requested",
				review: "ATL-41-r2",
				unverified: null,
			},
		]);

		dana("issue", "approve", "ATL-77");
		expect(data(await agent<IssueShow>("issue_show", { ref: "ATL-77" })).reviews?.state).toBe(
			"approved",
		);
	});
});

describe("a fork of the project", () => {
	it("starts with no decisions of its own: its reviews count by their files, and one that is gone is not named", async () => {
		const { m, atlas, dana } = await setup();
		dana("issue", "approve", "ATL-41");
		dana("issue", "request-changes", "ATL-41", "--reason", "Keep the old table");
		const copy = join(m.home, "copy");
		cpSync(atlas, copy, { recursive: true });
		data(JSON.parse((await m.runNow(["project", "add", "--fork", "--json"], copy)).stdout));
		const plan = async (): Promise<Envelope<ReviewList>> =>
			JSON.parse((await m.runNow(["issue", "plan", "ATL-41", "--json"], copy)).stdout);
		expect(data(await plan()).state).toBe("changes_requested");
		rmSync(join(copy, ".shipfr", R2));
		const after = await plan();
		expect(data(after).state).toBe("approved");
		expect(warned(after)).toStrictEqual([]);
	});
});
