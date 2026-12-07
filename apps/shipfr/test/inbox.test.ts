import { rmSync } from "node:fs";
import type { Inbox, IssueCreate, RequestAsk } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";

// ADR 0029, call 9 (SHIP-333.3): `shipfr inbox` lists the requests to people across the registered projects, newest
// first, with who asked, about what, since when, who it is for and the asker's execution; `--for` keeps those for a
// name, `--resolved` the last 14 days' answers and withdrawals, `--project` one project. A project ShipFR can't read is
// named, never left out silently.

type M = ReturnType<typeof machine>;

async function issueIn(m: M, project: string, title: string): Promise<string> {
	const created = success<IssueCreate>(
		await m.run(["issue", "create", "--title", title, "--json"], project),
	).data;
	return created.issue.id ?? "";
}

async function ask(
	m: M,
	project: string,
	args: readonly string[],
	actor = "claude-1",
): Promise<RequestAsk> {
	return success<RequestAsk>(
		await m.runWith({ SHIPFR_ACTOR: actor }, ["issue", "ask", ...args, "--json"], project),
	).data;
}

describe("shipfr inbox (ADR 0029, call 9)", () => {
	it("lists pending requests across projects, keeps those for a name, shows the resolved ones and names a project it can't read", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const lists = m.project("lists");
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		expect((await m.run(["project", "add"], lists)).code).toBe(0);
		const atl = await issueIn(m, atlas, "Pick the service port");
		const lst = await issueIn(m, lists, "Choose the screenshots");

		const decision = await ask(m, atlas, [
			atl,
			"Which port should the service use?",
			"--option",
			"a=4660",
			"--option",
			"b=4670",
			"--to",
			"Dana",
		]);
		const question = await ask(m, lists, [
			lst,
			"Which screenshots go in the release notes?",
			"--answer-by",
			"anyone",
		]);

		// Every pending request, from both projects, from a folder outside either.
		const all = success<Inbox>(await m.run(["inbox", "--json"])).data;
		expect(all).toMatchObject({ resolved: false, for: null, unavailable: [] });
		expect(all.items.map((item) => [item.project.key, item.request.id]).sort()).toStrictEqual([
			["ATL", decision.request.id],
			["LST", question.request.id],
		]);
		expect(all.items.every((item) => item.execution === null)).toBe(true);
		const human = await m.run(["inbox"]);
		expect(human.code, human.stderr).toBe(0);
		expect(human.stdout).toMatch(/PROJECT\s+ID\s+KIND\s+ASKED BY\s+TO\s+SINCE\s+EXECUTION\s+TITLE/);
		expect(human.stdout).toContain("Which port should the service use?");
		expect(human.stdout).toContain("claude-1 (cli)");
		expect(human.stdout).toContain("shipfr request answer <id>");

		// For a name: its `to`, ignoring case; a request for anyone isn't anyone's in particular.
		const forDana = success<Inbox>(await m.run(["inbox", "--for", "dana", "--json"])).data;
		expect(forDana.for).toBe("dana");
		expect(forDana.items.map((item) => item.request.id)).toStrictEqual([decision.request.id]);
		expect((await m.run(["inbox", "--for", "lee"])).stdout).toBe(
			"No requests for lee are waiting.\n",
		);
		expect(failed(await m.run(["inbox", "--for", " ", "--json"])).error.code).toBe("invalid_input");

		// One project.
		const one = success<Inbox>(await m.run(["inbox", "--project", "LST", "--json"])).data;
		expect(one.items.map((item) => item.request.id)).toStrictEqual([question.request.id]);

		// Resolved: answered by another agent (anyone's request), and withdrawn by its asker.
		const answered = await m.runWith(
			{ SHIPFR_ACTOR: "codex-1" },
			[
				"request",
				"answer",
				question.request.id,
				"--text",
				"The board and the list.",
				"--project",
				"LST",
			],
			lists,
		);
		expect(answered.code, answered.stderr).toBe(0);
		const withdrawn = await m.runWith(
			{ SHIPFR_ACTOR: "claude-1" },
			["request", "withdraw", decision.request.id, "--reason", "Settled in chat"],
			atlas,
		);
		expect(withdrawn.code, withdrawn.stderr).toBe(0);
		expect((await m.run(["inbox"])).stdout).toBe("No requests are waiting.\n");
		const resolved = success<Inbox>(await m.run(["inbox", "--resolved", "--json"])).data;
		expect(resolved.resolved).toBe(true);
		expect(
			resolved.items
				.map((item) => [item.request.id, item.request.state, item.request.resolution?.actor])
				.sort(),
		).toStrictEqual([
			[decision.request.id, "withdrawn", "claude-1"],
			[question.request.id, "answered", "codex-1"],
		]);
		const resolvedText = (await m.run(["inbox", "--resolved"])).stdout;
		expect(resolvedText).toMatch(/PROJECT\s+ID\s+KIND\s+STATE\s+BY\s+AT\s+TITLE/);
		expect(resolvedText).toContain("codex-1 (cli)");

		// A project whose folder is gone is named, and the others still listed.
		await ask(m, atlas, [atl, "Is 4660 free on CI?", "--answer-by", "anyone"]);
		rmSync(lists, { recursive: true, force: true });
		const partial = success<Inbox>(await m.run(["inbox", "--json"])).data;
		expect(partial.items.map((item) => item.project.key)).toStrictEqual(["ATL"]);
		expect(
			partial.unavailable.map((each) => [each.project.path, each.project.state]),
		).toStrictEqual([[lists, "missing"]]);
		const partialText = await m.run(["inbox"]);
		expect(partialText.stdout).toContain(`${lists} isn't listed: ShipFR can't read it (missing).`);
		// The one `--project` names failing is the command's failure.
		expect((await m.run(["inbox", "--project", "LST", "--json"])).code).not.toBe(0);
	});
});
