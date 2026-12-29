import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { spawns } from "../../../test/timeouts.ts";
import { failed, machine, snapshot, success } from "./harness.ts";
import { GITHUB_TOKEN } from "./secret-values.ts";
import { bin, startService } from "./service-harness.ts";

// SHIP-550, ADR 0033: a value is searched as it is read, so a token after a tab or a line break is refused as one after
// a space is; a dry run says what the write would; and a refused import, criterion or review can be allowed as it says.

const BEFORE = [
	["a space", "Key: "],
	["a tab", "Key:\t"],
	["a line break", "Key:\n"],
] as const;

async function empty() {
	const m = machine();
	expect((await m.run(["project", "create", "ATL", "--name", "Atlas"])).code).toBe(0);
	return { m, project: join(m.home, "ShipFR", "atlas") };
}

async function atlas() {
	const { m, project } = await empty();
	for (const title of ["One", "Two"]) {
		expect((await m.run(["issue", "create", "--title", title], project)).code).toBe(0);
	}
	expect((await m.run(["issue", "ac", "add", "ATL-1", "Works"], project)).code).toBe(0);
	return { m, project };
}

const EVIDENCE = ["issue", "evidence", "ATL-1", "--ac", "1", "--passed", "--actor", "dana"];

describe("a secret in a value", () => {
	it.each(BEFORE)("is refused after %s by a command, and nothing is written", async (_what, at) => {
		const { m, project } = await atlas();
		const before = snapshot(project);
		const run = await m.run([...EVIDENCE, "--source", `${at}${GITHUB_TOKEN}`, "--json"], project);
		const { error } = failed(run);
		// A source is one line: a line break in it is refused for that.
		expect(error.code).toBe(at.endsWith("\n") ? "invalid_input" : "content.secret");
		expect(run.stdout + run.stderr).not.toContain(GITHUB_TOKEN);
		expect(snapshot(project)).toStrictEqual(before);
	});

	it.each(BEFORE)(
		"is refused after %s in an import's cell, unless it is allowed",
		async (_what, at) => {
			const { m, project } = await empty();
			const file = join(m.home, "issues.csv");
			writeFileSync(file, `Title,Status,Notes\nThree,To Do,"${at}${GITHUB_TOKEN}"\n`);
			const importing = ["import", "csv", file, "--project", "ATL", "--name", "it"];
			expect((await m.run([...importing, "--init"])).code).toBe(0);
			const config = join(project, ".shipfr", "imports", "it.md");
			writeFileSync(
				config,
				readFileSync(config, "utf8").replace(/"?Notes"?: .*/, '"Notes": field'),
			);
			const revision = async (path: string) => {
				const { data } = success<Record<string, { revision: string }>>(
					await m.run([...importing, "--dry-run", "--allow-secret", "--json"]),
				);
				return data[path]?.revision ?? "";
			};
			const apply = [
				...importing,
				"--apply",
				"--source-revision",
				await revision("source"),
				"--config-revision",
				await revision("config"),
			];
			const before = snapshot(project);
			const refused = await m.run([...apply, "--json"]);
			expect(failed(refused).error).toMatchObject({
				code: "content.secret",
				details: { pattern: "github_token" },
			});
			expect(failed(refused).error.hint).toContain("--allow-secret");
			expect(refused.stdout + refused.stderr).not.toContain(GITHUB_TOKEN);
			expect(snapshot(project)).toStrictEqual(before);
			const allowed = success(await m.run([...apply, "--allow-secret", "--json"]));
			expect(allowed.meta.warnings.map((each) => each.code)).toContain("content.secret_allowed");
		},
	);
});

describe("a dry run", () => {
	it("of an edit, a create and a bulk edit is refused as the write is", async () => {
		const { m, project } = await atlas();
		const before = snapshot(project);
		const edit = ["issue", "edit", "ATL-2", "--title", `Key ${GITHUB_TOKEN}`, "--json"];
		const create = ["issue", "create", "--title", `Key ${GITHUB_TOKEN}`, "--json"];
		for (const args of [edit, create]) {
			const dry = await m.run([...args, "--dry-run"], project);
			const real = await m.run(args, project);
			expect(failed(dry).error).toStrictEqual(failed(real).error);
			expect([dry.code, failed(dry).error.code]).toStrictEqual([real.code, "content.secret"]);
		}
		const bulk = ["issue", "bulk", "ATL-1", "ATL-2", "--add-label", GITHUB_TOKEN];
		const dry = await m.run([...bulk, "--dry-run"], project);
		expect(dry.code).toBe(1);
		expect(dry.stdout).toMatch(/ATL-1 .*failed: content\.secret:/);
		expect(dry.stdout).toMatch(/ATL-2 .*failed: content\.secret:/);
		expect(dry.stdout + dry.stderr).not.toContain(GITHUB_TOKEN);
		expect((await m.run([...bulk, "--yes"], project)).code).toBe(1);
		expect(snapshot(project)).toStrictEqual(before);
	});

	it("of a file over document_bytes is refused as the write is", async () => {
		const { m, project } = await atlas();
		const body = join(m.home, "body.md");
		writeFileSync(body, "word ".repeat(220_000));
		const shown = success<{ issue: { revision: string } }>(
			await m.run(["issue", "show", "ATL-2", "--json"], project),
		).data.issue;
		const edit = ["issue", "edit", "ATL-2", "--body-file", body, "--json"];
		const args = [...edit, "--expected-revision", shown.revision];
		const dry = await m.run([...args, "--dry-run"], project);
		expect(failed(dry).error.code).toBe("limit.exceeded");
		expect(failed(await m.run(args, project)).error).toStrictEqual(failed(dry).error);
	});
});

describe("the Definition of Done", () => {
	it("takes --allow-secret, as its refusal says", async () => {
		const { m, project } = await atlas();
		const args = ["issue", "dod", "add", "ATL-1", `Uses ${GITHUB_TOKEN}`];
		const refused = await m.run(args, project);
		expect(refused.stderr).toContain("--allow-secret");
		expect((await m.run([...args, "--allow-secret"], project)).code).toBe(0);
	});
});

describe("an MCP tool", () => {
	const clients: Client[] = [];
	afterEach(async () => {
		for (const client of clients.splice(0)) await client.close().catch(() => undefined);
	});

	it("refuses a secret after a tab, and a dry run says so", spawns, async () => {
		const { m, project } = await atlas();
		const service = await startService(m);
		const client = new Client({ name: "shipfr-test", version: "0" });
		await client.connect(
			new StdioClientTransport({
				command: process.execPath,
				args: [bin, "mcp", "start"],
				cwd: project,
				env: childEnv({
					PATH: process.env.PATH ?? "",
					HOME: m.home,
					SHIPFR_HOME: m.data,
					NO_COLOR: "1",
					SHIPFR_SERVICE_PORT: String(service.port),
					SHIPFR_ACTOR: "agent-1",
				}),
				stderr: "ignore",
			}),
		);
		clients.push(client);
		const before = snapshot(project);
		const call = async (name: string, args: Record<string, unknown>) => {
			const { structuredContent } = await client.callTool({ name, arguments: args });
			expect(JSON.stringify(structuredContent)).not.toContain(GITHUB_TOKEN);
			return structuredContent as unknown as Envelope<unknown>;
		};
		const source = `CI\t${GITHUB_TOKEN}`;
		expect(
			await call("issue_evidence", {
				ref: "ATL-1",
				criteria: ["AC-1"],
				outcome: "passed",
				source,
			}),
		).toMatchObject({ ok: false, error: { code: "content.secret" } });
		const change = { add_labels: [GITHUB_TOKEN] };
		expect(
			await call("issue_bulk_edit", { items: [{ ref: "ATL-2" }], change, dry_run: true }),
		).toMatchObject({
			ok: true,
			data: { items: [{ result: "failed", error: { code: "content.secret" } }] },
		});
		expect(snapshot(project)).toStrictEqual(before);
	});
});
