import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	Envelope,
	IssueContext,
	IssueShow,
	RequestList,
	RequestShow,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { main } from "../src/compose.ts";
import { machine, NO_GIT_MAINTENANCE, success } from "./harness.ts";
import { bin, startService } from "./service-harness.ts";

// SHIP-620 (ADR 0029): dana answers a request, and a pull then changes the request's file. Whatever shows the answer
// says that the request changed since, and today's text of an option never stands as dana's choice. Line endings that
// Git converts are no change (SHIP-579). Real clones, in a temporary HOME.

type M = ReturnType<typeof machine>;

const KEPT = "Keep it, only rename it";
const NOW = "Drop it with every row";
const REQUEST = join(".shipfr", "requests", "ATL-42-q1.md");

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

/** Git in the machine's temporary HOME, with no system configuration. */
function git(m: M, cwd: string, ...args: string[]): void {
	const settings = ["user.name=t", "user.email=t@example.invalid", "commit.gpgsign=false"];
	const run = spawnSync(
		"git",
		[...settings.flatMap((setting) => ["-c", setting]), ...NO_GIT_MAINTENANCE, ...args],
		{
			cwd,
			env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
}

async function run(m: M, cwd: string, ...args: string[]): Promise<string> {
	const done = await m.runWith({ SHIPFR_ACTOR: "agent-1" }, args, cwd);
	expect(done.code, done.stderr).toBe(0);
	return done.stdout;
}

/** dana's checkout, where dana answered the agent's request in a terminal, pushed to `hub`. */
async function answered(): Promise<{ m: M; checkout: string; hub: string }> {
	const m = machine();
	const checkout = m.project("atlas");
	await run(m, checkout, "project", "add");
	const ask = ["issue", "ask", "ATL-42", "What do we do with the old invoices table?"];
	await run(m, checkout, ...ask, "--option", `a=${KEPT}`, "--option", "b=Ask the accountant");
	let stderr = "";
	const code = await main({
		argv: ["request", "answer", "ATL-42-q1", "--option", "a"],
		cwd: checkout,
		env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1", SHIPFR_ACTOR: "dana" },
		platform: process.platform,
		home: m.home,
		stdin: {
			isTTY: true,
			async *[Symbol.asyncIterator]() {
				yield "yes\n";
			},
		},
		stdout: { write: () => true, isTTY: true },
		stderr: { write: (text: string) => (stderr += text), isTTY: true },
	});
	expect(code, stderr).toBe(0);
	const hub = join(m.folder("hub"), "atlas.git");
	git(m, m.home, "init", "-q", "--bare", "-b", "main", hub);
	git(m, checkout, "init", "-q", "-b", "main");
	git(m, checkout, "add", "-A");
	git(m, checkout, "commit", "-q", "-m", "atlas");
	git(m, checkout, "remote", "add", "origin", hub);
	git(m, checkout, "push", "-q", "-u", "origin", "main");
	return { m, checkout, hub };
}

/** Someone's clone changes the request's file and pushes; dana pulls. */
function pullChange(m: M, checkout: string, hub: string, from: string, to: string): void {
	const other = join(m.folder("other"), "atlas");
	git(m, m.home, "clone", "-q", hub, other);
	const path = join(other, REQUEST);
	const text = readFileSync(path, "utf8");
	expect(text).toContain(from);
	writeFileSync(path, text.replace(from, to));
	git(m, other, "commit", "-q", "-a", "-m", "words");
	git(m, other, "push", "-q");
	git(m, checkout, "pull", "-q");
}

/** The pack over MCP, from `shipfr mcp start` in the checkout. */
async function overMcp(m: M, cwd: string): Promise<Client> {
	const service = await startService(m);
	const client = new Client({ name: "shipfr-test", version: "0" });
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
				SHIPFR_SERVICE_PORT: String(service.port),
			}),
			stderr: "pipe",
		}),
	);
	agents.push(client);
	return client;
}

async function call<T>(client: Client, name: string, args: Record<string, unknown>) {
	const result = await client.callTool({ name, arguments: args });
	const envelope = result.structuredContent as unknown as Envelope<T>;
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	const [first] = result.content as { readonly text: string }[];
	return { data: envelope.data, meta: envelope.meta, text: first?.text ?? "" };
}

const CHANGED = {
	option: "a",
	option_label: null,
	request_changed: true,
};

describe("a request a pull changed after dana answered it", () => {
	it("says so wherever the CLI shows it, and never shows today's option as dana's choice", async () => {
		const { m, checkout, hub } = await answered();
		expect(await run(m, checkout, "context", "ATL-42")).toContain(
			`- State: answered: \`a\` (${KEPT}), by dana (terminal)`,
		);
		pullChange(m, checkout, hub, KEPT, NOW);

		const pack = await m.run(["context", "ATL-42"], checkout);
		expect(pack.stdout).toContain("\n- Changed since it was answered: ");
		expect(pack.stdout).toContain(`\n- Options today: \`a\` ${NOW}; `);
		expect(pack.stdout).toContain("\n- State: answered: `a` as it read then, by dana (terminal)");
		expect(pack.stderr).toContain("ATL-42-q1 changed since it was answered");
		const json = success<IssueContext>(
			await m.run(["context", "ATL-42", "--format", "json", "--json"], checkout),
		);
		expect(json.data.sections?.requests).toMatchObject([{ id: "ATL-42-q1", resolution: CHANGED }]);
		expect(json.meta.warnings.map((each) => each.code)).toContain("request.changed_since_answer");

		for (const args of [
			["issue", "show", "ATL-42"],
			["request", "list", "--state", "all"],
			["request", "show", "ATL-42-q1"],
			["inbox", "--resolved"],
		]) {
			const { stdout } = await m.runNow(args, checkout);
			expect(stdout, args.join(" ")).toContain("answered, changed since");
			const beside = stdout.split("\n").filter((line) => line.includes(NOW));
			// Only the list of today's options has it, unmarked.
			expect(beside, args.join(" ")).toStrictEqual(
				args[1] === "show" && args[0] === "request" ? [`    a  ${NOW}`] : [],
			);
		}
		const shown = success<RequestShow>(
			await m.run(["request", "show", "ATL-42-q1", "--json"], checkout),
		);
		expect(shown.data.request).toMatchObject({
			state: "answered",
			resolution: {
				...CHANGED,
				counts: true,
				diagnostics: [{ code: "request.changed_since_answer", severity: "warning" }],
			},
		});
	});

	it("says so over MCP: in the pack's text and data, the issue and the requests", async () => {
		const { m, checkout, hub } = await answered();
		pullChange(m, checkout, hub, KEPT, NOW);
		const client = await overMcp(m, checkout);
		const pack = await call<IssueContext>(client, "issue_context", { ref: "ATL-42" });
		expect(pack.text).toContain("\n- Changed since it was answered: ");
		expect(pack.text).toContain("\n- State: answered: `a` as it read then, by dana (terminal)");
		expect(pack.meta.warnings.map((each) => each.code)).toContain("request.changed_since_answer");
		const json = await call<IssueContext>(client, "issue_context", {
			ref: "ATL-42",
			format: "json",
		});
		expect(json.data.sections?.requests).toMatchObject([{ resolution: CHANGED }]);
		const show = await call<RequestShow>(client, "request_show", { id: "ATL-42-q1" });
		expect(show.data.request.resolution).toMatchObject(CHANGED);
		const issue = await call<IssueShow>(client, "issue_show", { ref: "ATL-42" });
		expect(issue.data.requests).toMatchObject([{ resolution: CHANGED }]);
		const list = await call<RequestList>(client, "request_list", { state: ["answered"] });
		expect(list.data.requests).toMatchObject([{ resolution: CHANGED }]);
	});

	it("says it of a question's own words too", async () => {
		const { m, checkout, hub } = await answered();
		pullChange(m, checkout, hub, "What do we do with", "May we drop");
		expect(await run(m, checkout, "context", "ATL-42")).toContain(
			"\n- Changed since it was answered: ",
		);
	});
});

describe("a checkout with Windows line endings", () => {
	it("shows the answer as it was given, with no warning, and its seal still counts", async () => {
		const { m, checkout, hub } = await answered();
		const windows = join(m.folder("windows"), "atlas");
		git(m, m.home, "-c", "core.autocrlf=true", "clone", "-q", hub, windows);
		expect(readFileSync(join(windows, REQUEST), "utf8")).toContain("\r\n");
		await run(m, checkout, "project", "unregister", "ATL");
		await run(m, windows, "project", "add");
		const pack = await m.run(["context", "ATL-42"], windows);
		expect(pack.stdout).toContain(`- State: answered: \`a\` (${KEPT}), by dana (terminal)`);
		expect(pack.stdout).not.toContain("Changed since");
		expect(pack.stderr).not.toContain("changed since");
		const checked = await m.run(["project", "check", "--json"], windows);
		expect(checked.stdout).not.toContain("request.changed_since_answer");
	});
});
