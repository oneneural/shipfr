import { spawn } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	Envelope,
	IssueList,
	IssueRank,
	IssueShow,
	MilestoneList,
	MilestoneRank,
	MilestoneShow,
	ReadyList,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { turn } from "./racing.ts";
import { bin, shipfr, startService } from "./service-harness.ts";

// SHIP-289.1 (ADR 0018): the manual order from the binary as people run it: `issue rank` from a project folder, the
// order `issue list` and `issue ready` give, `issue_rank` over MCP, and two processes moving issues at once.

type M = ReturnType<typeof machine>;
type W = { m: M; atlas: string };

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

/** Atlas with three more To Do issues: ATL-44 to ATL-46. */
function atlas(): W {
	const m = machine();
	const atlas = m.project("atlas");
	const w = { m, atlas };
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	for (const title of ["Pack list", "Share a trip", "Offline maps"]) {
		expect(cli(w, ["issue", "create", "--title", title]).code).toBe(0);
	}
	return w;
}

function cli<T>(w: W, args: readonly string[]): { code: number; envelope: Envelope<T> } {
	const run = shipfr([...args, "--json"], w.atlas, w.m, { SHIPFR_ACTOR: "dana" });
	return { code: run.code ?? -1, envelope: JSON.parse(run.stdout) as Envelope<T> };
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

const order = (w: W): string[] =>
	data(cli<IssueList>(w, ["issue", "list"]).envelope).issues.map((i) => i.id ?? i.file);
const ready = (w: W): string[] =>
	data(cli<ReadyList>(w, ["issue", "ready"]).envelope).issues.map((i) => i.id);

/** Every issue file's text, by name. */
function files(w: W): Map<string, string> {
	const folder = join(w.atlas, ".shipfr", "issues");
	return new Map(
		readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), "utf8")]),
	);
}

/** Runs the binary without waiting, as a second terminal would. */
function running(
	w: W,
	args: readonly string[],
): Promise<{ code: number | null; stdout: string; stderr: string }> {
	return new Promise((resolve) => {
		const child = spawn(process.execPath, [bin, ...args, "--json"], {
			cwd: w.atlas,
			env: childEnv({
				PATH: process.env.PATH,
				HOME: w.m.home,
				SHIPFR_HOME: w.m.data,
				NO_COLOR: "1",
				SHIPFR_ACTOR: "dana",
			}),
		});
		let stdout = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString();
		});
		let stderr = "";
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString();
		});
		child.on("close", (code) => resolve({ code, stdout, stderr }));
	});
}

describe("issue rank from a project folder", () => {
	it("moves an issue to the top, bottom, before and after another, writing only its file", () => {
		const w = atlas();
		expect(order(w)).toEqual([
			"ATL-9",
			"ATL-31",
			"ATL-41",
			"ATL-42",
			"ATL-43",
			"ATL-44",
			"ATL-45",
			"ATL-46",
		]);
		const before = files(w);

		const top = cli<IssueRank>(w, ["issue", "rank", "atl-46", "--top"]);
		expect(top.code).toBe(0);
		expect(top.envelope.command).toBe("issue.rank");
		expect(data(top.envelope)).toMatchObject({
			position: 1,
			previous: null,
			next: { id: "ATL-9" },
		});
		const after = files(w);
		for (const [name, text] of before) {
			if (!name.startsWith("ATL-46-")) expect(after.get(name), name).toBe(text);
		}
		const moved = [...after].find(([name]) => name.startsWith("ATL-46-"))?.[1] ?? "";
		const original = [...before].find(([name]) => name.startsWith("ATL-46-"))?.[1] ?? "";
		const rank = data(top.envelope).rank as string;
		// One line inserted before the closing ---, nothing else.
		expect(moved).toBe(original.replace(/\n---\n/, `\nrank: "${rank}"\n---\n`));

		expect(cli(w, ["issue", "rank", "ATL-9", "--bottom"]).code).toBe(0);
		expect(cli(w, ["issue", "rank", "ATL-45", "--before", "ATL-31"]).code).toBe(0);
		expect(cli(w, ["issue", "rank", "ATL-43", "--after", "ATL-46"]).code).toBe(0);
		expect(order(w)).toEqual([
			"ATL-46",
			"ATL-43",
			"ATL-45",
			"ATL-31",
			"ATL-41",
			"ATL-42",
			"ATL-44",
			"ATL-9",
		]);

		const human = shipfr(["issue", "rank", "ATL-44", "--after", "ATL-45"], w.atlas, w.m, {
			SHIPFR_ACTOR: "dana",
		});
		expect(human.code, human.stderr).toBe(0);
		expect(human.stdout).toContain("ATL-44  Pack list");
		expect(human.stdout).toMatch(/Place\s+4, after ATL-45, before ATL-31/);
		expect(human.stdout).toMatch(/Rank\s+none -> [0-9A-Za-z]+/);

		const shown = shipfr(["issue", "show", "ATL-44"], w.atlas, w.m);
		expect(shown.stdout).toMatch(/Rank\s+[0-9A-Za-z]+/);

		const cleared = cli<IssueRank>(w, ["issue", "rank", "ATL-46", "--clear"]);
		expect(data(cleared.envelope).rank).toBeNull();
		// Out of the order, it sorts at its number: after ATL-9, whose rank from --bottom sits below ATL-47.
		expect(order(w).slice(-2)).toEqual(["ATL-9", "ATL-46"]);
	});

	it("clears a rank value that isn't one, which --clear used to leave (SHIP-292)", () => {
		const w = atlas();
		const name = [...files(w).keys()].find((file) => file.startsWith("ATL-45-")) as string;
		const path = join(w.atlas, ".shipfr", "issues", name);
		const text = readFileSync(path, "utf8");
		writeFileSync(path, text.replace("\n---\n", '\nrank: "bad rank"\n---\n'));
		const human = shipfr(["issue", "rank", "ATL-45", "--clear"], w.atlas, w.m, {
			SHIPFR_ACTOR: "dana",
		});
		expect(human.code, human.stderr).toBe(0);
		expect(readFileSync(path, "utf8")).toBe(text.replace("\n---\n", "\nrank: null\n---\n"));
		const again = cli<IssueRank>(w, ["issue", "rank", "ATL-45", "--clear"]);
		expect(data(again.envelope).change).toBe("unchanged");
		expect(data(cli<IssueShow>(w, ["issue", "show", "ATL-45"]).envelope).issue.diagnostics).toEqual(
			[],
		);
	});

	it("orders ready work by priority, then the manual order", () => {
		const w = atlas();
		expect(ready(w)).toEqual(["ATL-43", "ATL-44", "ATL-45", "ATL-46"]);
		expect(cli(w, ["issue", "rank", "ATL-46", "--top"]).code).toBe(0);
		expect(ready(w)).toEqual(["ATL-46", "ATL-43", "ATL-44", "ATL-45"]);
		expect(cli(w, ["issue", "edit", "ATL-45", "--priority", "high"]).code).toBe(0);
		expect(ready(w)).toEqual(["ATL-45", "ATL-46", "ATL-43", "ATL-44"]);
	});

	it("refuses a stale revision and asks for one place", () => {
		const w = atlas();
		const read = data(cli<IssueShow>(w, ["issue", "show", "ATL-44"]).envelope).issue
			.revision as string;
		expect(cli(w, ["issue", "rank", "ATL-44", "--top"]).code).toBe(0);
		const stale = cli<IssueRank>(w, [
			"issue",
			"rank",
			"ATL-44",
			"--bottom",
			"--expected-revision",
			read,
		]);
		expect(stale.code).not.toBe(0);
		expect(stale.envelope.ok ? null : stale.envelope.error.code).toBe("conflict.stale_revision");
		expect(order(w)[0]).toBe("ATL-44");
		const two = cli(w, ["issue", "rank", "ATL-44", "--top", "--bottom"]);
		expect(two.code).toBe(2);
		const none = cli(w, ["issue", "rank", "ATL-44"]);
		expect(none.code).toBe(2);
	});
});

/** An agent on `shipfr mcp start` in the project's folder: calls a tool, giving its envelope. */
async function agent(w: W) {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", "--actor", "agent-a"],
		cwd: w.atlas,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: w.m.home,
			SHIPFR_HOME: w.m.data,
			NO_COLOR: "1",
		}),
		stderr: "pipe",
	});
	const client = new Client({ name: "agent-a", version: "0" });
	await client.connect(transport);
	agents.push(client);
	return async <T>(name: string, args: Record<string, unknown>): Promise<Envelope<T>> =>
		(await client.callTool({ name, arguments: args })).structuredContent as unknown as Envelope<T>;
}

describe("issue_rank over MCP", () => {
	it("moves an issue, and issue_list returns the order", async () => {
		const w = atlas();
		const call = await agent(w);
		const moved = await call<IssueRank>("issue_rank", {
			ref: "ATL-45",
			to: "before",
			anchor: "ATL-9",
		});
		expect(moved.command).toBe("issue.rank");
		expect(data(moved)).toMatchObject({ position: 1, next: { id: "ATL-9" } });
		const list = data(await call<IssueList>("issue_list", {}));
		expect(list.issues.map((i) => i.id).slice(0, 2)).toEqual(["ATL-45", "ATL-9"]);
		expect(list.issues[0]?.rank).toBe(data(moved).rank);
		const ranked = data(await call<ReadyList>("issue_ready", {}));
		expect(ranked.issues.map((i) => i.id)).toEqual(["ATL-45", "ATL-43", "ATL-44", "ATL-46"]);
		expect(order(w).slice(0, 2)).toEqual(["ATL-45", "ATL-9"]);
	});
});

/** Atlas with milestones m-1 to m-5, m-1 and m-3 done. */
function milestones(): W {
	const w = atlas();
	const have = milestoneOrder(w).length;
	for (let n = have; n < 5; n += 1) {
		expect(cli(w, ["milestone", "create", "--title", `Step ${n + 1}`]).code).toBe(0);
	}
	for (const ref of ["m-1", "m-3"]) {
		expect(cli(w, ["milestone", "edit", ref, "--status", "done"]).code).toBe(0);
	}
	return w;
}

const milestoneOrder = (w: W): string[] =>
	data(cli<MilestoneList>(w, ["milestone", "list"]).envelope).milestones.map((m) => m.id ?? m.file);

/** Every milestone file's text, by name. */
function milestoneFiles(w: W): Map<string, string> {
	const folder = join(w.atlas, ".shipfr", "milestones");
	return new Map(
		readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), "utf8")]),
	);
}

describe("milestone rank (SHIP-347.1)", () => {
	it("moves a milestone to the top, bottom, before and after another, writing one line of one file", () => {
		const w = milestones();
		expect(milestoneOrder(w)).toEqual(["m-1", "m-2", "m-3", "m-4", "m-5"]);
		const before = milestoneFiles(w);
		const top = cli<MilestoneRank>(w, ["milestone", "rank", "M-05", "--top"]);
		expect(top.code).toBe(0);
		expect(top.envelope.command).toBe("milestone.rank");
		expect(data(top.envelope)).toMatchObject({ position: 1, next: { id: "m-1" }, rebalanced: [] });
		const after = milestoneFiles(w);
		const changed = [...after].filter(([name, text]) => before.get(name) !== text);
		expect(changed.map(([name]) => name)).toEqual([expect.stringMatching(/^m-5-/)]);
		const [name, text] = changed[0] as [string, string];
		expect(text).toBe(
			before.get(name)?.replace(/\n---\n/, `\nrank: "${data(top.envelope).rank}"\n---\n`),
		);

		expect(cli(w, ["milestone", "rank", "m-1", "--bottom"]).code).toBe(0);
		expect(cli(w, ["milestone", "rank", "m-4", "--before", "m-2"]).code).toBe(0);
		const human = shipfr(["milestone", "rank", "m-2", "--after", "m-3"], w.atlas, w.m, {
			SHIPFR_ACTOR: "dana",
		});
		expect(human.stdout).toContain("4, after m-3, before m-1");
		expect(milestoneOrder(w)).toEqual(["m-5", "m-4", "m-3", "m-2", "m-1"]);
		const list = shipfr(["milestone", "list"], w.atlas, w.m).stdout;
		expect(list.match(/\bm-\d\b/g)).toEqual(["m-5", "m-4", "m-3", "m-2", "m-1"]);
		// The files stay valid, and the order of issues is as it was.
		expect(cli(w, ["project", "check"]).code).toBe(0);
		expect(order(w).slice(0, 2)).toEqual(["ATL-9", "ATL-31"]);

		expect(cli(w, ["milestone", "rank", "m-5", "--clear"]).code).toBe(0);
		expect(milestoneOrder(w).indexOf("m-5")).toBeGreaterThan(milestoneOrder(w).indexOf("m-4"));
	});

	it("refuses a stale revision and asks for one place", () => {
		const w = milestones();
		const read = data(cli<MilestoneShow>(w, ["milestone", "show", "m-2"]).envelope).milestone
			.revision as string;
		expect(cli(w, ["milestone", "rank", "m-2", "--top"]).code).toBe(0);
		const stale = ["milestone", "rank", "m-2", "--bottom", "--expected-revision", read];
		const refused = cli(w, stale);
		expect(refused.envelope.ok ? null : refused.envelope.error.code).toBe(
			"conflict.stale_revision",
		);
		expect(milestoneOrder(w)[0]).toBe("m-2");
		expect(cli(w, ["milestone", "rank", "m-2", "--top", "--bottom"]).code).toBe(2);
		const none = shipfr(["milestone", "rank", "m-2"], w.atlas, w.m);
		expect(none.code).toBe(2);
		expect(none.stderr).toContain("milestone rank m-2 --top");
	});

	it("moves over MCP, and milestone_list returns the order", async () => {
		const w = milestones();
		const call = await agent(w);
		const moved = await call<MilestoneRank>("milestone_rank", {
			ref: "m-5",
			to: "after",
			anchor: "m-1",
		});
		expect(moved.command).toBe("milestone.rank");
		expect(data(moved)).toMatchObject({
			position: 2,
			previous: { id: "m-1" },
			next: { id: "m-2" },
		});
		const list = data(await call<MilestoneList>("milestone_list", {}));
		expect(list.milestones.map((m) => m.id)).toEqual(["m-1", "m-5", "m-2", "m-3", "m-4"]);
		expect(milestoneOrder(w)).toEqual(["m-1", "m-5", "m-2", "m-3", "m-4"]);
	});

	it("lands two processes' moves as each asked, through the service", async () => {
		const w = milestones();
		await startService(w.m);
		const [a, b] = await Promise.all([
			turn(() => running(w, ["milestone", "rank", "m-5", "--after", "m-1"])),
			turn(() => running(w, ["milestone", "rank", "m-4", "--after", "m-1"])),
		]);
		expect(a.code, a.stdout).toBe(0);
		expect(b.code, b.stdout).toBe(0);
		const now = milestoneOrder(w);
		expect([now.slice(1, 3).join(), now.slice(1, 3).reverse().join()]).toContain("m-5,m-4");
		expect([now[0], ...now.slice(3)]).toEqual(["m-1", "m-2", "m-3"]);
	});
});

describe("two processes at once", () => {
	it("both land as asked, in a strict order, through the service", async () => {
		const w = atlas();
		await startService(w.m);
		for (let round = 0; round < 3; round += 1) {
			const [a, b] = await Promise.all([
				turn(() => running(w, ["issue", "rank", "ATL-46", "--after", "ATL-9"])),
				turn(() => running(w, ["issue", "rank", "ATL-45", "--after", "ATL-9"])),
			]);
			expect(a.code, a.stdout).toBe(0);
			expect(b.code, b.stdout).toBe(0);
			const now = order(w);
			// Whichever arrived second is just after ATL-9, as it asked; the first is right after it.
			expect(now.slice(0, 1)).toEqual(["ATL-9"]);
			expect([now.slice(1, 3).join(), now.slice(1, 3).reverse().join()]).toContain("ATL-46,ATL-45");
			const ranks = data(cli<IssueList>(w, ["issue", "list"]).envelope)
				.issues.map((i) => i.rank)
				.filter((rank) => rank != null);
			expect(new Set(ranks).size).toBe(ranks.length);
		}
	});
});
