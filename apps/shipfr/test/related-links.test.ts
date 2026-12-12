import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope, IssueEdit, IssueShow } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, shipfr } from "./service-harness.ts";

// ADR 0031 (related and duplicate links), the binary as people run it: Atlas (ATL) and Atlas web (WEB) registered on
// one machine; a link is written on the issue it was made on and shows on both, in the CLI and over MCP.

type M = ReturnType<typeof machine>;

const ISSUES = join(".shipfr", "issues");
const ATL_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const WEB_UID = "019b3fa1-2ce8-7000-8000-000000000200";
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

describe("related issues across projects", () => {
	it("writes the link on ATL-43 only and shows it on both sides, in the CLI and over MCP", async () => {
		const w = await world();
		const file = join(w.atlas, ATL_43_FILE);
		const before = readFileSync(file, "utf8");
		const web7File = join(w.web, ISSUES, "WEB-7-sign-in-page.md");
		const web7 = readFileSync(web7File, "utf8");

		const added = cli<IssueEdit>(w.m, w.atlas, ["issue", "relate", "ATL-43", "WEB-7"]);
		expect(added.code).toBe(0);
		expect(added.envelope.command).toBe("issue.relate");
		const close = before.indexOf("\n---\n", 4) + 1;
		expect(readFileSync(file, "utf8")).toBe(
			`${before.slice(0, close)}related:\n  - project_uid: ${WEB_UID}\n    issue_uid: ${WEB_7}\n${before.slice(close)}`,
		);
		expect(readFileSync(web7File, "utf8")).toBe(web7);

		const fromWeb = data(cli<IssueShow>(w.m, w.web, ["issue", "show", "WEB-7"]).envelope);
		expect(fromWeb.related).toMatchObject([
			{ uid: UID_43, id: "ATL-43", project_uid: ATL_UID, project_key: "ATL", disclosure: null },
		]);
		expect(human(w.m, w.web, ["issue", "show", "WEB-7"])).toMatch(
			/Related\s+ATL-43 \(Atlas\) {2}Show trip dates in the header {2}\(To Do\)/,
		);
		const agent = await mcp(w.m, w.web);
		const viaMcp = data(await tool<IssueShow>(agent, "issue_show", { ref: "WEB-7" }));
		expect(viaMcp.related).toStrictEqual(fromWeb.related);
		// Already related from the other side: nothing is written there.
		expect(human(w.m, w.web, ["issue", "relate", "WEB-7", "ATL-43"])).toContain(
			"WEB-7 is already related to ATL-43 (Atlas); nothing to change.",
		);
		expect(readFileSync(web7File, "utf8")).toBe(web7);

		// Unrelating from WEB-7 removes the entry ATL-43 holds, in ATL-43's own write.
		const removed = cli<IssueEdit>(w.m, w.web, ["issue", "unrelate", "WEB-7", "ATL-43"]);
		expect(removed.code).toBe(0);
		expect(data(removed.envelope).other_sides?.map((side) => side.issue.id)).toStrictEqual([
			"ATL-43",
		]);
		expect(readFileSync(file, "utf8")).toBe(
			`${before.slice(0, close)}related: null\n${before.slice(close)}`,
		);
		expect(data(cli<IssueShow>(w.m, w.web, ["issue", "show", "WEB-7"]).envelope).related).toBe(
			undefined,
		);
	});

	it("warns of an entry it can't show, with its disclosure", async () => {
		const w = await world();
		const file = join(w.atlas, ATL_43_FILE);
		const text = readFileSync(file, "utf8");
		const close = text.indexOf("\n---\n", 4) + 1;
		writeFileSync(
			file,
			`${text.slice(0, close)}related:\n  - { project_uid: ${WEB_UID}, issue_uid: ${WEB_7} }\n  - { project_uid: ${LOST_UID}, issue_uid: 019b3fa1-2ce8-7000-8000-000000000401 }\n${text.slice(close)}`,
		);
		renameSync(w.web, `${w.web}-moved`);
		const shown = cli<IssueShow>(w.m, w.atlas, ["issue", "show", "ATL-43"]).envelope;
		expect(
			shown.ok && shown.meta.warnings.filter((d) => d.code === "link.related_unresolved"),
		).toMatchObject([
			{ details: { entry: { project_uid: WEB_UID }, disclosure: "unavailable" } },
			{ details: { entry: { project_uid: LOST_UID }, disclosure: "not_registered" } },
		]);
		expect(data(shown).related?.map((b) => b.disclosure)).toStrictEqual([
			"unavailable",
			"not_registered",
		]);
	});
});

describe("duplicates across projects", () => {
	it("closes ATL-43 as a duplicate of WEB-8 in one write, refuses a loop and warns of one made by hand", async () => {
		const w = await world();
		const file = join(w.atlas, ATL_43_FILE);
		const marked = cli<IssueEdit>(w.m, w.atlas, ["issue", "duplicate", "ATL-43", "--of", "WEB-8"]);
		expect(marked.code).toBe(0);
		expect(data(marked.envelope)).toMatchObject({
			issue: { status: "canceled" },
			duplicate: { id: "WEB-8", project_key: "WEB" },
		});
		expect(readFileSync(file, "utf8")).toContain(`status: canceled\n`);
		expect(readFileSync(file, "utf8")).toContain(
			`duplicate_of: { project_uid: ${WEB_UID}, issue_uid: ${WEB_8} }\n`,
		);
		const web8 = data(cli<IssueShow>(w.m, w.web, ["issue", "show", "WEB-8"]).envelope);
		expect(web8.duplicates?.map((b) => [b.id, b.project_key])).toStrictEqual([["ATL-43", "ATL"]]);

		// WEB-8 duplicating ATL-43 would close a loop.
		const loop = cli(w.m, w.web, [
			"issue",
			"duplicate",
			"WEB-8",
			"--of",
			"ATL-43",
			"--keep-status",
		]);
		expect(loop.code).toBe(4);
		expect(errorOf(loop.envelope)).toMatchObject({
			code: "dependency.cycle",
			details: { reason: "duplicate" },
		});

		// One made by hand is a warning on show.
		const web8File = join(w.web, ISSUES, "WEB-8-trip-header.md");
		const text = readFileSync(web8File, "utf8");
		const close = text.indexOf("\n---\n", 4) + 1;
		writeFileSync(
			web8File,
			`${text.slice(0, close)}duplicate_of: { project_uid: ${ATL_UID}, issue_uid: ${UID_43} }\n${text.slice(close)}`,
		);
		const shown = cli<IssueShow>(w.m, w.atlas, ["issue", "show", "ATL-43"]).envelope;
		expect(shown.ok && shown.meta.warnings.map((d) => d.code)).toContain("link.duplicate_cycle");

		// Clearing it keeps the status.
		const cleared = cli<IssueEdit>(w.m, w.atlas, ["issue", "duplicate", "ATL-43", "--clear"]);
		expect(data(cleared.envelope).issue.status).toBe("canceled");
		expect(readFileSync(file, "utf8")).toContain("duplicate_of: null\n");
	});
});
