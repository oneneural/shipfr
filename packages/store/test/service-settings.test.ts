import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFileRegistry, createServiceSettings } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

const project = {
	uid: "019b3fa1-2ce8-7000-8000-000000000001",
	path: "/dev/p1",
	added_at: "2026-11-29T10:00:00Z",
};

const config = (data: string): unknown =>
	JSON.parse(readFileSync(join(data, "config.json"), "utf8"));

describe("the service's settings in config.json (ADR 0022)", () => {
	it("reads the defaults, creating nothing, when there is no data folder or no `service`", async () => {
		const data = join(tempFolder(), "data");
		expect(await createServiceSettings(data).read()).toStrictEqual({ port: null, network: false });
		expect(existsSync(data)).toBe(false);
		const other = tempFolder();
		writeFileSync(join(other, "config.json"), JSON.stringify({ schema_version: 1, projects: [] }));
		expect(await createServiceSettings(other).read()).toStrictEqual({
			port: null,
			network: false,
		});
	});

	it("creates the data folder and the registry for a first set", async () => {
		const data = join(tempFolder(), "data");
		const settings = createServiceSettings(data);
		expect(await settings.set({ port: 50445 })).toStrictEqual({
			previous: { port: null, network: false },
			settings: { port: 50445, network: false },
		});
		expect(config(data)).toStrictEqual({ schema_version: 1, service: { port: 50445 } });
		expect(await createFileRegistry(data).read()).toStrictEqual({ exists: true, entries: [] });
	});

	it("changes only the settings given, and keeps every entry, the home and unknown keys", async () => {
		const data = tempFolder();
		writeFileSync(
			join(data, "config.json"),
			JSON.stringify({
				schema_version: 1,
				home: "/Users/dana/ShipFR",
				preferences: { theme: "dark" },
				service: { port: 50445, later: "kept" },
				projects: [project],
			}),
		);
		const settings = createServiceSettings(data);
		expect(await settings.read()).toStrictEqual({ port: 50445, network: false });
		expect(await settings.set({ network: true })).toStrictEqual({
			previous: { port: 50445, network: false },
			settings: { port: 50445, network: true },
		});
		expect(config(data)).toStrictEqual({
			schema_version: 1,
			home: "/Users/dana/ShipFR",
			preferences: { theme: "dark" },
			service: { later: "kept", port: 50445, network: true },
			projects: [project],
		});
		// The registry's own writes keep the settings.
		await createFileRegistry(data).setHome("/Users/dana/Projects");
		expect(await settings.read()).toStrictEqual({ port: 50445, network: true });
	});

	it("removes a setting back at its default, and `service` once nothing is left in it", async () => {
		const data = tempFolder();
		const settings = createServiceSettings(data);
		await settings.set({ port: 50445, network: true });
		expect(await settings.set({ port: null })).toStrictEqual({
			previous: { port: 50445, network: true },
			settings: { port: null, network: true },
		});
		expect(config(data)).toStrictEqual({ schema_version: 1, service: { network: true } });
		await settings.set({ network: false });
		expect(config(data)).toStrictEqual({ schema_version: 1 });
	});

	it.each([
		["a list", []],
		["a string", "50445"],
		["a port of 0", { port: 0 }],
		["a port above 65535", { port: 65536 }],
		["a fractional port", { port: 50445.5 }],
		["a port as text", { port: "50445" }],
		["network as text", { network: "yes" }],
		["network null", { network: null }],
	])(
		"reports %s as store.registry_invalid for every read and write, and never overwrites it",
		async (_what, service) => {
			const data = tempFolder();
			const text = JSON.stringify({ schema_version: 1, service, projects: [] });
			writeFileSync(join(data, "config.json"), text);
			const invalid = { error: { code: "store.registry_invalid" } };
			await expect(createServiceSettings(data).read()).rejects.toMatchObject(invalid);
			await expect(createServiceSettings(data).set({ network: true })).rejects.toMatchObject(
				invalid,
			);
			await expect(createFileRegistry(data).read()).rejects.toMatchObject(invalid);
			expect(readFileSync(join(data, "config.json"), "utf8")).toBe(text);
		},
	);
});
