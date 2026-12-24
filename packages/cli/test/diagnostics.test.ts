import {
	DIAGNOSTICS_SECTIONS,
	type DiagnosticsBundle,
	type DiagnosticsWritten,
	type Envelope,
	type McpControl,
	type Outcome,
	type ServiceControl,
	type ShipfrApi,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { defaultName } from "../src/commands/diagnostics.ts";
import { runCli } from "../src/index.ts";

// `shipfr diagnostics` (ADR 0033, SHIP-346.6): the bundle comes from the API; the CLI writes it to a new 0600 file
// (never over one) or to standard output, prints each section's summary and says nothing was sent.

const CWD = "/home/dana/dev/atlas";

const BUNDLE: DiagnosticsBundle = {
	format: "shipfr-diagnostics",
	version: 1,
	created_at: "2026-12-08T10:45:00.123Z",
	shipfr: {
		version: "1.2.3",
		node: "v26.13.1",
		platform: "linux",
		arch: "x64",
		install: "package",
	},
	settings: {
		readable: true,
		service: { port: 50445, network: false },
		limits: null,
		retention: null,
	},
	data_folder: {
		path: "~/.local/share/shipfr",
		exists: true,
		files: [
			{
				name: "config.json",
				credential: false,
				kind: "file",
				size: 209,
				mode: "0600",
				owned: true,
			},
			{ name: "review.key", credential: true, kind: "file", size: null, mode: "0644", owned: true },
			{ name: "browser.key", credential: true, kind: null, size: null, mode: null, owned: null },
		],
		schemas: { runtime: 7, index: 12, activity: null },
	},
	service: {
		running: true,
		stale: false,
		version: "1.2.3",
		port: 50445,
		network: false,
		owner_check: "enforced",
		uptime_seconds: 3725,
	},
	projects: [
		{
			key: "ATL",
			uid: "019b3fa1-2ce8-7000-8000-000000000001",
			state: "ok",
			schema_version: 1,
			archived: false,
			records: { documents: 3, issues: 12 },
			diagnostics: [
				{
					code: "content.secret_suspected",
					severity: "warning",
					count: 2,
					files: [".shipfr/issues/ATL-4-….md"],
				},
			],
			mounts: 1,
			index: "fresh",
		},
		{
			key: null,
			uid: "019b3fa1-2ce8-7000-8000-000000000002",
			state: "missing",
			schema_version: null,
			archived: true,
			records: {},
			diagnostics: [],
			mounts: 0,
			index: "unavailable",
		},
	],
	log: { present: true, lines: ["2026-12-08T10:00:00.000Z service: started"], omitted: 4 },
	redactions: { github_token: 2, private_key: 1 },
};

const TEXT = `${JSON.stringify(BUNDLE, null, 2)}\n`;

function api(outcome: Outcome<DiagnosticsBundle>): { api: ShipfrApi; calls: string[] } {
	const calls: string[] = [];
	return {
		calls,
		api: new Proxy({} as ShipfrApi, {
			get: (_target, name) => async () => {
				calls.push(String(name));
				return name === "collectDiagnostics"
					? outcome
					: { ok: false, error: { code: "internal", message: "unused" } };
			},
		}),
	};
}

const unused = async (): Promise<Outcome<never>> => ({
	ok: false,
	error: { code: "internal", message: "unused" },
});

async function run(
	argv: string[],
	{
		outcome = { ok: true, value: BUNDLE, warnings: [] },
		written = new Map<string, Uint8Array>(),
		platform = "linux",
	}: {
		outcome?: Outcome<DiagnosticsBundle>;
		written?: Map<string, Uint8Array>;
		platform?: string;
	} = {},
) {
	let stdout = "";
	let stderr = "";
	const { api: shipfr, calls } = api(outcome);
	const refuse = async () => ({
		ok: false as const,
		error: { code: "internal" as const, message: "not used here." },
	});
	const code = await runCli({
		argv,
		cwd: CWD,
		env: { HOME: "/home/dana", TZ: "UTC" },
		stdin: { isTTY: false, readAll: async () => new Uint8Array() },
		readFile: async (path: string) => {
			throw new Error(`ENOENT: no such file or directory, open '${path}'`);
		},
		writeFile: async () => {
			throw new Error("diagnostics never replaces a file");
		},
		writeNewFile: async (path: string, bytes: Uint8Array) => {
			if (path.startsWith("nope/"))
				throw new Error(`ENOENT: no such file or directory, open '${path}'`);
			if (written.has(path)) return null;
			written.set(path, bytes);
			return `${CWD}/${path}`;
		},
		exportArchive: refuse,
		exportSite: refuse,
		writeBackup: refuse,
		restoreBackupInto: refuse,
		trustBackupKey: refuse,
		checkProject: refuse,
		stdout: { write: (t: string) => (stdout += t), isTTY: false },
		stderr: { write: (t: string) => (stderr += t), isTTY: false },
		api: shipfr,
		service: {} as ServiceControl,
		mcp: { serve: unused, setup: unused, doctor: unused } satisfies McpControl,
		browser: { open: async () => true },
		holders: { tokenFor: unused, existingToken: unused },
		version: "1.2.3",
		host: { platform, node: "v26.13.1" },
	});
	return { code, stdout, stderr, calls, written };
}

const NAME = "shipfr-diagnostics-20261208T104500Z.json";

describe("shipfr diagnostics", () => {
	it("names the file by its UTC time to the second", () => {
		expect(defaultName("2026-12-08T10:45:00.123Z")).toBe(NAME);
		expect(defaultName("2026-12-08T10:45:00Z")).toBe(NAME);
	});

	it("writes the bundle, pretty-printed, to a new file here, prints each section and says nothing was sent", async () => {
		const { code, stdout, stderr, calls, written } = await run(["diagnostics"]);
		expect(code).toBe(0);
		expect(stderr).toBe("");
		expect(calls).toEqual(["collectDiagnostics"]);
		expect([...written.keys()]).toEqual([NAME]);
		expect(new TextDecoder().decode(written.get(NAME))).toBe(TEXT);
		expect(stdout).toBe(
			[
				`Wrote the diagnostics to ~/dev/atlas/${NAME} (readable only by you):`,
				"",
				"  shipfr       1.2.3, Node v26.13.1, linux x64, installed package",
				"  settings     service on port 50445, 127.0.0.1 only; limits defaults; retention defaults",
				"  data_folder  ~/.local/share/shipfr: 2 of 3 known files; runtime schema 7, index schema 12, activity none; not private: review.key 0644",
				"  service      running 1.2.3 on port 50445, 127.0.0.1 only, owner check enforced, up 1h 2m",
				"  projects     2: ATL (12 issues, 2 diagnostics, index fresh), 019b3fa1-2ce8-7000-8000-000000000002 (missing)",
				"  log          the last 1 line, 4 lines before left out",
				"  redactions   3 secrets kept out: private key 1, GitHub token 2",
				"",
				`Nothing was sent. Read it before you share it: ~/dev/atlas/${NAME}`,
				"",
			].join("\n"),
		);
	});

	it("says a credential that is a link is one, rather than giving a link's own mode", async () => {
		const linked: DiagnosticsBundle = {
			...BUNDLE,
			data_folder: {
				...BUNDLE.data_folder,
				files: BUNDLE.data_folder.files.map((file) =>
					file.name === "browser.key"
						? { ...file, kind: "link" as const, mode: null, owned: true }
						: file.name === "review.key"
							? { ...file, mode: "0600" }
							: file,
				),
			},
		};
		const { code, stdout } = await run(["diagnostics"], {
			outcome: { ok: true, value: linked, warnings: [] },
		});
		expect(code).toBe(0);
		expect(stdout).toContain("; browser.key is a link, not a file\n");
		expect(stdout).not.toContain("not private");
	});

	it("on Windows, where a mode says nothing about who can read a file, claims nothing about privacy (SHIP-364.29)", async () => {
		// Node reads every writable file back as 0666 there, and gives no owner.
		const windows: DiagnosticsBundle = {
			...BUNDLE,
			shipfr: { ...BUNDLE.shipfr, platform: "win32" },
			data_folder: {
				...BUNDLE.data_folder,
				files: BUNDLE.data_folder.files.map((file) =>
					file.kind === null ? file : { ...file, mode: "0666", owned: null },
				),
			},
		};
		const outcome = { ok: true as const, value: windows, warnings: [] };
		const { code, stdout, written } = await run(["diagnostics"], { outcome });
		expect(code).toBe(0);
		expect(stdout).not.toContain("not private");
		expect(stdout).not.toContain("readable only by you");
		expect(stdout.split("\n")[0]).toBe(`Wrote the diagnostics to ~/dev/atlas/${NAME}:`);
		expect(stdout).toContain(
			"activity none; file modes say nothing on Windows: `shipfr doctor` checks who can read it\n",
		);
		// The file keeps the modes as they were read: only the summary stops judging by them.
		expect(new TextDecoder().decode(written.get(NAME))).toBe(
			`${JSON.stringify(windows, null, 2)}\n`,
		);

		// A credential that is a link is still said to be one.
		const linked: DiagnosticsBundle = {
			...windows,
			data_folder: {
				...windows.data_folder,
				files: windows.data_folder.files.map((file) =>
					file.name === "browser.key" ? { ...file, kind: "link" as const, mode: null } : file,
				),
			},
		};
		const link = await run(["diagnostics"], {
			outcome: { ok: true, value: linked, warnings: [] },
		});
		expect(link.stdout).toContain("checks who can read it; browser.key is a link, not a file\n");

		const help = async (platform: string): Promise<string> =>
			(await run(["diagnostics", "--help"], { platform })).stdout.replace(/\s+/g, " ");
		expect(await help("win32")).toContain("never over a file; nothing is sent");
		expect(await help("linux")).toContain(
			"never over a file, readable only by you; nothing is sent",
		);
	});

	it("--json gives the file's path, each section's summary and the redactions", async () => {
		const { code, stdout } = await run(["diagnostics", "--output", "d.json", "--json"]);
		expect(code).toBe(0);
		const envelope = JSON.parse(stdout) as Envelope<DiagnosticsWritten>;
		if (!envelope.ok) throw new Error(stdout);
		expect(envelope.command).toBe("diagnostics");
		expect(envelope.data.path).toBe(`${CWD}/d.json`);
		expect(envelope.data.sections.map((section) => section.name)).toEqual([
			...DIAGNOSTICS_SECTIONS,
		]);
		expect(envelope.data.redactions).toEqual({ github_token: 2, private_key: 1 });
	});

	it("refuses a file that is already there, with diagnostics.exists, and writes nothing", async () => {
		const before = new TextEncoder().encode("mine");
		const written = new Map([[NAME, before]]);
		const { code, stdout, stderr } = await run(["diagnostics"], { written });
		expect(code).toBe(4);
		expect(stdout).toBe("");
		expect(stderr).toContain(`error: ${NAME} is already there, so nothing was written`);
		expect(stderr).toContain("(diagnostics.exists)");
		expect(written.get(NAME)).toBe(before);
		const json = await run(["diagnostics", "--json"], { written });
		const envelope = JSON.parse(json.stdout) as Envelope<unknown>;
		expect(envelope.ok ? null : [envelope.error.code, envelope.error.category]).toEqual([
			"diagnostics.exists",
			"conflict",
		]);
	});

	it("--output - writes the bundle alone to standard output and the summary to standard error", async () => {
		const { code, stdout, stderr, written } = await run(["diagnostics", "--output", "-"]);
		expect(code).toBe(0);
		expect(stdout).toBe(TEXT);
		expect(written.size).toBe(0);
		expect(stderr).toContain("Wrote the diagnostics to standard output:");
		expect(stderr).toContain("Nothing was sent. Read it before you share it: standard output");
	});

	it("refuses --json with --output -, and an empty --output, before collecting anything", async () => {
		for (const argv of [
			["diagnostics", "--output", "-", "--json"],
			["diagnostics", "--output", ""],
		]) {
			const { code, calls } = await run(argv);
			expect(code).toBe(2);
			expect(calls).toEqual([]);
		}
	});

	it("says why a file can't be written, and passes a failure to collect through", async () => {
		const unwritable = await run(["diagnostics", "--output", "nope/d.json"]);
		expect(unwritable.code).toBe(6);
		expect(unwritable.stderr).toContain("nope/d.json can't be written: ENOENT");
		const refused = await run(["diagnostics"], {
			outcome: { ok: false, error: { code: "service.refused", message: "No." } },
		});
		expect(refused.code).toBe(6);
		expect(refused.written.size).toBe(0);
	});
});
