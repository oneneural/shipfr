import {
	appendFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { ActivityList, Envelope, IssueShow, SearchResult } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { spawns } from "../../../test/timeouts.ts";
import { failed, machine, snapshot, success } from "./harness.ts";
import {
	GITHUB_TOKEN,
	PRIVATE_KEY_BLOCK,
	PRIVATE_KEY_HEADER,
	SLACK_TOKEN,
} from "./secret-values.ts";
import { bin, shipfr, startService } from "./service-harness.ts";

// SHIP-346.4, ADR 0033: secrets stay out of project files and search. Every write path refuses a secret it would add
// with content.secret and leaves the files as they were; --allow-secret writes it and the activity log says so. A
// secret a file got outside ShipFR is warned, never shown, and never found by search. No URL carries a token.

type M = ReturnType<typeof machine>;

async function atlas() {
	const m = machine();
	const project = m.project("atlas");
	expect((await m.run(["project", "add"], project)).code).toBe(0);
	expect((await m.run(["project", "create", "NOTE", "--name", "Notes"])).code).toBe(0);
	return { m, project, notes: join(m.home, "ShipFR", "notes") };
}

/** One CLI write path: its arguments, the folder it runs in, and whether its text is one line. */
interface Path {
	readonly name: string;
	readonly args: readonly string[];
	readonly in?: "notes";
	readonly oneLine?: true;
}

/** Each write path the CLI has; `-` reads the text from standard input. */
const PATHS: readonly Path[] = [
	{ name: "issue create", args: ["issue", "create", "--title", "Leak", "--body-file", "-"] },
	{ name: "issue edit", args: ["issue", "edit", "ATL-42", "--title"], oneLine: true },
	{
		name: "issue note",
		args: ["issue", "note", "ATL-42", "--section", "notes", "--actor", "dana", "--body-file", "-"],
	},
	{
		name: "issue comment",
		args: ["issue", "comment", "ATL-42", "--actor", "dana", "--body-file", "-"],
	},
	{
		name: "issue link",
		args: ["issue", "link", "ATL-42", "--branch", "main", "--actor", "dana", "--body-file", "-"],
	},
	{
		name: "milestone create",
		args: ["milestone", "create", "--title", "Beta", "--body-file", "-"],
	},
	{ name: "epic create", args: ["epic", "create", "--title", "Sign-in", "--body-file", "-"] },
	{ name: "release create", args: ["release", "create", "0.12.0", "--body-file", "-"] },
	{ name: "view save", args: ["view", "save", "--name", "Mine", "--body-file", "-"] },
	{ name: "doc create", args: ["doc", "create", "docs/leak.md", "--body-file", "-"], in: "notes" },
	{ name: "project create", args: ["project", "create", "LEAK", "--description"], oneLine: true },
	// A reopen writes its review file with the move: both are checked (the review's reason here).
	{
		name: "issue move (reopen's reason)",
		args: ["issue", "move", "ATL-41", "--to", "todo", "--actor", "dana", "--reason"],
		oneLine: true,
	},
];

const SECRETS = [
	["github_token", GITHUB_TOKEN],
	["private_key", PRIVATE_KEY_BLOCK],
] as const;

/** Runs a path with the secret: as the last argument for a one-line path, else on standard input. */
function write(m: M, folder: string, path: Path, secret: string, extra: readonly string[] = []) {
	const args = [...path.args];
	if (path.oneLine === true) args.push(`Key ${secret.split("\n")[0] ?? secret}`);
	return m.run(
		[...args, ...extra, "--json"],
		folder,
		undefined,
		path.oneLine === true ? undefined : `Deploy notes.\n\n${secret}\n`,
	);
}

describe("a CLI write that would add a secret", () => {
	for (const path of PATHS) {
		for (const [pattern, secret] of SECRETS) {
			it(`${path.name}: refuses ${pattern}, changing no file; --allow-secret writes it`, async () => {
				const { m, project, notes } = await atlas();
				const folder = path.in === "notes" ? notes : project;
				const files = (): unknown => [snapshot(project), snapshot(notes)];
				const before = files();
				const run = await write(m, folder, path, secret);
				const error = failed(run).error;
				expect(error).toMatchObject({ code: "content.secret", details: { pattern } });
				expect(error.hint).toContain("--allow-secret");
				expect(run.stdout + run.stderr).not.toContain((secret.split("\n")[0] ?? "").slice(8));
				// Not a byte changed in either project.
				expect(files()).toStrictEqual(before);

				const allowed = success(await write(m, folder, path, secret, ["--allow-secret"]));
				expect(allowed.meta.warnings.map((each) => each.code)).toContain("content.secret_allowed");
				expect(JSON.stringify(allowed.meta.warnings)).not.toContain(
					(secret.split("\n")[1] ?? secret).slice(4),
				);
			});
		}
	}

	it("says it in words without --json, with the file, the part and the line", async () => {
		const { m, project } = await atlas();
		const run = await m.run(
			["issue", "comment", "ATL-42", "--actor", "dana", "--body-file", "-"],
			project,
			undefined,
			`Key:\n${GITHUB_TOKEN}\n`,
		);
		expect(run.code).not.toBe(0);
		expect(run.stdout).toBe("");
		expect(run.stderr).toContain("would hold a secret (github_token, line ");
		expect(run.stderr).toContain("--allow-secret");
		expect(run.stderr).not.toContain(GITHUB_TOKEN);
	});

	it("records an allowed one in the activity log, and search neither finds it nor shows it", async () => {
		const { m, project } = await atlas();
		success(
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
					"--allow-secret",
					"--json",
				],
				project,
				undefined,
				`Deploy with ${GITHUB_TOKEN} today.\n`,
			),
		);
		success(
			await m.run(
				["issue", "edit", "ATL-42", "--title", "Add email sign-in now", "--json"],
				project,
			),
		);
		const page = success<ActivityList>(await m.run(["activity", "--json"], project)).data;
		// Newest first: the plain edit, then the note that allowed a secret.
		expect(page.entries.slice(0, 2).map((entry) => [entry.kind, entry.allow_secret])).toStrictEqual(
			[
				["issue.edited", false],
				["issue.edited", true],
			],
		);
		expect((await m.run(["activity"], project)).stdout).toContain("(secret allowed)");

		for (const term of [GITHUB_TOKEN, GITHUB_TOKEN.slice(0, 12)]) {
			const found = success<SearchResult>(await m.run(["search", term, "--json"], project)).data;
			expect(found.total).toBe(0);
		}
		const deploy = await m.run(["search", "deploy", "--json"], project);
		expect(success<SearchResult>(deploy).data.total).toBeGreaterThan(0);
		expect(deploy.stdout).not.toContain(GITHUB_TOKEN);
		expect((await m.run(["search", "deploy"], project)).stdout).not.toContain(GITHUB_TOKEN);
	});
});

describe("project add --init with a secret in its name", () => {
	it("is refused before the descriptor is made; --allow-secret makes it", async () => {
		const { m } = await atlas();
		const folder = join(m.home, "leak");
		mkdirSync(folder);
		const args = ["project", "add", "--init", "--key", "LEAK", "--name", `Key ${GITHUB_TOKEN}`];
		const run = await m.run([...args, "--json"], folder);
		expect(failed(run).error).toMatchObject({
			code: "content.secret",
			details: { path: ".shipfr/project.md", field: "name", pattern: "github_token" },
		});
		expect(run.stdout + run.stderr).not.toContain(GITHUB_TOKEN);
		expect(existsSync(join(folder, ".shipfr"))).toBe(false);
		const allowed = success(await m.run([...args, "--allow-secret", "--json"], folder));
		expect(allowed.meta.warnings.map((each) => each.code)).toContain("content.secret_allowed");
		expect(existsSync(join(folder, ".shipfr", "project.md"))).toBe(true);
	});
});

describe("an import that would write a secret", () => {
	it("is refused whole, naming each file, writing nothing; --allow-secret imports it", async () => {
		const m = machine();
		expect((await m.run(["project", "create", "ATL", "--name", "Atlas"])).code).toBe(0);
		const source = join(m.home, "backlog");
		cpSync(join(import.meta.dirname, "fixtures", "backlog-project"), source, { recursive: true });
		appendFileSync(
			join(source, "tasks", "atl-1 - Sign-in-by-email.md"),
			`\nKey: ${GITHUB_TOKEN}\n`,
		);
		appendFileSync(join(source, "docs", "doc-1 - Product-roadmap.md"), `\n${PRIVATE_KEY_BLOCK}\n`);
		const atlas = join(m.home, "ShipFR", "atlas");
		const importing = ["import", "backlog", "backlog", "--project", "ATL"];
		const before = snapshot(atlas);
		// The dry run says it first, as the import would; allowed, it gives the revision to import.
		const said = failed(await m.run([...importing, "--dry-run", "--json"]));
		const dry = success<{ source: { revision: string } }>(
			await m.run([...importing, "--dry-run", "--allow-secret", "--json"]),
		).data;
		const apply = [...importing, "--apply", "--source-revision", dry.source.revision];
		const refused = failed(await m.run([...apply, "--json"]));
		expect(refused.error).toStrictEqual(said.error);
		expect(refused.error.code).toBe("content.secret");
		const files = (refused.error.details as { files: { path: string; pattern: string }[] }).files;
		expect(files.map((file) => file.pattern).sort()).toStrictEqual(["github_token", "private_key"]);
		expect(refused.error.message).toContain("2 files holding a secret");
		expect(JSON.stringify(refused)).not.toContain(GITHUB_TOKEN);
		expect(snapshot(atlas)).toStrictEqual(before);

		const imported = await m.run([...apply, "--allow-secret", "--json"]);
		expect(success(imported).meta.warnings.map((each) => each.code)).toContain(
			"content.secret_allowed",
		);
	});
});

describe("a Git link that would carry a secret", () => {
	it("is refused in a pull request URL's credentials, and dropped from its query and a remote, never reaching a file", async () => {
		const { m, project } = await atlas();
		const before = snapshot(project);
		const link = (...args: string[]) =>
			m.run(["issue", "link", "ATL-42", ...args, "--actor", "dana", "--json"], project);
		const pr = "https://github.com/acme/atlas/pull/7";
		const withUser = failed(
			await link("--pr", pr.replace("https://", `https://x:${GITHUB_TOKEN}@`)),
		);
		expect(withUser.error.code).not.toBe("internal");
		expect(JSON.stringify(withUser)).not.toContain(GITHUB_TOKEN);
		expect(snapshot(project)).toStrictEqual(before);
		// A pull request's query is dropped (ADR 0028), so a key in it never reaches the file.
		const kept = success<{ link: { file: string } }>(
			await link("--pr", `${pr}?access=${GITHUB_TOKEN}`),
		);
		expect(readFileSync(join(project, kept.data.link.file), "utf8")).not.toContain(GITHUB_TOKEN);
		// A remote is stored without its user and password (ADR 0016), so a token there never reaches it either.
		const remote = success<{ link: { file: string } }>(
			await link(
				"--branch",
				"main",
				"--remote",
				`https://x:${GITHUB_TOKEN}@github.com/acme/atlas.git`,
			),
		);
		expect(readFileSync(join(project, remote.data.link.file), "utf8")).not.toContain(GITHUB_TOKEN);
		expect(JSON.stringify(remote)).not.toContain(GITHUB_TOKEN);
	});
});

describe("a file that got a secret outside ShipFR", () => {
	it("is warned content.secret_suspected without the value, and search never finds it or shows it", async () => {
		const { m, project } = await atlas();
		const file = join(project, ".shipfr/issues/ATL-9-write-the-readme.md");
		writeFileSync(
			file,
			`${readFileSync(file, "utf8")}\nOld deploy key: ${SLACK_TOKEN}\n${PRIVATE_KEY_HEADER}\n`,
		);
		const shown = await m.run(["issue", "show", "ATL-9", "--json"], project);
		const issue = success<IssueShow>(shown).data.issue;
		expect(
			issue.diagnostics
				.filter((each) => each.code === "content.secret_suspected")
				.map((each) => each.details),
		).toMatchObject([
			{ path: ".shipfr/issues/ATL-9-write-the-readme.md", field: "body", pattern: "slack_token" },
			{ path: ".shipfr/issues/ATL-9-write-the-readme.md", field: "body", pattern: "private_key" },
		]);
		// issue show gives the person their own file's body as it is; the warnings never repeat the value.
		expect(JSON.stringify(issue.diagnostics)).not.toContain(SLACK_TOKEN.slice(5));
		const words = (await m.run(["issue", "show", "ATL-9"], project)).stdout;
		expect(words).toContain("content.secret_suspected");
		for (const term of [SLACK_TOKEN, "1234567890"]) {
			expect(
				success<SearchResult>(await m.run(["search", term, "--json"], project)).data.total,
			).toBe(0);
		}
		const deploy = await m.run(["search", "deploy key", "--json"], project);
		expect(success<SearchResult>(deploy).data.total).toBe(1);
		expect(deploy.stdout).not.toContain(SLACK_TOKEN.slice(5));
		expect(deploy.stdout).not.toContain("PRIVATE KEY");
		// An edit elsewhere in the file still writes: only a new secret is refused.
		success(
			await m.run(
				["issue", "edit", "ATL-9", "--title", "Write the readme again", "--json"],
				project,
			),
		);
	});
});

describe("the running service's tokens", () => {
	it.each(["token", "read_token"] as const)(
		"%s is refused in a write, in a URL, and printed in no address",
		spawns,
		async (name) => {
			const { m, project } = await atlas();
			const service = await startService(m);
			const record = JSON.parse(readFileSync(join(m.data, "service", "service.json"), "utf8")) as {
				token: string;
				read_token: string;
			};
			// The read token (ADR 0035) is a live credential as the token is (ADR 0033).
			const token = record[name];
			expect(token.length).toBeGreaterThanOrEqual(16);
			expect(record.read_token).not.toBe(record.token);

			const before = snapshot(project);
			const run = shipfr(
				["issue", "comment", "ATL-42", `Use ${token} to call it.`, "--json"],
				project,
				m,
			);
			expect(
				failed({ code: run.code ?? 1, stdout: run.stdout, stderr: run.stderr }).error,
			).toMatchObject({
				code: "content.secret",
				details: { pattern: "shipfr_credential" },
			});
			expect(run.stdout).not.toContain(token);
			expect(snapshot(project)).toStrictEqual(before);
			const allowed = shipfr(
				["issue", "comment", "ATL-42", `Use ${token} to call it.`, "--allow-secret", "--json"],
				project,
				m,
			);
			expect(allowed.code).toBe(0);
			// After `--`: a token is random base64url, and one that starts with `-` would be read as an option.
			const found = shipfr(["search", "--json", "--", token], project, m);
			expect(
				(JSON.parse(found.stdout) as Envelope<SearchResult>).ok &&
					JSON.parse(found.stdout).data.total,
			).toBe(0);

			for (const args of [
				["open", "--no-browser", "--json"],
				["open", "--no-browser"],
				["service", "status", "--json"],
				["service", "status"],
				["mcp", "setup", "claude-code"],
				["mcp", "setup", "codex", "--json"],
			]) {
				const printed = shipfr(args, project, m);
				expect(printed.code).toBe(0);
				expect(printed.stdout + printed.stderr).not.toContain(token);
			}

			for (const query of [
				`?token=${token}`,
				`?access_token=${token}`,
				"?key=x",
				`?read_token=${token}`,
			]) {
				const refused = await fetch(`${service.address}/v1/listProjects${query}`, {
					method: "POST",
					headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
					body: "{}",
				});
				expect(refused.status).toBe(401);
				expect(await refused.json()).toMatchObject({
					error: { code: "service.refused", details: { reason: "token" } },
				});
				expect((await fetch(`${service.address}/${query}`)).status).toBe(401);
			}
		},
	);
});

describe("an MCP write that would add a secret", () => {
	const clients: Client[] = [];
	afterEach(async () => {
		for (const client of clients.splice(0)) await client.close().catch(() => undefined);
	});

	it(
		"is refused content.secret with the file unchanged, and written with allow_secret",
		spawns,
		async () => {
			const { m, project } = await atlas();
			const service = await startService(m);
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
			const call = async (args: Record<string, unknown>) => {
				const result = await client.callTool({ name: "issue_comment", arguments: args });
				return result.structuredContent as unknown as Envelope<unknown>;
			};
			const before = snapshot(project);
			for (const secret of [GITHUB_TOKEN, PRIVATE_KEY_BLOCK]) {
				const refused = await call({ ref: "ATL-42", body: `Key:\n${secret}\n` });
				if (refused.ok) throw new Error("expected a refusal");
				expect(refused.error.code).toBe("content.secret");
				expect(refused.error.hint).toContain("allow_secret");
				expect(JSON.stringify(refused)).not.toContain(secret.split("\n")[0]);
			}
			expect(snapshot(project)).toStrictEqual(before);
			const written = await call({
				ref: "ATL-42",
				body: `Key:\n${GITHUB_TOKEN}\n`,
				allow_secret: true,
			});
			if (!written.ok) throw new Error(JSON.stringify(written.error));
			expect(written.meta.warnings.map((each) => each.code)).toContain("content.secret_allowed");
			expect(snapshot(project)).not.toStrictEqual(before);
		},
	);
});
