import {
	appendFileSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
	API_ROUTES,
	DEFAULT_LIMITS,
	type Envelope,
	IMAGE_ROUTE,
	type IssueList,
	type Outcome,
	type SettingsSet,
	type SettingsShow,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { spawns } from "../../../test/timeouts.ts";
import { failed, machine, type Run, revisionIn, snapshot, success } from "./harness.ts";
import { bin, serviceFiles, shipfr, startService } from "./service-harness.ts";

// SHIP-346.7, ADR 0033: six size limits a person sets in config.json's `limits` with `shipfr settings`. A write or an
// operation over one is refused with limit.exceeded and writes nothing, through the CLI, MCP and HTTP; a read, a
// serve or an archive that skips a file keeps its skip reason and names the limit. MCP reads the settings and never
// changes them.

type M = ReturnType<typeof machine>;

const PNG_1X1 = Buffer.from(
	"89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
		"1f15c4890000000d4944415478da63f8cfc0f01f0005000201a1d6b3c00000000049454e44ae426082",
	"hex",
);

const ISSUE_42 = ".shipfr/issues/ATL-42-add-email-sign-in.md";

async function atlas() {
	const m = machine();
	const project = m.project("atlas");
	expect((await m.run(["project", "add"], project)).code).toBe(0);
	return { m, project };
}

function json<T>(run: { stdout: string }): Envelope<T> {
	return JSON.parse(run.stdout) as Envelope<T>;
}

/** `shipfr settings set` through the built binary, which a running service sees at its next call. */
function set(m: M, project: string, name: string, value: string): Envelope<SettingsSet> {
	return json<SettingsSet>(shipfr(["settings", "set", name, value, "--json"], project, m));
}

describe("shipfr settings (AC-1)", () => {
	it("shows the defaults, sets and unsets a limit, and keeps every other key", async () => {
		const { m, project } = await atlas();
		const shown = success<SettingsShow>(await m.run(["settings", "show", "--json"], project));
		expect(shown.data.settings.limits).toStrictEqual(DEFAULT_LIMITS);
		expect(shown.data.entries.every((entry) => entry.is_default)).toBe(true);
		expect(shown.data.path).toBe(m.registryPath);

		// Keys ShipFR knows and keys it doesn't, which a set must keep.
		const registry = m.registry() as Record<string, unknown>;
		const original = {
			...registry,
			service: { port: 50445, later: "kept" },
			limits: { later_limit: 7 },
			later: { kept: true },
		};
		writeFileSync(m.registryPath, JSON.stringify(original));

		const two = success<SettingsSet>(
			await m.run(["settings", "set", "limits.document_bytes", "2MiB", "--json"], project),
		);
		expect(two.data).toMatchObject({
			name: "limits.document_bytes",
			previous: { limits: DEFAULT_LIMITS },
			settings: { limits: { ...DEFAULT_LIMITS, document_bytes: 2 * 1024 * 1024 } },
			restart_needed: false,
		});
		expect(m.registry()).toStrictEqual({
			...original,
			limits: { later_limit: 7, document_bytes: 2 * 1024 * 1024 },
		});
		const human = await m.run(["settings", "show"], project);
		expect(human.stdout).toContain("limits.document_bytes");
		expect(human.stdout).toContain("2 MiB");

		// Set to its default, a limit leaves the file; so does `limits`'s own key once only unknown keys are left.
		success(await m.run(["settings", "set", "limits.bulk_items", "500", "--json"], project));
		expect((m.registry() as { limits: unknown }).limits).toStrictEqual({
			later_limit: 7,
			document_bytes: 2 * 1024 * 1024,
		});
		success(await m.run(["settings", "unset", "limits.document_bytes", "--json"], project));
		expect(m.registry()).toStrictEqual(original);
	});

	it("refuses an unknown name or a value out of bounds, writing nothing", async () => {
		const { m, project } = await atlas();
		const before = readFileSync(m.registryPath);
		for (const [name, value] of [
			["limits.document_bytes", "4095"],
			["limits.document_bytes", "17MiB"],
			["limits.bulk_items", "0"],
			["limits.bulk_items", "1.5"],
			["limits.image_bytes", "ten"],
			["limits.nothing", "1"],
			["retention.nothing", "30"],
			["retention.activity_days", "3651"],
			["retention.activity_entries", "999"],
			["retention.evidence_days", "0"],
			["retention.activity_kinds", "issue.nothing"],
			["retention.transcripts", "delete"],
		] as const) {
			const run = await m.run(["settings", "set", name, value, "--json"], project);
			expect(run.code, `${name} ${value}`).toBe(2);
			expect(failed(run).error.code).toBe("invalid_input");
		}
		expect(readFileSync(m.registryPath).equals(before)).toBe(true);
	});

	it("calls a bad value written by hand store.registry_invalid, everywhere it is read", async () => {
		const { m, project } = await atlas();
		const registry = m.registry() as Record<string, unknown>;
		writeFileSync(m.registryPath, JSON.stringify({ ...registry, limits: { bulk_items: 0 } }));
		for (const args of [
			["settings", "show", "--json"],
			["settings", "set", "limits.bulk_items", "5", "--json"],
			["issue", "list", "--json"],
		]) {
			expect(failed(await m.run(args, project)).error.code, args.join(" ")).toBe(
				"store.registry_invalid",
			);
		}
	});
});

describe("a hand-made file over the limit (AC-3)", () => {
	it("is read and edited within a raised limit, refused past it, and skipped untouched below it", async () => {
		const { m, project } = await atlas();
		const file = join(project, ISSUE_42);
		// Grown by hand past the default 1 MiB.
		appendFileSync(file, `\n${"Notes. ".repeat(200_000)}\n`);
		const size = statSync(file).size;
		expect(size).toBeGreaterThan(DEFAULT_LIMITS.document_bytes);
		success(await m.run(["settings", "set", "limits.document_bytes", "4MiB", "--json"], project));

		expect(success(await m.run(["issue", "show", "ATL-42", "--json"], project)).data).toMatchObject(
			{
				issue: { id: "ATL-42" },
			},
		);
		success(await m.run(["issue", "edit", "ATL-42", "--priority", "low", "--json"], project));
		const edited = readFileSync(file);
		expect(edited.length).toBeLessThan(size + 64);

		// An edit that would take it past the limit is refused, and the file stays as it was.
		const read = await revisionIn(m, "issue", "ATL-42", project);
		const grown = await m.run(
			["issue", "edit", "ATL-42", "--body-file", "-", "--expected-revision", read, "--json"],
			project,
			undefined,
			"x".repeat(4 * 1024 * 1024),
		);
		expect(grown.code).toBe(5);
		expect(failed(grown).error).toMatchObject({
			code: "limit.exceeded",
			details: { limit: "document_bytes", max: 4 * 1024 * 1024, path: ISSUE_42 },
		});
		expect(readFileSync(file).equals(edited)).toBe(true);

		// Back at the default, it is skipped as unreadable, naming the limit, and its bytes stay.
		success(await m.run(["settings", "unset", "limits.document_bytes", "--json"], project));
		const list = success<IssueList>(await m.run(["issue", "list", "--json"], project));
		expect(list.data.issues.map((issue) => issue.id)).not.toContain("ATL-42");
		const human = await m.run(["issue", "list"], project);
		expect(human.stdout + human.stderr).toContain("larger than document_bytes (1,048,576 bytes)");
		expect(readFileSync(file).equals(edited)).toBe(true);
	});
});

describe("an append that crosses document_bytes by a little (ADR 0033)", () => {
	const LIMIT = 4096;

	/** Grows a file by hand to `LIMIT - room` bytes, ending in a paragraph of its body. */
	function nearLimit(file: string, room: number): Buffer {
		const text = readFileSync(file, "utf8");
		const fill = LIMIT - room - Buffer.byteLength(text) - 2;
		writeFileSync(file, `${text}\n${"f".repeat(fill)}\n`);
		const bytes = readFileSync(file);
		expect(bytes.length).toBe(LIMIT - room);
		return bytes;
	}

	function refusedOver(run: Run, path: string): void {
		expect(run.code, run.stdout).toBe(5);
		expect(failed(run).error).toMatchObject({
			code: "limit.exceeded",
			details: { limit: "document_bytes", max: LIMIT, path },
		});
		expect((failed(run).error.details as { size: number }).size).toBeLessThan(LIMIT + 200);
	}

	it("refuses a section note, a doc append and a comment, writing nothing", async () => {
		const { m, project } = await atlas();
		mkdirSync(join(project, "docs"));
		writeFileSync(join(project, "docs", "guide.md"), "# Guide\n\n## Notes\n\nFirst.\n");
		success(await m.run(["doc", "mount", "docs", "--json"], project));
		success(
			await m.run(["settings", "set", "limits.document_bytes", String(LIMIT), "--json"], project),
		);
		const issue = nearLimit(join(project, ISSUE_42), 30);
		const guide = nearLimit(join(project, "docs", "guide.md"), 30);
		const before = snapshot(project);
		const note = "A short note that takes the file past the limit.\n";

		refusedOver(
			await m.run(
				[
					"issue",
					"note",
					"ATL-42",
					"--section",
					"notes",
					"--actor",
					"dana",
					"--body-file",
					"-",
					"--json",
				],
				project,
				undefined,
				note,
			),
			ISSUE_42,
		);
		refusedOver(
			await m.run(
				["doc", "append", "docs/guide.md", "--heading", "Notes", "--body-file", "-", "--json"],
				project,
				undefined,
				note,
			),
			"docs/guide.md",
		);
		// A comment is its own file: one that would be over the limit is refused, and no file is left.
		const comment = await m.run(
			["issue", "comment", "ATL-42", "--actor", "dana", "--body-file", "-", "--json"],
			project,
			undefined,
			"c".repeat(LIMIT),
		);
		expect(comment.code, comment.stdout).toBe(5);
		expect(failed(comment).error).toMatchObject({
			code: "limit.exceeded",
			details: { limit: "document_bytes", max: LIMIT },
		});
		expect(snapshot(project)).toStrictEqual(before);
		expect(readFileSync(join(project, ISSUE_42)).equals(issue)).toBe(true);
		expect(readFileSync(join(project, "docs", "guide.md")).equals(guide)).toBe(true);
	});

	it("ends an execution's progress at the limit with execution.full, naming it", async () => {
		const { m, project } = await atlas();
		success(
			await m.run(["issue", "claim", "ATL-42", "--actor", "dana", "--start", "--json"], project),
		);
		success(
			await m.run(["settings", "set", "limits.document_bytes", String(LIMIT), "--json"], project),
		);
		const progress = (text: string) =>
			m.run(
				["execution", "progress", "ATL-42", "--actor", "dana", "--body-file", "-", "--json"],
				project,
				undefined,
				text,
			);
		// Posts that fit, until the next small one would cross the limit.
		let last = await progress("Started.");
		while (last.code === 0) last = await progress("p".repeat(400));
		const error = failed(last).error;
		expect(error).toMatchObject({
			code: "execution.full",
			details: { limit: "document_bytes", max: LIMIT },
		});
		const executions = join(project, ".shipfr", "executions");
		const [file] = readdirSync(executions);
		expect(statSync(join(executions, file ?? "")).size).toBeLessThanOrEqual(LIMIT);
	});
});

describe("each limit set low, one over, through the CLI, MCP and HTTP (AC-4)", () => {
	const clients: Client[] = [];
	afterEach(async () => {
		for (const client of clients.splice(0)) await client.close().catch(() => undefined);
	});

	async function served() {
		const { m, project } = await atlas();
		const docs = join(project, "docs");
		mkdirSync(join(docs, "img"), { recursive: true });
		writeFileSync(join(docs, "guide.md"), "# Guide\n\n![Dot](img/dot.png) ![Big](img/big.png)\n");
		writeFileSync(join(docs, "img", "dot.png"), PNG_1X1);
		const big = Buffer.alloc(65_537);
		PNG_1X1.copy(big);
		writeFileSync(join(docs, "img", "big.png"), big);
		expect(shipfr(["doc", "mount", "docs"], project, m).code).toBe(0);
		const start = async () => {
			const service = await startService(m);
			const record = serviceFiles(m).read();
			if (record === null) throw new Error("no service record");
			const post = async (route: string, body: unknown) => {
				const response = await fetch(`${service.address}${route}`, {
					method: "POST",
					headers: {
						authorization: `Bearer ${record.token}`,
						"content-type": "application/json",
					},
					body: typeof body === "string" ? body : JSON.stringify(body),
				});
				return { status: response.status, outcome: (await response.json()) as Outcome<unknown> };
			};
			const image = async (src: string) => {
				const query = new URLSearchParams({ project: "ATL", document: "docs/guide.md", src });
				const response = await fetch(`${service.address}${IMAGE_ROUTE}?${query}`, {
					headers: { authorization: `Bearer ${record.token}` },
				});
				return { status: response.status, body: response };
			};
			const transport = new StdioClientTransport({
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
				stderr: "pipe",
			});
			const client = new Client({ name: "shipfr-test", version: "0" });
			await client.connect(transport);
			clients.push(client);
			const tool = async (name: string, args: Record<string, unknown> = {}) => {
				const result = await client.callTool({ name, arguments: args });
				return result.structuredContent as unknown as Envelope<unknown>;
			};
			const revision = async (ref: string): Promise<string> => {
				const shown = (await tool("issue_show", { ref })) as Envelope<{
					issue: { revision: string };
				}>;
				if (!shown.ok) throw new Error(JSON.stringify(shown.error));
				return shown.data.issue.revision;
			};
			return { service, post, image, tool, client, revision };
		};
		return { m, project, start };
	}

	const scope = (project: string) => ({ cwd: project });

	function refused(
		envelope: Envelope<unknown> | Outcome<unknown>,
		details: Record<string, unknown>,
	) {
		expect(envelope.ok).toBe(false);
		if (envelope.ok) return;
		expect(envelope.error).toMatchObject({ code: "limit.exceeded", details });
		expect(envelope.error.message).toContain("so nothing was written");
		expect(envelope.error.hint).toContain("shipfr settings set limits.");
	}

	it(
		"document_bytes: an issue or a document one byte over is refused, and a larger document is skipped",
		spawns,
		async () => {
			const { m, project, start } = await served();
			const { post, tool, revision } = await start();
			expect(set(m, project, "limits.document_bytes", "4096").ok).toBe(true);
			const file = join(project, ISSUE_42);
			const before = snapshot(project);
			const body = "x".repeat(4096);
			const details = { limit: "document_bytes", max: 4096, path: ISSUE_42 };

			const read = await revisionIn(m, "issue", "ATL-42", project);
			const viaCli = await m.run(
				["issue", "edit", "ATL-42", "--body-file", "-", "--expected-revision", read, "--json"],
				project,
				undefined,
				body,
			);
			expect(viaCli.code).toBe(5);
			refused(json(viaCli), details);
			refused(
				await tool("issue_edit", {
					ref: "ATL-42",
					body,
					expected_revision: await revision("ATL-42"),
				}),
				details,
			);
			const http = await post(API_ROUTES.editIssue, {
				scope: scope(project),
				ref: "ATL-42",
				body,
				expected_revision: await revision("ATL-42"),
			});
			expect(http.status).toBe(422);
			refused(http.outcome, details);
			const guide = (await tool("doc_show", { path: "docs/guide.md" })) as Envelope<{
				document: { revision: string };
			}>;
			if (!guide.ok) throw new Error(JSON.stringify(guide.error));
			refused(
				await tool("doc_update", {
					path: "docs/guide.md",
					// A document without frontmatter is its body, so one byte past the limit.
					body: `${body}x`,
					expected_revision: guide.data.document.revision,
				}),
				{ limit: "document_bytes", max: 4096, size: 4097, path: "docs/guide.md" },
			);
			expect(snapshot(project)).toStrictEqual(before);
			expect(statSync(file).size).toBeLessThan(4096);

			// A document over the limit is listed as skipped, too_large, naming it.
			writeFileSync(join(project, "docs", "big.md"), `# Big\n\n${"y".repeat(5000)}\n`);
			const docs = json<{ skipped: unknown[] }>(shipfr(["doc", "list", "--json"], project, m));
			expect(docs.ok && docs.data.skipped).toContainEqual({
				path: "docs/big.md",
				mount: "docs",
				reason: "too_large",
				limit: "document_bytes",
				max: 4096,
			});
		},
	);

	it("bulk_items: a bulk edit of one more issue than the limit is refused", spawns, async () => {
		const { m, project, start } = await served();
		const { post, tool } = await start();
		expect(set(m, project, "limits.bulk_items", "1").ok).toBe(true);
		const before = snapshot(project);
		const details = { limit: "bulk_items", max: 1, size: 2 };
		const viaCli = shipfr(
			["issue", "bulk", "ATL-41", "ATL-42", "--priority", "low", "--yes", "--json"],
			project,
			m,
		);
		expect(viaCli.code).toBe(5);
		refused(json(viaCli), details);
		const items = ["ATL-41", "ATL-42"].map((ref) => ({
			ref,
			expected_revision: `sha256:${"0".repeat(64)}`,
		}));
		refused(await tool("issue_bulk_edit", { items, change: { priority: "low" } }), details);
		const http = await post(API_ROUTES.bulkEditIssues, {
			scope: scope(project),
			items,
			change: { priority: "low" },
		});
		expect(http.status).toBe(422);
		refused(http.outcome, details);
		expect(snapshot(project)).toStrictEqual(before);
	});

	it("import_bytes: a bundle one byte over is refused before it is read", spawns, async () => {
		const { m, project, start } = await served();
		const { post } = await start();
		expect(set(m, project, "limits.import_bytes", "64KiB").ok).toBe(true);
		writeFileSync(join(project, "big.jsonl"), "x".repeat(65_537));
		const before = snapshot(project);
		const details = { limit: "import_bytes", max: 65_536, size: 65_537 };
		for (const args of [
			["import", "check", "big.jsonl", "--json"],
			["import", "bundle", "big.jsonl", "--project", "ATL", "--init", "--json"],
		]) {
			const run = shipfr(args, project, m);
			expect(run.code, args.join(" ")).toBe(5);
			refused(json(run), details);
		}
		const http = await post(API_ROUTES.checkImportBundle, {
			scope: scope(project),
			bundle: "big.jsonl",
		});
		expect(http.status).toBe(422);
		refused(http.outcome, details);
		// MCP has no import tool.
		expect(snapshot(project)).toStrictEqual(before);
	});

	it(
		"request_bytes: needs a restart, then a body one byte over is refused 413 through each client",
		spawns,
		async () => {
			const { m, project, start } = await served();
			await start();
			const changed = set(m, project, "limits.request_bytes", "64KiB");
			expect(changed.ok && changed.data.restart_needed).toBe(true);
			expect(changed.ok && changed.meta.warnings.map((w) => w.code)).toContain(
				"service.restart_needed",
			);
			// Other limits need no restart.
			const other = set(m, project, "limits.bulk_items", "400");
			expect(other.ok && other.data.restart_needed).toBe(false);
			for (const client of clients.splice(0)) await client.close();
			expect(shipfr(["service", "stop"], project, m).code).toBe(0);
			const { post, tool, revision } = await start();
			const before = snapshot(project);

			const prefix = JSON.stringify({ scope: scope(project), ref: "ATL-42", body: "" });
			const exact = (size: number) =>
				`${prefix.slice(0, -2)}${"x".repeat(size - Buffer.byteLength(prefix))}"}`;
			const over = await post(API_ROUTES.editIssue, exact(65_537));
			expect(over.status).toBe(413);
			refused(over.outcome, { limit: "request_bytes", max: 65_536, size: 65_537 });

			const body = "x".repeat(70_000);
			writeFileSync(join(m.home, "big.md"), body);
			const cli = shipfr(
				["issue", "edit", "ATL-42", "--body-file", join(m.home, "big.md"), "--json"],
				project,
				m,
			);
			expect(cli.code).toBe(5);
			refused(json(cli), { limit: "request_bytes", max: 65_536 });
			refused(
				await tool("issue_edit", {
					ref: "ATL-42",
					body,
					expected_revision: await revision("ATL-42"),
				}),
				{
					limit: "request_bytes",
					max: 65_536,
				},
			);
			expect(snapshot(project)).toStrictEqual(before);
		},
	);

	it(
		"image_bytes and asset_bytes: an image is not served and an archive skips each, naming its limit",
		spawns,
		async () => {
			const { m, project, start } = await served();
			const { image } = await start();
			writeFileSync(join(project, ".shipfr", "notes.txt"), "n".repeat(65_537));
			expect(set(m, project, "limits.image_bytes", "64KiB").ok).toBe(true);
			expect(set(m, project, "limits.asset_bytes", "64KiB").ok).toBe(true);
			const before = snapshot(project);

			expect((await image("img/dot.png")).status).toBe(200);
			const big = await image("img/big.png");
			const outcome = (await big.body.json()) as Outcome<never>;
			expect(outcome.ok).toBe(false);
			if (!outcome.ok) {
				expect(outcome.error.details).toMatchObject({
					reason: "too_large",
					limit: "image_bytes",
					max: 65_536,
					size: 65_537,
				});
				expect(outcome.error.message).toContain("larger than image_bytes (65,536 bytes)");
			}
			expect(snapshot(project)).toStrictEqual(before);

			const archive = json<{ skipped: unknown[] }>(
				shipfr(["export", "archive", "--output", join(m.home, "atlas.zip"), "--json"], project, m),
			);
			expect(archive.ok).toBe(true);
			if (!archive.ok) return;
			expect(archive.data.skipped).toContainEqual({
				path: "docs/img/big.png",
				reason: "too_large",
				limit: "image_bytes",
				max: 65_536,
			});
			expect(archive.data.skipped).toContainEqual({
				path: ".shipfr/notes.txt",
				reason: "too_large",
				limit: "asset_bytes",
				max: 65_536,
			});
		},
	);

	it(
		"MCP reads the settings with settings_show and has no tool that changes them",
		spawns,
		async () => {
			const { m, project, start } = await served();
			const { tool, client } = await start();
			expect(set(m, project, "limits.bulk_items", "50").ok).toBe(true);
			const shown = (await tool("settings_show")) as Envelope<SettingsShow>;
			expect(shown.ok && shown.data.settings.limits.bulk_items).toBe(50);
			const { tools } = await client.listTools();
			expect(tools.filter((t) => t.name.startsWith("settings")).map((t) => t.name)).toStrictEqual([
				"settings_show",
			]);
			// Nor does the API's change route open without the token.
			const record = serviceFiles(m).read();
			const page = await fetch(`${record?.address}${API_ROUTES.setSettings}`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ name: "limits.bulk_items", value: 5000 }),
			});
			expect(page.status).toBeGreaterThanOrEqual(400);
			expect(
				((m.registry() as { limits: unknown }).limits as { bulk_items: number }).bulk_items,
			).toBe(50);
		},
	);
});
