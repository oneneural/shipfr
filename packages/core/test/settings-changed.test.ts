import type { Change, LimitName, Limits, RetentionName, RetentionSet } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { setSettings } from "../src/limits.ts";
import type { RetentionValue, SettingsStore } from "../src/ports.ts";

// ADR 0034: `setSettings` through the service tells the clients what changed, so the settings screen shows a value set
// in a terminal without a reload. A write that left the value in effect as it was, or that was refused, tells none.

/** A settings store in memory, as `config.json` would keep it. */
function memoryStore(): SettingsStore {
	let limits: Partial<Limits> = {};
	let retention: RetentionSet = {};
	return {
		path: "/data/config.json",
		read: async () => ({ limits, retention }),
		setLimit: async (name: LimitName, value: number | null) => {
			const previous = limits;
			const { [name]: _, ...rest } = limits;
			limits = value === null ? rest : { ...rest, [name]: value };
			return { previous, next: limits };
		},
		setRetention: async (name: RetentionName, value: RetentionValue | null) => {
			const previous = retention;
			const { [name]: _, ...rest } = retention;
			retention = (value === null ? rest : { ...rest, [name]: value }) as RetentionSet;
			return { previous, next: retention };
		},
	};
}

function ports(): {
	settings: SettingsStore;
	events: { publish(c: Change): void };
	seen: Change[];
} {
	const seen: Change[] = [];
	return { settings: memoryStore(), events: { publish: (change) => seen.push(change) }, seen };
}

describe("setSettings publishes settings.changed (ADR 0034)", () => {
	it("names the setting with its value before and after, and no project", async () => {
		const p = ports();
		const set = await setSettings(p, { name: "limits.document_bytes", value: "2MiB" });
		expect(set.ok).toBe(true);
		expect(p.seen).toStrictEqual([
			{
				kind: "settings.changed",
				origin: "shipfr",
				project: null,
				issue: null,
				revision: null,
				fields: null,
				name: "limits.document_bytes",
				previous: 1024 * 1024,
				value: 2 * 1024 * 1024,
			},
		]);
	});

	it("publishes a retention setting's change, and its unset back to the default", async () => {
		const p = ports();
		await setSettings(p, { name: "retention.activity_days", value: 30 });
		await setSettings(p, { name: "retention.activity_days", value: null });
		expect(
			p.seen.map((c) => (c.kind === "settings.changed" ? [c.previous, c.value] : null)),
		).toStrictEqual([
			[90, 30],
			[30, 90],
		]);
	});

	it("publishes nothing for a write that left the value as it was, or one refused", async () => {
		const p = ports();
		await setSettings(p, { name: "limits.bulk_items", value: null });
		await setSettings(p, { name: "limits.bulk_items", value: 0 });
		await setSettings(p, { name: "limits.nothing", value: 1 });
		expect(p.seen).toStrictEqual([]);
	});
});
