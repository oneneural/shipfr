import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	API_ACCESS,
	API_ROUTES,
	EVENTS_ROUTE,
	type IssueContext,
	type Outcome,
	type ProjectArchiveResult,
	type ProjectList,
	SERVICE_STATUS_ROUTE,
	type ServiceStatus,
	type ShipfrApi,
} from "@shipfr/contracts";
import { createEventLog, createServiceApp } from "@shipfr/service";
import { afterEach, describe, expect, it } from "vitest";
import { createServing } from "../src/compose.ts";
import { machine, NO_GIT_MAINTENANCE } from "./harness.ts";
import { inJson, tilded } from "./tilde.ts";

// ADR 0034 (2026-12-09): with the network setting on, a page off loopback is told no place on the machine ShipFR runs
// on. The service answers it every read it may call, through the real core, with no absolute path, no home and no data
// folder in the body, and the same read from loopback is answered as before. Driven by API_ACCESS: a read a page may
// call that this test has no input for fails it, so a new one is covered as soon as the browser list names it.

const PORT = 4321;
const HERE = "192.168.1.20";
const PEER = "192.168.1.30";
const LAN = `http://${HERE}:${PORT}`;
const LOOPBACK = `http://127.0.0.1:${PORT}`;

/** The reads a page may never call off loopback (`local_only`): they show the home, the data folder and health. */
const LOCAL_ONLY = ["home", "workspace", "checkHealth"];

/** The paused project's folder under `~/dev`, with spaces: no part of it may reach a page on the network. */
const SIDE = "My Projects/side atlas";

/** A field that names a place, as the service's rule reads it; a page off loopback finds no absolute path in one. */
const PLACE_KEY = /^(?:path|folder|dir|root|checkout|cwd|worktree|.+_(?:path|folder|dir|root))$/;
const ABSOLUTE = /^(?:\/|~|[A-Za-z]:[\\/]|\\\\)/;

/** What a page's answer, as JSON text, gives away of this machine: its places by name, in a field or in words. */
function leaks(text: string, root: string): string[] {
	const found: string[] = [];
	const place = inJson(root);
	if (text.includes(place)) found.push(`names a path: ${around(text, place)}`);
	if (text.includes("side atlas"))
		found.push(`names part of a folder: ${around(text, "side atlas")}`);
	for (const tilde of new Set(["~/", inJson(tilded(""))])) {
		if (text.includes(tilde)) found.push(`names a home path: ${around(text, tilde)}`);
	}
	const walk = (value: unknown, at: string): void => {
		if (Array.isArray(value)) {
			for (const [index, item] of value.entries()) walk(item, `${at}[${index}]`);
		} else if (typeof value === "object" && value !== null) {
			for (const [key, item] of Object.entries(value)) {
				if (key === "frontmatter" || key === "facts" || key === "fields") continue;
				if (typeof item === "string" && PLACE_KEY.test(key) && ABSOLUTE.test(item)) {
					found.push(`${at}.${key} holds ${item}`);
				} else walk(item, `${at}.${key}`);
			}
		}
	};
	walk(JSON.parse(text), "");
	return found;
}

type M = ReturnType<typeof machine>;

async function ok(m: M, args: string[], cwd: string): Promise<string> {
	const run = await m.run(args, cwd);
	if (run.code !== 0) throw new Error(`${args.join(" ")}: ${run.stdout}${run.stderr}`);
	return run.stdout;
}

function git(m: M, cwd: string, ...args: string[]): void {
	const config = ["-c", "user.name=t", "-c", "user.email=t@example.com", ...NO_GIT_MAINTENANCE];
	execFileSync("git", [...config, ...args], {
		cwd,
		env: { ...process.env, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
		stdio: "ignore",
	});
}

/**
 * A workspace with every kind of record a page reads: a project in a folder, in Git, with a bound repository, an
 * attached checkout, docs with an image, a comment, a request, a milestone, an epic, a cycle, a release, a view and an
 * execution; a project in the home; and one whose folder is gone.
 */
async function workspace(m: M): Promise<void> {
	const atlas = m.project("atlas");
	git(m, atlas, "init", "-q", "-b", "main");
	git(m, atlas, "add", "-A");
	git(m, atlas, "commit", "-qm", "start");
	mkdirSync(join(atlas, "docs"));
	writeFileSync(
		join(atlas, "docs", "spec.md"),
		"# Sign-in spec\n\nSee [[ATL-42]] and ![the flow](flow.png).\n",
	);
	// The smallest PNG: its signature and a header are enough for the image's type.
	writeFileSync(
		join(atlas, "docs", "flow.png"),
		Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
			"base64",
		),
	);
	await ok(m, ["project", "add"], atlas);
	await ok(m, ["doc", "mount", "docs"], atlas);
	const code = m.folder("dev/code");
	git(m, code, "init", "-q", "-b", "main");
	await ok(m, ["project", "bind", "--project", "ATL", "--no-remote"], code);
	const copy = join(m.home, "dev", "atlas-copy");
	cpSync(atlas, copy, { recursive: true });
	await ok(m, ["project", "add", "--attach"], copy);
	await ok(m, ["project", "create", "NOT", "--name", "Notes"], m.home);
	const gone = m.project("atlas", "gone");
	rmSync(join(gone, ".shipfr", "issues"), { recursive: true });
	writeFileSync(
		join(gone, ".shipfr", "project.md"),
		'---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-00000000000f"\nkey: "GON"\nname: "Gone"\n---\n',
	);
	await ok(m, ["project", "add"], gone);
	rmSync(gone, { recursive: true });
	// A project in a folder with spaces, paused on another branch: core names its folder, unquoted, in its warning.
	const side = m.project("atlas", SIDE);
	rmSync(join(side, ".shipfr", "issues"), { recursive: true });
	writeFileSync(
		join(side, ".shipfr", "project.md"),
		'---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-000000000010"\nkey: "SID"\nname: "Side"\n---\n',
	);
	git(m, side, "init", "-q", "-b", "main");
	git(m, side, "add", "-A");
	git(m, side, "commit", "-qm", "start");
	await ok(m, ["project", "add"], side);
	git(m, side, "switch", "-q", "-c", "spike");
	await ok(m, ["issue", "comment", "ATL-42", "Tried it", "--actor", "dana"], atlas);
	await ok(m, ["issue", "ask", "ATL-42", "Which port?", "--actor", "agent"], atlas);
	await ok(m, ["milestone", "create", "--title", "Trips"], atlas);
	await ok(m, ["epic", "create", "--title", "Sign-in"], atlas);
	await ok(m, ["cycle", "create", "--starts", "2026-12-01", "--ends", "2026-12-14"], atlas);
	await ok(m, ["release", "create", "1.0.0"], atlas);
	await ok(m, ["view", "save", "--name", "Mine", "--status", "todo"], atlas);
	await ok(m, ["issue", "claim", "ATL-43", "--actor", "agent", "--start"], atlas);
}

/** Closed here, before the harness's own afterEach removes the machine: Windows removes no file still open. */
const serving: { close(): unknown }[] = [];
afterEach(async () => {
	for (const served of serving.splice(0)) await served.close();
});

/** The service app over the real core, listening on the network, as `shipfr service start` makes it with the setting on. */
function service(m: M) {
	const served = createServing(
		{ env: { HOME: m.home, SHIPFR_HOME: m.data }, platform: process.platform, home: m.home },
		() => undefined,
	)(createEventLog());
	serving.push(served);
	const events = createEventLog();
	const status = (requests: number): ServiceStatus => ({
		running: true,
		stale: false,
		data_folder: m.data,
		pid: 42,
		address: LOOPBACK,
		version: "0.0.0",
		api_version: "1.1",
		started_at: "2026-12-09T10:00:00Z",
		uptime_seconds: 5,
		requests,
		network: [LAN],
		settings: { port: PORT, network: true },
		owner_check: "enforced",
	});
	const app = createServiceApp({
		api: served.api,
		images: served.images,
		token: "s3cret-token",
		port: () => PORT,
		status,
		onStop: () => undefined,
		events,
		user: "dana",
		// The service's home is the machine's, a parent of the folder with spaces, as `shipfr service start` passes it.
		places: { dataFolder: m.data, home: m.home },
		network: { addresses: () => [HERE] },
		ownerCheck: async () => ({ kind: "owner" }) as const,
	});
	/** A page's request, from a peer on the network or from this machine's loopback: no token, its own origin. */
	const page = (from: "lan" | "loopback", path: string, body?: unknown, signal?: AbortSignal) => {
		const base = from === "lan" ? LAN : LOOPBACK;
		return app.request(
			`${base}${path}`,
			{
				method: body === undefined ? "GET" : "POST",
				headers: {
					origin: base,
					"sec-fetch-site": "same-origin",
					"content-type": "application/json",
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
				...(signal === undefined ? {} : { signal }),
			},
			{ incoming: { socket: { remoteAddress: from === "lan" ? PEER : "127.0.0.1" } } },
		);
	};
	/** A program's request with the token, from another machine: no page, so no origin. */
	const program = (path: string, body: unknown) =>
		app.request(
			`${LAN}${path}`,
			{
				method: "POST",
				headers: { authorization: "Bearer s3cret-token", "content-type": "application/json" },
				body: JSON.stringify(body),
			},
			{ incoming: { socket: { remoteAddress: PEER } } },
		);
	return { page, program, events };
}

const scope = { cwd: "/", project: "ATL" };

/** What the web app sends for each read it calls; a read a page may call off loopback must have one. */
const INPUTS: Partial<Record<keyof ShipfrApi, unknown>> = {
	listProjects: {},
	showProject: { cwd: "/", project: "ATL" },
	listIssues: { scope },
	showIssue: { scope, ref: "ATL-42" },
	issueContext: { scope, ref: "ATL-42" },
	readyIssues: { scope },
	projectHome: { scope },
	listComments: { scope, ref: "ATL-42" },
	listGitLinks: { scope, ref: "ATL-42" },
	listReviews: { scope, ref: "ATL-42" },
	listEvidence: { scope, ref: "ATL-42" },
	showRequest: { scope, id: "ATL-42-q1" },
	listRequests: { scope },
	listMilestones: { scope },
	showMilestone: { scope, ref: "m-1" },
	listEpics: { scope },
	showEpic: { scope, ref: "epic-1" },
	listCycles: { scope },
	showCycle: { scope, ref: "cycle-1" },
	listReleases: { scope },
	showRelease: { scope, ref: "release-1" },
	releaseNotes: { scope, ref: "release-1" },
	releaseChangelog: { scope },
	listViews: { scope },
	showView: { scope, ref: "view-1" },
	listLiveClaims: {},
	listDocs: { scope },
	showDoc: { scope, path: "docs/spec.md" },
	listDocLinks: { scope, problems: true },
	showImage: { scope, src: "flow.png", document: "docs/spec.md" },
	search: { scope: { cwd: "/" }, query: "sign", all: true },
	indexStatus: { scope: { cwd: "/" } },
	showWorkflow: { scope },
	listAgents: {},
	listExecutions: { scope },
	showExecution: { scope, ref: "ATL-43-e1" },
	listActivity: { scope: { cwd: "/" }, all: true },
	showSettings: {},
};

/**
 * Where a page's answer from the network differs from the same answer on loopback, as `path: loopback -> network`, for
 * each leaf that differs; a difference is allowed only where loopback named a place under `root`.
 */
function differences(loopback: unknown, network: unknown, root: string, at = ""): string[] {
	if (typeof loopback === "string" && typeof network === "string") {
		return loopback === network || loopback.includes(root)
			? []
			: [`${at}: ${loopback} -> ${network}`];
	}
	if (Array.isArray(loopback) && Array.isArray(network) && loopback.length === network.length) {
		return loopback.flatMap((item, i) => differences(item, network[i], root, `${at}[${i}]`));
	}
	if (
		typeof loopback === "object" &&
		loopback !== null &&
		typeof network === "object" &&
		network !== null &&
		!Array.isArray(loopback) &&
		!Array.isArray(network)
	) {
		const keys = new Set([...Object.keys(loopback), ...Object.keys(network)]);
		return [...keys].flatMap((key) =>
			differences(
				(loopback as Record<string, unknown>)[key],
				(network as Record<string, unknown>)[key],
				root,
				`${at}.${key}`,
			),
		);
	}
	return Object.is(loopback, network)
		? []
		: [`${at}: ${JSON.stringify(loopback)} -> ${JSON.stringify(network)}`];
}

/** Where `text` names `root`, with a little on each side. */
function around(text: string, root: string): string {
	const at = text.indexOf(root);
	return text.slice(Math.max(0, at - 300), at + root.length + 100);
}

/** The SSE frames a stream sends until `done` says it has what it waits for. */
async function framesUntil(response: Response, done: (text: string) => boolean): Promise<string> {
	const reader = (response.body as ReadableStream<Uint8Array>).getReader();
	const decoder = new TextDecoder();
	let text = "";
	while (!done(text)) {
		const { value, done: ended } = await reader.read();
		if (ended) break;
		text += decoder.decode(value, { stream: true });
	}
	await reader.cancel();
	return text;
}

describe("a project folder that is a link out of the project (SHIP-709)", () => {
	it.each([".shipfr", ".shipfr/issues", ".shipfr/comments", ".shipfr/milestones", "docs"])(
		"names a linked %s off this machine, and never where it leads",
		async (linked) => {
			for (const absolute of [false, true]) {
				const m = machine();
				await workspace(m);
				const at = join(m.home, "dev", "atlas", linked);
				const behind = m.folder("dev/hidden place/it");
				rmSync(at, { recursive: true });
				const text = linked.includes("/") ? "../../hidden place/it" : "../hidden place/it";
				symlinkSync(absolute ? behind : text, at, "dir");
				const { page } = service(m);
				const said = { lan: "", loopback: "" };
				for (const [name, input] of Object.entries(INPUTS)) {
					const route = API_ROUTES[name as keyof typeof API_ROUTES];
					for (const from of ["lan", "loopback"] as const) {
						said[from] += `${await (await page(from, route, input)).text()}\n`;
					}
				}
				expect(said.lan).not.toContain("hidden place");
				if (linked === "docs") continue;
				expect(said.loopback).toContain("hidden place/it");
				expect(said.lan).toContain(`${linked} is a symbolic link that leads out of the project`);
			}
		},
	);
});

describe("a page's context pack (ADR 0020, SHIP-419)", () => {
	it("has AGENTS.md on this machine only, names it as left out on the network, and has no path in the pack's text on either", async () => {
		const m = machine();
		await workspace(m);
		writeFileSync(join(m.home, "dev", "atlas", "AGENTS.md"), "# Atlas\n\nWrite tests first.\n");
		const { page } = service(m);
		const pack = async (from: "lan" | "loopback"): Promise<IssueContext> => {
			const answer = await page(from, API_ROUTES.issueContext, { scope, ref: "ATL-42" });
			const outcome = (await answer.json()) as Outcome<IssueContext>;
			if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
			return outcome.value;
		};
		const loopback = await pack("loopback");
		expect(loopback.instructions).toStrictEqual({ path: "AGENTS.md", state: "whole" });
		expect(loopback.markdown).toContain("Write tests first.");
		const lan = await pack("lan");
		expect(lan.instructions).toStrictEqual({ path: "AGENTS.md", state: "not_shared" });
		expect(lan.markdown).not.toContain("Write tests first.");
		expect(lan.markdown).toContain("- AGENTS.md (project instructions): not_shared\n");
		for (const { markdown } of [loopback, lan]) {
			expect(markdown).toContain("## Repositories\n");
			expect(markdown).not.toContain(m.root);
		}
		// The answer beside the pack names the project's folder, to a page on this machine only.
		expect(loopback.project.path).toBe(join(m.home, "dev", "atlas"));
		expect(lan.project.path).toBe("");
	});
});

describe("a page on the network is told no place on the ShipFR machine (AC-1, AC-2)", () => {
	it("answers every read a page may call with no path, and loopback as before", async () => {
		const m = machine();
		await workspace(m);
		const { page } = service(m);
		const reads = (Object.keys(API_ROUTES) as (keyof ShipfrApi)[]).filter(
			(method) => API_ACCESS[method] === "read",
		);
		const refused: string[] = [];
		const problems: string[] = [];
		const withPaths: string[] = [];
		for (const method of reads) {
			const input = INPUTS[method];
			const lan = await page("lan", API_ROUTES[method], input ?? {});
			const text = await lan.text();
			if (lan.status === 401 || lan.status === 403) {
				// Refused before it ran: the token-only reads, and what this machine's own pages alone may read.
				const outcome = JSON.parse(text) as Outcome<unknown>;
				if (!outcome.ok && outcome.error.details?.reason === "local_only") refused.push(method);
				for (const leak of leaks(text, m.root)) problems.push(`${method}: its refusal ${leak}`);
				continue;
			}
			if (input === undefined) {
				problems.push(`${method}: a page may call it, and this test has no input for it`);
				continue;
			}
			if (lan.status !== 200) problems.push(`${method}: ${lan.status} ${text}`);
			for (const leak of leaks(text, m.root)) problems.push(`${method}: ${leak}`);
			const loopback = await page("loopback", API_ROUTES[method], input);
			const shown = await loopback.text();
			if (shown.includes(inJson(m.root))) withPaths.push(method);
			for (const difference of differences(JSON.parse(shown), JSON.parse(text), m.root)) {
				problems.push(`${method}: differs from loopback beyond its paths at ${difference}`);
			}
		}
		expect(problems).toStrictEqual([]);
		expect(refused.sort()).toStrictEqual([...LOCAL_ONLY].sort());
		// Loopback is unchanged: the reads that name a place still do there.
		expect(withPaths).toEqual(
			expect.arrayContaining([
				"listProjects",
				"showProject",
				"showIssue",
				"listDocs",
				"search",
				"indexStatus",
				"listAgents",
				"listExecutions",
			]),
		);
	});

	it("names a project by its UID, key and name, with no folder, Git directory, checkout or home", async () => {
		const m = machine();
		await workspace(m);
		const { page } = service(m);
		const lan = (await (
			await page("lan", API_ROUTES.listProjects, {})
		).json()) as Outcome<ProjectList>;
		const loopback = (await (
			await page("loopback", API_ROUTES.listProjects, {})
		).json()) as Outcome<ProjectList>;
		if (!lan.ok || !loopback.ok) throw new Error("listProjects failed");
		const atlas = lan.value.projects.find((project) => project.key === "ATL");
		expect(atlas).toMatchObject({
			key: "ATL",
			name: "Atlas",
			path: "",
			location: "folder",
			git: { common_dir: "", home_branch: "refs/heads/main" },
			checkouts: [{ path: "" }],
		});
		expect(lan.value.home.path).toBe("");
		const gone = lan.value.projects.find((project) => project.state === "missing");
		expect(gone?.path).toBe("");
		expect(JSON.stringify(gone?.diagnostics)).not.toContain(inJson(m.root));
		// The paused project's warning names its folder, spaces and all, on loopback; on the network, none of it.
		// A search warns of it, an answer that names no place of that project's own.
		const paused = async (where: "lan" | "loopback"): Promise<string | undefined> => {
			const text = await (await page(where, API_ROUTES.search, INPUTS.search ?? {})).text();
			return (text.match(/"code":"project\.branch_switched"[^}]*?"message":"([^"]*)"/) ?? [])[1];
		};
		expect(await paused("loopback")).toContain(inJson(join(m.home, "dev", SIDE)));
		expect(await paused("lan")).toBe(
			"a folder on the machine ShipFR runs on is on spike, not its home branch main: these are that branch's files, and ShipFR's writes and claims are paused until it switches back.",
		);
		expect(leaks(JSON.stringify(lan), m.root)).toStrictEqual([]);
		// On loopback, the same projects with their places.
		expect(loopback.value.projects.find((project) => project.key === "ATL")?.path).toBe(
			join(m.home, "dev", "atlas"),
		);
		expect(loopback.value.home.path).toBe(join(m.home, "ShipFR"));
	});

	it("gives the folders an issue's work is in to this machine's page and a token's holder, never to a page on the network (SHIP-418)", async () => {
		const m = machine();
		await workspace(m);
		const code = realpathSync(join(m.home, "dev", "code"));
		git(m, code, "commit", "-q", "--allow-empty", "-m", "start");
		git(m, code, "worktree", "add", "-q", join(m.home, "dev", "wt-42"), "-b", "atl-42");
		const tree = realpathSync(join(m.home, "dev", "wt-42"));
		// By the real clock, as the service's is: the attempt is live to both.
		const claimed = await m.runNow(
			["issue", "claim", "ATL-42", "--actor", "agent", "--start"],
			tree,
		);
		expect(claimed.code, claimed.stderr).toBe(0);
		const { page, program } = service(m);
		const asks = [
			[API_ROUTES.showProject, INPUTS.showProject],
			[API_ROUTES.listExecutions, { scope, issue: "ATL-42" }],
		] as const;
		const told = async (ask: (path: string, body: unknown) => Response | Promise<Response>) => {
			const [project, list] = await Promise.all(
				asks.map(async ([path, body]) => {
					const answer = JSON.parse(await (await ask(path, body)).text());
					return answer.value;
				}),
			);
			return [
				project.repositories[0].local.folder,
				list.executions[0].work_folder,
				list.executions[0].worktree_path,
			];
		};
		expect(await told((path, body) => page("loopback", path, body))).toStrictEqual([
			code,
			tree,
			tree,
		]);
		expect(await told((path, body) => page("lan", path, body))).toStrictEqual(["", "", ""]);
		// The token is this person's own programs': answered in full from anywhere, as every path is (ADR 0034).
		expect(await told(program)).toStrictEqual([code, tree, tree]);
		// No answer a page on the network can get has either, whichever read or write carries them.
		for (const [method, input] of Object.entries(INPUTS)) {
			const text = await (await page("lan", API_ROUTES[method as keyof ShipfrApi], input)).text();
			expect([method, leaks(text, m.root)]).toStrictEqual([method, []]);
			expect(text).not.toMatch(/"(?:folder|work_folder)":"[^"]/);
		}
	});

	it("tells a page on the network no data folder in the status, and loopback still", async () => {
		const m = machine();
		const { page } = service(m);
		const lan = (await (await page("lan", SERVICE_STATUS_ROUTE)).json()) as Outcome<ServiceStatus>;
		const loopback = (await (
			await page("loopback", SERVICE_STATUS_ROUTE)
		).json()) as Outcome<ServiceStatus>;
		expect(lan).toMatchObject({ ok: true, value: { data_folder: "", local: false } });
		expect(loopback).toMatchObject({ ok: true, value: { data_folder: m.data, local: true } });
	});

	it("answers a page's write on the network with no path", async () => {
		const m = machine();
		await workspace(m);
		const { page } = service(m);
		const archived = await page("lan", API_ROUTES.archiveProject, { cwd: "/", ref: "NOT" });
		const text = await archived.text();
		expect(archived.status).toBe(200);
		expect(text).not.toContain(inJson(m.root));
		expect(
			(JSON.parse(text) as Outcome<ProjectArchiveResult>).ok && JSON.parse(text).value.project.path,
		).toBe("");
		const created = await page("lan", API_ROUTES.createIssue, { scope, title: "From the network" });
		const createdText = await created.text();
		expect(created.status).toBe(200);
		expect(createdText).not.toContain(inJson(m.root));
	});

	it("streams a page on the network each change with no path, and loopback with its path", async () => {
		const m = machine();
		await workspace(m);
		const { page, events } = service(m);
		const lanStream = await page("lan", EVENTS_ROUTE);
		const loopbackStream = await page("loopback", EVENTS_ROUTE);
		events.publish({
			kind: "issue.edited",
			origin: "shipfr",
			project: {
				uid: "019b3fa1-2ce8-7000-8000-000000000001",
				key: "ATL",
				path: join(m.home, "dev", "atlas"),
			},
			issue: { uid: null, id: "ATL-42", file: "ATL-42-add-email-sign-in.md", previous_file: null },
			revision: "sha256:1",
			fields: ["status"],
			// No event carries these today; one that comes to is blanked too (SHIP-418).
			...{ work_folder: join(m.root, "wt-42"), local: { folder: join(m.root, "code") } },
		});
		const changed = (text: string) => text.includes("event: change");
		const lan = await framesUntil(lanStream, changed);
		const loopback = await framesUntil(loopbackStream, changed);
		expect(lan).toContain('"key":"ATL","path":""');
		expect(lan).toContain('"work_folder":"","local":{"folder":""}');
		expect(lan).not.toContain(inJson(m.root));
		expect(loopback).toContain(inJson(join(m.home, "dev", "atlas")));
	});
});
