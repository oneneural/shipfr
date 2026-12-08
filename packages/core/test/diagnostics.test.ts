import {
	type DiagnosticsBundle,
	type Outcome,
	SECRET_PATTERNS,
	type ServiceStatus,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { againThroughFunnel, fileNames, pathShortener } from "../src/diagnostics.ts";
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
				"2026-11-29T11:00:01.000Z watch: <ATL>/.shipfr/issues/ATL-2-….md changed; ~/notes and <path>",
				"2026-11-29T11:00:02.000Z watch: <ATL>: Could not read <ATL>/.shipfr/issues/ATL-2-….md: EACCES: permission denied, open '<ATL>/.shipfr/issues/ATL-2-….md' (Error, EACCES)",
				"2026-11-29T11:00:03.000Z settle: ATL: Look at .shipfr/issues/ATL-2-….md and docs/<file>.md",
				"2026-11-29T11:00:04.000Z watch: <ATL>/docs/Client Acme/<file>.md: changed",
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
		content.issue(ROOT, "acme-layoffs.md", issueText(3));
		const api = createShipfr({
			...memoryPorts(
				content,
				new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
			),
			diagnostics: diagnosticsPorts({ files: shipfrFiles([".shipfr/issues/acme-layoffs.md"]) }),
		});
		const bundle = ok(await api.collectDiagnostics());
		const text = JSON.stringify(bundle);
		expect(text.includes("acme")).toBe(false);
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
		expect(bundle.settings.limits).toEqual({ note: "~/limits with [redacted:npm_token]" });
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
	it("shortens a project's folder, the home and any other absolute path, and keeps addresses and routes", () => {
		const shorten = pathShortener([HOME, "/real/home/dana"], [{ path: ROOT, label: "<ATL>" }]);
		expect(shorten(`${ROOT}/docs/a.md`)).toBe("<ATL>/docs/<file>.md");
		expect(shorten(`${ROOT}`)).toBe("<ATL>");
		expect(shorten(`${HOME}/dev/other and /real/home/dana/x`)).toBe("~/dev/other and ~/x");
		expect(shorten(`${HOME}x/y`)).toBe("<path>");
		expect(shorten("open /etc/passwd (or C:\\Users\\dana\\x)")).toBe("open <path> (or <path>)");
		expect(shorten("http://127.0.0.1:50445/projects/ATL and GET /v1/listIssues")).toBe(
			"http://127.0.0.1:50445/projects/ATL and GET /v1/listIssues",
		);
		expect(shorten(".shipfr/issues/ATL-1-x.md")).toBe(".shipfr/issues/<file>.md");
	});

	it("bounds a path with spaces to the whole path, on Windows too", () => {
		const shorten = pathShortener([HOME], [{ path: ROOT, label: "<ATL>" }], ["ATL"]);
		expect(shorten("Could not read /mnt/Client Acme/x.md: EACCES")).toBe(
			"Could not read <path>: EACCES",
		);
		expect(
			shorten(
				"at /mnt/Client Acme/plans, then C:/Users/Dana Scully/x and D:\\Clients\\Acme Corp\\y",
			),
		).toBe("at <path>, then <path> <path>");
		expect(shorten(`'${ROOT}/.shipfr/issues/ATL-1-fix the login.md'`)).toBe(
			"'<ATL>/.shipfr/issues/ATL-1-….md'",
		);
		// What runs on past a path is hidden with it, never shown: the next path starts a new one.
		expect(shorten(`${HOME}/notes and more /opt/acme`)).toBe("~/notes and more <path>");
	});

	it("names a record file by its ID, since the rest is made from its title, and hides any other name", () => {
		const names = fileNames(["ATL", "SHIP"]);
		expect(names(".shipfr/issues/ATL-42-fix-the-login.md")).toBe(".shipfr/issues/ATL-42-….md");
		expect(names(".shipfr/issues/ATL-42.3-sub.md")).toBe(".shipfr/issues/ATL-42.3-….md");
		expect(names(".shipfr/issues/ATL-42.md")).toBe(".shipfr/issues/ATL-42.md");
		expect(names(".shipfr/milestones/m-4-m5-public-beta.md")).toBe(".shipfr/milestones/m-4-….md");
		expect(names(".shipfr/evidence/SHIP-346.6-ev1.md")).toBe(".shipfr/evidence/SHIP-346.6-….md");
		expect(names(".shipfr/project.md")).toBe(".shipfr/project.md");
		// A renamed issue file is still the issue (ADR 0001), and its name is the person's.
		expect(names(".shipfr/issues/acme-layoffs.md")).toBe(".shipfr/issues/<file>.md");
		expect(names(".shipfr/issues/acme-2024-layoffs.md")).toBe(".shipfr/issues/<file>.md");
		expect(names(".shipfr/issues/OTHER-1-x.md")).toBe(".shipfr/issues/<file>.md");
		expect(names(".shipfr/issues/acme layoffs.md: EACCES")).toBe(
			".shipfr/issues/<file>.md: EACCES",
		);
		expect(names("docs/guide.md, AGENTS.md and README.md")).toBe(
			"docs/<file>.md, AGENTS.md and README.md",
		);
		expect(names("see minutes.md")).toBe("see <file>.md");
		// Cutting again changes nothing.
		const once = names(".shipfr/issues/ATL-42-x.md and docs/a b.md");
		expect(names(once)).toBe(once);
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
