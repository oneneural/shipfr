import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/compose.ts";
import { machine, type Run } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { inJson } from "./tilde.ts";

// AC3: with the service running, every command gives the same output, exit code and file bytes as in-process.
// Two identical machines run the same steps, one with the service running; every command runs readable and with
// --json. Only what each machine generates itself is normalised: its root folder, and the UIDs, timestamps and
// revisions made during the test (the service has the real clock; the in-process side here does too).

type Machine = ReturnType<typeof machine>;

type Step =
	| {
			readonly args: readonly string[];
			readonly cwd?: string;
			readonly stdin?: string;
			/** A usage error or --version: the CLI answers it without calling ShipFR. */
			readonly local?: true;
	  }
	| { readonly label: string; readonly act: (m: Machine) => void };

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";

const STEPS: readonly Step[] = [
	{ args: ["project", "list"] },
	{ args: ["project", "show"], cwd: "dev/atlas" },
	{ args: ["project", "show", "--project", "MSY"] },
	{ args: ["project", "show", "--project", "NOPE"] },
	{ args: ["project", "show", "dev/invalid"] },
	{ args: ["workspace"] },
	{ args: ["issue", "list"], cwd: "dev/atlas" },
	{ args: ["issue", "list", "--status", "in_progress,review"], cwd: "dev/atlas" },
	{ args: ["issue", "list", "--status", "nope"], cwd: "dev/atlas" },
	{ args: ["issue", "list", "--project", "MSY"] },
	{ args: ["issue", "list"] },
	{ args: ["issue", "show", "ATL-42"], cwd: "dev/atlas" },
	{ args: ["issue", "show", "MSY-9", "--project", "MSY"] },
	{ args: ["issue", "show", "MSY-4", "--project", "MSY"] },
	{ args: ["issue", "show", "ATL-404"], cwd: "dev/atlas" },
	{ args: ["issue", "edit", "ATL-42", "--status", "in_progress"], cwd: "dev/atlas" },
	{
		args: [
			"issue",
			"edit",
			"ATL-43",
			"--title",
			"Show trip dates up top",
			"--priority",
			"high",
			"--assignee",
			"dana",
			"--due",
			"2026-12-15",
			"--labels",
			"a,b",
			"--estimate",
			"2 days",
		],
		cwd: "dev/atlas",
	},
	{ args: ["issue", "edit", "ATL-43", "--clear", "assignee,due,estimate"], cwd: "dev/atlas" },
	{
		args: ["issue", "edit", "ATL-41", "--add-label", "ux", "--remove-label", "a"],
		cwd: "dev/atlas",
	},
	{
		args: ["issue", "edit", "ATL-31", "--body-file", "-"],
		cwd: "dev/atlas",
		stdin: "## New\r\n\r\nBody.\r\n",
	},
	{
		args: [
			"issue",
			"edit",
			"ATL-9",
			"--status",
			"done",
			"--expected-revision",
			"sha256:000000000000",
		],
		cwd: "dev/atlas",
	},
	{ args: ["issue", "edit", "MSY-9", "--project", "MSY", "--status", "done"] },
	{ args: ["issue", "edit", "ATL-9", "--priority", "p1"], cwd: "dev/atlas" },
	{ args: ["issue", "edit", "ATL-9"], cwd: "dev/atlas", local: true },
	{
		args: [
			"issue",
			"create",
			"--title",
			"Plan the demo",
			"--labels",
			"demo,no",
			"--body-file",
			"-",
		],
		cwd: "dev/atlas",
		stdin: "## Goal\n\nShip it.\n",
	},
	{ args: ["issue", "create", "--title", "Bad date", "--due", "2026-02-30"], cwd: "dev/atlas" },
	{ args: ["issue", "list"], cwd: "dev/atlas" },
	{ args: ["project", "add", "--init", "--key", "NEW", "--name", "Fresh"], cwd: "dev/fresh" },
	{ args: ["issue", "create", "--title", "First"], cwd: "dev/fresh" },
	{ args: ["project", "add"], cwd: "dev/invalid" },
	{ args: ["project", "add"], cwd: "dev/plain" },
	{ args: ["project", "add"], cwd: "dev/newer" },
	{
		label: "move dev/fresh",
		act: (m) => renameSync(join(m.home, "dev/fresh"), join(m.home, "dev/moved")),
	},
	{ args: ["issue", "list"], cwd: "dev/moved" },
	{ args: ["project", "list"] },
	{ args: ["project", "relocate"], cwd: "dev/moved" },
	{ args: ["issue", "show", "NEW-1"], cwd: "dev/moved" },
	{
		label: "hold Atlas's project lock",
		act: (m) => {
			mkdirSync(join(m.data, "locks"), { recursive: true });
			writeFileSync(
				join(m.data, "locks", `${ATLAS_UID}.lock`),
				`${JSON.stringify({ pid: process.pid, host: hostname(), created_at: "2026-11-30T10:00:00.000Z", token: "held" })}\n`,
			);
		},
	},
	{ args: ["issue", "edit", "ATL-9", "--status", "review"], cwd: "dev/atlas" },
	{ label: "release it", act: (m) => rmSync(join(m.data, "locks", `${ATLAS_UID}.lock`)) },
	{ args: ["issue", "edit", "ATL-9", "--status", "review"], cwd: "dev/atlas" },
	{ args: ["issue", "lst"], cwd: "dev/atlas", local: true },
	{ args: ["issue", "edit", "ATL-9", "--clear", "title"], cwd: "dev/atlas", local: true },
	{ args: ["--version"], local: true },
];

/** Runs one command in-process (as `bin.ts` would, but with the test's streams), with the real clock and IDs. */
async function run(m: Machine, args: readonly string[], cwd: string, stdin = ""): Promise<Run> {
	let stdout = "";
	let stderr = "";
	const code = await main({
		argv: args,
		cwd,
		env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1" },
		platform: process.platform,
		home: m.home,
		stdin: {
			isTTY: false,
			async *[Symbol.asyncIterator]() {
				yield stdin;
			},
		},
		stdout: { write: (text: string) => (stdout += text), isTTY: false },
		stderr: { write: (text: string) => (stderr += text), isTTY: false },
	});
	return { code, stdout, stderr };
}

function setUp(): Machine {
	const m = machine();
	for (const fixture of ["atlas", "messy", "invalid", "plain", "newer"]) m.project(fixture);
	m.folder("dev/fresh");
	for (const project of ["dev/atlas", "dev/messy"]) {
		expect(shipfr(["project", "add"], join(m.home, project), m).code).toBe(0);
	}
	return m;
}

/** Replaces what a machine made itself: its root, and UIDs, timestamps and revisions from during the test. */
function normaliser(m: Machine, since: number) {
	const revisions = new Map<string, string>();
	const recent = (ms: number): boolean => ms >= since - 1000 && ms <= Date.now() + 1000;
	const base = (text: string): string =>
		text
			.replaceAll(inJson(m.root), "<root>")
			.replaceAll(m.root, "<root>")
			.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/g, (uid) =>
				recent(Number.parseInt(uid.replace("-", "").slice(0, 12), 16)) ? "<uid>" : uid,
			)
			.replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z\b/g, (stamp) =>
				recent(Date.parse(stamp)) ? "<now>" : stamp,
			);
	return {
		/** Notes the revision of every project file whose bytes hold something generated. */
		learn(): void {
			for (const [path, bytes] of files(join(m.home, "dev"))) {
				const text = bytes.toString("utf8");
				if (base(text) === text) continue;
				const hex = createHash("sha256").update(bytes).digest("hex");
				revisions.set(`sha256:${hex}`, `<rev ${path}>`);
				revisions.set(`sha256:${hex.slice(0, 12)}`, `<rev ${path}>`);
			}
		},
		text(text: string): string {
			let out = base(text);
			for (const [revision, name] of revisions) out = out.replaceAll(revision, name);
			return out;
		},
	};
}

function files(root: string): [string, Buffer][] {
	const out: [string, Buffer][] = [];
	const walk = (path: string, rel: string): void => {
		const info = lstatSync(path);
		if (info.isDirectory()) {
			for (const name of readdirSync(path).sort()) walk(join(path, name), `${rel}/${name}`);
		} else if (info.isFile()) out.push([rel, readFileSync(path)]);
	};
	if (existsSync(root)) walk(root, "");
	return out;
}

/** Every project file's mode and normalised bytes, and every folder. */
function tree(m: Machine, normalise: (text: string) => string): Record<string, string> {
	const out: Record<string, string> = {};
	const walk = (path: string, rel: string): void => {
		const info = lstatSync(path);
		const mode = (info.mode & 0o7777).toString(8);
		if (info.isDirectory()) {
			out[rel] = `dir ${mode}`;
			for (const name of readdirSync(path).sort()) walk(join(path, name), `${rel}/${name}`);
		} else {
			out[rel] = `${mode} ${normalise(readFileSync(path).toString("latin1"))}`;
		}
	};
	walk(join(m.home, "dev"), "dev");
	return out;
}

describe("the CLI through the service", () => {
	it("gives the same output, exit code and file bytes as in-process, readable and --json", async () => {
		const since = Date.now();
		const inProcess = setUp();
		const throughService = setUp();
		const service = await startService(throughService);
		const requests = (): number =>
			JSON.parse(
				shipfr(["service", "status", "--json"], throughService.home, throughService).stdout,
			).data.requests;
		const before = requests();
		const sides = [
			{ m: inProcess, n: normaliser(inProcess, since) },
			{ m: throughService, n: normaliser(throughService, since) },
		];
		let commands = 0;
		const codes = new Set<number>();

		for (const step of STEPS) {
			if ("act" in step) {
				for (const { m } of sides) step.act(m);
				continue;
			}
			for (const json of [false, true]) {
				const args = json ? [...step.args, "--json"] : step.args;
				const results = [];
				for (const { m, n } of sides) {
					const result = await run(m, args, join(m.home, step.cwd ?? ""), step.stdin);
					n.learn();
					results.push({
						code: result.code,
						stdout: n.text(result.stdout),
						stderr: n.text(result.stderr),
						tree: tree(m, (text) => n.text(text)),
					});
				}
				const [a, b] = results;
				expect(b, `shipfr ${args.join(" ")}`).toStrictEqual(a);
				if (!step.local) commands += 1;
				codes.add(a?.code ?? -1);
			}
		}

		// Every exit code group was exercised.
		expect([...codes].sort()).toStrictEqual([0, 2, 3, 4, 5, 6]);
		// And the commands really went through the service: each reaches it once (usage errors and --version don't).
		// The status request that read `before` counts too.
		expect(requests() - before - 1).toBe(commands);
		expect(commands).toBe(STEPS.filter((s) => "args" in s && !s.local).length * 2);
		expect(
			JSON.parse(
				shipfr(["service", "status", "--json"], throughService.home, throughService).stdout,
			).data.pid,
		).toBe(service.pid);
	});
});
