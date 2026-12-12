import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	API_ROUTES,
	API_VERSION_HEADER,
	type ErrorCode,
	type Outcome,
	type ServiceStatus,
	type ShipfrApi,
} from "@shipfr/contracts";
import { createEventLog, createServiceApp } from "@shipfr/service";
import { createServing } from "../src/compose.ts";
import type { machine } from "./harness.ts";

// ADR 0035's 1.0 request fixtures, sent as a program written for API 1.0 sends them: each method's requests through
// the service app over the real core, on a project set up by the seed's requests, with a fixed clock and fixed UIDs.

/** The fixtures, kept beside the service that answers them: one file per method, and the seed. */
const REQUESTS_FOLDER = fileURLToPath(
	new URL("../../../packages/service/test/fixtures/api/requests-1.0/", import.meta.url),
);

type Method = keyof ShipfrApi;

/** What API 1.0 answered a request: a success, or a refusal with its code (compared by its category). */
type RecordedAnswer = { readonly ok: true } | { readonly ok: false; readonly code: ErrorCode };

interface FixtureRequest {
	/** The method it calls: the file's own when left out (another one sets up what the file's needs). */
	readonly method?: Method;
	/**
	 * The request body. In a string, `{home}` and `{project}` name the machine's home and the project's folder, and a
	 * whole string `{<n>.<path>}` is the value at that path in the answer to the file's request number n (counted from 0),
	 * as a program reads a revision before it writes.
	 */
	readonly body: unknown;
	readonly answer: RecordedAnswer;
}

interface Fixture {
	readonly method: Method | "seed";
	readonly requests: readonly FixtureRequest[];
}

/** The seed and every method's file, as committed. */
function readFixtures(): { seed: Fixture; methods: Fixture[]; files: string[] } {
	const files = readdirSync(REQUESTS_FOLDER)
		.filter((name) => name.endsWith(".json"))
		.sort();
	const read = (name: string): Fixture =>
		JSON.parse(readFileSync(join(REQUESTS_FOLDER, name), "utf8")) as Fixture;
	const seed = read("seed.json");
	const methods = (Object.keys(API_ROUTES) as Method[])
		.filter((method) => files.includes(`${method}.json`))
		.map((method) => read(`${method}.json`));
	return { seed, methods, files };
}

/** One request as sent and answered. */
export interface Answered {
	readonly file: string;
	readonly index: number;
	readonly method: Method;
	readonly status: number;
	readonly version: string | null;
	readonly outcome: Outcome<unknown>;
	readonly recorded: RecordedAnswer;
}

const NOW = new Date("2026-11-29T12:00:00.500Z");
const PORT = 4821;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "fixture-token";

/**
 * Sends the seed, then each method's requests on a copy of the seeded machine, so no method's writes reach another's.
 * Every request carries `ShipFR-API-Version: 1.0`, as `@shipfr/client` sends it.
 */
export async function answerFixtures(m: ReturnType<typeof machine>): Promise<Answered[]> {
	const project = files(m);
	const { seed, methods } = readFixtures();
	const answered: Answered[] = [];
	const seededIds = await run(m, project, seed, 0, answered);
	const seeded = join(m.root, "seeded");
	cpSync(m.home, seeded, { recursive: true });
	for (const fixture of methods) {
		rmSync(m.home, { recursive: true, force: true });
		cpSync(seeded, m.home, { recursive: true });
		await run(m, project, fixture, seededIds, answered);
	}
	return answered;
}

/**
 * The files the requests find, which no request can make: the example project in Git, with docs and an image to mount,
 * a copy of it to attach as another checkout, an empty folder to start a project in, and sources to import.
 */
function files(m: ReturnType<typeof machine>): string {
	const project = m.project("atlas");
	// No auto maintenance: `git commit` would start `git maintenance run --auto --detach`, which takes and drops
	// `.git/objects/maintenance.lock` in the background while the project below is copied (SHIP-395).
	const git = (cwd: string, ...args: string[]): void => {
		const config = [
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.com",
			"-c",
			"maintenance.auto=false",
		];
		execFileSync("git", [...config, ...args], {
			cwd,
			env: { ...process.env, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
			stdio: "ignore",
		});
	};
	git(project, "init", "-q", "-b", "main");
	git(project, "add", "-A");
	git(project, "commit", "-qm", "start");
	mkdirSync(join(project, "docs", "img"), { recursive: true });
	writeFileSync(
		join(project, "docs", "guide.md"),
		"# Guide\n\nHow Atlas plans a trip: see [[ATL-42]] and ![the flow](img/flow.png).\n\n## Notes\n\nNone yet.\n",
	);
	// The smallest PNG: its signature and a header are enough for the image's type.
	writeFileSync(
		join(project, "docs", "img", "flow.png"),
		Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
			"base64",
		),
	);
	mkdirSync(join(project, "docs", "decisions"));
	// Where a Backlog.md import puts its decisions, once mounted.
	mkdirSync(join(project, "decisions"));
	cpSync(project, join(m.home, "dev", "atlas-copy"), { recursive: true });
	m.folder("dev/notes");
	git(m.folder("dev/code"), "init", "-q", "-b", "main");
	// A Backlog.md folder whose statuses the simple workflow has: its one `Backlog` task is to do.
	const backlog = join(project, "backlog");
	cpSync(fileURLToPath(new URL("./fixtures/backlog-project/", import.meta.url)), backlog, {
		recursive: true,
	});
	const edit = (path: string, from: string, to: string): void => {
		writeFileSync(path, readFileSync(path, "utf8").replace(from, to));
	};
	edit(join(backlog, "config.yml"), '"Backlog", ', "");
	edit(
		join(backlog, "tasks", "atl-4 - Write-the-sign-in-guide.md"),
		"status: Backlog",
		"status: To Do",
	);
	writeFileSync(
		join(project, "tickets.csv"),
		"Key,Summary,Status\nOPS-1,Renew the certificate,todo\nOPS-2,Rotate the logs,done\n",
	);
	// A converter's bundle, as `shipfr import bundle` reads one (ADR 0019).
	writeFileSync(
		join(project, "tickets.jsonl"),
		[
			{
				shipfr_import: 1,
				source: { name: "tickets", title: "Tickets", converter: "a script" },
				statuses: [
					{ name: "Open", category: "unstarted" },
					{ name: "Done", category: "done" },
				],
				priorities: ["high", "low"],
			},
			{ kind: "person", id: "dana", handle: "dana" },
			{
				kind: "issue",
				id: "OPS-1",
				title: "Renew the certificate",
				status: "Open",
				priority: "high",
			},
			{ kind: "issue", id: "OPS-2", title: "Rotate the logs", status: "Done" },
		]
			.map((line) => `${JSON.stringify(line)}\n`)
			.join(""),
	);
	return project;
}

/** Runs one file's requests on a new service app over the real core; returns how many UIDs it made. */
async function run(
	m: ReturnType<typeof machine>,
	project: string,
	fixture: Fixture,
	firstId: number,
	answered: Answered[],
): Promise<number> {
	let ids = firstId;
	const served = createServing(
		{
			env: { HOME: m.home, SHIPFR_HOME: m.data },
			platform: process.platform,
			home: m.home,
			clock: { now: () => NOW },
			ids: {
				uuid: () => {
					ids += 1;
					return `019b3fa1-2ce8-7000-8000-${String(ids).padStart(12, "0")}`;
				},
			},
		},
		() => undefined,
	)(createEventLog());
	try {
		const status = (requests: number): ServiceStatus => ({
			running: true,
			stale: false,
			data_folder: m.data,
			pid: process.pid,
			address: BASE,
			version: "0.0.0",
			api_version: "1.0",
			started_at: NOW.toISOString(),
			uptime_seconds: 0,
			requests,
			network: [],
			settings: { port: PORT, network: false },
			owner_check: "unavailable",
		});
		const app = createServiceApp({
			api: served.api,
			images: served.images,
			token: TOKEN,
			port: () => PORT,
			status,
			onStop: () => undefined,
			user: "dana",
		});
		const outcomes: Outcome<unknown>[] = [];
		for (const [index, request] of fixture.requests.entries()) {
			const method = request.method ?? (fixture.method as Method);
			const body = filled(request.body, { home: m.home, project }, outcomes);
			const response = await app.request(`${BASE}${API_ROUTES[method]}`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${TOKEN}`,
					"content-type": "application/json",
					[API_VERSION_HEADER]: "1.0",
				},
				body: JSON.stringify(body),
			});
			const outcome = (await response.json()) as Outcome<unknown>;
			outcomes.push(outcome);
			answered.push({
				file: `${fixture.method}.json`,
				index,
				method,
				status: response.status,
				version: response.headers.get(API_VERSION_HEADER),
				outcome,
				recorded: request.answer,
			});
		}
	} finally {
		served.close();
	}
	return ids;
}

/** A request body with its places and earlier answers filled in. */
function filled(
	value: unknown,
	places: { readonly home: string; readonly project: string },
	outcomes: readonly Outcome<unknown>[],
): unknown {
	if (typeof value === "string") {
		const earlier = /^\{(\d+)\.([\w.]+)\}$/.exec(value);
		if (earlier !== null) {
			let found: unknown = outcomes[Number(earlier[1])];
			for (const key of (earlier[2] ?? "").split(".")) {
				found =
					typeof found === "object" && found !== null
						? (found as Record<string, unknown>)[key]
						: undefined;
			}
			// One that names nothing is sent as it is, and its answer won't be the one recorded.
			return found ?? value;
		}
		return value.replaceAll("{home}", places.home).replaceAll("{project}", places.project);
	}
	if (Array.isArray(value)) return value.map((item) => filled(item, places, outcomes));
	if (typeof value === "object" && value !== null) {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [key, filled(item, places, outcomes)]),
		);
	}
	return value;
}
