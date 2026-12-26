import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { errorText, type RegistryEntry } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { spawns } from "../../../test/timeouts.ts";
import { createFileRegistry } from "../src/index.ts";
import { failing, type Step } from "./failing-ops.ts";
import { QUEUED_LOCK, queues } from "./queued.ts";
import { snapshot, tempFolder } from "./temp.ts";

const entry = (n: number): RegistryEntry => ({
	uid: `019b3fa1-2ce8-7000-8000-00000000000${n}`,
	path: `/dev/p${n}`,
	added_at: "2026-11-29T10:00:00Z",
});
const add = (e: RegistryEntry) => () => ({ kind: "add", entry: e }) as const;

describe("reading the registry", () => {
	it("is empty and creates nothing when the data folder doesn't exist", async () => {
		const root = tempFolder();
		const data = join(root, "data");
		const registry = createFileRegistry(data);
		expect(await registry.read()).toStrictEqual({ exists: false, entries: [] });
		expect(existsSync(data)).toBe(false);
		expect(registry.location).toStrictEqual({
			dataFolder: data,
			registryPath: join(data, "config.json"),
		});
	});

	it.each([
		["not JSON", "{"],
		["not an object", "[]"],
		["no schema_version", '{"projects":[]}'],
		["a newer schema_version", '{"schema_version":2,"projects":[]}'],
		["projects not a list", '{"schema_version":1,"projects":{}}'],
		["a bad entry", '{"schema_version":1,"projects":[{"uid":"x","path":"/a","added_at":"t"}]}'],
		[
			"a relative path",
			'{"schema_version":1,"projects":[{"uid":"019b3fa1-2ce8-7000-8000-000000000001","path":"a","added_at":"t"}]}',
		],
		[
			"a git value that is not an object",
			'{"schema_version":1,"projects":[{"uid":"019b3fa1-2ce8-7000-8000-000000000001","path":"/a","added_at":"t","git":"main"}]}',
		],
		[
			"bindings that are not a list",
			'{"schema_version":1,"projects":[{"uid":"019b3fa1-2ce8-7000-8000-000000000001","path":"/a","added_at":"t","bindings":{}}]}',
		],
		[
			"checkouts that are not a list",
			'{"schema_version":1,"projects":[{"uid":"019b3fa1-2ce8-7000-8000-000000000001","path":"/a","added_at":"t","checkouts":{}}]}',
		],
		[
			"a checkout with a relative path",
			'{"schema_version":1,"projects":[{"uid":"019b3fa1-2ce8-7000-8000-000000000001","path":"/a","added_at":"t","checkouts":[{"path":"c","added_at":"t"}]}]}',
		],
		[
			"a binding with a relative path",
			'{"schema_version":1,"projects":[{"uid":"019b3fa1-2ce8-7000-8000-000000000001","path":"/a","added_at":"t","bindings":[{"key":"code","common_dir":"/c/.git","path":"c"}]}]}',
		],
		[
			"an archived_at that is not a string",
			'{"schema_version":1,"projects":[{"uid":"019b3fa1-2ce8-7000-8000-000000000001","path":"/a","added_at":"t","archived_at":1}]}',
		],
	])("reports %s as registry_invalid and never overwrites it", async (_why, text) => {
		const data = tempFolder();
		writeFileSync(join(data, "config.json"), text);
		const before = snapshot(data);
		const registry = createFileRegistry(data);
		await expect(registry.read()).rejects.toMatchObject({
			error: { code: "store.registry_invalid" },
		});
		await expect(registry.update(add(entry(1)))).rejects.toMatchObject({
			error: { code: "store.registry_invalid" },
		});
		const after = snapshot(data);
		expect(after["./config.json"]).toBe(before["./config.json"]);
		expect(existsSync(join(data, "config.lock"))).toBe(false);
	});
});

describe("a registry with a Git answer ShipFR can't use (SHIP-492)", () => {
	const damaged = {
		...entry(1),
		note: "x",
		git: { common_dir: "--path-format=absolute", branch: "/dev/p1" },
	};
	const text = (projects: readonly unknown[]): string =>
		JSON.stringify({ schema_version: 1, home: "/h", projects });
	const written = (data: string) => JSON.parse(readFileSync(join(data, "config.json"), "utf8"));

	it.each([
		["an option in place of the folder", damaged.git],
		["a relative folder", { common_dir: ".git", branch: "refs/heads/main" }],
		["an empty branch", { common_dir: "/dev/p1/.git", branch: "" }],
		["a short branch", { common_dir: "/dev/p1/.git", branch: "main" }],
	])("reads %s as no Git record, and drops it at the next write", async (_name, git) => {
		const data = tempFolder();
		const before = text([{ ...damaged, git }, entry(2)]);
		writeFileSync(join(data, "config.json"), before);
		const registry = createFileRegistry(data);
		expect((await registry.read()).entries).toStrictEqual([entry(1), entry(2)]);
		expect(readFileSync(join(data, "config.json"), "utf8")).toBe(before);
		await registry.update(add(entry(3)));
		expect(written(data)).toStrictEqual({
			schema_version: 1,
			home: "/h",
			projects: [{ ...entry(1), note: "x" }, entry(2), entry(3)],
		});
	});

	it("reads a binding without a usable folder as none, so binding again repairs it", async () => {
		const data = tempFolder();
		const bad = { key: "code", common_dir: "--path-format=absolute", path: "/c" };
		const good = { key: "site", common_dir: "/s/.git", path: "/s" };
		writeFileSync(
			join(data, "config.json"),
			text([
				{ ...entry(1), bindings: [bad, good] },
				{ ...entry(2), bindings: [bad] },
			]),
		);
		const registry = createFileRegistry(data);
		expect((await registry.read()).entries).toStrictEqual([
			{ ...entry(1), bindings: [good] },
			entry(2),
		]);
		await registry.setHome("/i");
		expect(written(data)).toMatchObject({
			home: "/i",
			projects: [{ ...entry(1), bindings: [good] }, entry(2)],
		});
	});

	it("never writes what it can't read back", async () => {
		const data = tempFolder();
		const registry = createFileRegistry(data);
		await registry.update(add(entry(1)));
		const before = readFileSync(join(data, "config.json"), "utf8");
		const bad: readonly RegistryEntry[] = [
			{ ...entry(2), path: "relative" },
			{ ...entry(2), git: { common_dir: "--path-format=absolute", branch: "refs/heads/main" } },
			{ ...entry(2), git: { common_dir: "/dev/p2/.git", branch: "" } },
			{ ...entry(2), bindings: [{ key: "code", common_dir: ".git", path: "/c" }] },
		];
		for (const each of bad) {
			await expect(registry.update(add(each))).rejects.toMatchObject({
				error: { code: "internal" },
			});
			expect(readFileSync(join(data, "config.json"), "utf8")).toBe(before);
			expect(existsSync(join(data, "config.lock"))).toBe(false);
		}
	});
});

describe("a registry that isn't JSON", () => {
	it("keeps the parser's error as the cause, so a log line never quotes the file (ADR 0033)", async () => {
		const data = tempFolder();
		const quoted = ["gh", "p_", "Zx9".repeat(12)].join("");
		writeFileSync(join(data, "config.json"), `{"schema_version": 1, "projects": [${quoted}`);
		const failure = await createFileRegistry(data)
			.read()
			.then(
				() => undefined,
				(error: unknown) => error,
			);
		expect(failure).toMatchObject({ error: { code: "store.registry_invalid" } });
		expect((failure as Error).cause).toBeInstanceOf(SyntaxError);
		expect(errorText(failure)).toBe("(PortFailure, store.registry_invalid; SyntaxError)");
		// The person's message names the position, never the parser's quote of the text (review r2).
		const message = (failure as Error).message;
		expect(message).toContain("is not valid JSON at line 1, column 36.");
		expect(message).not.toContain(quoted.slice(0, 6));
	});
});

describe("updating the registry", () => {
	it("creates the data folder and config.json on the first add", async () => {
		const data = join(tempFolder(), "nested", "data");
		const registry = createFileRegistry(data);
		expect(await registry.update(add(entry(1)))).toStrictEqual({ kind: "add", entry: entry(1) });
		expect(JSON.parse(readFileSync(join(data, "config.json"), "utf8"))).toStrictEqual({
			schema_version: 1,
			projects: [entry(1)],
		});
		expect(await registry.read()).toStrictEqual({ exists: true, entries: [entry(1)] });
		expect(existsSync(join(data, "config.lock"))).toBe(false);
	});

	it("writes nothing when core keeps or refuses", async () => {
		const data = tempFolder();
		const registry = createFileRegistry(data);
		await registry.update(() => ({ kind: "keep", entry: entry(1) }));
		await registry.update(() => ({
			kind: "refuse",
			error: { code: "conflict.project_moved", message: "x" },
		}));
		expect(existsSync(join(data, "config.json"))).toBe(false);
	});

	it("hands core the current entries under the lock", async () => {
		const data = tempFolder();
		const registry = createFileRegistry(data);
		await registry.update(add(entry(1)));
		let seen: readonly RegistryEntry[] = [];
		await registry.update((current) => {
			seen = current.entries;
			expect(existsSync(join(data, "config.lock"))).toBe(true);
			return { kind: "keep", entry: entry(1) };
		});
		expect(seen).toStrictEqual([entry(1)]);
	});

	it("keeps keys it doesn't know", async () => {
		const data = tempFolder();
		writeFileSync(
			join(data, "config.json"),
			JSON.stringify({
				schema_version: 1,
				preferences: { theme: "dark" },
				projects: [{ ...entry(1), note: "x" }],
			}),
		);
		await createFileRegistry(data).update(add(entry(2)));
		expect(JSON.parse(readFileSync(join(data, "config.json"), "utf8"))).toStrictEqual({
			schema_version: 1,
			preferences: { theme: "dark" },
			projects: [{ ...entry(1), note: "x" }, entry(2)],
		});
	});

	it("keeps both of two concurrent adds", queues, async () => {
		const data = tempFolder();
		const queued = () => createFileRegistry(data, { lock: QUEUED_LOCK });
		await Promise.all([1, 2, 3, 4, 5].map((n) => queued().update(add(entry(n)))));
		const { entries } = await createFileRegistry(data).read();
		expect(entries.map((e) => e.uid).sort()).toStrictEqual(
			[1, 2, 3, 4, 5].map((n) => entry(n).uid),
		);
	});

	it("breaks a lock left by a process that is gone", spawns, async () => {
		const data = tempFolder();
		const dead = spawnSync(process.execPath, [
			"-e",
			"process.stdout.write(String(process.pid))",
		]).stdout.toString();
		writeFileSync(
			join(data, "config.lock"),
			JSON.stringify({
				pid: Number(dead),
				host: hostname(),
				created_at: "2026-11-29T10:00:00Z",
				token: "old",
			}),
		);
		await createFileRegistry(data).update(add(entry(1)));
		expect((await createFileRegistry(data).read()).entries).toStrictEqual([entry(1)]);
		expect(existsSync(join(data, "config.lock"))).toBe(false);
	});

	it.each([
		["a live process on this host", () => ({ pid: process.pid, host: hostname() })],
		["another host", () => ({ pid: 1, host: "elsewhere.invalid" })],
	])("waits for a lock held by %s, then reports store.locked", async (_who, holder) => {
		const data = tempFolder();
		const lock = join(data, "config.lock");
		const text = JSON.stringify({
			...holder(),
			created_at: "2026-11-29T10:00:00Z",
			token: "theirs",
		});
		writeFileSync(lock, text);
		const registry = createFileRegistry(data, { lock: { timeoutMs: 100, retryMs: 10 } });
		await expect(registry.update(add(entry(1)))).rejects.toMatchObject({
			error: { code: "store.locked" },
		});
		expect(readFileSync(lock, "utf8")).toBe(text);
		expect(existsSync(join(data, "config.json"))).toBe(false);
	});

	it("reports a data folder that can't be created as io.failure", async () => {
		const root = tempFolder();
		writeFileSync(join(root, "file"), "");
		await expect(
			createFileRegistry(join(root, "file", "data")).update(add(entry(1))),
		).rejects.toMatchObject({
			error: { code: "io.failure" },
		});
	});

	it("leaves no temporary files behind", async () => {
		const data = tempFolder();
		mkdirSync(data, { recursive: true });
		await createFileRegistry(data).update(add(entry(1)));
		await createFileRegistry(data).update(add(entry(2)));
		expect(Object.keys(snapshot(data)).sort()).toStrictEqual([".", "./config.json"]);
	});
});

describe("binding a registry entry (ADR 0016)", () => {
	it("reads the bindings, and sets only them, keeping unknown keys of the bindings it keeps and of the entry", async () => {
		const data = tempFolder();
		const kept = { key: "code", common_dir: "/c/.git", path: "/c", note: "mine" };
		writeFileSync(
			join(data, "config.json"),
			JSON.stringify({
				schema_version: 1,
				home: "/h",
				projects: [{ ...entry(1), note: "x", bindings: [kept] }, entry(2)],
			}),
		);
		const registry = createFileRegistry(data);
		const [read] = (await registry.read()).entries;
		expect(read?.bindings).toStrictEqual([{ key: "code", common_dir: "/c/.git", path: "/c" }]);
		const site = { key: "site", common_dir: "/s/.git", path: "/s" };
		await registry.update((current) => ({
			kind: "bind",
			entry: {
				...(current.entries[0] as RegistryEntry),
				bindings: [...((current.entries[0] as RegistryEntry).bindings ?? []), site],
			},
		}));
		expect(JSON.parse(readFileSync(join(data, "config.json"), "utf8"))).toStrictEqual({
			schema_version: 1,
			home: "/h",
			projects: [{ ...entry(1), note: "x", bindings: [kept, site] }, entry(2)],
		});
		await registry.update((current) => ({
			kind: "bind",
			entry: { ...(current.entries[0] as RegistryEntry), bindings: [] },
		}));
		expect(JSON.parse(readFileSync(join(data, "config.json"), "utf8"))).toStrictEqual({
			schema_version: 1,
			home: "/h",
			projects: [{ ...entry(1), note: "x" }, entry(2)],
		});
	});
});

describe("attached checkouts (ADR 0034)", () => {
	it("reads them sorted, and sets only them, keeping unknown keys of the checkouts it keeps and of the entry", async () => {
		const data = tempFolder();
		const kept = { path: "/c/two", added_at: "2026-11-01T09:00:00Z", note: "mine" };
		const first = { path: "/c/one", added_at: "2026-11-02T09:00:00Z" };
		writeFileSync(
			join(data, "config.json"),
			JSON.stringify({
				schema_version: 1,
				projects: [{ ...entry(1), note: "x", checkouts: [kept, first] }, entry(2)],
			}),
		);
		const registry = createFileRegistry(data);
		const [read] = (await registry.read()).entries;
		expect(read?.checkouts).toStrictEqual([first, { path: "/c/two", added_at: kept.added_at }]);
		const third = { path: "/c/three", added_at: "2026-11-29T12:00:00Z" };
		await registry.update((current) => {
			const at = current.entries[0] as RegistryEntry;
			return { kind: "checkouts", entry: { ...at, checkouts: [...(at.checkouts ?? []), third] } };
		});
		expect(JSON.parse(readFileSync(join(data, "config.json"), "utf8"))).toStrictEqual({
			schema_version: 1,
			projects: [{ ...entry(1), note: "x", checkouts: [first, third, kept] }, entry(2)],
		});
		await registry.update((current) => ({
			kind: "checkouts",
			entry: { ...(current.entries[0] as RegistryEntry), checkouts: [] },
		}));
		expect(JSON.parse(readFileSync(join(data, "config.json"), "utf8"))).toStrictEqual({
			schema_version: 1,
			projects: [{ ...entry(1), note: "x" }, entry(2)],
		});
	});

	it("moves the entry's path in the same write when asked", async () => {
		const data = tempFolder();
		const attached = { path: "/c/one", added_at: "2026-11-02T09:00:00Z" };
		writeFileSync(
			join(data, "config.json"),
			JSON.stringify({ schema_version: 1, projects: [{ ...entry(1), checkouts: [attached] }] }),
		);
		const registry = createFileRegistry(data);
		await registry.update(() => ({
			kind: "checkouts",
			move: true,
			entry: {
				...entry(1),
				path: "/c/one",
				checkouts: [{ path: "/dev/p1", added_at: "2026-11-29T12:00:00Z" }],
			},
		}));
		expect(JSON.parse(readFileSync(join(data, "config.json"), "utf8"))).toStrictEqual({
			schema_version: 1,
			projects: [
				{
					...entry(1),
					path: "/c/one",
					checkouts: [{ path: "/dev/p1", added_at: "2026-11-29T12:00:00Z" }],
				},
			],
		});
	});
});

describe("moving a registry entry", () => {
	const move = (e: RegistryEntry) => () => ({ kind: "move", entry: e }) as const;

	it("rewrites only that entry's path, keeping its other keys, its position and every other entry", async () => {
		const data = tempFolder();
		writeFileSync(
			join(data, "config.json"),
			JSON.stringify({
				schema_version: 1,
				preferences: { theme: "dark" },
				projects: [entry(1), { ...entry(2), note: "x" }, entry(3)],
			}),
		);
		const moved = { ...entry(2), path: "/work/p2" };
		expect(await createFileRegistry(data).update(move(moved))).toStrictEqual({
			kind: "move",
			entry: moved,
		});
		expect(JSON.parse(readFileSync(join(data, "config.json"), "utf8"))).toStrictEqual({
			schema_version: 1,
			preferences: { theme: "dark" },
			projects: [entry(1), { ...entry(2), note: "x", path: "/work/p2" }, entry(3)],
		});
		expect(Object.keys(snapshot(data)).sort()).toStrictEqual([".", "./config.json"]);
	});

	it("reads, adds and moves the Git record (ADR 0008), keeping the entry's other keys", async () => {
		const data = tempFolder();
		const git = { common_dir: "/dev/p2/.git", branch: "refs/heads/main" };
		writeFileSync(
			join(data, "config.json"),
			JSON.stringify({ schema_version: 1, projects: [entry(1), { ...entry(2), git, note: "x" }] }),
		);
		const registry = createFileRegistry(data);
		expect((await registry.read()).entries).toStrictEqual([entry(1), { ...entry(2), git }]);

		// Record a branch on an entry that had none, at the same path.
		const recorded = {
			...entry(1),
			git: { common_dir: "/dev/p1/.git", branch: "refs/heads/trunk" },
		};
		await registry.update(move(recorded));
		// Move the other to a worktree on another branch, then out of Git (the record is removed).
		const other = { ...entry(2), path: "/wt/p2", git: { ...git, branch: "refs/heads/queue" } };
		await registry.update(move(other));
		expect(JSON.parse(readFileSync(join(data, "config.json"), "utf8"))).toStrictEqual({
			schema_version: 1,
			projects: [recorded, { ...entry(2), path: "/wt/p2", git: other.git, note: "x" }],
		});
		await registry.update(move({ ...entry(2), path: "/plain/p2" }));
		expect(JSON.parse(readFileSync(join(data, "config.json"), "utf8")).projects[1]).toStrictEqual({
			...entry(2),
			path: "/plain/p2",
			note: "x",
		});

		// An add writes it as given.
		const added = { ...entry(3), git: { common_dir: "/dev/p3/.git", branch: "refs/heads/main" } };
		await registry.update(add(added));
		expect((await registry.read()).entries.at(-1)).toStrictEqual(added);
	});

	it("keeps an add and a move that race", queues, async () => {
		const data = tempFolder();
		await createFileRegistry(data).update(add(entry(1)));
		const queued = () => createFileRegistry(data, { lock: QUEUED_LOCK });
		await Promise.all([
			queued().update(add(entry(2))),
			queued().update(move({ ...entry(1), path: "/work/p1" })),
		]);
		const { entries } = await createFileRegistry(data).read();
		expect(entries).toContainEqual({ ...entry(1), path: "/work/p1" });
		expect(entries).toContainEqual(entry(2));
	});

	it.each<Step>(["open", "writeFile", "sync", "close", "rename"])(
		"leaves the old registry and no temporary file when %s fails",
		async (step) => {
			const data = tempFolder();
			await createFileRegistry(data).update(add(entry(1)));
			const before = readFileSync(join(data, "config.json"));
			const registry = createFileRegistry(data, { fileOps: failing(step) });
			await expect(registry.update(move({ ...entry(1), path: "/work/p1" }))).rejects.toMatchObject({
				error: { code: "io.failure" },
			});
			expect(readFileSync(join(data, "config.json")).equals(before)).toBe(true);
			expect(Object.keys(snapshot(data)).sort()).toStrictEqual([".", "./config.json"]);
		},
	);
});

describe("archiving and unregistering a registry entry (ADR 0013, SHIP-300.7)", () => {
	const archive = (e: RegistryEntry) => () => ({ kind: "archive", entry: e }) as const;
	const unregister = (e: RegistryEntry) => () => ({ kind: "unregister", entry: e }) as const;
	const start = () => {
		const data = tempFolder();
		writeFileSync(
			join(data, "config.json"),
			JSON.stringify({
				schema_version: 1,
				preferences: { theme: "dark" },
				projects: [entry(1), { ...entry(2), note: "x" }, entry(3)],
			}),
		);
		return data;
	};
	const file = (data: string): unknown =>
		JSON.parse(readFileSync(join(data, "config.json"), "utf8"));

	it("sets and removes archived_at on that entry only, keeping its other keys, its position and every other entry", async () => {
		const data = start();
		const registry = createFileRegistry(data);
		const archived = { ...entry(2), archived_at: "2026-12-05T08:00:00Z" };
		expect(await registry.update(archive(archived))).toStrictEqual({
			kind: "archive",
			entry: archived,
		});
		expect(file(data)).toStrictEqual({
			schema_version: 1,
			preferences: { theme: "dark" },
			projects: [
				entry(1),
				{ ...entry(2), note: "x", archived_at: "2026-12-05T08:00:00Z" },
				entry(3),
			],
		});
		expect((await registry.read()).entries[1]).toStrictEqual(archived);

		await registry.update(archive(entry(2)));
		expect(file(data)).toStrictEqual({
			schema_version: 1,
			preferences: { theme: "dark" },
			projects: [entry(1), { ...entry(2), note: "x" }, entry(3)],
		});
		expect((await registry.read()).entries[1]).toStrictEqual(entry(2));
	});

	it("deletes only that entry, keeping every other entry and key", async () => {
		const data = start();
		await createFileRegistry(data).update(unregister(entry(1)));
		expect(file(data)).toStrictEqual({
			schema_version: 1,
			preferences: { theme: "dark" },
			projects: [{ ...entry(2), note: "x" }, entry(3)],
		});
		expect(Object.keys(snapshot(data)).sort()).toStrictEqual([".", "./config.json"]);
	});
});

describe("the home in the registry (ADR 0016)", () => {
	it("records the home beside the projects, keeping every entry and unknown key, and returns the one before", async () => {
		const data = tempFolder();
		writeFileSync(
			join(data, "config.json"),
			JSON.stringify({ schema_version: 1, preferences: { theme: "dark" }, projects: [entry(1)] }),
		);
		const registry = createFileRegistry(data);
		expect(await registry.setHome("/Users/dana/ShipFR")).toStrictEqual({ previous: undefined });
		expect(await registry.setHome("/Users/dana/Projects")).toStrictEqual({
			previous: "/Users/dana/ShipFR",
		});
		expect(await registry.read()).toStrictEqual({
			exists: true,
			entries: [entry(1)],
			home: "/Users/dana/Projects",
		});
		await registry.update(add(entry(2)));
		expect(JSON.parse(readFileSync(join(data, "config.json"), "utf8"))).toStrictEqual({
			schema_version: 1,
			preferences: { theme: "dark" },
			projects: [entry(1), entry(2)],
			home: "/Users/dana/Projects",
		});
	});

	it("creates the data folder and the registry for a first home set", async () => {
		const data = join(tempFolder(), "data");
		await createFileRegistry(data).setHome("/home/dana/ShipFR");
		expect(JSON.parse(readFileSync(join(data, "config.json"), "utf8"))).toStrictEqual({
			schema_version: 1,
			home: "/home/dana/ShipFR",
		});
		expect(await createFileRegistry(data).read()).toStrictEqual({
			exists: true,
			entries: [],
			home: "/home/dana/ShipFR",
		});
	});

	it.each([["relative/home"], [42], [null]])(
		"reports a home of %j as store.registry_invalid, and never overwrites it",
		async (home) => {
			const data = tempFolder();
			const text = JSON.stringify({ schema_version: 1, home, projects: [] });
			writeFileSync(join(data, "config.json"), text);
			const registry = createFileRegistry(data);
			await expect(registry.read()).rejects.toMatchObject({
				error: { code: "store.registry_invalid" },
			});
			await expect(registry.setHome("/home/dana/ShipFR")).rejects.toMatchObject({
				error: { code: "store.registry_invalid" },
			});
			expect(readFileSync(join(data, "config.json"), "utf8")).toBe(text);
		},
	);
});

describe("ADR 0016's example registry", () => {
	it("reads as written: the home, and every entry with keys this version keeps but doesn't read", async () => {
		const adr = readFileSync(
			new URL("../../../docs/adr/0016-the-shipfr-home-and-repository-bindings.md", import.meta.url),
			"utf8",
		);
		const from = adr.indexOf("\n```json\n", adr.indexOf("**The registry,**"));
		const text = adr.slice(from + "\n```json\n".length, adr.indexOf("\n```\n", from + 1) + 1);
		const data = tempFolder();
		writeFileSync(join(data, "config.json"), text);
		const registry = createFileRegistry(data);
		const read = await registry.read();
		expect(read.home).toBe("/Users/dana/ShipFR");
		expect(read.entries.map((e) => e.path)).toStrictEqual([
			"/Users/dana/ShipFR/shipfr",
			"/Users/dana/ShipFR/atlas",
			"/Users/dana/ShipFR/atlas-web",
			"/Users/dana/dev/shipfr/examples/demo",
		]);
		await registry.setHome("/Users/dana/Projects");
		const written = JSON.parse(readFileSync(join(data, "config.json"), "utf8"));
		expect(written).toStrictEqual({ ...JSON.parse(text), home: "/Users/dana/Projects" });
	});
});
