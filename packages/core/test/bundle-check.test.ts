import {
	BUNDLE_PROBLEMS_SHOWN,
	BUNDLE_RECORD_KEYS,
	type BundleCheck,
	type BundleSchemaNode,
	IMPORT_BUNDLE_SCHEMA,
	IMPORT_BUNDLE_SCHEMA_ID,
} from "@shipfr/contracts";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { BUNDLE_KINDS, parseBundle } from "../src/bundle-check.ts";
import { createShipfr } from "../src/index.ts";
import { MemoryBundles, memoryPorts } from "./memory-ports.ts";

// SHIP-293.2: the import bundle's published schema (ADR 0019), and `import check`, which reads a bundle line by line
// against that schema and writes nothing.

const encoder = new TextEncoder();
const HEADER = '{"shipfr_import":1,"source":{"name":"tickets","title":"Ops tickets"}}';
const bytes = (...lines: string[]): Uint8Array => encoder.encode(`${lines.join("\n")}\n`);
const codes = (b: Uint8Array): [number, string][] =>
	parseBundle(b).problems.map((p) => [p.line, p.code]);

const GOOD = [
	HEADER,
	'{"kind":"person","id":"u-1","name":"Asha Rao","handle":"asha"}',
	'{"kind":"milestone","id":"pm-1","title":"Beta","status":"open","due":"2027-01-15"}',
	'{"kind":"issue","id":"t-1","key":"OPS-1","title":"Sign in","status":"Open","priority":"High","labels":["auth"],"assignee":"u-1","created_at":"2026-10-01T09:00:00Z","updated_at":"2026-12-01T16:20:00+05:30","estimate":{"value":3,"unit":"points"},"milestone":"pm-1","parent":null,"relations":[{"type":"depends","target":"t-2"}],"body":{"format":"text","text":"Users sign in."},"criteria":[{"text":"A link signs in","checked":false}],"fields":{"Customer":"Acme","nested":{"a":[1]}},"url":"https://example.com/OPS-1","archived":false}',
	'{"kind":"issue","id":"t-2","title":"Pick a provider","status":"Closed","parent":"t-1"}',
	'{"kind":"comment","id":"c-1","issue":"t-1","author":"u-1","created_at":"2026-11-02T10:00:00Z","body":{"format":"markdown","text":"Blocked."}}',
	'{"kind":"attachment","id":"a-1","issue":"t-1","title":"Design","url":"https://example.com/d"}',
	'{"kind":"document","id":"d-1","title":"Design","path":"docs/design.md","date":"2026-11-30","body":{"format":"markdown","text":"# Design\\n"}}',
];

describe("the published schema", () => {
	it("names exactly the keys BUNDLE_RECORD_KEYS lists for each kind, the required ones required", () => {
		const defs = IMPORT_BUNDLE_SCHEMA.$defs ?? {};
		for (const kind of BUNDLE_KINDS) {
			const node = defs[kind] as BundleSchemaNode;
			const keys = BUNDLE_RECORD_KEYS[kind];
			expect(node.required, kind).toStrictEqual(keys.required);
			expect(Object.keys(node.properties ?? {}).sort(), kind).toStrictEqual(
				[...keys.required, ...keys.optional].sort(),
			);
			expect(node.additionalProperties, kind).toBe(false);
		}
		expect(BUNDLE_KINDS).toStrictEqual(Object.keys(BUNDLE_RECORD_KEYS));
	});

	it("is a valid draft 2020-12 schema, versioned by its $id", () => {
		const ajv = new Ajv2020({ strict: true, allErrors: true });
		expect(ajv.validateSchema(IMPORT_BUNDLE_SCHEMA)).toBe(true);
		expect(() => ajv.compile(IMPORT_BUNDLE_SCHEMA)).not.toThrow();
		expect(IMPORT_BUNDLE_SCHEMA_ID).toBe("urn:shipfr:import-bundle:1");
		expect(IMPORT_BUNDLE_SCHEMA.$id).toBe(IMPORT_BUNDLE_SCHEMA_ID);
	});

	it("and core's checker agree with ajv on every line of a corpus (AC-7)", () => {
		const validate = new Ajv2020({ strict: true }).compile(IMPORT_BUNDLE_SCHEMA);
		const records = [
			...GOOD.slice(1),
			'{"kind":"issue","id":"x","status":"Open"}',
			'{"kind":"issue","id":"x","title":"","status":"Open"}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","owner_email":"a@b.c"}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","labels":"auth"}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","labels":[""]}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","created_at":"2026-10-01"}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","created_at":"2026-10-01T09:00:00"}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","created_at":"2026-13-01T09:00:00Z"}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","created_at":"2026-10-01T09:00:00.123-07:00"}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","due":"2027-02-30"}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","due":"2027-1-5"}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","estimate":{"value":0,"unit":"points"}}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","estimate":{"value":2,"unit":"weeks"}}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","estimate":{"value":2}}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","estimate":{"value":"2","unit":"days"}}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","parent":""}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","parent":7}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","relations":[{"type":"blocks"}]}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","relations":[{"type":"b","target":"y","why":1}]}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","body":{"format":"html","text":"<p>"}}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","body":{"format":"text"}}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","body":"plain"}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","criteria":[{"text":"A"}]}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","criteria":[{"text":"A","checked":"no"}]}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","fields":[]}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","fields":{}}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","archived":"yes"}',
			'{"kind":"issue","id":7,"title":"T","status":"Open"}',
			'{"kind":"issue","id":"x","title":"T","status":"Open","shipfr_import":1}',
			'{"kind":"milestone","id":"m","title":"M","due":"soon"}',
			'{"kind":"milestone","id":"m","title":"M","fields":{"sprint":3}}',
			'{"kind":"document","id":"d","title":"D","updated_at":"2026-12-01T00:00:00Z","series_id":"doc-4"}',
			'{"kind":"document","id":"d","title":"D","date":"yesterday"}',
			'{"kind":"person","id":"p","email":"a@b.c"}',
			'{"kind":"person","id":"p"}',
			'{"kind":"comment","id":"c","author":"p"}',
			'{"kind":"comment","id":"c","issue":"x","parent":"c0"}',
			'{"kind":"attachment","id":"a","issue":"x","file":"files/a.png","sha256":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}',
			'{"kind":"attachment","id":"a","issue":"x","file":"files/a.png","sha256":"ABC"}',
			'{"kind":"epic","id":"e","title":"E"}',
			'{"id":"x","title":"T"}',
		];
		const headers = [
			HEADER,
			'{"shipfr_import":1,"source":{"name":"linear","exported_at":"2026-12-04T09:00:00Z","converter":"linear-csv 1"},"statuses":[{"name":"Todo","category":"unstarted"},{"name":"In Review"}],"priorities":["High"],"revision":"r1"}',
			'{"shipfr_import":1,"source":{"name":"Linear"}}',
			'{"shipfr_import":1,"source":{"name":"1abc"}}',
			'{"shipfr_import":1,"source":{}}',
			'{"shipfr_import":1}',
			'{"shipfr_import":"1","source":{"name":"a"}}',
			'{"shipfr_import":2,"source":{"name":"a"}}',
			'{"shipfr_import":1,"source":{"name":"a","token":"x"}}',
			'{"shipfr_import":1,"source":{"name":"a"},"statuses":[{"name":"Todo","category":"todo"}]}',
			'{"shipfr_import":1,"source":{"name":"a"},"statuses":["Todo"]}',
			'{"shipfr_import":1,"source":{"name":"a"},"extra":true}',
		];
		let valid = 0;
		let invalid = 0;
		for (const line of records) {
			const core = parseBundle(bytes(HEADER, line)).problems.filter((p) => p.severity === "error");
			const ajv = validate(JSON.parse(line));
			expect(core.length === 0, line).toBe(ajv);
			if (ajv) valid += 1;
			else invalid += 1;
		}
		for (const line of headers) {
			const core = parseBundle(bytes(line)).problems.filter((p) => p.severity === "error");
			const ajv = validate(JSON.parse(line));
			expect(core.length === 0, line).toBe(ajv);
			if (ajv) valid += 1;
			else invalid += 1;
		}
		// The corpus has both: lines each side accepts, and lines each side refuses.
		expect(valid).toBeGreaterThan(10);
		expect(invalid).toBeGreaterThan(30);
	});
});

describe("parseBundle", () => {
	it("reads a good bundle: the header, every record, counts by kind, no problem", () => {
		const parsed = parseBundle(bytes(...GOOD));
		expect(parsed.problems).toStrictEqual([]);
		expect(parsed.header?.source).toStrictEqual({ name: "tickets", title: "Ops tickets" });
		expect(parsed.lines).toBe(GOOD.length);
		expect(parsed.records.map((r) => [r.line, r.record.kind, r.record.id])).toStrictEqual([
			[2, "person", "u-1"],
			[3, "milestone", "pm-1"],
			[4, "issue", "t-1"],
			[5, "issue", "t-2"],
			[6, "comment", "c-1"],
			[7, "attachment", "a-1"],
			[8, "document", "d-1"],
		]);
		expect(parsed.counts).toStrictEqual({
			issue: 2,
			milestone: 1,
			document: 1,
			person: 1,
			comment: 1,
			attachment: 1,
		});
	});

	it("reports a line that is not JSON by its number, and reads on (AC-6)", () => {
		const parsed = parseBundle(
			bytes(HEADER, '{"kind":"issue","id":"a","title":"A","status":"Open"', "[1,2]", '"text"'),
		);
		expect(parsed.problems.map((p) => [p.line, p.code, p.severity])).toStrictEqual([
			[2, "import.bundle_json", "error"],
			[3, "import.bundle_json", "error"],
			[4, "import.bundle_json", "error"],
		]);
		expect(parsed.problems[0]?.message).toMatch(
			/^Line 2 is not JSON \(.+\); each line is one JSON object\.$/,
		);
		expect(parsed.problems[1]?.message).toBe(
			"Line 3 is an array, not a JSON object; each line is one JSON object.",
		);
	});

	it("reports a schema violation with the key, the record and what the value must be (AC-6)", () => {
		const parsed = parseBundle(
			bytes(
				HEADER,
				'{"kind":"issue","id":"t-9","title":"T","status":"Open","created_at":"yesterday","relations":[{"type":"depends","target":""}]}',
			),
		);
		expect(parsed.problems).toStrictEqual([
			{
				code: "import.bundle_value",
				severity: "error",
				message:
					'`created_at` must be an RFC 3339 date and time, such as 2026-12-04T09:00:00Z (it is "yesterday").',
				line: 2,
				kind: "issue",
				record: "t-9",
				key: "created_at",
			},
			{
				code: "import.bundle_value",
				severity: "error",
				message: '`relations[0].target` must be a non-empty string (it is "").',
				line: 2,
				kind: "issue",
				record: "t-9",
				key: "relations[0].target",
			},
		]);
		expect(parsed.records).toStrictEqual([]);
		expect(parsed.counts.issue).toBe(1);
	});

	it("reports a missing required key and an unknown key, pointing at fields (AC-6)", () => {
		const parsed = parseBundle(
			bytes(HEADER, '{"kind":"issue","id":"t-212","status":"Open","owner_email":"a@b.c"}'),
		);
		expect(parsed.problems.map((p) => [p.line, p.code, p.key, p.message])).toStrictEqual([
			[2, "import.bundle_key_missing", "title", "Missing required key `title`."],
			[
				2,
				"import.bundle_key_unknown",
				"owner_email",
				"Unknown key `owner_email`; a field the schema doesn't name goes in `fields`.",
			],
		]);
		expect(codes(bytes('{"shipfr_import":1,"source":{"name":"a","token":"x"}}'))).toStrictEqual([
			[1, "import.bundle_key_unknown"],
		]);
	});

	it("reports a key named like a JavaScript built-in as unknown, as it does any key the schema doesn't name", () => {
		// Before the checker moved to json-schema.ts, `properties[key]` read Object.prototype and let these through.
		for (const key of ["toString", "constructor", "__proto__", "hasOwnProperty", "valueOf"]) {
			const line = `{"kind":"issue","id":"t-1","title":"Sign in","status":"Open","${key}":1}`;
			const header = `{"shipfr_import":1,"source":{"name":"a","${key}":1}}`;
			const estimate = `{"kind":"issue","id":"t-2","title":"Pick","status":"Open","estimate":{"value":1,"unit":"points","${key}":1}}`;
			expect(
				parseBundle(bytes(HEADER, line, estimate)).problems.map((p) => [p.line, p.code, p.key]),
				key,
			).toStrictEqual([
				[2, "import.bundle_key_unknown", key],
				[3, "import.bundle_key_unknown", `estimate.${key}`],
			]);
			expect(codes(bytes(header)), key).toStrictEqual([[1, "import.bundle_key_unknown"]]);
		}
	});

	it("reports a record without a kind, or of a kind the schema doesn't name", () => {
		const parsed = parseBundle(bytes(HEADER, '{"id":"x","title":"T"}', '{"kind":"epic","id":"e"}'));
		expect(parsed.problems.map((p) => [p.line, p.code, p.key])).toStrictEqual([
			[2, "import.bundle_key_missing", "kind"],
			[3, "import.bundle_value", "kind"],
		]);
		expect(parsed.problems[1]?.message).toBe(
			'`kind` must be one of issue, milestone, document, person, comment, attachment (it is "epic").',
		);
	});

	it("reports a missing header, a misplaced one, and an empty bundle (AC-6)", () => {
		expect(
			codes(bytes('{"kind":"issue","id":"a","title":"A","status":"Open"}', HEADER)),
		).toStrictEqual([
			[1, "import.bundle_header"],
			[2, "import.bundle_header"],
		]);
		const missing = parseBundle(bytes('{"kind":"issue","id":"a","title":"A","status":"Open"}'));
		expect(missing.header).toBeNull();
		// The record is still checked and counted, so every other problem shows in one run.
		expect(missing.records.map((r) => r.record.id)).toStrictEqual(["a"]);
		expect(codes(new Uint8Array())).toStrictEqual([[1, "import.bundle_header"]]);
		expect(codes(bytes("", "  "))).toStrictEqual([[1, "import.bundle_header"]]);
		expect(codes(bytes('{"shipfr_import":1}'))).toStrictEqual([[1, "import.bundle_key_missing"]]);
	});

	it("reports a duplicate id per kind, naming the first line, and allows one id across kinds (AC-6)", () => {
		const parsed = parseBundle(
			bytes(
				HEADER,
				'{"kind":"issue","id":"7","title":"A","status":"Open"}',
				'{"kind":"milestone","id":"7","title":"M"}',
				'{"kind":"issue","id":"7","title":"B","status":"Open"}',
			),
		);
		expect(parsed.problems.map((p) => [p.line, p.code, p.message])).toStrictEqual([
			[
				4,
				"import.duplicate_id",
				'Another issue, on line 2, has the id "7"; an id is used once per kind.',
			],
		]);
	});

	it("refuses a newer version by name and checks nothing after the header (AC-6)", () => {
		const parsed = parseBundle(
			bytes('{"shipfr_import":2,"source":{"name":"a"},"new":1}', "not json"),
		);
		expect(parsed.problems).toStrictEqual([
			{
				code: "import.bundle_version",
				severity: "error",
				message:
					"The bundle is shipfr_import 2, and this ShipFR reads shipfr_import 1; update ShipFR to import it. Nothing after the header was checked.",
				line: 1,
				kind: "header",
				record: null,
				key: "shipfr_import",
			},
		]);
		expect(codes(bytes('{"shipfr_import":0,"source":{"name":"a"}}'))).toStrictEqual([
			[1, "import.bundle_value"],
		]);
	});

	it("reports a byte order mark and reads on; reads CRLF and blank lines, counting them (AC-6)", () => {
		const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...bytes(HEADER, '{"kind":"person","id":"p"}')]);
		const withBom = parseBundle(bom);
		expect(withBom.problems.map((p) => [p.line, p.code])).toStrictEqual([
			[1, "import.bundle_encoding"],
		]);
		expect(withBom.header).not.toBeNull();
		expect(withBom.records).toHaveLength(1);

		const crlf = encoder.encode(
			`${HEADER}\r\n\r\n{"kind":"person","id":"p"}\r\n   \r\n{"kind":"person","id":"q"`,
		);
		const read = parseBundle(crlf);
		expect(read.lines).toBe(5);
		expect(read.problems.map((p) => [p.line, p.code])).toStrictEqual([[5, "import.bundle_json"]]);
		expect(read.records.map((r) => r.line)).toStrictEqual([3]);
	});

	it("reports a line that is not UTF-8", () => {
		const bad = new Uint8Array([...bytes(HEADER), 0x7b, 0xff, 0x7d, 0x0a]);
		expect(codes(bad)).toStrictEqual([[2, "import.bundle_encoding"]]);
	});

	it("warns about links to records the bundle doesn't hold, and never fails on them", () => {
		const parsed = parseBundle(
			bytes(
				HEADER,
				'{"kind":"person","id":"u-1"}',
				'{"kind":"issue","id":"t-1","title":"A","status":"Open","parent":"t-0","milestone":"m-0","assignee":"u-2","relations":[{"type":"depends","target":"t-5"},{"type":"documentation","target":"docs/a.md"},{"type":"depends","target":"t-1"}]}',
				'{"kind":"comment","id":"c-1","issue":"t-3","author":"u-1","parent":"c-0"}',
				'{"kind":"attachment","id":"a-1","issue":"t-1"}',
			),
		);
		expect(parsed.problems.map((p) => [p.line, p.severity, p.key])).toStrictEqual([
			[3, "warning", "parent"],
			[3, "warning", "milestone"],
			[3, "warning", "assignee"],
			[3, "warning", "relations[0].target"],
			[4, "warning", "issue"],
			[4, "warning", "parent"],
		]);
		expect(parsed.problems.every((p) => p.code === "import.bundle_unresolved")).toBe(true);
		expect(parsed.records).toHaveLength(4);
		// Without person records, an assignee is the source's handle: nothing to resolve.
		expect(
			codes(
				bytes(HEADER, '{"kind":"issue","id":"t","title":"A","status":"Open","assignee":"asha"}'),
			),
		).toStrictEqual([]);
	});
});

describe("checkImportBundle", () => {
	const setUp = (files: Record<string, Uint8Array> = {}) => {
		const bundle = new MemoryBundles();
		for (const [path, b] of Object.entries(files)) bundle.files.set(path, b);
		const ports = memoryPorts(
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			bundle,
		);
		return { api: createShipfr(ports), ports };
	};

	it("answers the check for a valid bundle, with the revision and counts, writing nothing (AC-1)", async () => {
		const { api, ports } = setUp({ "/w/data/bundle.jsonl": bytes(...GOOD) });
		const outcome = await api.checkImportBundle({ scope: { cwd: "/w" }, bundle: "data" });
		expect(outcome.ok).toBe(true);
		const check = (outcome as { value: BundleCheck }).value;
		expect(check.valid).toBe(true);
		expect(check.bundle).toStrictEqual({
			path: "/w/data/bundle.jsonl",
			revision: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
			lines: 8,
			files: 0,
		});
		expect(check.source).toStrictEqual({ name: "tickets", title: "Ops tickets" });
		expect(check.counts).toStrictEqual([
			{ kind: "issue", records: 2 },
			{ kind: "milestone", records: 1 },
			{ kind: "document", records: 1 },
			{ kind: "person", records: 1 },
			{ kind: "comment", records: 1 },
			{ kind: "attachment", records: 1 },
		]);
		expect([check.errors, check.warnings, check.truncated]).toStrictEqual([0, 0, false]);
		expect(ports.content.writes).toBe(0);
	});

	it("refuses an invalid bundle with import.bundle_invalid and the whole check in details.report (AC-1)", async () => {
		const { api, ports } = setUp({
			"/w/b.jsonl": bytes(HEADER, '{"kind":"issue","id":"x","status":"Open"}', "{"),
		});
		const outcome = await api.checkImportBundle({ scope: { cwd: "/w" }, bundle: "b.jsonl" });
		expect(outcome.ok).toBe(false);
		if (outcome.ok) return;
		expect(outcome.error.code).toBe("import.bundle_invalid");
		expect(outcome.error.message).toBe(
			"b.jsonl has 2 problems on 2 lines; it can't be imported until they are fixed.",
		);
		const report = outcome.error.details?.report as BundleCheck;
		expect(report.valid).toBe(false);
		expect(report.problems.map((p) => [p.line, p.code])).toStrictEqual([
			[2, "import.bundle_key_missing"],
			[3, "import.bundle_json"],
		]);
		expect(ports.content.writes).toBe(0);
	});

	it("lists at most BUNDLE_PROBLEMS_SHOWN problems and counts them all", async () => {
		const lines = Array.from({ length: BUNDLE_PROBLEMS_SHOWN + 5 }, () => "{");
		const { api } = setUp({ "/w/b.jsonl": bytes(HEADER, ...lines) });
		const outcome = await api.checkImportBundle({ scope: { cwd: "/w" }, bundle: "b.jsonl" });
		if (outcome.ok) throw new Error("expected a failure");
		const report = outcome.error.details?.report as BundleCheck;
		expect(report.problems).toHaveLength(BUNDLE_PROBLEMS_SHOWN);
		expect([report.errors, report.truncated]).toStrictEqual([BUNDLE_PROBLEMS_SHOWN + 5, true]);
	});

	it("says why a bundle can't be read, and refuses an empty path", async () => {
		const { api } = setUp();
		const missing = await api.checkImportBundle({ scope: { cwd: "/w" }, bundle: "nope.jsonl" });
		expect(missing.ok ? null : [missing.error.code, missing.error.details?.reason]).toStrictEqual([
			"import.source_invalid",
			"missing",
		]);
		const empty = await api.checkImportBundle({ scope: { cwd: "/w" }, bundle: " " });
		expect(empty.ok ? null : empty.error.code).toBe("invalid_input");
	});
});
