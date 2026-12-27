import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	ActivityList,
	Envelope,
	IssueShow,
	Outcome,
	ReviewAdd,
	ReviewList,
	ReviewPlanInput,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { main } from "../src/compose.ts";
import { failed, machine, revisionIn, success } from "./harness.ts";
import { turn } from "./racing.ts";
import { bin, serviceFiles, startService } from "./service-harness.ts";

// SHIP-329.2 (ADR 0026): a person's review of the exact plan revision, from the CLI in a terminal and from a token call
// marked as one, sealed with the data folder's review key; refused for a program, an agent and MCP; and every review
// shown as verified, unverified (with why) or stale, from the binary as people and agents run it.

type M = ReturnType<typeof machine>;

const REVIEWS = join(".shipfr", "reviews");
const ATL_42 = join(".shipfr", "issues", "ATL-42-add-email-sign-in.md");
const sha = (text: string): string =>
	`sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
const PLAN = "1. Send the code.\n2. Check it.";

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

async function planned(): Promise<{ m: M; atlas: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	const set = await m.run(
		[
			"issue",
			"note",
			"ATL-42",
			"--section",
			"plan",
			"--set",
			"--body-file",
			"-",
			"--expected-revision",
			await revisionIn(m, "issue", "ATL-42", atlas),
		],
		atlas,
		undefined,
		`${PLAN}\n`,
	);
	expect(set.code, set.stderr).toBe(0);
	return { m, atlas };
}

/** `shipfr <args>` in-process as from a terminal: standard input and output are TTYs, and `typed` is what is typed. */
async function inTerminal(
	m: M,
	args: readonly string[],
	cwd: string,
	typed: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
	let stdout = "";
	let stderr = "";
	const code = await main({
		argv: args,
		cwd,
		env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1", SHIPFR_ACTOR: "dana" },
		platform: process.platform,
		home: m.home,
		stdin: {
			isTTY: true,
			async *[Symbol.asyncIterator]() {
				yield typed;
			},
		},
		stdout: { write: (text: string) => (stdout += text), isTTY: true },
		stderr: { write: (text: string) => (stderr += text), isTTY: true },
	});
	return { code, stdout, stderr };
}

const reviewFiles = (atlas: string): string[] =>
	existsSync(join(atlas, REVIEWS)) ? readdirSync(join(atlas, REVIEWS)).sort() : [];

describe("a plan review from the CLI (ADR 0026)", () => {
	it("approves and requests changes from a terminal, each a sealed file naming the plan revision and text", async () => {
		const { m, atlas } = await planned();
		const issueFile = join(atlas, ATL_42);
		const before = readFileSync(issueFile);

		const approved = await inTerminal(m, ["issue", "approve", "ATL-42"], atlas, "yes\n");
		expect(approved.code, approved.stderr).toBe(0);
		expect(approved.stdout).toContain(sha(PLAN));
		expect(approved.stdout).toContain("2. Check it.");
		expect(approved.stdout).toContain("Type yes to confirm");
		expect(approved.stdout).toContain("Approved the plan of ATL-42  ATL-42-r1");
		const text = readFileSync(join(atlas, REVIEWS, "ATL-42-r1.md"), "utf8");
		expect(text).toMatch(
			new RegExp(
				`^---\\nschema_version: 1\\nuid: "[0-9a-f-]+"\\nid: "ATL-42-r1"\\nproject_uid: "[0-9a-f-]+"\\nissue_uid: "[0-9a-f-]+"\\ndecision: approved\\nplan_revision: "${sha(PLAN)}"\\nactor: "dana"\\nvia: terminal\\ncreated_at: "[0-9T:.-]+Z"\\nseal: "hmac-sha256:[0-9a-f]{64}"\\n---\\n${PLAN}\\n$`,
			),
		);
		// The key: 32 bytes at 0600 in the data folder, and nowhere in the review.
		const key = readFileSync(join(m.data, "review.key"));
		expect(key).toHaveLength(32);
		expect(text).not.toContain(key.toString("hex"));
		// The issue file never changes.
		expect(readFileSync(issueFile)).toStrictEqual(before);

		const asked = await inTerminal(
			m,
			["issue", "request-changes", "ATL-42", "--reason", "Say how the code is sent."],
			atlas,
			"y\n",
		);
		expect(asked.code, asked.stderr).toBe(0);
		expect(readFileSync(join(atlas, REVIEWS, "ATL-42-r2.md"), "utf8")).toContain(
			'decision: changes_requested\nplan_revision: "',
		);

		const reviews = success<ReviewList>(
			await m.run(["issue", "reviews", "ATL-42", "--json"], atlas),
		).data;
		expect(reviews.state).toBe("changes_requested");
		expect(reviews.reviews.map((r) => [r.id, r.decision, r.standing])).toStrictEqual([
			["ATL-42-r1", "approved", "verified"],
			["ATL-42-r2", "changes_requested", "verified"],
		]);
		const shown = await m.run(["issue", "show", "ATL-42"], atlas);
		expect(shown.stdout).toMatch(/\nReview +Changes requested\n/);
		expect(shown.stdout).toContain("ATL-42-r2  changes requested  verified  dana (terminal)");

		// Not confirmed: nothing more is written.
		const declined = await inTerminal(m, ["issue", "approve", "ATL-42"], atlas, "no\n");
		expect(declined.code).toBe(2);
		expect(reviewFiles(atlas)).toStrictEqual(["ATL-42-r1.md", "ATL-42-r2.md"]);

		// The activity log records each review.
		const activity = success<ActivityList>(await m.run(["activity", "--json"], atlas)).data;
		expect(
			activity.entries.filter((e) => e.review !== null).map((e) => [e.kind, e.review]),
		).toStrictEqual([
			["review.added", { id: "ATL-42-r2", decision: "changes_requested" }],
			["review.added", { id: "ATL-42-r1", decision: "approved" }],
		]);
	});

	it("is refused with review.person_required without a terminal or with --json, and writes nothing", async () => {
		const { m, atlas } = await planned();
		const piped = await m.run(["issue", "approve", "ATL-42", "--actor", "dana"], atlas);
		expect(piped.code).toBe(5);
		expect(piped.stderr).toContain("review.person_required");
		const json = await inTerminal(m, ["issue", "approve", "ATL-42", "--json"], atlas, "yes\n");
		expect(json.code).toBe(5);
		expect(failed(json).error).toMatchObject({
			code: "review.person_required",
			details: { reason: "json" },
		});
		expect(reviewFiles(atlas)).toStrictEqual([]);
		expect(existsSync(join(m.data, "review.key"))).toBe(false);
	});

	it("shows what changed since the last approved revision with issue plan --diff, and marks the approval stale", async () => {
		const { m, atlas } = await planned();
		expect((await inTerminal(m, ["issue", "approve", "ATL-42"], atlas, "yes\n")).code).toBe(0);
		const file = join(atlas, ATL_42);
		writeFileSync(
			file,
			readFileSync(file, "utf8").replace("2. Check it.\n", "2. Check it.\n3. Expire it.\n"),
		);
		const plan = await m.run(["issue", "plan", "ATL-42", "--diff"], atlas);
		expect(plan.code, plan.stderr).toBe(0);
		expect(plan.stdout).toContain("Stale: the plan changed since it was reviewed");
		expect(plan.stdout).toContain(
			`Since ATL-42-r1 approved ${sha(PLAN).slice(0, 19)}, now ${sha(`${PLAN}\n3. Expire it.`).slice(0, 19)}:`,
		);
		expect(plan.stdout).toContain("  1. Send the code.\n  2. Check it.\n+ 3. Expire it.\n");
		const list = success<ReviewList>(
			await m.run(["issue", "plan", "ATL-42", "--json"], atlas),
		).data;
		expect(list.state).toBe("stale");
		expect(list.reviews[0]?.standing).toBe("stale");
		expect(list.diff?.lines).toStrictEqual([
			{ op: " ", text: "1. Send the code." },
			{ op: " ", text: "2. Check it." },
			{ op: "+", text: "3. Expire it." },
		]);
	});

	it("never counts a review written or edited by hand, an approved_by key, or one whose key is gone or replaced", async () => {
		const { m, atlas } = await planned();
		expect((await inTerminal(m, ["issue", "approve", "ATL-42"], atlas, "yes\n")).code).toBe(0);
		const r1 = join(atlas, REVIEWS, "ATL-42-r1.md");
		const sealed = readFileSync(r1, "utf8");
		const state = async () =>
			success<ReviewList>(await m.run(["issue", "reviews", "ATL-42", "--json"], atlas)).data;

		// A copy by hand under another name: its seal names ATL-42-r1, so it doesn't match.
		writeFileSync(
			join(atlas, REVIEWS, "ATL-42-r2.md"),
			sealed.replace('id: "ATL-42-r1"', 'id: "ATL-42-r2"'),
		);
		// One with no seal at all.
		writeFileSync(
			join(atlas, REVIEWS, "ATL-42-r3.md"),
			sealed.replace('id: "ATL-42-r1"', 'id: "ATL-42-r3"').replace(/seal: .*\n/, ""),
		);
		let list = await state();
		expect(list.reviews.map((r) => [r.id, r.standing, r.unverified])).toStrictEqual([
			["ATL-42-r1", "verified", null],
			["ATL-42-r2", "unverified", "bad_seal"],
			["ATL-42-r3", "unverified", "no_seal"],
		]);
		expect(list.state).toBe("approved");

		// An edit of the sealed one, or an approved_by key in the issue: not approved.
		writeFileSync(r1, sealed.replace('actor: "dana"', 'actor: "lee"'));
		const file = join(atlas, ATL_42);
		writeFileSync(file, readFileSync(file, "utf8").replace("---\n", "---\napproved_by: dana\n"));
		list = await state();
		expect(list.reviews[0]).toMatchObject({ standing: "unverified", unverified: "bad_seal" });
		expect(list.state).toBe("unreviewed");
		writeFileSync(r1, sealed);
		expect((await state()).state).toBe("approved");

		// The key gone: nothing can be checked. Replaced: nothing matches.
		const keyFile = join(m.data, "review.key");
		const key = readFileSync(keyFile);
		rmSync(keyFile);
		list = await state();
		expect(list.reviews[0]).toMatchObject({ standing: "unverified", unverified: "no_key" });
		expect(list.state).toBe("unreviewed");
		writeFileSync(keyFile, Buffer.alloc(32, 7), { mode: 0o600 });
		expect((await state()).reviews[0]).toMatchObject({ unverified: "bad_seal" });
		writeFileSync(keyFile, key, { mode: 0o600 });
		expect((await state()).state).toBe("approved");

		// A file that can't be read is a note on it, never an approval and never a failure of the issue.
		writeFileSync(join(atlas, REVIEWS, "ATL-42-r4.md"), "---\nid: [unclosed\n---\n");
		list = await state();
		expect(list.reviews.at(-1)).toMatchObject({ id: "ATL-42-r4", standing: "invalid" });
		expect(list.state).toBe("approved");
		expect(
			success<IssueShow>(await m.run(["issue", "show", "ATL-42", "--json"], atlas)).data.reviews
				?.state,
		).toBe("approved");
	});
});

describe("a plan review through the service (ADR 0026)", () => {
	async function call<T>(
		address: string,
		token: string,
		method: string,
		body: unknown,
	): Promise<{ status: number; outcome: Outcome<T> }> {
		const response = await fetch(`${address}/v1/${method}`, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
			body: JSON.stringify(body),
		});
		return { status: response.status, outcome: (await response.json()) as Outcome<T> };
	}

	it("writes a review for a token call marked as a terminal's, refuses one that isn't, and refuses a stale plan", async () => {
		const { m, atlas } = await planned();
		const service = await startService(m);
		const token = serviceFiles(m).read()?.token ?? "";
		const input: ReviewPlanInput = {
			scope: { cwd: atlas },
			ref: "ATL-42",
			decision: "approved",
			plan_revision: sha(PLAN),
		};

		for (const author of [
			undefined,
			{ actor: "agent", via: "mcp" },
			{ actor: "dana", via: "cli" },
		]) {
			const refused = await call<ReviewAdd>(service.address, token, "reviewPlan", {
				...input,
				...(author === undefined ? {} : { author }),
			});
			expect(refused.status).toBe(422);
			expect(refused.outcome).toMatchObject({
				ok: false,
				error: { code: "review.person_required" },
			});
		}
		expect(reviewFiles(atlas)).toStrictEqual([]);

		const stale = await call<ReviewAdd>(service.address, token, "reviewPlan", {
			...input,
			plan_revision: sha("1. Something else."),
			author: { actor: "dana", via: "terminal" },
		});
		expect(stale.outcome).toMatchObject({
			ok: false,
			error: {
				code: "conflict.stale_revision",
				details: { field: "plan", current_revision: sha(PLAN) },
			},
		});
		expect(reviewFiles(atlas)).toStrictEqual([]);

		// Two reviews at once: both written, one number each.
		const both = await Promise.all(
			["k-1", "k-2"].map((key) =>
				turn(() =>
					call<ReviewAdd>(service.address, token, "reviewPlan", {
						...input,
						author: { actor: "dana", via: "terminal" },
						idempotency_key: key,
					}),
				),
			),
		);
		expect(both.map((b) => b.outcome.ok)).toStrictEqual([true, true]);
		expect(reviewFiles(atlas)).toStrictEqual(["ATL-42-r1.md", "ATL-42-r2.md"]);
		const listed = await call<ReviewList>(service.address, token, "listReviews", {
			scope: { cwd: atlas },
			ref: "ATL-42",
		});
		expect(
			listed.outcome.ok ? listed.outcome.value.reviews.map((r) => r.standing) : listed.outcome,
		).toStrictEqual(["verified", "verified"]);
	});
});

describe("plan reviews and MCP (ADR 0026)", () => {
	it("has no tool to approve or request changes, and issue_show gives the reviews", async () => {
		const { m, atlas } = await planned();
		expect((await inTerminal(m, ["issue", "approve", "ATL-42"], atlas, "yes\n")).code).toBe(0);
		await startService(m);
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--actor", "ship-cl52"],
			cwd: atlas,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
			}),
			stderr: "pipe",
		});
		const agent = new Client({ name: "ship-cl52", version: "0" });
		await agent.connect(transport);
		agents.push(agent);

		const { tools } = await agent.listTools();
		const names = tools.map((t) => t.name);
		expect(names).toContain("issue_show");
		expect(names.filter((n) => /approv|review|request_changes/.test(n))).toStrictEqual([]);

		const result = await agent.callTool({ name: "issue_show", arguments: { ref: "ATL-42" } });
		const envelope = result.structuredContent as unknown as Envelope<IssueShow>;
		if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
		expect(envelope.data.reviews?.state).toBe("approved");
		expect(envelope.data.reviews?.reviews.map((r) => [r.id, r.standing])).toStrictEqual([
			["ATL-42-r1", "verified"],
		]);
	});
});
