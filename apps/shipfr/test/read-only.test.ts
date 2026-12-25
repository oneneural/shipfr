import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHANGELOG_MARKER, type Envelope, type FailureEnvelope } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { testPorts } from "../../../test/ports.ts";
import { machine, snapshot, VERSION } from "./harness.ts";
import { alive, portTaken, serviceFiles, shipfr, startService, track } from "./service-harness.ts";

// SHIP-363.3, ADR 0035: the CLI made read-only, by SHIPFR_READ_ONLY or the one global --read-only, sends every method
// call through the service with its read token, which refuses each write with access.read_only (exit 5). It starts the
// service when none runs, never runs a write in this process, and refuses a service of another version (exit 6). The
// writes the CLI makes itself are refused by the CLI, with details.where "cli". Only the named reads run here.

type M = ReturnType<typeof machine>;

const ENV = { SHIPFR_READ_ONLY: "1" };

/** A registered atlas project, its service started by the test. */
async function running(): Promise<{ m: M; project: string }> {
	const m = machine();
	const project = m.project("atlas");
	expect(shipfr(["project", "add"], project, m).code).toBe(0);
	await startService(m);
	return { m, project };
}

function envelope<T = unknown>(run: { stdout: string }): Envelope<T> {
	return JSON.parse(run.stdout) as Envelope<T>;
}

function refusal(run: { code: number | null; stdout: string }): FailureEnvelope["error"] {
	const parsed = envelope(run);
	if (parsed.ok) throw new Error(`not refused: ${run.stdout}`);
	return parsed.error;
}

/** The writes an agent most often tries, each as a command line. */
const WRITES: readonly (readonly string[])[] = [
	["issue", "create", "--title", "Written by a reader"],
	["issue", "edit", "ATL-42", "--title", "Changed by a reader"],
	["issue", "claim", "ATL-42", "--actor", "reader"],
	["issue", "comment", "ATL-42", "A reader's comment.", "--actor", "reader"],
];

describe("the read-only CLI (AC-5)", () => {
	it.each([
		["SHIPFR_READ_ONLY=1", ENV, []],
		["--read-only", {}, ["--read-only"]],
	] as const)(
		"refuses issue create, edit, claim and comment with %s, writing nothing",
		async (_how, env, flag) => {
			const { m, project } = await running();
			const before = snapshot(project);
			const wrong: string[] = [];
			for (const args of WRITES) {
				const run = shipfr([...args, ...flag, "--json"], project, m, env);
				const error = refusal(run);
				if (
					run.code !== 5 ||
					error.code !== "access.read_only" ||
					error.category !== "validation_failed"
				) {
					wrong.push(`${args.join(" ")}: ${run.code} ${run.stdout}`);
				}
			}
			expect(wrong).toStrictEqual([]);
			expect(snapshot(project)).toStrictEqual(before);
			// No claim was taken, and the service still runs.
			const claims = envelope<{ total: number }>(shipfr(["claim", "list", "--json"], project, m));
			expect(claims.ok && claims.data.total).toBe(0);
			expect(serviceFiles(m).read()).not.toBeNull();
		},
	);

	it("names the refusal and its next step in text, and SHIPFR_READ_ONLY=0 or empty leaves it off", async () => {
		const { m, project } = await running();
		const text = shipfr(WRITES[0] ?? [], project, m, ENV);
		expect(text.code).toBe(5);
		expect(text.stderr).toBe(
			"error: This connection is read-only, and createIssue isn't open to it, so the service refused it. Nothing was written. (access.read_only)\nhint: Ask the person you work with to make this change.\n",
		);
		for (const value of ["0", ""]) {
			const run = shipfr(
				["issue", "create", "--title", `Allowed with "${value}"`, "--json"],
				project,
				m,
				{
					SHIPFR_READ_ONLY: value,
				},
			);
			expect(envelope(run).ok ? "ok" : run.stdout).toBe("ok");
		}
	});

	it("reads through the service with the read token", async () => {
		const { m, project } = await running();
		const shown = envelope<{ issue: { id: string } }>(
			shipfr(["issue", "show", "ATL-42", "--json"], project, m, ENV),
		);
		expect(shown.ok && shown.data.issue.id).toBe("ATL-42");
		const found = envelope(shipfr(["search", "email", "--json"], project, m, ENV));
		expect(found.ok).toBe(true);
		const context = envelope(shipfr(["issue", "context", "ATL-42", "--json"], project, m, ENV));
		expect(context.ok).toBe(true);
	});

	it("starts the service when none runs, and never runs a call in-process", () =>
		retriedIfPortTaken(async (m, port) => {
			const project = m.project("atlas");
			expect(shipfr(["project", "add"], project, m).code).toBe(0);
			expect(serviceFiles(m).read()).toBeNull();
			const env = { ...ENV, SHIPFR_SERVICE_PORT: String(port) };
			const shown = envelope(shipfr(["issue", "show", "ATL-42", "--json"], project, m, env));
			const record = serviceFiles(m).read();
			if (record !== null) track(record.pid, m);
			expect(shown.ok).toBe(true);
			expect(record?.version).toBe(VERSION);
			expect(record !== null && alive(record.pid)).toBe(true);
			// A write after it is refused by the service it started.
			const before = snapshot(project);
			const run = shipfr([...(WRITES[1] ?? []), "--json"], project, m, env);
			expect([run.code, refusal(run).code]).toStrictEqual([5, "access.read_only"]);
			expect(snapshot(project)).toStrictEqual(before);
		}));

	it("refuses a service of another API major, and one without a read token, with service.version_mismatch", async () => {
		const { m, project } = await running();
		const files = serviceFiles(m);
		const original = readFileSync(files.record, "utf8");
		const before = snapshot(project);
		try {
			writeFileSync(
				files.record,
				original
					.replace(`"version":"${VERSION}"`, '"version":"0.0.1-old"')
					.replace(/"api_version":"[^"]*"/, '"api_version":"0.9"'),
			);
			for (const args of [["issue", "list"], WRITES[0] ?? []]) {
				const run = shipfr([...args, "--json"], project, m, ENV);
				const error = refusal(run);
				expect([run.code, error.code, error.details]).toStrictEqual([
					6,
					"service.version_mismatch",
					{ service_version: "0.0.1-old", version: VERSION },
				]);
				expect(error.hint).toBe(
					"Ask the person you work with to run `shipfr service stop`; the next call starts the service of this version.",
				);
			}
			// A record from before the read token: never used with the full token.
			const record = JSON.parse(original) as Record<string, unknown>;
			delete record.read_token;
			writeFileSync(files.record, JSON.stringify(record));
			const run = shipfr(["issue", "show", "ATL-42", "--json"], project, m, ENV);
			expect([run.code, refusal(run).code, refusal(run).details.reason]).toStrictEqual([
				6,
				"service.version_mismatch",
				"no_read_token",
			]);
			expect(snapshot(project)).toStrictEqual(before);
		} finally {
			writeFileSync(files.record, original);
		}
	});

	it("refuses the writes the CLI makes itself, with details.where cli", async () => {
		const { m, project } = await running();
		const codex = m.folder("codex");
		const env = { ...ENV, CODEX_HOME: codex };
		const before = snapshot(project);
		const config = join(m.data, "config.json");
		const settings = readFileSync(config);
		const refusals = [
			[["service", "stop"], "service stop"],
			[["service", "set", "--port", "4839"], "service set"],
			[["backup", "restore", "atlas.zip", "--into", "restored"], "backup restore"],
			[["backup", "restore", "atlas.zip", "--dry-run"], "backup restore"],
			[["backup", "trust", "atlas.zip"], "backup trust"],
			[["mcp", "setup", "codex", "--write"], "mcp setup --write"],
		] as const;
		for (const [args, command] of refusals) {
			const run = shipfr([...args, "--json"], project, m, env);
			const error = refusal(run);
			expect([args.join(" "), run.code, error.code, error.details]).toStrictEqual([
				args.join(" "),
				5,
				"access.read_only",
				{ command, access: "read", where: "cli" },
			]);
		}
		// A backup to a file is a read, but never with the review key.
		const keyed = shipfr(["backup", "create", "--output", "atlas.zip", "--json"], project, m, env);
		expect([keyed.code, refusal(keyed).details]).toStrictEqual([
			5,
			{ command: "backup create", access: "read", where: "cli", reason: "review_key" },
		]);
		expect(existsSync(join(project, "atlas.zip"))).toBe(false);
		expect(existsSync(join(codex, "config.toml"))).toBe(false);
		expect(snapshot(project)).toStrictEqual(before);
		// The service was not stopped, and its settings (config.json's `service`) were not written.
		const record = serviceFiles(m).read();
		expect(record !== null && alive(record.pid)).toBe(true);
		expect(readFileSync(config).equals(settings)).toBe(true);
	});

	it("never writes an export over a file there, a ShipFR record or any other", async () => {
		const { m, project } = await running();
		const out = m.folder("out");
		const issue = join(project, ".shipfr", "issues", "ATL-42-add-email-sign-in.md");
		const changelog = join(out, "CHANGELOG.md");
		writeFileSync(changelog, `${CHANGELOG_MARKER}\n\nWritten by ShipFR before.\n`);
		for (const name of ["a.zip", "b.zip", "d.json"]) writeFileSync(join(out, name), "there\n");
		m.folder("out/site");
		const projectBefore = snapshot(project);
		const outBefore = snapshot(out);
		const attempts = [
			[["export", "bundle", "--output", issue], "export.exists"],
			[["release", "changelog", "--output", changelog], "export.exists"],
			[["export", "archive", "--output", join(out, "a.zip")], "export.exists"],
			[["export", "site", "--issues", "ATL-42", "--output", join(out, "site")], "export.exists"],
			[["backup", "create", "--output", join(out, "b.zip"), "--no-review-key"], "export.exists"],
			[["diagnostics", "--output", join(out, "d.json")], "diagnostics.exists"],
		] as const;
		for (const [args, code] of attempts) {
			const run = shipfr([...args, "--json"], project, m, ENV);
			expect([args.slice(0, 2).join(" "), run.code === 0, refusal(run).code]).toStrictEqual([
				args.slice(0, 2).join(" "),
				false,
				code,
			]);
		}
		expect(snapshot(project)).toStrictEqual(projectBefore);
		expect(snapshot(out)).toStrictEqual(outBefore);
		// Without read-only, the bundle still replaces its file, as `export bundle --output` always has.
		const target = join(out, "bundle.jsonl");
		writeFileSync(target, "old\n");
		expect(shipfr(["export", "bundle", "--output", target, "--json"], project, m).code).toBe(0);
		expect(readFileSync(target, "utf8")).not.toBe("old\n");
	});

	it("runs doctor and the exports to a new file in this process", async () => {
		const { m, project } = await running();
		const out = m.folder("out");
		const doctor = envelope(shipfr(["doctor", "--json"], project, m, ENV));
		expect([doctor.command, doctor.ok ? "ran" : doctor.error.code]).not.toContain(
			"access.read_only",
		);
		const archive = shipfr(
			["export", "archive", "--output", join(out, "a.zip"), "--json"],
			project,
			m,
			ENV,
		);
		expect(envelope(archive).ok).toBe(true);
		const backup = shipfr(
			["backup", "create", "--output", join(out, "b.zip"), "--no-review-key", "--json"],
			project,
			m,
			ENV,
		);
		expect(envelope(backup).ok).toBe(true);
		const diagnostics = shipfr(
			["diagnostics", "--output", join(out, "d.json"), "--json"],
			project,
			m,
			ENV,
		);
		expect(envelope(diagnostics).ok).toBe(true);
		const bundle = shipfr(
			["export", "bundle", "--output", join(out, "e.jsonl"), "--json"],
			project,
			m,
			ENV,
		);
		expect(envelope(bundle).ok).toBe(true);
		const changelog = shipfr(
			["release", "changelog", "--output", join(out, "c.md"), "--json"],
			project,
			m,
			ENV,
		);
		expect(envelope(changelog).ok).toBe(true);
		expect(
			["a.zip", "b.zip", "d.json", "e.jsonl", "c.md"].map((name) => existsSync(join(out, name))),
		).toStrictEqual([true, true, true, true, true]);
	});
});

/**
 * Runs a test of the on-demand start again (3 tries in all) on a new machine while the service it started found its
 * port taken: the read-only CLI starts the service on the one port SHIPFR_SERVICE_PORT names, which another suite on
 * the machine may hold.
 */
async function retriedIfPortTaken(test: (m: M, port: number) => Promise<void>): Promise<void> {
	const ports = testPorts();
	for (let tries = 1; ; tries += 1) {
		const m = machine();
		try {
			return await test(m, ports[(tries - 1) % ports.length] ?? 0);
		} catch (error) {
			if (tries === 3 || !portTaken(m)) throw error;
		}
	}
}
