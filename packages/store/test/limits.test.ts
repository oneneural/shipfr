import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_LIMITS, type LimitName } from "@shipfr/contracts";
import { PortFailure } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import {
	createFileContentStore,
	createFileLimits,
	createFileRegistry,
	createServiceSettings,
	createSettingsFile,
} from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// Size limits (ADR 0033): `limits` in config.json, read by each reader and writer, and set under the registry lock.

const project = {
	uid: "019b3fa1-2ce8-7000-8000-000000000001",
	path: "/dev/p1",
	added_at: "2026-11-29T10:00:00Z",
};

const config = (data: string): unknown =>
	JSON.parse(readFileSync(join(data, "config.json"), "utf8"));

function writeConfig(data: string, value: unknown): void {
	writeFileSync(join(data, "config.json"), JSON.stringify(value));
}

async function failureOf(run: () => unknown): Promise<PortFailure> {
	try {
		await run();
	} catch (error) {
		if (error instanceof PortFailure) return error;
		throw error;
	}
	throw new Error("expected a PortFailure");
}

describe("limits in config.json (ADR 0033)", () => {
	it("reads every default, creating nothing, when there is no data folder or no `limits`", async () => {
		const data = join(tempFolder(), "data");
		expect(createFileLimits(data).current()).toStrictEqual(DEFAULT_LIMITS);
		expect(await createSettingsFile(data).read()).toStrictEqual({});
		expect(existsSync(data)).toBe(false);
	});

	it("sets one limit and unsets it, keeping every other key: projects, home, service, unknown keys", async () => {
		const data = tempFolder();
		const original = {
			schema_version: 1,
			home: "/Users/dana/ShipFR",
			preferences: { theme: "dark" },
			service: { port: 50445, later: "kept" },
			limits: { later_limit: 7 },
			projects: [project],
		};
		writeConfig(data, original);
		const settings = createSettingsFile(data);
		expect(await settings.setLimit("document_bytes", 2 * 1024 * 1024)).toStrictEqual({
			previous: {},
			next: { document_bytes: 2 * 1024 * 1024 },
		});
		expect(config(data)).toStrictEqual({
			...original,
			limits: { later_limit: 7, document_bytes: 2 * 1024 * 1024 },
		});
		expect(createFileLimits(data).current()).toStrictEqual({
			...DEFAULT_LIMITS,
			document_bytes: 2 * 1024 * 1024,
		});
		// The service's settings and the registry's entries keep `limits` too.
		await createServiceSettings(data).set({ network: true });
		expect(config(data)).toMatchObject({ limits: { document_bytes: 2 * 1024 * 1024 } });
		expect((await createFileRegistry(data).read()).entries).toHaveLength(1);

		expect(await settings.setLimit("document_bytes", null)).toStrictEqual({
			previous: { document_bytes: 2 * 1024 * 1024 },
			next: {},
		});
		expect(config(data)).toStrictEqual({
			...original,
			service: { port: 50445, later: "kept", network: true },
		});
	});

	it("removes a limit set back to its default, and `limits` once it is empty", async () => {
		const data = tempFolder();
		writeConfig(data, { schema_version: 1, projects: [] });
		const settings = createSettingsFile(data);
		await settings.setLimit("bulk_items", 5);
		expect(config(data)).toStrictEqual({
			schema_version: 1,
			projects: [],
			limits: { bulk_items: 5 },
		});
		await settings.setLimit("bulk_items", DEFAULT_LIMITS.bulk_items);
		expect(config(data)).toStrictEqual({ schema_version: 1, projects: [] });
	});

	it.each<[string, unknown]>([
		["a list", []],
		["a string", "big"],
		["a value out of range", { document_bytes: 4095 }],
		["a value above the bound", { bulk_items: 5001 }],
		["a fraction", { image_bytes: 65_536.5 }],
		["a string value", { import_bytes: "2MiB" }],
	])(
		"calls a registry with %s as `limits` store.registry_invalid, everywhere",
		async (_why, limits) => {
			const data = tempFolder();
			writeConfig(data, { schema_version: 1, projects: [], limits });
			const before = readFileSync(join(data, "config.json"));
			for (const failed of [
				await failureOf(() => createFileLimits(data).current()),
				await failureOf(() => createFileRegistry(data).read()),
				await failureOf(() => createSettingsFile(data).read()),
				await failureOf(() => createSettingsFile(data).setLimit("bulk_items", 5)),
			]) {
				expect(failed.error.code).toBe("store.registry_invalid");
			}
			expect(readFileSync(join(data, "config.json")).equals(before)).toBe(true);
		},
	);

	it("reads a change written by another process at the next call", () => {
		const data = tempFolder();
		const limits = createFileLimits(data);
		expect(limits.current().bulk_items).toBe(500);
		writeConfig(data, { schema_version: 1, limits: { bulk_items: 9 } });
		expect(limits.current().bulk_items).toBe(9);
		writeConfig(data, { schema_version: 1, limits: { bulk_items: 12 } });
		expect(limits.current().bulk_items).toBe(12);
	});
});

describe("the content store at a low document_bytes (ADR 0033)", () => {
	const ISSUE = [
		"---",
		"schema_version: 1",
		'uid: "019b3fa1-2ce8-7000-8000-000000000042"',
		'id: "ATL-1"',
		'project_uid: "019b3fa1-2ce8-7000-8000-000000000001"',
		'title: "One"',
		"status: todo",
		'created_at: "2026-11-29T10:05:00Z"',
		"---",
		"",
		"Body.",
		"",
	].join("\n");

	function setUp(documentBytes: number): {
		root: string;
		file: string;
		set: (name: LimitName, value: number) => void;
		store: ReturnType<typeof createFileContentStore>;
	} {
		const root = tempFolder();
		mkdirSync(join(root, ".shipfr", "issues"), { recursive: true });
		const file = join(root, ".shipfr", "issues", "ATL-1-one.md");
		writeFileSync(file, ISSUE);
		let limits = { ...DEFAULT_LIMITS, document_bytes: documentBytes };
		const store = createFileContentStore({ limits: { current: () => limits } });
		return {
			root,
			file,
			set: (name, value) => {
				limits = { ...limits, [name]: value };
			},
			store,
		};
	}

	it("refuses, writing nothing, an edit or a new file one byte over, and takes one at the limit", async () => {
		const { root, file, store } = setUp(4096);
		const body = (size: number): string => "x".repeat(size);
		const edit = (size: number, from: string) =>
			store.editIssueFields(root, "ATL-1-one.md", {
				fields: [],
				body: body(size),
				expectedRevision: revisionOf(new TextEncoder().encode(from)),
			});
		// A body of one byte, to learn what the rest of the file takes.
		expect((await edit(1, ISSUE)).kind).toBe("written");
		const small = readFileSync(file, "utf8");
		const fits = 4096 - Buffer.byteLength(small) + 1;
		const failed = await failureOf(() => edit(fits + 1, small));
		expect(failed.error).toMatchObject({
			code: "limit.exceeded",
			details: {
				limit: "document_bytes",
				max: 4096,
				size: 4097,
				path: ".shipfr/issues/ATL-1-one.md",
			},
			hint: "Raise it with shipfr settings set limits.document_bytes <size>.",
		});
		expect(readFileSync(file, "utf8")).toBe(small);
		expect(readdirSync(join(root, ".shipfr", "issues"))).toStrictEqual(["ATL-1-one.md"]);
		expect((await edit(fits, small)).kind).toBe("written");
		expect(readFileSync(file).length).toBe(4096);

		const created = await failureOf(() =>
			store.createIssueFile(root, "ATL-2-two.md", {
				fields: [
					{ key: "schema_version", value: 1 },
					{ key: "id", value: "ATL-2", quote: true },
				],
				body: body(4096),
			}),
		);
		expect(created.error.code).toBe("limit.exceeded");
		expect(existsSync(join(root, ".shipfr", "issues", "ATL-2-two.md"))).toBe(false);
	});

	it("skips a file over the limit as unreadable, naming the limit, and reads it once the limit is raised", async () => {
		const { root, file, set, store } = setUp(4096);
		const big = `${ISSUE}${"y".repeat(5000)}\n`;
		writeFileSync(file, big);
		const size = Buffer.byteLength(big);
		expect(await store.readIssueFile(root, "ATL-1-one.md")).toStrictEqual({
			kind: "unreadable",
			message: "it is larger than document_bytes (4,096 bytes)",
			limit: { limit: "document_bytes", max: 4096, size, path: ".shipfr/issues/ATL-1-one.md" },
		});
		// An edit of a file it won't read is refused, and the file stays as it is.
		const failed = await failureOf(() =>
			store.editIssueFields(root, "ATL-1-one.md", {
				fields: [{ key: "status", value: "done" }],
				expectedRevision: revisionOf(new TextEncoder().encode(big)),
			}),
		);
		expect(failed.error.code).toBe("limit.exceeded");
		expect(readFileSync(file, "utf8")).toBe(big);
		set("document_bytes", 8192);
		expect(await store.readIssueFile(root, "ATL-1-one.md")).toMatchObject({ kind: "read" });
	});
});
