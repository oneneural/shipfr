import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import type { RegistryEntry } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { createFileRegistry } from "../src/index.ts";
import { failing, type Step } from "./failing-ops.ts";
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

	it("keeps both of two concurrent adds", async () => {
		const data = tempFolder();
		await Promise.all([1, 2, 3, 4, 5].map((n) => createFileRegistry(data).update(add(entry(n)))));
		const { entries } = await createFileRegistry(data).read();
		expect(entries.map((e) => e.uid).sort()).toStrictEqual(
			[1, 2, 3, 4, 5].map((n) => entry(n).uid),
		);
	});

	it("breaks a lock left by a process that is gone", async () => {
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

	it("keeps an add and a move that race", async () => {
		const data = tempFolder();
		await createFileRegistry(data).update(add(entry(1)));
		await Promise.all([
			createFileRegistry(data).update(add(entry(2))),
			createFileRegistry(data).update(move({ ...entry(1), path: "/work/p1" })),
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
