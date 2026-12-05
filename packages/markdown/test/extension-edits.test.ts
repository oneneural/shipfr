import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	addExtensionNamespace,
	addTopLevelMapping,
	type EditSourceResult,
	editSource,
	insertNestedKey,
	parseSource,
	revisionOf,
} from "../src/index.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const bytes = (text: string): Uint8Array => encoder.encode(text);

function edited(result: EditSourceResult): Uint8Array {
	if (!result.ok) throw new Error(JSON.stringify(result.error));
	return result.bytes;
}

const ORIGIN = {
	import: {
		source_revision: "sha256:e655afd4052c990e7829bd039d05a4430bca59b853f1ebf5f40b782b141d3355",
		started_at: "2026-12-03T16:05:00Z",
		tasks: 366,
		archived_tasks: 7,
		drafts: 0,
		milestones: 7,
		documents: 3,
		decisions: 44,
	},
	config: {
		project_name: "ShipFR",
		task_prefix: "SHIP",
		default_status: "To Do",
		statuses: ["Backlog", "To Do", "In Progress", "Review", "Done"],
		labels: [
			"projects",
			"issues",
			"workflow",
			"planning",
			"docs",
			"search",
			"agents",
			"coordination",
			"cli",
			"mcp",
			"web-ui",
			"import-export",
			"integrations",
			"security",
			"reliability",
			"server",
			"release",
			"later",
			"not-planned",
		],
	},
};

describe("addExtensionNamespace and insertNestedKey", () => {
	it("write ADR 0017's imported descriptor byte for byte from the one project create made", () => {
		const fixture = readFileSync(
			join(import.meta.dirname, "fixtures", "format-v1-records", "project.md"),
		);
		const created = bytes(
			[
				"---",
				"schema_version: 1",
				'uid: "019b4a2c-5f10-7000-8000-000000000001"',
				'key: "SHIP"',
				'name: "ShipFR"',
				'created_at: "2026-12-03T16:00:00Z"',
				"documentation:",
				"  - key: docs",
				"    path: docs",
				"  - key: decisions",
				"    path: decisions",
				"---",
				"",
				"ShipFR's own tracker and knowledge base.",
				"",
			].join("\n"),
		);
		const workflow = edited(
			editSource(created, {
				fields: [{ key: "workflow", value: "ship.md" }],
				expectedRevision: revisionOf(created),
			}),
		);
		const started = edited(
			addExtensionNamespace(workflow, {
				namespace: "backlog",
				value: ORIGIN,
				quote: true,
				expectedRevision: revisionOf(workflow),
			}),
		);
		const done = edited(
			insertNestedKey(started, {
				path: ["extensions", "backlog", "import"],
				after: "started_at",
				key: "completed_at",
				value: "2026-12-03T16:05:07Z",
				quote: true,
				expectedRevision: revisionOf(started),
			}),
		);
		expect(decoder.decode(done)).toBe(decoder.decode(fixture));
	});

	it("adds a namespace under an extensions mapping at its indentation, keeping the others' bytes", () => {
		const before = bytes(
			"---\nkey: ATL\nextensions:\n    acme:\n        team: core # ours\nother: 1\n---\nBody\n",
		);
		const after = edited(
			addExtensionNamespace(before, {
				namespace: "backlog",
				value: { config: { task_prefix: "ATL" } },
				quote: true,
				expectedRevision: revisionOf(before),
			}),
		);
		expect(decoder.decode(after)).toBe(
			'---\nkey: ATL\nextensions:\n    acme:\n        team: core # ours\n    backlog:\n      config:\n        task_prefix: "ATL"\nother: 1\n---\nBody\n',
		);
		const read = parseSource(after);
		expect(read.ok && read.data.extensions).toStrictEqual({
			acme: { team: "core" },
			backlog: { config: { task_prefix: "ATL" } },
		});
	});

	it("keeps CRLF line breaks", () => {
		const before = bytes("---\r\nkey: ATL\r\n---\r\nBody\r\n");
		const after = edited(
			addExtensionNamespace(before, {
				namespace: "backlog",
				value: { a: "b" },
				quote: true,
				expectedRevision: revisionOf(before),
			}),
		);
		expect(decoder.decode(after)).toBe(
			'---\r\nkey: ATL\r\nextensions:\r\n  backlog:\r\n    a: "b"\r\n---\r\nBody\r\n',
		);
	});

	it("refuses a namespace already there, an extensions value of another shape and a stale revision", () => {
		const there = bytes("---\nextensions:\n  backlog:\n    a: 1\n---\n");
		const flow = bytes("---\nextensions: {acme: 1}\n---\n");
		for (const file of [there, flow]) {
			const result = addExtensionNamespace(file, {
				namespace: "backlog",
				value: { a: "b" },
				quote: true,
				expectedRevision: revisionOf(file),
			});
			expect(result.ok).toBe(false);
			expect(!result.ok && result.error.code).toBe("refused");
		}
		const stale = addExtensionNamespace(there, {
			namespace: "other",
			value: { a: "b" },
			quote: true,
			expectedRevision: "sha256:0",
		});
		expect(!stale.ok && stale.error.code).toBe("conflict.stale_revision");
	});

	it("refuses a nested key that is already there or a path that leads nowhere", () => {
		const file = bytes('---\nextensions:\n  backlog:\n    import:\n      started_at: "x"\n---\n');
		for (const input of [
			{ path: ["extensions", "backlog", "import"], after: "started_at", key: "started_at" },
			{ path: ["extensions", "nothing"], after: "started_at", key: "completed_at" },
			{ path: ["extensions", "backlog", "import"], after: "missing", key: "completed_at" },
		]) {
			const result = insertNestedKey(file, {
				...input,
				value: "y",
				quote: true,
				expectedRevision: revisionOf(file),
			});
			expect(!result.ok && result.error.code).toBe("refused");
		}
	});
});

describe("addTopLevelMapping (SHIP-293.5: an import config file's origin)", () => {
	const config = bytes(
		'---\nschema_version: 1\nsource: bundle\nstatuses:\n  "Todo": todo # 2 records\n---\nNotes stay.\n',
	);
	const origin = {
		source_revision: `sha256:${"a".repeat(64)}`,
		started_at: "2026-12-05T10:00:00Z",
		issues: 3,
	};

	it("adds the mapping before the closing line, every other byte kept, comments included", () => {
		const added = edited(
			addTopLevelMapping(config, {
				key: "origin",
				value: origin,
				quote: true,
				expectedRevision: revisionOf(config),
			}),
		);
		expect(decoder.decode(added)).toBe(
			`---\nschema_version: 1\nsource: bundle\nstatuses:\n  "Todo": todo # 2 records\norigin:\n  source_revision: "sha256:${"a".repeat(64)}"\n  started_at: "2026-12-05T10:00:00Z"\n  issues: 3\n---\nNotes stay.\n`,
		);
		const done = edited(
			insertNestedKey(added, {
				path: ["origin"],
				after: "started_at",
				key: "completed_at",
				value: "2026-12-05T10:00:09Z",
				quote: true,
				expectedRevision: revisionOf(added),
			}),
		);
		expect(decoder.decode(done)).toContain(
			'  started_at: "2026-12-05T10:00:00Z"\n  completed_at: "2026-12-05T10:00:09Z"\n  issues: 3\n',
		);
	});

	it("refuses a key that is already there, a stale revision and a key that is not plain", () => {
		const twice = addTopLevelMapping(config, {
			key: "source",
			value: origin,
			quote: true,
			expectedRevision: revisionOf(config),
		});
		expect(twice.ok).toBe(false);
		const stale = addTopLevelMapping(config, {
			key: "origin",
			value: origin,
			quote: true,
			expectedRevision: `sha256:${"0".repeat(64)}`,
		});
		expect(stale.ok ? null : stale.error.code).toBe("conflict.stale_revision");
		const odd = addTopLevelMapping(config, {
			key: "Origin key",
			value: origin,
			quote: true,
			expectedRevision: revisionOf(config),
		});
		expect(odd.ok ? null : odd.error.code).toBe("invalid_input");
	});
});
