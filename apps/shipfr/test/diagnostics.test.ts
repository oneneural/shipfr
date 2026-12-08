import { appendFileSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
	DIAGNOSTICS_SECTIONS,
	type DiagnosticsBundle,
	type DiagnosticsWritten,
	type Outcome,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { main } from "../src/compose.ts";
import { failed, machine, success } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";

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
		expect(statSync(file).mode & 0o777).toBe(0o600);
		const bundle = read(file);
		expect(bundle.format).toBe("shipfr-diagnostics");
		expect(bundle.version).toBe(1);
		expect(bundle.projects.map((project) => project.key)).toEqual(["ATL"]);
		const lines = run.stdout.split("\n");
		expect(lines[0]).toBe(`Wrote the diagnostics to ~/dev/atlas/${NAME} (readable only by you):`);
		expect(
			lines.slice(2, 2 + DIAGNOSTICS_SECTIONS.length).map((line) => line.trim().split(/\s+/)[0]),
		).toEqual([...DIAGNOSTICS_SECTIONS]);
		expect(
			run.stdout.endsWith(`\nNothing was sent. Read it before you share it: ~/dev/atlas/${NAME}\n`),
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
		expect(statSync(named.data.path).mode & 0o777).toBe(0o600);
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

		await startService(m);
		const token = (
			JSON.parse(readFileSync(join(m.data, "service", "service.json"), "utf8")) as { token: string }
		).token;
		// A line as Node or an older release would write it: a key, the live token and absolute paths, unmasked.
		appendFileSync(
			join(m.data, "service", "service.log"),
			`node: warning: ${AWS} and ${token} for ${m.root}/elsewhere/notes.md and ${atlas}/docs\n`,
		);

		const run = shipfr(["diagnostics", "--output", "d.json"], atlas, m);
		expect(run.code, run.stderr).toBe(0);
		expect(run.stdout).toContain(
			"Nothing was sent. Read it before you share it: ~/dev/atlas/d.json",
		);
		const text = readFileSync(join(atlas, "d.json"), "utf8");
		for (const kept of [
			GITHUB,
			SLACK,
			NPM,
			AWS,
			token,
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
		expect(bundle.log.lines.at(-1)).toBe(
			"node: warning: [redacted:aws_access_key] and [redacted:shipfr_credential] for <path> and <ATL>/docs",
		);
		expect(bundle.redactions).toEqual({
			aws_access_key: 1,
			github_token: 1,
			slack_token: 1,
			npm_token: 1,
			shipfr_credential: 1,
		});
		const [atl] = bundle.projects;
		expect(atl?.diagnostics.find((d) => d.code === "content.secret_suspected")).toEqual({
			code: "content.secret_suspected",
			severity: "warning",
			count: 3,
			files: [".shipfr/issues/ATL-42-….md", ".shipfr/issues/ATL-44-….md"],
		});
		expect(run.stdout).toContain("5 secrets kept out:");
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
});
