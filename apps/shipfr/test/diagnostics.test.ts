import { appendFileSync, lstatSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import {
	DIAGNOSTICS_SECTIONS,
	type DiagnosticsBundle,
	type DiagnosticsWritten,
	type IssueCreate,
	type Outcome,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { expectMode } from "../../../test/private.ts";
import { unlistableFolder } from "../../../test/read-only-folder.ts";
import { main } from "../src/compose.ts";
import { failed, machine, success } from "./harness.ts";
import { shipfr, startLogged, startService } from "./service-harness.ts";
import { tilded } from "./tilde.ts";

// SHIP-346.6, ADR 0033: `shipfr diagnostics` from a project folder, in-process, through the service and over HTTP. It
// is the only thing that makes a bundle: one 0600 JSON file, never over one, with each section printed and nothing
// sent. Secrets planted in a body, a title, a log line and an actor name, a person's name and absolute paths stay out,
// and its redactions count the secrets.

type M = ReturnType<typeof machine>;

/** Planted secrets, joined at run time so the source never holds one whole. None is a real credential. */
const GITHUB = ["gh", "p_", "Zx9".repeat(12)].join("");
const SLACK = ["xo", "xb-", "1234567890-abcdefGHIJ"].join("");
const NPM = ["np", "m_", "Ab3".repeat(12)].join("");
const AWS = ["AK", "IA", "IOSFODNN7EXAMPLE"].join("");
const PERSON = "Dana Scully";

/** A line the running service writes by itself, whenever it finds a change no file event announced. */
const LATER =
	"2026-11-29T11:59:00.000Z watch: a change came with no file event; checking every 1000 ms";

/** The file the fixed clock (2026-11-29T12:00:00.500Z) names. */
const NAME = "shipfr-diagnostics-20261129T120000Z.json";

/** Every diagnostics bundle under a folder, and every temporary file one would leave. */
function bundles(folder: string): string[] {
	const found: string[] = [];
	const walk = (at: string): void => {
		for (const entry of readdirSync(at, { withFileTypes: true })) {
			const path = join(at, entry.name);
			if (entry.isDirectory()) walk(path);
			else if (entry.name.includes("shipfr-diagnostics") || entry.name.endsWith(".tmp")) {
				found.push(path);
			}
		}
	};
	walk(folder);
	return found.sort();
}

function read(path: string): DiagnosticsBundle {
	return JSON.parse(readFileSync(path, "utf8")) as DiagnosticsBundle;
}

/** Each file and folder under `folder`: its bytes (base64) and modification time, to see that nothing changed. */
function snapshot(folder: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const name of readdirSync(folder, { recursive: true }).map(String).sort()) {
		const path = join(folder, name);
		const info = lstatSync(path);
		out[name] = `${info.mtimeMs} ${info.isFile() ? readFileSync(path).toString("base64") : "-"}`;
	}
	return out;
}

/** Folders a test made unreadable, given back after it so the machine can be removed. */
const unlock: (() => void)[] = [];
afterEach(() => {
	for (const undo of unlock.splice(0)) undo();
});

async function registered(): Promise<{ m: M; atlas: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	return { m, atlas };
}

describe("shipfr diagnostics", () => {
	it("AC-1: writes one 0600 file only when run, never over one, prints its sections and says nothing was sent", async () => {
		const { m, atlas } = await registered();
		// No other command makes a bundle, a failed one included.
		for (const args of [
			["project", "show"],
			["issue", "list"],
			["issue", "show", "ATL-42"],
			["issue", "create", "--title", "Check the logs"],
			["search", "sign-in"],
			["index", "status"],
			["service", "status"],
			["workspace"],
			["activity"],
			["export", "bundle", "--output", "bundle.jsonl"],
			["issue", "show", "ATL-999"],
		]) {
			await m.run(args, atlas);
		}
		expect(bundles(m.root)).toEqual([]);

		const run = await m.run(["diagnostics"], atlas);
		expect(run.code).toBe(0);
		const file = join(atlas, NAME);
		expect(bundles(m.root)).toEqual([file]);
		expectMode(file, 0o600);
		const bundle = read(file);
		expect(bundle.format).toBe("shipfr-diagnostics");
		expect(bundle.version).toBe(1);
		expect(bundle.projects.map((project) => project.key)).toEqual(["ATL"]);
		const lines = run.stdout.split("\n");
		expect(lines[0]).toBe(
			// On Windows its folder's access list decides who can read it, which nobody read (SHIP-364.29).
			`Wrote the diagnostics to ${tilded("dev", "atlas", NAME)}${process.platform === "win32" ? "" : " (readable only by you)"}:`,
		);
		expect(
			lines.slice(2, 2 + DIAGNOSTICS_SECTIONS.length).map((line) => line.trim().split(/\s+/)[0]),
		).toEqual([...DIAGNOSTICS_SECTIONS]);
		expect(
			run.stdout.endsWith(
				`\nNothing was sent. Read it before you share it: ${tilded("dev", "atlas", NAME)}\n`,
			),
		).toBe(true);

		// Run again in the same second: the file is there, so it is refused and left as it was.
		const bytes = readFileSync(file);
		const again = await m.run(["diagnostics", "--json"], atlas);
		expect(again.code).toBe(4);
		expect(failed(again).error).toMatchObject({
			code: "diagnostics.exists",
			category: "conflict",
			details: { path: NAME },
		});
		expect(readFileSync(file).equals(bytes)).toBe(true);
		expect(bundles(m.root)).toEqual([file]);

		// --json names the file and its sections; --output - writes the bundle to standard output only.
		const named = success<DiagnosticsWritten>(
			await m.run(["diagnostics", "--output", "named.json", "--json"], atlas),
		);
		expect(named.data.path).toBe(join(atlas, "named.json"));
		expect(named.data.sections.map((section) => section.name)).toEqual([...DIAGNOSTICS_SECTIONS]);
		expectMode(named.data.path, 0o600);
		const piped = await m.run(["diagnostics", "--output", "-"], atlas);
		expect(piped.code).toBe(0);
		expect((JSON.parse(piped.stdout) as DiagnosticsBundle).format).toBe("shipfr-diagnostics");
		expect(piped.stderr).toContain(
			"Nothing was sent. Read it before you share it: standard output",
		);
		// No temporary file is left, and only the two named files were made.
		expect(bundles(m.root)).toEqual([file]);
		expect(
			readdirSync(atlas)
				.filter((name) => name.endsWith(".json"))
				.sort(),
		).toEqual(["named.json", NAME]);
	});

	it("AC-2: leaves out secrets in a body, a title, a log line and an actor name, names and paths, and counts the secrets", async () => {
		const { m, atlas } = await registered();
		const created = await m.run(
			[
				"issue",
				"create",
				"--title",
				`Rotate the vault key ${SLACK}`,
				"--body-file",
				"-",
				"--allow-secret",
			],
			atlas,
			undefined,
			`Deploy with ${GITHUB} from the vault.`,
		);
		expect(created.code).toBe(0);
		// An actor whose name is a secret claims an issue and is its assignee; a person is another's.
		expect((await m.runWith({ SHIPFR_ACTOR: NPM }, ["issue", "claim", "ATL-42"], atlas)).code).toBe(
			0,
		);
		expect(
			(await m.run(["issue", "edit", "ATL-42", "--assignee", NPM, "--allow-secret"], atlas)).code,
		).toBe(0);
		expect((await m.run(["issue", "edit", "ATL-41", "--assignee", PERSON], atlas)).code).toBe(0);

		await startLogged(m, await startService(m));
		const { token, read_token: readToken } = JSON.parse(
			readFileSync(join(m.data, "service", "service.json"), "utf8"),
		) as { token: string; read_token: string };
		expect(readToken.length).toBeGreaterThanOrEqual(16);
		// A line as Node or an older release would write it: a key, the live tokens and absolute paths, unmasked. The
		// running service may log one of its own after it, as here.
		appendFileSync(
			join(m.data, "service", "service.log"),
			`node: warning: ${AWS} and ${token} or ${readToken} for ${m.root}/elsewhere/notes.md and ${atlas}/docs\n${LATER}\n`,
		);

		const run = shipfr(["diagnostics", "--output", "d.json"], atlas, m);
		expect(run.code, run.stderr).toBe(0);
		expect(run.stdout).toContain(
			`Nothing was sent. Read it before you share it: ${tilded("dev", "atlas", "d.json")}`,
		);
		const text = readFileSync(join(atlas, "d.json"), "utf8");
		for (const kept of [
			GITHUB,
			SLACK,
			NPM,
			AWS,
			token,
			readToken,
			PERSON,
			"Rotate the vault key",
			"rotate-the-vault-key",
			"from the vault",
			"Add email sign-in",
			m.root,
		]) {
			expect(text.includes(kept), `the bundle holds ${kept}`).toBe(false);
		}
		const bundle = JSON.parse(text) as DiagnosticsBundle;
		expect(bundle.service.running).toBe(true);
		expect(bundle.log.lines).toContain(LATER);
		expect(bundle.log.lines).toContain(
			"node: warning: [redacted:aws_access_key] and [redacted:shipfr_credential] or [redacted:shipfr_credential] for <path> <ATL>/<folder>",
		);
		expect(bundle.redactions).toEqual({
			aws_access_key: 1,
			github_token: 1,
			slack_token: 1,
			npm_token: 1,
			shipfr_credential: 2,
		});
		const [atl] = bundle.projects;
		expect(atl?.diagnostics.find((d) => d.code === "content.secret_suspected")).toEqual({
			code: "content.secret_suspected",
			severity: "warning",
			count: 3,
			files: [".shipfr/issues/ATL-42-….md", ".shipfr/issues/ATL-44-….md"],
		});
		expect(run.stdout).toContain("6 secrets kept out:");
	});

	it("AC-3: is the same bundle through the service, in-process and over HTTP, apart from when it was made", async () => {
		const { m, atlas } = await registered();
		expect((await m.run(["issue", "edit", "ATL-42", "--status", "in_progress"], atlas)).code).toBe(
			0,
		);
		const service = await startService(m);

		const through = shipfr(["diagnostics", "--output", "through.json"], atlas, m);
		expect(through.code, through.stderr).toBe(0);
		// In-process beside the running service, with the values bin.ts passes.
		let stderr = "";
		const code = await main({
			argv: ["diagnostics", "--output", "here.json"],
			cwd: atlas,
			env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1" },
			platform: process.platform,
			node: process.version,
			arch: process.arch,
			home: m.home,
			stdout: { write: () => true },
			stderr: { write: (text: string) => (stderr += text) },
			service: "off",
		});
		expect(code, stderr).toBe(0);
		const { token } = JSON.parse(readFileSync(join(m.data, "service", "service.json"), "utf8")) as {
			token: string;
		};
		const response = await fetch(`${service.address}/v1/collectDiagnostics`, {
			method: "POST",
			headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
			body: "{}",
		});
		const http = (await response.json()) as Outcome<DiagnosticsBundle>;
		if (!http.ok) throw new Error(JSON.stringify(http));

		const same = (bundle: DiagnosticsBundle) => ({
			...bundle,
			created_at: null,
			service: { ...bundle.service, uptime_seconds: null },
		});
		const viaService = read(join(atlas, "through.json"));
		expect(viaService.service).toMatchObject({
			running: true,
			port: service.port,
			owner_check: "enforced",
		});
		expect(same(read(join(atlas, "here.json")))).toEqual(same(viaService));
		expect(same(http.value)).toEqual(same(viaService));

		// Without the token, and from a page, it is refused: diagnostics is never a browser route.
		const page = await fetch(`${service.address}/v1/collectDiagnostics`, {
			method: "POST",
			headers: { origin: service.address, "content-type": "application/json" },
			body: "{}",
		});
		expect(page.status).toBe(401);
	});

	it("only reads: the project's files and the SQLite files keep their bytes and times, and nothing is made beside them", async () => {
		const { m, atlas } = await registered();
		// Settle what the first commands make (the stores, the index), as a person's machine would have.
		for (const args of [
			["issue", "claim", "ATL-42", "--actor", "agent-1", "--json"],
			["issue", "list"],
			["search", "sign-in"],
			["activity"],
		]) {
			const run = await m.run(args, atlas);
			expect(run.code, `${args.join(" ")}: ${run.stdout}${run.stderr}`).toBe(0);
		}
		const project = snapshot(atlas);
		const data = snapshot(m.data);
		expect(Object.keys(data)).toEqual(
			expect.arrayContaining(["runtime.sqlite", "index.sqlite", "activity.sqlite"]),
		);
		const out = join(m.root, "outside.json");
		expect((await m.run(["diagnostics", "--output", out], atlas)).code).toBe(0);
		expect(snapshot(atlas)).toEqual(project);
		expect(snapshot(m.data)).toEqual(data);
	});

	it("hides a renamed issue file's name, and says an issues folder it can't read", async () => {
		const { m, atlas } = await registered();
		const issues = join(atlas, ".shipfr", "issues");
		const [first] = readdirSync(issues).filter((name) => name.startsWith("ATL-42-"));
		if (first === undefined) throw new Error("no ATL-42 in the fixture");
		// A renamed file is still the issue (ADR 0001); its new name is the person's.
		renameSync(join(issues, first), join(issues, "Bob's acme, inc (draft).md"));
		const renamed = await m.run(["diagnostics", "--output", "renamed.json"], atlas);
		expect(renamed.code, renamed.stderr).toBe(0);
		const text = readFileSync(join(atlas, "renamed.json"), "utf8");
		expect(/acme|bob/i.test(text), text).toBe(false);
		const files = read(join(atlas, "renamed.json")).projects[0]?.diagnostics.flatMap(
			(count) => count.files,
		);
		expect(files).toContain(".shipfr/issues/<file>.md");

		unlock.push(unlistableFolder(issues));
		const run = await m.run(["diagnostics", "--output", "unreadable.json"], atlas);
		expect(run.code, run.stderr).toBe(0);
		const [atl] = read(join(atlas, "unreadable.json")).projects;
		expect(atl?.diagnostics).toContainEqual({
			code: "io.failure",
			severity: "error",
			count: 1,
			files: [".shipfr/issues"],
		});
	});

	it("names a file a log line holds by its record ID, never by its title", async () => {
		const { m, atlas } = await registered();
		const created = success<IssueCreate>(
			await m.run(["issue", "create", "--title", "Plan the Acme layoffs", "--json"], atlas),
		).data.issue;
		expect(created.file).toContain("plan-the-acme-layoffs");
		await startLogged(m, await startService(m));
		// Lines in the forms the service writes them: the watcher's failed reconcile (the store's `io.failure`, "Could
		// not <doing> <path>: <reason>", with the error's own message) and settling's warning ("Look at <file>").
		const path = join(atlas, created.file);
		appendFileSync(
			join(m.data, "service", "service.log"),
			[
				`2026-11-29T11:00:00.000Z watch: ${atlas}: Could not read ${path}: EACCES: permission denied, open '${path}' (PortFailure, io.failure)`,
				`2026-11-29T11:00:01.000Z settle: ATL: Look at ${created.file} and docs/Acme board minutes.md`,
				// Review r3's repros: punctuation, a document's folders, other files, the home, and paths after a backtick or
				// a colon, a UNC path and a file URL.
				`2026-11-29T11:00:02.000Z settle: ATL: Look at docs/Bob's acme, inc (draft).md, then run the write again.`,
				`2026-11-29T11:00:03.000Z watch: ${atlas}: Could not read ${atlas}/docs/acme-layoffs/org [v2].png: EACCES`,
				`2026-11-29T11:00:04.000Z watch: ${m.home}/Clients/Acme Corp/legal/plan.md: EACCES`,
				"2026-11-29T11:00:05.000Z watch: `/mnt/acme/x.txt` and ENOENT:/mnt/acme-deal/x",
				`2026-11-29T11:00:06.000Z watch: \\\\acme-server\\deal\\x.md and file://${m.home}/acme/x.md`,
				// Review r4: text after a dot, the data folder's place, and the forms found since.
				"2026-11-29T11:00:07.000Z settle: ATL: Look at docs/Bob.Smith notes.md, then run the write again.",
				`2026-11-29T11:00:08.000Z service: could not open ${m.data}/runtime.sqlite-wal: EACCES`,
				"2026-11-29T11:00:09.000Z watch: ../acme/x.md and $HOME/Acme/x.md and FILE:///mnt/acme",
				// Review r5's forms: a folder in another script, a web address's path, a path after `{`, a comment's ID.
				"2026-11-29T11:00:10.000Z watch: Acmeçà/plan.md: E and 日本語/計画.md changed",
				"2026-11-29T11:00:11.000Z git: https://github.com/acme-corp/secret-repo/issues/4?q=acme",
				`2026-11-29T11:00:12.000Z watch{${atlas}/docs/acme.md} ${JSON.stringify({ path: `${m.home}/Acme/x` })}`,
				"2026-11-29T11:00:13.000Z settle: ATL: Look at .shipfr/comments/ATL-1-c1.md",
				LATER,
				"",
			].join("\n"),
		);
		const run = shipfr(["diagnostics", "--output", "d.json"], atlas, m);
		expect(run.code, run.stderr).toBe(0);
		const text = readFileSync(join(atlas, "d.json"), "utf8");
		expect(text.toLowerCase().includes("acme"), text).toBe(false);
		expect(/acme|bob|smith/i.test(text), text).toBe(false);
		const { lines } = read(join(atlas, "d.json")).log;
		// From its first line on: the running service may log one of its own after them.
		const first = lines.findIndex((line) => line.startsWith("2026-11-29T11:00:00.000Z"));
		expect(lines.slice(Math.max(first, 0), Math.max(first, 0) + 15)).toEqual([
			`2026-11-29T11:00:00.000Z watch: <ATL>: Could not read <ATL>/.shipfr/issues/${created.id}-….md: EACCES: permission denied, open '<ATL>/.shipfr/issues/${created.id}-….md' (PortFailure, io.failure)`,
			`2026-11-29T11:00:01.000Z settle: ATL: Look at .shipfr/issues/${created.id}-….md <folder>/<file>.md`,
			"2026-11-29T11:00:02.000Z settle: ATL: Look at <folder>/<file>.md",
			"2026-11-29T11:00:03.000Z watch: <ATL>: Could not read <ATL>/<folder>/<folder>/<file>.png: EACCES",
			"2026-11-29T11:00:04.000Z watch: ~/<path>: EACCES",
			"2026-11-29T11:00:05.000Z watch: `<path>` and ENOENT:<path>",
			"2026-11-29T11:00:06.000Z watch: <path> file://~/<path>",
			"2026-11-29T11:00:07.000Z settle: ATL: Look at <folder>/<file>.md",
			"2026-11-29T11:00:08.000Z service: could not open ~/shipfr-data/runtime.sqlite-wal: EACCES",
			"2026-11-29T11:00:09.000Z watch: <path> ~/<path> file://<path>",
			"2026-11-29T11:00:10.000Z watch: <folder>/<file>.md: E and <folder>/<file>.md",
			"2026-11-29T11:00:11.000Z git: https://github.com/<path>",
			'2026-11-29T11:00:12.000Z watch{<ATL>/<folder>/<file>.md} {"path":"~/<path>"}',
			"2026-11-29T11:00:13.000Z settle: ATL: Look at .shipfr/comments/ATL-1-c1.md",
			LATER,
		]);
		expect(read(join(atlas, "d.json")).data_folder.path).toBe("~/shipfr-data");
	});
});
