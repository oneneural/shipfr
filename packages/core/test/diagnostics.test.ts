import {
	type DiagnosticsBundle,
	type Outcome,
	SECRET_PATTERNS,
	type ServiceStatus,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { againThroughFunnel } from "../src/diagnostics.ts";
import { pathCleaner } from "../src/diagnostics-paths.ts";
import { createShipfr, type DiagnosticsPorts, type ShipfrListing } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";
import { PLANTED, planted } from "./secret-values.ts";

// ADR 0033, SHIP-346.6: `collectDiagnostics` assembles one bundle of this machine's facts over ports. It never reads a
// title, body, label, comment, document text or name into it, shortens every absolute path, masks every secret, and
// counts what it kept out.

const HOME = "/home/dana";
const ROOT = `${HOME}/dev/atlas`;
const TOKEN = planted.serviceToken();
const PERSON = "Dana Scully";
const TITLE = `Rotate the deploy key ${PLANTED.slack_token}`;
const BODY = `Deploy with ${PLANTED.github_token} from the vault.`;

const RUNNING: ServiceStatus = {
	running: true,
	stale: false,
	data_folder: `${HOME}/.local/share/shipfr`,
	pid: 4242,
	address: "http://127.0.0.1:50445",
	version: "1.2.3",
	started_at: "2026-11-29T11:00:00Z",
	uptime_seconds: 3600,
	requests: 12,
	network: [],
	settings: { port: 50445, network: false },
	owner_check: "enforced",
};

const LOG = [
	`2026-11-29T11:00:00.000Z service: started at http://127.0.0.1:50445 (pid 4242, shipfr 1.2.3)`,
	`2026-11-29T11:00:01.000Z watch: ${ROOT}/.shipfr/issues/ATL-2-x.md changed; ${HOME}/notes and /opt/elsewhere/x.md too`,
	// File names made from titles, or chosen by a person, in the forms the store and settling write them.
	`2026-11-29T11:00:02.000Z watch: ${ROOT}: Could not read ${ROOT}/.shipfr/issues/ATL-2-rotate-the-deploy-key.md: EACCES: permission denied, open '${ROOT}/.shipfr/issues/ATL-2-rotate-the-deploy-key.md' (Error, EACCES)`,
	"2026-11-29T11:00:03.000Z settle: ATL: Look at .shipfr/issues/ATL-2-rotate-the-deploy-key.md and docs/acme layoffs.md",
	`2026-11-29T11:00:04.000Z watch: ${ROOT}/docs/Client Acme/board minutes.md: changed`,
	// An older release's line, or Node's own: a token and the service's credential, unmasked.
	`node: warning: used ${PLANTED.github_token} with ${TOKEN} on POST /v1/collectDiagnostics`,
];

function shipfrFiles(paths: readonly string[]): DiagnosticsPorts["files"] {
	return {
		listShipfrFiles: async (): Promise<ShipfrListing> => ({
			kind: "listed",
			entries: paths.map((path) => ({
				path,
				kind: "file",
				size: 1,
				modifiedAt: "2026-11-29T10:00:00Z",
			})),
		}),
		readShipfrFile: async () => ({ kind: "refused", reason: "missing" }),
	};
}

function diagnosticsPorts(overrides: Partial<DiagnosticsPorts> = {}): DiagnosticsPorts {
	return {
		shipfr: {
			version: "1.2.3",
			node: "v26.13.1",
			platform: "linux",
			arch: "x64",
			install: "package",
		},
		homes: [HOME],
		inspectDataFolder: async () => ({
			path: `${HOME}/.local/share/shipfr`,
			exists: true,
			files: [
				{
					name: "config.json",
					credential: false,
					kind: "file",
					size: 9,
					mode: "0600",
					owned: true,
				},
			],
			schemas: { runtime: 7, index: 12, activity: 6 },
		}),
		readSettings: async () => ({
			readable: true,
			service: { port: 50445, network: false },
			limits: { note: `${HOME}/limits with ${PLANTED.npm_token}` },
			retention: null,
		}),
		serviceStatus: async () => RUNNING,
		readLog: async () => ({ lines: LOG, omitted: 3 }),
		files: shipfrFiles([
			".shipfr/project.md",
			".shipfr/issues/ATL-1-one.md",
			".shipfr/issues/ATL-2-rotate-the-deploy-key.md",
			".shipfr/comments/ATL-1-c1.md",
			".shipfr/issues/notes.txt",
		]),
		...overrides,
	};
}

function atlas(diagnostics: DiagnosticsPorts | null = diagnosticsPorts()) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	content.issue(ROOT, "ATL-1-one.md", issueText(1));
	// A title, a body and an assignee (an actor's or a person's name) holding secrets, written outside ShipFR.
	const second = issueText(2, {
		title: JSON.stringify(TITLE),
		assignee: JSON.stringify(PLANTED.npm_token),
		labels: `["${PERSON}"]`,
	}).replace("Body of 2.", BODY);
	content.issue(ROOT, "ATL-2-rotate-the-deploy-key.md", second);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	return createShipfr({
		...ports,
		credentials: { live: () => [TOKEN] },
		...(diagnostics === null ? {} : { diagnostics }),
	});
}

function ok<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(`${outcome.error.code}: ${outcome.error.message}`);
	return outcome.value;
}

describe("collectDiagnostics", () => {
	it("holds the ADR's keys, in its order", async () => {
		const bundle = ok(await atlas().collectDiagnostics());
		expect(Object.keys(bundle)).toEqual([
			"format",
			"version",
			"created_at",
			"shipfr",
			"settings",
			"data_folder",
			"service",
			"projects",
			"log",
			"redactions",
		]);
		expect(bundle.format).toBe("shipfr-diagnostics");
		expect(bundle.version).toBe(1);
		expect(bundle.created_at).toBe("2026-11-29T12:34:56.789Z");
		expect(bundle.service).toEqual({
			running: true,
			stale: false,
			version: "1.2.3",
			port: 50445,
			network: false,
			owner_check: "enforced",
			uptime_seconds: 3600,
		});
		expect(bundle.data_folder.path).toBe("~/.local/share/shipfr");
	});

	it("leaves out titles, bodies, labels, names and secrets, and counts each secret it kept out", async () => {
		const bundle = ok(await atlas().collectDiagnostics());
		const text = JSON.stringify(bundle, null, 2);
		for (const kept of [
			PLANTED.github_token,
			PLANTED.slack_token,
			PLANTED.npm_token,
			TOKEN,
			PERSON,
			"Rotate the deploy key",
			"rotate-the-deploy-key",
			"acme layoffs",
			"board minutes",
			"from the vault",
			"Issue 1",
			HOME,
			"/opt/elsewhere",
		]) {
			expect(text.includes(kept), `the bundle holds ${kept}`).toBe(false);
		}
		// The log's token and the service's credential, the settings' npm token; the title's Slack token, the body's
		// GitHub token and the assignee's npm token from the issue's content.secret_suspected.
		expect(bundle.redactions).toEqual({
			github_token: 2,
			slack_token: 1,
			npm_token: 2,
			shipfr_credential: 1,
		});
		expect(Object.keys(bundle.redactions)).toEqual(
			SECRET_PATTERNS.filter((pattern) => pattern in bundle.redactions),
		);
	});

	it("puts the log's lines through the funnel again, with every path shortened", async () => {
		const { log } = ok(await atlas().collectDiagnostics());
		expect(log).toEqual({
			present: true,
			omitted: 3,
			lines: [
				"2026-11-29T11:00:00.000Z service: started at http://127.0.0.1:50445 (pid 4242, shipfr 1.2.3)",
				"2026-11-29T11:00:01.000Z watch: <ATL>/.shipfr/issues/ATL-2-….md ~/<path>",
				"2026-11-29T11:00:02.000Z watch: <ATL>: Could not read <ATL>/.shipfr/issues/ATL-2-….md: EACCES: permission denied, open '<ATL>/.shipfr/issues/ATL-2-….md' (Error, EACCES)",
				"2026-11-29T11:00:03.000Z settle: ATL: Look at .shipfr/issues/ATL-2-….md <folder>/<file>.md",
				"2026-11-29T11:00:04.000Z watch: <ATL>/<folder>/<folder>/<file>.md: changed",
				"node: warning: used [redacted:github_token] with [redacted:shipfr_credential] on POST /v1/collectDiagnostics",
			],
		});
	});

	it("describes each project by key and UID, with counts, codes and file names cut to their ID", async () => {
		const { projects } = ok(await atlas().collectDiagnostics());
		expect(projects).toHaveLength(1);
		const [project] = projects as [DiagnosticsBundle["projects"][number]];
		expect(project).toMatchObject({
			key: "ATL",
			uid: ATLAS_UID,
			state: "ok",
			schema_version: 1,
			archived: false,
			records: { comments: 1, documents: 0, issues: 2 },
			mounts: 0,
			index: "empty",
		});
		expect(project.diagnostics).toContainEqual({
			code: "content.secret_suspected",
			severity: "warning",
			count: 3,
			files: [".shipfr/issues/ATL-2-….md"],
		});
	});

	it("hides a renamed issue file's name, which is the person's, and names it by its folder", async () => {
		const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
		content.issue(ROOT, "Bob's acme, inc [v2] (draft).md", issueText(3));
		const api = createShipfr({
			...memoryPorts(
				content,
				new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
			),
			diagnostics: diagnosticsPorts({
				files: shipfrFiles([".shipfr/issues/Bob's acme, inc [v2] (draft).md"]),
			}),
		});
		const bundle = ok(await api.collectDiagnostics());
		const text = JSON.stringify(bundle);
		expect(/acme|bob/i.test(text), text).toBe(false);
		const files = bundle.projects[0]?.diagnostics.flatMap((count) => count.files) ?? [];
		expect(files).toContain(".shipfr/issues/<file>.md");
	});

	it("says an issues folder it can't read, as the error's code, instead of an empty project", async () => {
		const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
		content.issue(ROOT, "ATL-1-one.md", issueText(1));
		content.listIssueFiles = async () => ({
			kind: "unreadable",
			message: "EACCES: permission denied",
		});
		const api = createShipfr({
			...memoryPorts(
				content,
				new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
			),
			diagnostics: diagnosticsPorts({
				files: {
					listShipfrFiles: async () => ({ kind: "unreadable", message: "EACCES" }),
					readShipfrFile: async () => ({ kind: "refused", reason: "missing" }),
				},
			}),
		});
		const [project] = ok(await api.collectDiagnostics()).projects;
		expect(project?.diagnostics).toEqual([
			{ code: "io.failure", severity: "error", count: 2, files: [".shipfr", ".shipfr/issues"] },
		]);
	});

	it("gives the settings as config.json holds them, masked and shortened, and a stopped service as not running", async () => {
		const bundle = ok(
			await atlas(
				diagnosticsPorts({ serviceStatus: async () => null, readLog: async () => null }),
			).collectDiagnostics(),
		);
		// The note's home path hides the rest of its text, the masked token too; the token is still counted.
		expect(bundle.settings.limits).toEqual({ note: "~/<path>" });
		expect(bundle.redactions.npm_token).toBe(2);
		expect(bundle.service).toEqual({
			running: false,
			stale: false,
			version: null,
			port: null,
			network: null,
			owner_check: null,
			uptime_seconds: null,
		});
		expect(bundle.log).toEqual({ present: false, lines: [], omitted: 0 });
	});

	it("still answers when the registry can't be read, with no project", async () => {
		const content = new MemoryContent();
		const registry = new MemoryRegistry();
		registry.read = async () => {
			const { PortFailure } = await import("../src/index.ts");
			throw new PortFailure({
				code: "store.registry_invalid",
				message: "config.json is not valid JSON.",
			});
		};
		const api = createShipfr({
			...memoryPorts(content, registry),
			diagnostics: diagnosticsPorts(),
		});
		expect(ok(await api.collectDiagnostics()).projects).toEqual([]);
	});

	it("is internal where this ShipFR has no diagnostics ports", async () => {
		const outcome = await atlas(null).collectDiagnostics();
		expect(outcome.ok ? null : outcome.error.code).toBe("internal");
	});
});

describe("what the bundle shows of a text", () => {
	const DATA = `${HOME}/.local/share/shipfr`;
	const paths = pathCleaner({
		homes: [HOME, "/real/home/dana"],
		projects: [{ path: ROOT, label: "<ATL>" }],
		dataFolder: DATA,
		keys: ["ATL", "SHIP"],
	});

	it("shows a project's folder as its key, the data folder where it is, the home as ~/<path> and any other as <path>", () => {
		expect(paths.absolute(ROOT)).toBe("<ATL>");
		expect(paths.absolute(`${ROOT}/AGENTS.md: x; ${ROOT}/.shipfr/project.md`)).toBe(
			"<ATL>/AGENTS.md: x; <ATL>/.shipfr/project.md",
		);
		// A path ends only where no name can go on: what it takes past its end is hidden with it.
		expect(paths.absolute(`${ROOT}/README.md changed`)).toBe("<ATL>/<file>.md");
		expect(paths.absolute(DATA)).toBe("~/.local/share/shipfr");
		expect(
			paths.absolute(`open ${DATA}/runtime.sqlite-wal: x; ${DATA}/backups/atlas-acme.zip`),
		).toBe(
			"open ~/.local/share/shipfr/runtime.sqlite-wal: x; ~/.local/share/shipfr/backups/<file>.zip",
		);
		// Decided (review r3): a path under the home that isn't a project's shows no folder.
		expect(paths.absolute(`${HOME}/Clients/Acme Corp/legal/plan.md`)).toBe("~/<path>");
		expect(paths.absolute("/real/home/dana/x")).toBe("~/<path>");
		expect(paths.absolute(HOME)).toBe("~");
		expect(paths.absolute(`${HOME}x/y`)).toBe("<path>");
		expect(paths.absolute("http://127.0.0.1:50445/projects/ATL and GET /v1/listIssues")).toBe(
			"http://127.0.0.1:50445/projects/ATL and GET /v1/listIssues",
		);
	});

	it("rebuilds a path under a project from what ShipFR knows: its folders, record IDs and fixed names", () => {
		const shown = (rest: string): string => paths.absolute(`${ROOT}/${rest}`);
		expect(shown(".shipfr/issues/ATL-42-fix-the-login.md")).toBe(
			"<ATL>/.shipfr/issues/ATL-42-….md",
		);
		expect(shown(".shipfr/issues/ATL-42.3-sub.md")).toBe("<ATL>/.shipfr/issues/ATL-42.3-….md");
		expect(shown(".shipfr/issues/ATL-42.md")).toBe("<ATL>/.shipfr/issues/ATL-42.md");
		expect(shown(".shipfr/evidence/SHIP-346.6-ev1.md")).toBe(
			"<ATL>/.shipfr/evidence/SHIP-346.6-….md",
		);
		expect(shown(".shipfr/milestones/m-4-m5-public-beta.md")).toBe(
			"<ATL>/.shipfr/milestones/m-4-….md",
		);
		expect(shown(".shipfr/epics/epic-3-acme.md")).toBe("<ATL>/.shipfr/epics/epic-3-….md");
		expect(shown(".shipfr/workflows/simple.md")).toBe("<ATL>/.shipfr/workflows/simple.md");
		// A renamed record's name, or one in another series, is the person's.
		expect(shown(".shipfr/issues/acme-2024-layoffs.md")).toBe("<ATL>/.shipfr/issues/<file>.md");
		expect(shown(".shipfr/milestones/acme-2024-x.md")).toBe("<ATL>/.shipfr/milestones/<file>.md");
		expect(shown(".shipfr/issues/OTHER-1-x.md")).toBe("<ATL>/.shipfr/issues/<file>.md");
		expect(shown(".shipfr/workflows/acme-flow.md")).toBe("<ATL>/.shipfr/workflows/<file>.md");
		expect(shown(".shipfr/acme/x.md")).toBe("<ATL>/.shipfr/<folder>/<file>.md");
	});

	// Review r3's repros, each in a log line (a path relative to its project, as settling writes it, and absolute) and
	// in a diagnostic's files: no part of a name a person chose is shown.
	const REPROS: readonly (readonly [string, string])[] = [
		// 1. Punctuation in a name.
		[".shipfr/issues/Bob's acme.md", ".shipfr/issues/<file>.md"],
		["docs/Acme (draft).md", "<folder>/<file>.md"],
		["docs/acme [v2].md", "<folder>/<file>.md"],
		["docs/acme…plan.md", "<folder>/<file>.md"],
		["docs/acme, inc.md", "<folder>/<file>.md"],
		// 2. A document's folders.
		["docs/acme-layoffs/plan.md", "<folder>/<folder>/<file>.md"],
		// 3. Files that aren't Markdown.
		["docs/img/acme-org-chart.png", "<folder>/<folder>/<file>.png"],
		["docs/acme-layoffs/notes.txt", "<folder>/<folder>/<file>.txt"],
	];

	it("hides every part of a name a person chose: punctuation, folders and any extension (review r3, 1 to 3)", () => {
		for (const [path, shown] of REPROS) {
			expect(paths.relative(path), path).toBe(shown);
			expect(paths.absolute(`${ROOT}/${path}`), path).toBe(`<ATL>/${shown}`);
			const lines = [
				`watch: ${ROOT}: Could not read ${ROOT}/${path}: EACCES: permission denied, open '${ROOT}/${path}' (PortFailure, io.failure)`,
				`settle: ATL: Look at ${path}, then run the write again.`,
				`settle: ATL: Look at ${path} and the path it was going to, and remove the one you don't want.`,
			];
			for (const line of lines) {
				const cleaned = paths.relative(line);
				expect(/acme|bob/i.test(cleaned), `${line}\n${cleaned}`).toBe(false);
			}
			expect(paths.relative(lines[0] as string)).toBe(
				`watch: <ATL>: Could not read <ATL>/${shown}: EACCES: permission denied, open '<ATL>/${shown}' (PortFailure, io.failure)`,
			);
		}
	});

	it("finds a path after a backtick or a colon, a UNC path and a file URL (review r3, 4 and 5)", () => {
		for (const [text, shown] of [
			["see `/mnt/acme/x.txt` here", "see `<path>` here"],
			["ENOENT:/mnt/acme-deal/x", "ENOENT:<path>"],
			["at \\\\acme-server\\share\\deal\\x.md", "at <path>"],
			[`open file://${HOME}/acme/x.md`, "open file://~/<path>"],
			[`open file://${ROOT}/docs/acme%20deal.md`, "open file://<ATL>/<folder>/<file>.md"],
			["C:/Users/Dana Scully/acme and D:\\Clients\\Acme Corp\\y", "<path> <path>"],
			["/mnt/Client Acme/x.md: EACCES", "<path>: EACCES"],
		] as const) {
			expect(paths.absolute(text), text).toBe(shown);
		}
	});

	it("changes nothing when run again, in the bundle's order: relative, then absolute", () => {
		for (const text of [
			`watch: ${ROOT}/.shipfr/issues/ATL-1-x.md and ${HOME}/notes`,
			"settle: ATL: Look at docs/acme, inc.md, then run it.",
			`watch: \\\\acme\\x and file://${HOME}/acme/x.md and file://${ROOT}/docs/x.md`,
			`open ${DATA}/runtime.sqlite-wal: EACCES`,
			`open ${DATA}/backups/acme.zip: EACCES`,
		]) {
			const once = paths.absolute(paths.relative(text));
			expect(paths.absolute(paths.relative(once)), text).toBe(once);
		}
	});

	it("keeps the data folder's place through both passes (review r4, 2)", () => {
		const both = (text: string): string => paths.absolute(paths.relative(text));
		expect(both(`open ${DATA}/runtime.sqlite-wal: EACCES`)).toBe(
			"open ~/.local/share/shipfr/runtime.sqlite-wal: EACCES",
		);
		expect(both(`open ${DATA}: EACCES`)).toBe("open ~/.local/share/shipfr: EACCES");
		expect(both(`open ~/.local/share/shipfr/service/service.log: x`)).toBe(
			"open ~/.local/share/shipfr/service/service.log: x",
		);
		expect(both("open $HOME/.local/share/shipfr/index.sqlite: x")).toBe(
			"open ~/.local/share/shipfr/index.sqlite: x",
		);
		expect(both(`open ~/Clients/Acme/x.md: x`)).toBe("open ~/<path>: x");
	});

	it("shows an extension only when it is a kind of file, the last one (review r4, 1)", () => {
		for (const [path, shown] of [
			["docs/Bob.Smith notes.md", "<folder>/<file>.md"],
			["docs/x.AcmeCorp", "<folder>/<folder>"],
			["docs/acme.v2.notes.md", "<folder>/<file>.md"],
			["docs/acme.PNG", "<folder>/<file>.PNG"],
			[".shipfr/issues/ATL-42-acme.Corp.md", ".shipfr/issues/ATL-42-….md"],
			[".shipfr/issues/ATL-42.acme.md", ".shipfr/issues/ATL-42-….md"],
			[".shipfr/issues/ATL-42.Acmecorp", ".shipfr/issues/ATL-42-…"],
			[".shipfr/issues/ATL-42.md", ".shipfr/issues/ATL-42.md"],
		] as const) {
			expect(paths.relative(path), path).toBe(shown);
			expect(paths.absolute(`${ROOT}/${path}`), path).toBe(`<ATL>/${shown}`);
		}
	});

	it("finds ./ and ../, FILE:// in any case, //host, $HOME and %USERPROFILE% (review r4, 4)", () => {
		for (const [text, shown] of [
			["read ../acme/x.md: EACCES", "read <path>: EACCES"],
			["read ./acme/x.md: EACCES", "read <path>: EACCES"],
			["open FILE:///mnt/acme", "open file://<path>"],
			["open //acme/x", "open <path>"],
			["open $HOME/Acme/x.md", "open ~/<path>"],
			["open ${HOME}/Acme/x.md", "open ~/<path>"],
			["open %USERPROFILE%\\Acme\\x.md", "open ~/<path>"],
		] as const) {
			expect(paths.absolute(text), text).toBe(shown);
		}
		// A document's name alone, in a log line: hidden, and after "Look at" whole, spaces included.
		expect(paths.relative("watch: acme-plan.md changed")).toBe("watch: <file>.md");
		expect(paths.relative("settle: ATL: Look at acme plan.md, then run the write again.")).toBe(
			"settle: ATL: Look at <file>.md",
		);
		// The known limit (ADR 0033 as built): a name with spaces and no folder, not after "Look at", shows the words
		// before its last space.
		expect(paths.relative("watch: acme plan.md")).toBe("watch: acme <file>.md");
	});

	it("keeps JSON's escaped quotes around a path (review r4, 5)", () => {
		const text = JSON.stringify({ note: `"${HOME}/a b/c" and '${ROOT}/docs/x.md'` });
		const cleaned = paths.absolute(text);
		expect(JSON.parse(cleaned)).toEqual({ note: `"~/<path>" and '<ATL>/<folder>/<file>.md'` });
	});

	it("cleans a long run of spaces in one pass, and a log line is bounded before it is cleaned (review r4, 3)", () => {
		const cpu = (work: () => unknown): number => {
			const usage = process.cpuUsage();
			work();
			const used = process.cpuUsage(usage);
			return (used.user + used.system) / 1000;
		};
		const median = (values: number[]): number =>
			values.sort((a, b) => a - b)[values.length >> 1] ?? 0;
		const spaces = `/a${" ".repeat(100_000)}x`;
		const letters = `/a${"b".repeat(100_000)}x`;
		const plain: number[] = [];
		const cost: number[] = [];
		for (let i = 0; i < 5; i += 1) {
			plain.push(cpu(() => paths.relative(paths.absolute(letters))));
			cost.push(cpu(() => paths.relative(paths.absolute(spaces))));
		}
		// Quadratic, this took seconds; linear, it costs about what the same length of letters does.
		if (median(cost) > median(plain) * 10 + 20) {
			expect(median(cost)).toBeLessThanOrEqual(median(plain) * 10 + 20);
		}
		const line = againThroughFunnel(
			`2026-11-29T11:00:00.000Z watch: /a${" ".repeat(100_000)}x`,
			[],
		);
		expect(line.length).toBeLessThan(560);
	});

	it("masks, escapes and bounds a log line again, keeping its time and code", () => {
		expect(
			againThroughFunnel(
				`2026-11-29T11:00:00.000Z owner: check failed: ${PLANTED.aws_access_key}`,
				[],
			),
		).toBe("2026-11-29T11:00:00.000Z owner: check failed: [redacted:aws_access_key]");
		expect(againThroughFunnel(`2026-11-29T11:00:00.000Z made-up: ${TOKEN}`, [TOKEN])).toBe(
			"2026-11-29T11:00:00.000Z made-up: [redacted:shipfr_credential]",
		);
		const long = againThroughFunnel(`2026-11-29T11:00:00.000Z watch: ${"x".repeat(900)}`, []);
		expect(long.endsWith("…")).toBe(true);
		expect(long.length).toBeLessThan(560);
		expect(againThroughFunnel(`raw\u0007 ${planted.privateKeyBlock()}`, [])).toBe(
			"raw\\u0007 [redacted:private_key]",
		);
	});
});
