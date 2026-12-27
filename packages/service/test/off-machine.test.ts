import { API_ROUTES, IMAGE_ROUTE, type Outcome, type ShipfrApi } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createServiceApp } from "../src/index.ts";
import {
	fieldKind,
	fixedWords,
	fixedWordsOf,
	fromOffMachine,
	leadsOut,
} from "../src/off-machine.ts";
import { INPUT_SCHEMAS } from "../src/schemas.ts";

// ADR 0022: with the network setting on, a call from another machine names its project by key or UID, and no place on
// this machine. The service judges it by its text, before core is asked anything. What core then opens is
// apps/shipfr/test/off-machine.test.ts's.

type Method = keyof ShipfrApi;
const METHODS = Object.keys(INPUT_SCHEMAS) as Method[];

interface Def {
	readonly type: string;
	readonly innerType?: z.ZodType;
	readonly shape?: Record<string, z.ZodType>;
	readonly element?: z.ZodType;
	readonly options?: readonly z.ZodType[];
	readonly keyType?: z.ZodType;
	readonly valueType?: z.ZodType;
}

/** Every text field of a schema, as `fieldKind` names it, and each `checkout`, the one yes or no that reads a folder. */
function fieldsOf(schema: z.ZodType, at = ""): string[] {
	const def = schema._zod.def as unknown as Def;
	if (def.innerType !== undefined) return fieldsOf(def.innerType, at);
	if (def.shape !== undefined) {
		return Object.entries(def.shape).flatMap(([key, value]) =>
			fieldsOf(value, at === "" ? key : `${at}.${key}`),
		);
	}
	if (def.element !== undefined) return fieldsOf(def.element, `${at}[]`);
	if (def.options !== undefined) return def.options.flatMap((option) => fieldsOf(option, at));
	if (def.keyType !== undefined && def.valueType !== undefined) {
		return [...fieldsOf(def.keyType, `${at}{}`), ...fieldsOf(def.valueType, `${at}{}`)];
	}
	return def.type === "string" || at === "checkout" ? [at] : [];
}

describe("what happens to a field another machine sends", () => {
	it("is said for every field of every method", () => {
		const unsaid = METHODS.flatMap((method) =>
			fieldsOf(INPUT_SCHEMAS[method])
				.filter((field) => fieldKind(method, field) === undefined)
				.map((field) => `${method}.${field}`),
		);
		expect(
			unsaid,
			"say in packages/service/src/off-machine.ts whether each is a path, and which",
		).toStrictEqual([]);
	});

	it("is never text for a field named like a path, but for the names this test knows", () => {
		const PATHLIKE =
			/(?:^|[._])(?:cwd|path|paths|folder|file|files|dir|root|into|output|from|src|document|documents|backup|bundle|landing|exclude|checkout|worktree|artifact)(?:\[\]|$)/;
		const texts = METHODS.flatMap((method) =>
			fieldsOf(INPUT_SCHEMAS[method])
				.filter((field) => PATHLIKE.test(field) && fieldKind(method, field) === "text")
				.map((field) => `${method}.${field}`),
		);
		expect([...new Set(texts)].sort()).toStrictEqual([
			"claimIssue.workspace.worktree",
			"createProject.folder",
			"editIssue.remove_documents[]",
			"nextIssue.workspace.worktree",
			"postHandoff.workspace.worktree",
			"postProgress.workspace.worktree",
			"renewClaim.workspace.worktree",
			"restoreBackup.folder",
			"startExecution.workspace.worktree",
		]);
	});

	it("refuses a field no table names", () => {
		expect(
			fromOffMachine("showIssue", { scope: { cwd: "/" }, ref: "ATL-1", new_one: "x" }),
		).toEqual({
			ok: false,
			refused: "place",
			field: "new_one",
		});
		expect(fieldKind("showIssue", "constructor")).toBeUndefined();
	});
});

describe("leadsOut", () => {
	it.each([
		"/etc",
		"//host/share",
		"\\\\host\\share",
		"\\\\?\\C:\\x",
		"C:\\x",
		"c:/x",
		"C:x",
		"docs\\x.md",
		"..",
		"../x.md",
		"docs/../../x.md",
		"docs/.. /x.md",
		"docs/..",
		"NUL",
		"docs/con.md",
		"docs/Aux .txt",
		"docs/com1:x",
		"docs/LPT².log/x",
		"conin$",
	])("is true for %j", (path) => {
		expect(leadsOut(path)).toBe(true);
	});

	it.each([
		"docs/spec.md",
		".",
		"",
		"docs/a..b.md",
		"docs/...md",
		"docs/console.md",
		"docs/com10.md",
		"docs/nullable.md",
		"docs/Ünïcode name.md",
		"**/*.tmp",
	])("is false for %j", (path) => {
		expect(leadsOut(path)).toBe(false);
	});
});

const TOKEN = "s3cret-token";
const PORT = 4321;
const LAN = `http://192.168.1.20:${PORT}`;
const LOOPBACK = `http://127.0.0.1:${PORT}`;
const PEER = "192.168.1.30";
const author = { actor: "agent-1", via: "cli" };
const holder = { actor: "agent-1", token: "t", via: "cli" };

function setup(options: { readonly network?: boolean } = {}) {
	const calls: [string, unknown][] = [];
	const answer =
		(name: string) =>
		async (input: unknown): Promise<Outcome<unknown>> => {
			calls.push([name, input]);
			return { ok: true, value: name, warnings: [] };
		};
	const api = Object.fromEntries(
		METHODS.map((name) => [name, answer(name)]),
	) as unknown as ShipfrApi;
	const app = createServiceApp({
		api,
		images: {
			readImage: async (input) => {
				calls.push(["readImage", input]);
				return { ok: false, error: { code: "not_found.image", message: "no" } };
			},
		},
		token: TOKEN,
		port: () => PORT,
		status: () => {
			throw new Error("unused");
		},
		onStop: () => undefined,
		user: "dana",
		ownerCheck: async () => ({ kind: "owner" }) as const,
		...(options.network === false ? {} : { network: { addresses: () => ["192.168.1.20"] } }),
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
						? { authorization: `Bearer ${TOKEN}` }
						: { origin: base, "sec-fetch-site": "same-origin" }),
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			},
			{ incoming: { socket: { remoteAddress: from === "lan" ? PEER : "127.0.0.1" } } },
		);
		return { status: response.status, body: await response.text() };
	};
	return { calls, send };
}

describe.each(["page", "token"] as const)("a %s on another machine", (who) => {
	it("has no folder here: core is never told the one it sends", async () => {
		const { calls, send } = setup();
		await send(who, "lan", API_ROUTES.showIssue, {
			scope: { cwd: "/home/dana", project: "ATL" },
			ref: "ATL-1",
		});
		await send(who, "lan", API_ROUTES.showProject, { cwd: "\\\\host\\share" });
		expect(calls).toStrictEqual([
			["showIssue", { scope: { cwd: "", project: "ATL" }, ref: "ATL-1" }],
			["showProject", { cwd: "" }],
		]);
	});

	it("is refused a path that leads out of the project, with the field and never the path", async () => {
		const { calls, send } = setup();
		const scope = { cwd: "/", project: "ATL" };
		for (const [method, input, field] of [
			["showDoc", { scope, path: "\\\\host\\share\\x.md" }, "path"],
			["renameDoc", { scope, from: "docs/a.md", to: "../host.md" }, "to"],
			["createIssue", { scope, title: "T", documents: ["docs/a.md", "/host"] }, "documents[]"],
			["showImage", { scope, src: "\\\\host\\share\\a.png" }, "src"],
			["showImage", { scope, src: "a.png", document: "C:\\host" }, "document"],
		] as const) {
			const answered = await send(who, "lan", API_ROUTES[method], input);
			expect(answered.status, method).toBe(400);
			expect(JSON.parse(answered.body).error.details).toStrictEqual({ field, reason: "path" });
			expect(answered.body).not.toContain("host");
		}
		expect(calls).toStrictEqual([]);
	});

	it("may edit an issue's description, which is text wherever it is sent from (SHIP-427)", async () => {
		const { calls, send } = setup();
		const edit = {
			ref: "ATL-1",
			expected_revision: "sha256:abc",
			description: "See /etc/hosts\n\n../x",
		};
		const answered = await send(who, "lan", API_ROUTES.editIssue, {
			scope: { cwd: "/home/dana", project: "ATL" },
			...edit,
		});
		expect(answered.status).toBe(200);
		expect(calls).toStrictEqual([
			[
				"editIssue",
				{
					scope: { cwd: "", project: "ATL" },
					...edit,
					...(who === "page" ? { via: "web", actor: "dana" } : {}),
				},
			],
		]);
	});

	it("may comment on an issue, whose text is no place wherever it is sent from (SHIP-428)", async () => {
		const { calls, send } = setup();
		const comment = { ref: "ATL-1", body: "See /etc/hosts\n\n../x", idempotency_key: "k-1" };
		const answered = await send(who, "lan", API_ROUTES.addComment, {
			scope: { cwd: "/home/dana", project: "ATL" },
			...comment,
			...(who === "page" ? {} : { author: { actor: "ship-cl", via: "cli" } }),
		});
		expect(answered.status, answered.body).toBe(200);
		expect(calls).toStrictEqual([
			[
				"addComment",
				{
					scope: { cwd: "", project: "ATL" },
					...comment,
					author: who === "page" ? { actor: "dana", via: "web" } : { actor: "ship-cl", via: "cli" },
				},
			],
		]);
	});

	it("is refused the same through the image route, which keeps an address that climbs inside the project", async () => {
		const { calls, send } = setup();
		const image = (query: Record<string, string>) =>
			send(who, "lan", `${IMAGE_ROUTE}?${new URLSearchParams(query)}`);
		for (const query of [
			{ project: "ATL", src: "//host/share/a.png" },
			{ project: "ATL", src: "a/%5c%5chost/a.png" },
			{ project: "ATL", src: "NUL.png" },
			{ project: "ATL", src: "a.png", document: "../host.md" },
		]) {
			expect(await image(query)).toMatchObject({ status: 400 });
		}
		expect(calls).toStrictEqual([]);
		await image({ project: "ATL", src: "../img/a%20b.png", document: "docs/spec.md" });
		expect(calls).toStrictEqual([
			[
				"readImage",
				{
					scope: { cwd: "", project: "ATL" },
					src: "../img/a%20b.png",
					document: "docs/spec.md",
				},
			],
		]);
	});
});

describe("a program with the token on another machine", () => {
	it("is refused every call that names a folder of this machine", async () => {
		const { calls, send } = setup();
		const scope = { cwd: "/", project: "ATL" };
		for (const [method, input, field] of [
			["addProject", { cwd: "/" }, "cwd"],
			["setHome", { cwd: "/", path: "x" }, "cwd"],
			["bindRepository", { cwd: "/", project: "ATL" }, "cwd"],
			["importBacklog", { scope, folder: "x", mode: "dry_run" }, "folder"],
			["submitIssue", { scope, ref: "ATL-1", summary: "S", holder, folder: "/x" }, "folder"],
			["startExecution", { scope, ref: "ATL-1", holder, folder: "/x" }, "folder"],
			["addGitLink", { scope, ref: "ATL-1", checkout: true, author }, "checkout"],
		] as const) {
			const answered = await send("token", "lan", API_ROUTES[method], input);
			expect(answered, method).toMatchObject({ status: 403 });
			const { error } = JSON.parse(answered.body);
			expect(error.code).toBe("service.refused");
			expect(error.details).toStrictEqual({ reason: "local_only" });
			expect(error.message).toContain(`\`${field}\``);
		}
		expect(calls).toStrictEqual([]);
	});
});

describe("a call from this machine", () => {
	it.each([true, false])("is told nothing new, with the network setting %s", async (network) => {
		const { calls, send } = setup({ network });
		const scope = { cwd: "/home/dana", project: "../atlas" };
		const inputs = [
			["showIssue", { scope, ref: "ATL-1" }],
			["showDoc", { scope, path: "../x.md" }],
			["addProject", { cwd: "/home/dana", path: "C:\\x" }],
			["startExecution", { scope, ref: "ATL-1", holder, folder: "/home/dana/x" }],
		] as const;
		for (const [method, input] of inputs) {
			await send("token", "loopback", API_ROUTES[method], input);
		}
		expect(calls).toStrictEqual(inputs);
	});
});

// SHIP-561: a field with fixed words (an outcome, a kind) needs no table: its schema takes nothing else.

interface Field {
	readonly name: string;
	readonly type: "text" | "words" | "boolean" | "number" | "null";
	readonly words: readonly string[];
}

/** Every field of a schema that holds a value, of any type; a type this test doesn't know fails it. */
function everyField(schema: z.ZodType, at = ""): Field[] {
	const def = schema._zod.def as unknown as Def & { entries?: Readonly<Record<string, string>> };
	const field = (type: Field["type"], words: readonly string[] = []) => [{ name: at, type, words }];
	switch (def.type) {
		case "optional":
		case "nullable":
		case "readonly":
			return everyField(def.innerType as z.ZodType, at);
		case "object":
			return Object.entries(def.shape ?? {}).flatMap(([key, value]) =>
				everyField(value, at === "" ? key : `${at}.${key}`),
			);
		case "array":
			return everyField(def.element as z.ZodType, `${at}[]`);
		case "union":
			return (def.options ?? []).flatMap((option) => everyField(option, at));
		case "record":
			return [def.keyType, def.valueType].flatMap((part) =>
				everyField(part as z.ZodType, `${at}{}`),
			);
		case "string":
			return field("text");
		case "enum":
			return field("words", Object.values(def.entries ?? {}));
		case "boolean":
		case "number":
		case "null":
			return field(def.type);
		default:
			throw new Error(
				`${at} is a ${def.type}: say in off-machine.ts and here what it may hold from another machine`,
			);
	}
}

const FIELDS = METHODS.flatMap((method) =>
	everyField(INPUT_SCHEMAS[method]).map((field) => ({ method, ...field })),
);
const WORDS = FIELDS.filter((field) => field.type === "words");
const namesOf = (type: Field["type"]): string[] =>
	[...new Set(FIELDS.filter((field) => field.type === type).map((field) => field.name))].sort();

/** `value` at a field's place in an input: `criteria.section` is `{ criteria: { section: value } }`. */
function inputWith(field: string, value: string): unknown {
	return field.split(".").reduceRight<unknown>((inner, key) => {
		const held = key.endsWith("[]") ? [inner] : inner;
		return { [key.replace("[]", "")]: held };
	}, value);
}

const PLACES = [
	"/etc",
	"//host/share",
	"\\\\host\\share",
	"C:\\x",
	"C:x",
	"..",
	"../x.md",
	"docs/../../x.md",
	"NUL",
	"docs/con.md",
	"host",
];

describe("a field with fixed words", () => {
	it("passes with each of its words, none of which names a place, in every method", () => {
		expect(WORDS.length).toBeGreaterThan(40);
		const refused = WORDS.flatMap(({ method, name, words }) =>
			words
				.filter((word) => {
					const input = inputWith(name, word);
					const judged = fromOffMachine(method, input);
					return !judged.ok || JSON.stringify(judged.input) !== JSON.stringify(input);
				})
				.map((word) => `${method}.${name}: ${word}`),
		);
		expect(refused).toStrictEqual([]);
		const words = new Set(WORDS.flatMap((field) => field.words));
		expect(
			[...words].filter((word) => leadsOut(word) || !/^[a-z]+(?:[._][a-z]+)*$/.test(word)),
			"a fixed word that could be read as a path",
		).toStrictEqual([]);
	});

	it("is refused with anything else, a place above all", () => {
		const passed = WORDS.filter(
			({ method, name }) => fieldKind(method, name) === undefined,
		).flatMap(({ method, name }) =>
			PLACES.filter((place) => fromOffMachine(method, inputWith(name, place)).ok).map(
				(place) => `${method}.${name}: ${place}`,
			),
		);
		expect(passed).toStrictEqual([]);
	});

	it("is only one whose schema takes no free text there, of a type the guard knows", () => {
		const outcome = z.enum(["passed", "failed"]);
		const words = fixedWordsOf(
			z.strictObject({
				outcome: outcome.nullable().exactOptional(),
				kind: z.array(outcome).readonly(),
				either: z.union([outcome, z.array(outcome)]),
				free: z.string(),
				mixed: z.union([outcome, z.string()]),
				unknown: z.union([outcome, z.unknown()]),
				mapped: z.record(z.string(), outcome),
			}),
		);
		expect([...words.keys()].sort()).toStrictEqual(["either", "either[]", "kind[]", "outcome"]);
		expect(words.get("outcome")).toStrictEqual(new Set(["passed", "failed"]));
		expect(fixedWords("showIssue", "constructor")).toBeUndefined();
		expect(fixedWords("showIssue", "ref")).toBeUndefined();
	});
});

describe("a yes or no, or a number", () => {
	// Neither can name a place, but a yes can ask for one the caller is in, as `checkout: true` does. Before a new one is
	// added here: does it make ShipFR look at a place of the caller's? Then it is a `place` in off-machine.ts.
	it("is one this test knows", () => {
		expect(namesOf("boolean")).toStrictEqual([
			"accept_differences",
			"all",
			"allow_broken",
			"allow_secret",
			"archived",
			"blocked",
			"check",
			"checkout",
			"claim",
			"claimed",
			"completed",
			"dry_run",
			"evidence",
			"executions",
			"facets",
			"keep_claim",
			"keep_status",
			"leave_out",
			"links",
			"live",
			"local",
			"no_remote",
			"observed",
			"problems",
			"query.blocked",
			"query.claimed",
			"regenerate_notes",
			"removed",
			"review",
			"review_key",
			"start",
			"task_item.checked",
		]);
		expect(namesOf("number")).toStrictEqual([
			"budget_bytes",
			"estimate.value",
			"heading_line",
			"lease_minutes",
			"limit",
			"offset",
			"older_than_days",
			"task_item.line",
			"value",
		]);
	});
});

describe.each(["page", "token"] as const)(
	"the board's own calls, as a %s on another machine",
	(who) => {
		const scope = { cwd: "/", project: "ATL" };
		const asked = { cwd: "", project: "ATL" };
		// The service names the machine's user for a page; a token's review says it is a person's, from a terminal.
		const web = { actor: "dana", via: "web" };
		const person = { actor: "dana", via: who === "page" ? "web" : "terminal" };
		const calls = [
			[
				"approve a plan",
				"reviewPlan",
				{ ref: "ATL-1", decision: "approved", plan_revision: "r", author: person },
			],
			[
				"record an observation",
				"addEvidence",
				{ ref: "ATL-1", criteria: ["AC-1"], outcome: "passed", source: "Opened it" },
			],
			["withdraw a control", "ackControl", { id: "ATL-1-e1-c1", outcome: "withdrawn" }],
			["drag an issue", "rankIssue", { ref: "ATL-1", to: "before", anchor: "ATL-2" }],
			["drag a milestone", "rankMilestone", { ref: "m-1", to: "top" }],
			["search by kind", "search", { query: "x", kind: ["issue", "comment"], facets: true }],
			["filter Activity", "listActivity", { kind: ["issue.moved"], limit: 50 }],
			[
				"edit a criterion",
				"editIssue",
				{
					ref: "ATL-1",
					criteria: { section: "acceptance_criteria", action: "check", ids: ["AC-1"] },
				},
			],
			["link a branch", "addGitLink", { ref: "ATL-1", kind: "branch", branch: "b", author: web }],
			["mark it merged", "addGitLink", { ref: "ATL-1", link: "g", state: "merged", author: web }],
			[
				"save a view",
				"saveView",
				{ name: "Hot", sort: "priority", direction: "desc", layout: "board" },
			],
			[
				"change a view",
				"editView",
				{ ref: "view-1", sort: "title", direction: null, layout: "list", expected_revision: "r" },
			],
			["sort a list", "listIssues", { sort: "priority", direction: "asc" }],
			["share an issue's context", "issueContext", { ref: "ATL-1", format: "markdown" }],
			["list the open requests", "listRequests", { state: ["pending"] }],
		] as const;

		it.each(calls)("%s", async (_what, method, input) => {
			const { calls: got, send } = setup();
			const answered = await send(who, "lan", API_ROUTES[method], { scope, ...input });
			expect(answered.status, answered.body).toBe(200);
			expect(got).toHaveLength(1);
			expect(got[0]?.[0]).toBe(method);
			expect(got[0]?.[1]).toMatchObject({ scope: asked, ...input });
		});
	},
);

describe("a program with the token on another machine, in a field with fixed words", () => {
	it("is refused a place there by the schema, before core", async () => {
		const { calls, send } = setup();
		const scope = { cwd: "/", project: "ATL" };
		const person = { actor: "dana", via: "terminal" };
		for (const place of PLACES) {
			for (const [method, input] of [
				["rankIssue", { scope, ref: "ATL-1", to: place }],
				["search", { scope, query: "x", kind: [place] }],
				[
					"reviewPlan",
					{ scope, ref: "ATL-1", decision: place, plan_revision: "r", author: person },
				],
			] as const) {
				expect(await send("token", "lan", API_ROUTES[method], input)).toMatchObject({
					status: 400,
				});
			}
		}
		expect(calls).toStrictEqual([]);
	});

	it("is still refused a folder beside one", async () => {
		const { calls, send } = setup();
		const scope = { cwd: "/", project: "ATL" };
		for (const [method, input] of [
			["importBacklog", { scope, folder: "x", mode: "dry_run" }],
			["importFile", { scope, file: "x", name: "n", reader: "csv", mode: "dry_run" }],
			["addProject", { cwd: "/", path: "x", copy: "attach" }],
			[
				"addGitLink",
				{ scope, ref: "ATL-1", kind: "commit", commit: "abc1234", checkout: true, author },
			],
		] as const) {
			const answered = await send("token", "lan", API_ROUTES[method], input);
			expect(answered, `${method}: ${answered.body}`).toMatchObject({ status: 403 });
			expect(JSON.parse(answered.body).error.details).toStrictEqual({ reason: "local_only" });
		}
		expect(calls).toStrictEqual([]);
	});
});
