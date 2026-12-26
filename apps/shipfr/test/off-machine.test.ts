import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { API_ROUTES, IMAGE_ROUTE, OPENAPI_ROUTE, type ServiceStatus } from "@shipfr/contracts";
import { createShipfr, type Ports } from "@shipfr/core";
import { createServiceApp } from "@shipfr/service";
import {
	createBacklogReader,
	createBundleReader,
	createFileAgents,
	createFileContentStore,
	createFileProjectLocks,
	createFileRegistry,
	createFileRuntimeStore,
	createFileSearchIndex,
	createGitReader,
	createHomeFolders,
	createReviewSeals,
} from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { machine, NO_GIT_MAINTENANCE } from "./harness.ts";

// ADR 0022: with the network setting on, a call from another machine makes ShipFR look up or open no path it sends, on
// any route, and is answered the same whichever folders this machine has. Through the real core over the real file and
// Git readers, each call to them written down.

type M = ReturnType<typeof machine>;

const PORT = 4323;
const HERE = "192.168.1.20";
const REVISION = `sha256:${"0".repeat(64)}`;
const LAN = `http://${HERE}:${PORT}`;
const LOOPBACK = `http://127.0.0.1:${PORT}`;

/** Closed here, before the harness's own afterEach removes the machine: Windows removes no file still open. */
const closers: (() => void)[] = [];
afterEach(() => {
	for (const close of closers.splice(0)) close();
});

/** `port`, telling `asked` each text it is called with. */
function watched<T extends object>(name: string, port: T, asked: (what: string) => void): T {
	return new Proxy(port, {
		get(target, key) {
			const value: unknown = Reflect.get(target, key);
			if (typeof value !== "function") return value;
			return (...args: unknown[]) => {
				for (const arg of args) {
					for (const text of Array.isArray(arg) ? arg : [arg]) {
						if (typeof text === "string") asked(`${name}.${String(key)}(${text})`);
					}
				}
				return Reflect.apply(value, target, args);
			};
		},
	});
}

function service(m: M) {
	const asked: string[] = [];
	const note = (what: string): void => {
		asked.push(what);
	};
	const runtime = createFileRuntimeStore(m.data);
	const index = createFileSearchIndex(m.data);
	closers.push(
		() => runtime.close(),
		() => index.close(),
	);
	const ports: Ports = {
		content: watched("content", createFileContentStore(), note),
		git: watched("git", createGitReader({ env: { PATH: process.env.PATH ?? "" } }), note),
		home: watched("home", createHomeFolders({ env: {}, home: m.home }), note),
		backlog: watched("backlog", createBacklogReader(), note),
		bundle: watched("bundle", createBundleReader(), note),
		seals: createReviewSeals(m.data),
		registry: createFileRegistry(m.data),
		agents: createFileAgents(m.data),
		locks: createFileProjectLocks(m.data),
		runtime,
		index,
		clock: { now: () => new Date() },
		ids: { uuid: () => crypto.randomUUID() },
	};
	const shipfr = createShipfr(ports);
	const app = createServiceApp({
		api: shipfr,
		images: shipfr,
		token: "s3cret-token",
		port: () => PORT,
		status: () => ({}) as ServiceStatus,
		onStop: () => undefined,
		user: "dana",
		places: { dataFolder: m.data, home: m.home },
		network: { addresses: () => [HERE] },
		ownerCheck: async () => ({ kind: "owner" }) as const,
	});
	const send = async (
		who: "page" | "token",
		from: "lan" | "loopback",
		path: string,
		body?: unknown,
	) => {
		const base = from === "lan" ? LAN : LOOPBACK;
		const response = await app.request(
			`${base}${path}`,
			{
				method: body === undefined ? "GET" : "POST",
				headers: {
					"content-type": "application/json",
					...(who === "token"
						? { authorization: "Bearer s3cret-token" }
						: { origin: base, "sec-fetch-site": "same-origin" }),
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			},
			{ incoming: { socket: { remoteAddress: from === "lan" ? "192.168.1.30" : "127.0.0.1" } } },
		);
		return `${response.status} ${await response.text()}`;
	};
	return { send, asked };
}

function git(m: M, cwd: string, ...args: string[]): void {
	const config = ["-c", "user.name=t", "-c", "user.email=t@example.com", ...NO_GIT_MAINTENANCE];
	execFileSync("git", [...config, ...args], {
		cwd,
		env: { ...process.env, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
		stdio: "ignore",
	});
}

/** A registered project with a mounted document that shows an image outside its folder. */
async function registered(m: M): Promise<string> {
	const atlas = m.project("atlas");
	mkdirSync(join(atlas, "docs", "guide"), { recursive: true });
	writeFileSync(join(atlas, "docs", "guide", "spec.md"), "# Spec\n\n![flow](../flow.png)\n");
	writeFileSync(
		join(atlas, "docs", "flow.png"),
		Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
			"base64",
		),
	);
	for (const args of [
		["project", "add"],
		["doc", "mount", "docs"],
	]) {
		const run = await m.run(args, atlas);
		if (run.code !== 0) throw new Error(run.stdout + run.stderr);
	}
	return atlas;
}

/** What the API's reference says of an input (ADR 0035), as far as this test reads it. */
interface Schema {
	readonly type?: string;
	readonly enum?: readonly unknown[];
	readonly pattern?: string;
	readonly properties?: Readonly<Record<string, Schema>>;
	readonly required?: readonly string[];
	readonly items?: Schema;
	readonly anyOf?: readonly Schema[];
	readonly additionalProperties?: Schema | boolean;
}

/** The smallest input a schema takes, its project the registered one. */
function smallest(schema: Schema, key = ""): unknown {
	if (schema.enum !== undefined) return schema.enum[0];
	if (schema.anyOf?.[0] !== undefined) return smallest(schema.anyOf[0], key);
	if (schema.type === "object") {
		const names = [...(schema.required ?? [])];
		if (key === "scope") names.push("project");
		return Object.fromEntries(
			names.map((name) => [name, smallest(schema.properties?.[name] ?? {}, name)]),
		);
	}
	if (schema.type === "array") return [];
	if (schema.type === "boolean") return false;
	if (schema.type === "number" || schema.type === "integer") return 1;
	return key === "project" ? "ATL" : key === "cwd" ? "/" : key === "ref" ? "ATL-42" : "x";
}

/** `schema`'s smallest input again for each text in it, that text now `value`; each with the text's name. */
function* withText(schema: Schema, value: string, key = ""): Generator<[string, unknown]> {
	if (schema.enum !== undefined || schema.pattern !== undefined) return;
	if (schema.anyOf !== undefined) {
		for (const option of schema.anyOf) yield* withText(option, value, key);
	} else if (schema.type === "object") {
		const whole = smallest(schema, key) as Record<string, unknown>;
		for (const [name, property] of Object.entries(schema.properties ?? {})) {
			for (const [at, item] of withText(property, value, name)) {
				yield [`${name}${at === "" ? "" : `.${at}`}`, { ...whole, [name]: item }];
			}
		}
		if (typeof schema.additionalProperties === "object") yield ["{}", { [value]: value }];
	} else if (schema.type === "array") {
		for (const [at, item] of withText(schema.items ?? {}, value, key)) yield [`[]${at}`, [item]];
	} else if (schema.type === "string") yield ["", value];
}

/** `schema`'s smallest input again for each field with fixed words, that field now `value`; each with its name. */
function* inWords(schema: Schema, value: string, key = ""): Generator<[string, unknown]> {
	if (schema.enum !== undefined) yield ["", value];
	else if (schema.anyOf !== undefined) {
		for (const option of schema.anyOf) yield* inWords(option, value, key);
	} else if (schema.type === "object") {
		const whole = smallest(schema, key) as Record<string, unknown>;
		for (const [name, property] of Object.entries(schema.properties ?? {})) {
			for (const [at, item] of inWords(property, value, name)) {
				yield [`${name}${at === "" ? "" : `.${at}`}`, { ...whole, [name]: item }];
			}
		}
	} else if (schema.type === "array") {
		for (const [at, item] of inWords(schema.items ?? {}, value, key)) yield [`[]${at}`, [item]];
	}
}

/** Each field a method may be sent that takes fixed words or holds a field that does: with each word, or its smallest. */
function* optionalWords(schema: Schema): Generator<Record<string, unknown>> {
	for (const [name, property] of Object.entries(schema.properties ?? {})) {
		if (schema.required?.includes(name) === true) continue;
		if (inWords(property, "").next().done === true) continue;
		if (property.enum !== undefined) for (const word of property.enum) yield { [name]: word };
		else if (property.type === "array") yield { [name]: [smallest(property.items ?? {})] };
		else yield { [name]: smallest(property, name) };
	}
}

/** What the walks read of the API's reference. */
interface Reference {
	readonly paths: Readonly<
		Record<
			string,
			{
				readonly post?: {
					readonly requestBody?: { readonly content: Record<string, { readonly schema: Schema }> };
				};
			}
		>
	>;
}

/** Every method that takes an input, with its route and what the reference says of the input. */
async function methods(
	send: ReturnType<typeof service>["send"],
): Promise<[string, string, Schema][]> {
	const answer = await send("token", "loopback", OPENAPI_ROUTE);
	const { paths } = JSON.parse(answer.replace(/^200 /, "")) as Reference;
	return Object.entries(API_ROUTES).flatMap(([method, route]) => {
		const schema = paths[route]?.post?.requestBody?.content["application/json"]?.schema;
		return schema === undefined ? [] : [[method, route, schema]];
	});
}

/** A word no folder, project or record here has: alone, and in a path of each kind. */
const MARK = "zq9mark";
/** The mark in a path or alone, not in a name ShipFR made from a title (`ATL-50-zq9mark-share.md`). */
const NAMED = /(?:^|[/\\(])zq9mark/i;

describe("a call from another machine", () => {
	it.each([
		["a share", `\\\\${MARK}\\share`],
		["a folder", `/${MARK}/share`],
		["a climb", `docs/../../${MARK}`],
		["a word", MARK],
	])("makes no file or Git read of %s it names, in any text of any method", async (_, value) => {
		const m = machine();
		await registered(m);
		const { send, asked } = service(m);
		const reference = JSON.parse(
			(await send("token", "loopback", OPENAPI_ROUTE)).replace(/^200 /, ""),
		) as {
			readonly paths: Readonly<
				Record<
					string,
					{
						readonly post?: {
							readonly requestBody?: {
								readonly content: Record<string, { readonly schema: Schema }>;
							};
						};
					}
				>
			>;
		};
		const opened: string[] = [];
		let sent = 0;
		for (const [method, route] of Object.entries(API_ROUTES)) {
			const schema = reference.paths[route]?.post?.requestBody?.content["application/json"]?.schema;
			if (schema === undefined) continue;
			for (const [field, input] of withText(schema, value)) {
				asked.length = 0;
				await send("token", "lan", route, input);
				sent += 1;
				// A word alone may be a document's name in the project, never a folder's from the caller's.
				const reads = asked.filter(
					(what) =>
						NAMED.test(what) && (value !== MARK || what.startsWith("content.resolveDirectory")),
				);
				if (reads.length > 0) opened.push(`${method} ${field}: ${reads.join(" ")}`);
			}
		}
		expect(opened).toStrictEqual([]);
		// The walk reached the methods' fields: far fewer means it no longer reads the reference.
		expect(sent).toBeGreaterThan(400);
	});

	// SHIP-561: a field with fixed words is judged by its schema. SHIP-515's walk above sends no place there, and no
	// optional one at all.
	it("takes no place in a field with fixed words, of any method", async () => {
		const m = machine();
		await registered(m);
		const { send, asked } = service(m);
		const wrong: string[] = [];
		let sent = 0;
		for (const [method, route, schema] of await methods(send)) {
			for (const value of [
				`\\\\${MARK}\\share`,
				`C:\\${MARK}`,
				`/${MARK}/share`,
				`docs/../../${MARK}`,
				`${MARK}/NUL`,
			]) {
				for (const [field, input] of inWords(schema, value)) {
					asked.length = 0;
					const answer = await send("token", "lan", route, input);
					sent += 1;
					const reads = asked.filter((what) => NAMED.test(what));
					if (reads.length > 0 || !/^4\d\d /.test(answer)) {
						wrong.push(`${method} ${field}: ${reads.join(" ")} ${answer.slice(0, 200)}`);
					}
				}
			}
		}
		expect(wrong).toStrictEqual([]);
		// The walk reached them: far fewer means it no longer reads the reference.
		expect(sent).toBeGreaterThan(200);
	});

	it.each([
		["a share", `\\\\${MARK}\\share`],
		["a climb", `docs/../../${MARK}`],
	])("makes no file or Git read of %s beside each optional fixed word", async (_, value) => {
		const m = machine();
		await registered(m);
		const { send, asked } = service(m);
		const opened: string[] = [];
		let sent = 0;
		for (const [method, route, schema] of await methods(send)) {
			for (const fixed of optionalWords(schema)) {
				for (const [field, input] of withText(schema, value)) {
					asked.length = 0;
					await send("token", "lan", route, { ...(input as object), ...fixed });
					sent += 1;
					const reads = asked.filter((what) => NAMED.test(what));
					if (reads.length > 0) {
						opened.push(`${method} ${field} beside ${JSON.stringify(fixed)}: ${reads.join(" ")}`);
					}
				}
			}
		}
		expect(opened).toStrictEqual([]);
		expect(sent).toBeGreaterThan(200);
	});

	it.each(["page", "token"] as const)(
		"is answered the same, as a %s, whichever folder it names",
		async (who) => {
			const m = machine();
			const atlas = await registered(m);
			const plain = m.folder("plain");
			const closed = m.folder("closed");
			const repository = m.folder("client");
			git(m, repository, "init", "-q", "-b", "main");
			git(m, repository, "commit", "-qm", "start", "--allow-empty");
			const unregistered = m.folder("private");
			cpSync(join(atlas, ".shipfr"), join(unregistered, ".shipfr"), { recursive: true });
			writeFileSync(
				join(unregistered, ".shipfr", "project.md"),
				'---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-0000000000aa"\nkey: "PRV"\nname: "Private"\n---\n',
			);
			const gone = m.folder("gone");
			cpSync(unregistered, gone, { recursive: true });
			writeFileSync(
				join(gone, ".shipfr", "project.md"),
				'---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-0000000000bb"\nkey: "GON"\nname: "Gone"\n---\n',
			);
			expect((await m.run(["project", "add"], gone)).code).toBe(0);
			rmSync(gone, { recursive: true });
			chmodSync(closed, 0);
			closers.push(() => chmodSync(closed, 0o755));
			const { send } = service(m);
			const folders = [
				join(m.home, "missing"),
				plain,
				closed,
				repository,
				unregistered,
				gone,
				atlas,
				join(atlas, "docs"),
				"/",
				".",
				"~",
				"HOME",
				"019b3fa1-2ce8-7000-8000-0000000000cc",
			];
			const title = "From the network";
			const calls: Record<string, (folder: string) => Promise<string>> = {
				"a folder alone": (cwd) => send(who, "lan", API_ROUTES.showProject, { cwd }),
				"a folder's issues": (cwd) => send(who, "lan", API_ROUTES.listIssues, { scope: { cwd } }),
				"a folder's home": (cwd) => send(who, "lan", API_ROUTES.projectHome, { scope: { cwd } }),
				"a folder's search": (cwd) =>
					send(who, "lan", API_ROUTES.search, { scope: { cwd }, query: "sign" }),
				"a folder's activity": (cwd) =>
					send(who, "lan", API_ROUTES.listActivity, { scope: { cwd } }),
				"an issue in a folder": (cwd) =>
					send(who, "lan", API_ROUTES.createIssue, { scope: { cwd }, title }),
				"a project": (project) => send(who, "lan", API_ROUTES.showProject, { cwd: "/", project }),
				"an issue in a project": (project) =>
					send(who, "lan", API_ROUTES.createIssue, { scope: { cwd: "/", project }, title }),
				"a project to archive": (ref) =>
					send(who, "lan", API_ROUTES.archiveProject, { cwd: "/", ref }),
				"a bulk edit": (project) =>
					send(who, "lan", API_ROUTES.bulkEditIssues, {
						scope: { cwd: project },
						items: [{ ref: "42", project, expected_revision: REVISION }],
						change: { priority: "high" },
					}),
				"an image": (project) =>
					send(who, "lan", `${IMAGE_ROUTE}?${new URLSearchParams({ project, src: "a.png" })}`),
			};
			for (const [name, call] of Object.entries(calls)) {
				const answers = new Set<string>();
				for (const folder of folders) answers.add(await call(folder));
				expect([...answers], name).toHaveLength(1);
				const [answer] = [...answers];
				expect(answer, name).toContain("not_found.project");
				expect(answer, name).not.toContain(m.root);
			}
		},
	);

	it("still reaches a project by key or UID, and an image beside the document's folder", async () => {
		const m = machine();
		const atlas = await registered(m);
		const { send, asked } = service(m);
		const shown = await send("page", "lan", API_ROUTES.showProject, { cwd: atlas, project: "atl" });
		expect(shown).toMatch(/^200 .*"key":"ATL"/);
		const uid = /"uid":"([^"]+)"/.exec(shown)?.[1] ?? "";
		expect(
			await send("page", "lan", API_ROUTES.listIssues, { scope: { cwd: "/", project: uid } }),
		).toMatch(/^200 .*ATL-42/);
		const image = (src: string) =>
			send(
				"page",
				"lan",
				`${IMAGE_ROUTE}?${new URLSearchParams({ project: "ATL", src, document: "docs/guide/spec.md" })}`,
			);
		expect(await image("../flow.png")).toMatch(/^200 /);
		expect(await image("%2e%2e/flow.png")).toMatch(/^200 /);
		// Out of the project, however the `..` is written: refused before any file is looked for.
		for (const src of [
			"../../../flow.png",
			"%2e%2e/%2e%2e/%2E%2E/flow.png",
			"..\\flow.png",
			"..%5cflow.png",
			"..%2f..%2f..%2fflow.png",
			".. /flow.png",
		]) {
			asked.length = 0;
			expect(await image(src), src).toMatch(/^4\d\d /);
			expect(
				asked.filter((what) => what.includes("flow")),
				src,
			).toStrictEqual([]);
		}
	});
});

describe("a call from this machine, with the network setting on", () => {
	it("still finds a project by its folder", async () => {
		const m = machine();
		const atlas = await registered(m);
		const { send } = service(m);
		for (const input of [
			{ cwd: atlas },
			{ cwd: "/", project: atlas },
			{ cwd: m.home, project: "dev/atlas" },
		]) {
			expect(await send("token", "loopback", API_ROUTES.showProject, input)).toMatch(
				/^200 .*"key":"ATL"/,
			);
		}
	});
});
