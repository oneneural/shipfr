import type { McpControl, Outcome, ServiceControl, ShipfrApi } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { type CliIo, runCli } from "../src/index.ts";
import { readOnlyFromEnv } from "../src/read-only.ts";

// SHIP-363.3, ADR 0035: the one global --read-only, anywhere on the line, or SHIPFR_READ_ONLY makes a run read-only.
// Its every API call then goes to the read-only API (the app's: through the service with its read token), and the
// writes the CLI makes itself are refused here.

const recorded: Outcome<never> = { ok: false, error: { code: "internal", message: "recorded" } };

/** An API that records the methods called on it, answering each with an error. */
function recording(calls: string[]): ShipfrApi {
	return new Proxy({} as ShipfrApi, {
		get: (_target, name) => async () => {
			calls.push(String(name));
			return recorded;
		},
	});
}

function control<T extends object>(calls: string[]): T {
	return new Proxy({} as T, {
		get: (_target, name) => async (input?: unknown) => {
			calls.push(`${String(name)} ${JSON.stringify(input ?? null)}`);
			return { ok: true, value: null, warnings: [] };
		},
	});
}

async function run(
	argv: string[],
	{ env = {}, readOnlyApi = true }: { env?: Record<string, string>; readOnlyApi?: boolean } = {},
) {
	const full: string[] = [];
	const readOnly: string[] = [];
	const service: string[] = [];
	const readOnlyService: string[] = [];
	const mcp: string[] = [];
	const local: string[] = [];
	let stdout = "";
	const unused = async (): Promise<never> => {
		throw new Error("unused");
	};
	const io: CliIo = {
		argv,
		cwd: "/home/dana/dev/atlas",
		env: { HOME: "/home/dana", ...env },
		stdin: { readAll: async () => new Uint8Array() },
		readFile: unused,
		writeFile: unused,
		writeNewFile: unused,
		stdout: { write: (text: string) => (stdout += text) },
		stderr: { write: () => true },
		api: recording(full),
		...(readOnlyApi
			? {
					readOnlyApi: recording(readOnly),
					readOnlyService: control<ServiceControl>(readOnlyService),
				}
			: {}),
		exportArchive: unused,
		exportSite: unused,
		writeBackup: async () => {
			local.push("writeBackup");
			return recorded;
		},
		restoreBackupInto: async () => {
			local.push("restoreBackupInto");
			return recorded;
		},
		trustBackupKey: async () => {
			local.push("trustBackupKey");
			return recorded;
		},
		checkProject: async () => {
			local.push("checkProject");
			return recorded;
		},
		service: control<ServiceControl>(service),
		mcp: control<McpControl>(mcp),
		browser: { open: async () => true },
		holders: {
			tokenFor: async () => ({ ok: true, value: "t".repeat(43), warnings: [] }),
			existingToken: async () => ({ ok: true, value: null, warnings: [] }),
		},
		user: "dana",
		version: "1.2.3",
	};
	const code = await runCli(io);
	return { code, stdout, full, readOnly, service, readOnlyService, mcp, local };
}

describe("SHIPFR_READ_ONLY", () => {
	it("is on for any value but empty or 0", () => {
		expect(
			[undefined, "", "0", "1", "true", "no", "yes"].map((value) =>
				readOnlyFromEnv(value === undefined ? {} : { SHIPFR_READ_ONLY: value }),
			),
		).toStrictEqual([false, false, false, true, true, true, true]);
	});
});

describe("a read-only run", () => {
	it.each([
		["--read-only first", ["--read-only", "issue", "show", "ATL-42"], {}],
		["--read-only last", ["issue", "show", "ATL-42", "--read-only"], {}],
		["SHIPFR_READ_ONLY=1", ["issue", "show", "ATL-42"], { SHIPFR_READ_ONLY: "1" }],
	] as const)("calls the read-only API with %s", async (_how, argv, env) => {
		const ran = await run([...argv], { env });
		expect([ran.full, ran.readOnly]).toStrictEqual([[], ["showIssue"]]);
	});

	it("calls the full API otherwise", async () => {
		const ran = await run(["issue", "show", "ATL-42"], { env: { SHIPFR_READ_ONLY: "0" } });
		expect([ran.full, ran.readOnly]).toStrictEqual([["showIssue"], []]);
	});

	it("refuses every call when no read-only API is given, never using the full one", async () => {
		const ran = await run(["issue", "show", "ATL-42", "--read-only", "--json"], {
			readOnlyApi: false,
		});
		expect(ran.code).toBe(5);
		expect(ran.full).toStrictEqual([]);
		expect(JSON.parse(ran.stdout)).toMatchObject({
			ok: false,
			error: { code: "access.read_only", details: { method: "showIssue", where: "cli" } },
		});
	});

	it("starts and asks the service through the read-only control, and with none given refuses", async () => {
		const status = await run(["service", "status", "--read-only"]);
		const start = await run(["service", "start"], { env: { SHIPFR_READ_ONLY: "1" } });
		expect([
			status.service,
			status.readOnlyService,
			start.service,
			start.readOnlyService,
		]).toStrictEqual([[], ["status null"], [], ["start {}"]]);
		const plain = await run(["service", "status"]);
		expect([plain.service, plain.readOnlyService]).toStrictEqual([["status null"], []]);
		const none = await run(["service", "status", "--read-only", "--json"], { readOnlyApi: false });
		expect([none.code, none.service, JSON.parse(none.stdout).error.code]).toStrictEqual([
			5,
			[],
			"access.read_only",
		]);
	});

	it("refuses the CLI's own writes before making them", async () => {
		for (const argv of [
			["service", "stop"],
			["service", "set", "--port", "auto"],
			["backup", "restore", "a.zip", "--into", "b"],
			["backup", "trust", "a.zip"],
			["backup", "create", "--output", "a.zip"],
		]) {
			const ran = await run([...argv, "--read-only", "--json"]);
			expect([argv.join(" "), ran.code, JSON.parse(ran.stdout).error.code]).toStrictEqual([
				argv.join(" "),
				5,
				"access.read_only",
			]);
			expect([ran.service, ran.local, ran.full, ran.readOnly]).toStrictEqual([[], [], [], []]);
		}
		// A backup to a file without the review key is a read.
		const keyless = await run([
			"backup",
			"create",
			"--output",
			"a.zip",
			"--no-review-key",
			"--read-only",
		]);
		expect(keyless.local).toStrictEqual(["writeBackup"]);
	});

	it("runs project check in this process, since it only reads", async () => {
		const ran = await run(["project", "check", "--read-only"]);
		expect([ran.local, ran.full, ran.readOnly, ran.service]).toStrictEqual([
			["checkProject"],
			[],
			[],
			[],
		]);
	});

	it("tells mcp start, setup and doctor, and refuses setup --write under the variable alone", async () => {
		const start = await run(["mcp", "start", "--read-only"]);
		expect(start.mcp).toStrictEqual(['serve {"actor":"dana","read_only":true}']);
		const setup = await run(["mcp", "setup", "codex", "--write", "--read-only"]);
		expect(setup.mcp).toStrictEqual([
			'setup {"scope":{"cwd":"/home/dana/dev/atlas"},"client":"codex","read_only":true,"write":true}',
		]);
		const doctor = await run(["mcp", "doctor"], { env: { SHIPFR_READ_ONLY: "1" } });
		expect(doctor.mcp).toStrictEqual(['doctor {"read_only":true}']);
		const printed = await run(["mcp", "setup", "codex"], { env: { SHIPFR_READ_ONLY: "1" } });
		expect(printed.mcp).toStrictEqual([
			'setup {"scope":{"cwd":"/home/dana/dev/atlas"},"client":"codex","read_only":true}',
		]);
		const refused = await run(["mcp", "setup", "codex", "--write", "--json"], {
			env: { SHIPFR_READ_ONLY: "1" },
		});
		expect([refused.code, refused.mcp]).toStrictEqual([5, []]);
		expect(JSON.parse(refused.stdout).error.details).toStrictEqual({
			command: "mcp setup --write",
			access: "read",
			where: "cli",
		});
		const plain = await run(["mcp", "start"]);
		expect(plain.mcp).toStrictEqual(['serve {"actor":"dana"}']);
	});
});
