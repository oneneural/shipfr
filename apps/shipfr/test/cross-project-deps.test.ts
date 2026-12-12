import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	Envelope,
	IssueDeps,
	IssueEdit,
	IssueShow,
	MoveReason,
	ReadyList,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, shipfr } from "./service-harness.ts";

// ADR 0013 and ADR 0031 (cross-project dependencies), the binary as people run it: Atlas (ATL) and Atlas web (WEB)
// registered on one machine; ATL-43 waits on WEB-7; only ATL-43's file is written.

type M = ReturnType<typeof machine>;

const ISSUES = join(".shipfr", "issues");
const ATL_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const WEB_UID = "019b3fa1-2ce8-7000-8000-000000000200";
const OPS_UID = "019b3fa1-2ce8-7000-8000-000000000500";
const LOST_UID = "019b3fa1-2ce8-7000-8000-000000000400";
const UID_43 = "019b3fa1-2ce8-7000-8000-000000000043";
const WEB_7 = "019b3fa1-2ce8-7000-8000-000000000207";
const WEB_8 = "019b3fa1-2ce8-7000-8000-000000000208";
const ATL_43_FILE = join(ISSUES, "ATL-43-show-trip-dates-in-the-header.md");

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

function descriptor(uid: string, key: string, name: string, extra: string[] = []): string {
	return [
		"---",
		"schema_version: 1",
		`uid: "${uid}"`,
		`key: "${key}"`,
		`name: "${name}"`,
		...extra,
		"---",
		"",
		`${name} overview.`,
		"",
	].join("\n");
}

function issueFile(
	project: string,
	uid: string,
	id: string,
	title: string,
	status: string,
	extra: string[] = [],
): string {
	return [
		"---",
		"schema_version: 1",
		`uid: "${uid}"`,
		`id: "${id}"`,
		`project_uid: "${project}"`,
		`title: "${title}"`,
		`status: ${status}`,
		'created_at: "2026-11-29T10:00:00Z"',
		...extra,
		"---",
		"",
		`Body of ${id}.`,
		"",
	].join("\n");
}

/** A project folder `~/dev/<as>` with a descriptor and issue files, not yet registered. */
function folder(m: M, as: string, project: string, files: Record<string, string>): string {
	const path = m.folder(join("dev", as));
	mkdirSync(join(path, ISSUES), { recursive: true });
	writeFileSync(join(path, ".shipfr", "project.md"), project);
	for (const [name, text] of Object.entries(files)) writeFileSync(join(path, ISSUES, name), text);
	return path;
}

const webFiles = (web7 = "todo", web8Extra: string[] = []): Record<string, string> => ({
	"WEB-7-sign-in-page.md": issueFile(WEB_UID, WEB_7, "WEB-7", "Sign-in page", web7),
	"WEB-8-trip-header.md": issueFile(WEB_UID, WEB_8, "WEB-8", "Trip header", "todo", web8Extra),
});

interface World {
	readonly m: M;
	readonly atlas: string;
	readonly web: string;
}

async function world(web8Extra: string[] = []): Promise<World> {
	const m = machine();
	const atlas = m.project("atlas");
	const web = folder(
		m,
		"web",
		descriptor(WEB_UID, "WEB", "Atlas web"),
		webFiles("todo", web8Extra),
	);
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	expect((await m.run(["project", "add"], web)).code).toBe(0);
	return { m, atlas, web };
}

function cli<T>(
	m: M,
	cwd: string,
	args: readonly string[],
): { code: number; envelope: Envelope<T> } {
	const run = shipfr([...args, "--json"], cwd, m, { SHIPFR_ACTOR: "dana" });
	return { code: run.code ?? -1, envelope: JSON.parse(run.stdout) as Envelope<T> };
}

function human(m: M, cwd: string, args: readonly string[]): string {
	const run = shipfr(args, cwd, m, { SHIPFR_ACTOR: "dana" });
	expect(run.code, run.stderr).toBe(0);
	return run.stdout;
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

function errorOf(envelope: Envelope<unknown>) {
	if (envelope.ok) throw new Error(`expected a failure: ${JSON.stringify(envelope.data)}`);
	return envelope.error;
}

async function mcp(m: M, cwd: string): Promise<Client> {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", "--actor", "claude-1"],
		cwd,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
		}),
		stderr: "pipe",
	});
	const client = new Client({ name: "claude-1", version: "0" });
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

describe("issue dep add across projects", () => {
	it("writes one block mapping to ATL-43 only, and refuses a cycle across projects with its path", async () => {
		const w = await world([
			"blocked_by:",
			`  - project_uid: ${ATL_UID}`,
			`    issue_uid: ${UID_43}`,
		]);
		const file = join(w.atlas, ATL_43_FILE);
		const before = readFileSync(file, "utf8");
		const web7 = readFileSync(join(w.web, ISSUES, "WEB-7-sign-in-page.md"), "utf8");

		const added = cli<IssueEdit>(w.m, w.atlas, ["issue", "dep", "add", "ATL-43", "WEB-7"]);
		expect(added.code).toBe(0);
		const close = before.indexOf("\n---\n", 4) + 1;
		expect(readFileSync(file, "utf8")).toBe(
			`${before.slice(0, close)}blocked_by:\n  - project_uid: ${WEB_UID}\n    issue_uid: ${WEB_7}\n${before.slice(close)}`,
		);
		expect(readFileSync(join(w.web, ISSUES, "WEB-7-sign-in-page.md"), "utf8")).toBe(web7);
		expect(data(added.envelope).dependencies?.changed).toMatchObject([
			{ id: "WEB-7", project_uid: WEB_UID, project_key: "WEB", disclosure: null, done: false },
		]);

		// WEB-8 waits on ATL-43, so ATL-43 waiting on WEB-8 closes a cycle across the two projects.
		const after = readFileSync(file, "utf8");
		const cycle = cli(w.m, w.atlas, ["issue", "dep", "add", "ATL-43", "WEB-8"]);
		expect(cycle.code).toBe(4);
		expect(errorOf(cycle.envelope)).toMatchObject({
			code: "dependency.cycle",
			message:
				"ATL-43 can't wait on WEB-8: that would make a cycle, ATL-43 → WEB-8 → ATL-43. Nothing was written.",
			details: {
				path: [
					{ project_key: "ATL", id: "ATL-43" },
					{ project_key: "WEB", id: "WEB-8" },
					{ project_key: "ATL", id: "ATL-43" },
				],
				unread: [],
			},
		});
		expect(readFileSync(file, "utf8")).toBe(after);

		expect(human(w.m, w.atlas, ["issue", "dep", "add", "ATL-43", "WEB-7"])).toContain(
			"ATL-43 already waits on WEB-7 (Atlas web); nothing to change.",
		);
		// Removing by the readable ID deletes only the mapping's lines.
		expect(human(w.m, w.atlas, ["issue", "dep", "remove", "ATL-43", "WEB-7"])).toContain(
			"ATL-43 no longer waits on WEB-7 (Atlas web).",
		);
		expect(readFileSync(file, "utf8")).toBe(
			`${before.slice(0, close)}blocked_by: null\n${before.slice(close)}`,
		);
	});
});

describe("ready work and blocks across projects", () => {
	it("keeps ATL-43 out of ready work until WEB-7 is done, and shows WEB-7 blocking ATL-43 everywhere", async () => {
		const w = await world();
		expect(cli(w.m, w.atlas, ["issue", "dep", "add", "ATL-43", "WEB-7"]).code).toBe(0);
		const ready = (): string[] =>
			data(cli<ReadyList>(w.m, w.atlas, ["issue", "ready"]).envelope).issues.map((row) => row.id);
		expect(ready()).not.toContain("ATL-43");

		// WEB-7 blocks ATL-43: in issue show and issue deps, human and JSON, and over MCP.
		const shown = data(cli<IssueShow>(w.m, w.web, ["issue", "show", "WEB-7"]).envelope);
		expect(shown.blocks).toStrictEqual([
			{
				uid: UID_43,
				resolved: true,
				id: "ATL-43",
				title: "Show trip dates in the header",
				status: "todo",
				status_label: "To Do",
				project_uid: ATL_UID,
				project_key: "ATL",
				project_name: "Atlas",
				disclosure: null,
			},
		]);
		expect(human(w.m, w.web, ["issue", "show", "WEB-7"])).toMatch(
			/Blocks\s+ATL-43 \(Atlas\) {2}Show trip dates in the header {2}\(To Do\)/,
		);
		const deps = cli<IssueDeps>(w.m, w.web, ["issue", "deps", "WEB-7"]);
		expect(deps.envelope.command).toBe("issue.deps");
		expect(data(deps.envelope).blocks.map((b) => b.id)).toStrictEqual(["ATL-43"]);
		expect(human(w.m, w.atlas, ["issue", "deps", "ATL-43"])).toMatch(
			/Waits on\s+WEB-7 \(Atlas web\) {2}Sign-in page {2}\(To Do\)\nBlocks\s+\(nothing\)/,
		);
		const agent = await mcp(w.m, w.web);
		const viaMcp = data(await tool<IssueShow>(agent, "issue_show", { ref: "WEB-7" }));
		expect(viaMcp.blocks).toStrictEqual(shown.blocks);

		expect(cli(w.m, w.web, ["issue", "edit", "WEB-7", "--status", "done"]).code).toBe(0);
		expect(ready()).toContain("ATL-43");
		const blocker = data(cli<IssueShow>(w.m, w.atlas, ["issue", "show", "ATL-43"]).envelope)
			.blockers[0];
		expect(blocker).toMatchObject({ id: "WEB-7", status: "done", done: true, disclosure: null });
	});
});

describe("disclosures", () => {
	it("discloses an archived, unavailable or unregistered target in show, deps, MCP and the move gate", async () => {
		const w = await world();
		const ops = folder(
			w.m,
			"ops",
			descriptor(OPS_UID, "OPS", "Atlas ops", ["workflow: software"]),
			{
				"OPS-1-deploy.md": issueFile(
					OPS_UID,
					"019b3fa1-2ce8-7000-8000-000000000501",
					"OPS-1",
					"Deploy",
					"ready",
					[
						"blocked_by:",
						`  - project_uid: ${WEB_UID}`,
						`    issue_uid: ${WEB_7}`,
						`  - project_uid: ${LOST_UID}`,
						"    issue_uid: 019b3fa1-2ce8-7000-8000-000000000401",
					],
				),
			},
		);
		expect((await w.m.run(["project", "add"], ops)).code).toBe(0);

		// Archived: still judged by its state, labelled; nothing new may wait on it.
		expect((await w.m.run(["project", "archive", "WEB"], w.web)).code).toBe(0);
		const archived = data(cli<IssueShow>(w.m, ops, ["issue", "show", "OPS-1"]).envelope);
		expect(archived.blockers.map((b) => [b.id ?? b.uid, b.disclosure])).toStrictEqual([
			["WEB-7", "archived"],
			["019b3fa1-2ce8-7000-8000-000000000401", "not_registered"],
		]);
		expect(
			errorOf(cli(w.m, w.atlas, ["issue", "dep", "add", "ATL-43", "WEB-8"]).envelope),
		).toMatchObject({ code: "project.archived" });
		expect((await w.m.run(["project", "unarchive", "WEB"], w.web)).code).toBe(0);

		// Unavailable: its folder is gone.
		renameSync(w.web, `${w.web}-moved`);
		const gone = data(cli<IssueShow>(w.m, ops, ["issue", "show", "OPS-1"]).envelope);
		expect(gone.blockers[0]).toMatchObject({
			uid: WEB_7,
			resolved: false,
			project_uid: WEB_UID,
			disclosure: "unavailable",
			done: false,
		});
		expect(gone.unread).toMatchObject([{ uid: WEB_UID, reason: "unavailable" }]);
		const depsText = human(w.m, ops, ["issue", "deps", "OPS-1"]);
		expect(depsText).toContain(
			`${WEB_7}  (project ${WEB_UID} is unavailable, so it counts as open)`,
		);
		expect(depsText).toContain(
			`019b3fa1-2ce8-7000-8000-000000000401  (in project ${LOST_UID}, not registered here, so it counts as open)`,
		);
		expect(depsText).toMatch(/Not read\s+019b3fa1-2ce8-7000-8000-000000000200 {2}\(unavailable: /);

		const agent = await mcp(w.m, ops);
		const viaMcp = data(await tool<IssueShow>(agent, "issue_show", { ref: "OPS-1" }));
		expect(viaMcp.blockers.map((b) => [b.project_uid, b.project_key, b.disclosure])).toStrictEqual([
			[WEB_UID, null, "unavailable"],
			[LOST_UID, null, "not_registered"],
		]);

		// The move gate gives each open target's reason with its disclosure.
		expect(cli(w.m, ops, ["issue", "claim", "OPS-1"]).code).toBe(0);
		const refused = cli(w.m, ops, ["issue", "move", "OPS-1", "--to", "in_progress"]);
		const reasons = (errorOf(refused.envelope).details as { reasons: MoveReason[] }).reasons;
		expect(reasons).toMatchObject([
			{
				code: "prerequisites",
				message: `${WEB_7}'s project is unavailable, so it counts as open`,
				project_uid: WEB_UID,
				disclosure: "unavailable",
			},
			{
				code: "prerequisites",
				message: `019b3fa1-2ce8-7000-8000-000000000401 is in a project not registered here (${LOST_UID}), so it counts as open`,
				project_uid: LOST_UID,
				disclosure: "not_registered",
			},
		]);
	});
});

describe("a project without cross-project entries", () => {
	it("gives the same --json as before another project was registered", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		const reads = [
			["issue", "show", "ATL-42"],
			["issue", "show", "ATL-43"],
			["issue", "list"],
			["issue", "ready"],
			["issue", "next"],
		] as const;
		const strip = (stdout: string): unknown => {
			const envelope = JSON.parse(stdout) as Envelope<unknown> & { meta?: unknown };
			const { meta: _meta, ...rest } = envelope;
			return rest;
		};
		const run = (args: readonly string[]) =>
			strip(shipfr([...args, "--json"], atlas, m, { SHIPFR_ACTOR: "dana" }).stdout);
		const before = reads.map(run);
		const web = folder(m, "web", descriptor(WEB_UID, "WEB", "Atlas web"), webFiles());
		expect((await m.run(["project", "add"], web)).code).toBe(0);
		expect(reads.map(run)).toStrictEqual(before);
		// Its shape is the one before cross-project dependencies: no new keys on the issue or its blockers.
		const shown = (before[0] as { data: IssueShow }).data;
		expect("cross_project_blocked_by" in shown.issue).toBe(false);
		expect("unread" in shown).toBe(false);
		for (const b of shown.blockers) {
			expect(Object.keys(b)).toStrictEqual(["uid", "resolved", "id", "title", "status"]);
		}
	});
});
