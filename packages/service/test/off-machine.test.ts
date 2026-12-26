import { API_ROUTES, IMAGE_ROUTE, type Outcome, type ShipfrApi } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { createServiceApp } from "../src/index.ts";
import { fieldKind, fromOffMachine, leadsOut } from "../src/off-machine.ts";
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
