import { readFileSync } from "node:fs";
import * as CONTRACTS from "@shipfr/contracts";
import {
	FORMAT_SCHEMAS,
	type ForkedFrom,
	formatSchemaId,
	PROJECT_FILE_KINDS,
	type ProjectFileKind,
	SCHEMA_DRAFT,
	type SchemaNode,
} from "@shipfr/contracts";
import { parseDocument, parseSource } from "@shipfr/markdown";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { caseNames, expectedOf, projectFolder } from "../../../test/conformance.ts";
import { COMMENT_RULES } from "../src/comments.ts";
import { ACK_RULES, CONTROL_RULES } from "../src/controls.ts";
import { CYCLE } from "../src/cycles.ts";
import { EPIC } from "../src/epics.ts";
import { EVIDENCE_RULES } from "../src/evidence.ts";
import { EXECUTION_RULES } from "../src/executions.ts";
import type { FileRules } from "../src/frontmatter-rules.ts";
import { GIT_LINK_RULES } from "../src/git-links.ts";
import { KEYS as IMPORT_KEYS } from "../src/import-config.ts";
import { checkSchema, faultMessage, type SchemaFault } from "../src/json-schema.ts";
import { MILESTONE_RULES } from "../src/milestones.ts";
import { rulesOf } from "../src/planning-records.ts";
import { RELEASE } from "../src/releases.ts";
import { REQUEST_RULES, RESOLUTION_RULES } from "../src/requests.ts";
import { REVIEW_RULES } from "../src/reviews.ts";
import { type FileOwner, fileDiagnostics } from "../src/upgrade-rules.ts";
import { DESCRIPTOR_RULES } from "../src/validate-descriptor.ts";
import { ISSUE_RULES } from "../src/validate-issue.ts";
import { STATE_KEYS, WORKFLOW_RULES } from "../src/validate-workflow.ts";
import { date, timestamp } from "../src/values.ts";
import { VIEW } from "../src/views.ts";

// The file format's JSON Schemas (ADR 0037, SHIP-365.4) against core's own rules: every corpus file passes its schema
// unless it has a shape error, and fails it when it has one; a mutated valid file fails its schema exactly when a read
// gives it an error. A schema is a necessary check: the rules no schema can say (a status against its workflow, the
// rules that compare files, body rules) are left to the spec's prose and the corpus.

/**
 * The codes of the errors a JSON Schema can say: a key missing, a value of the wrong type, outside its values or of
 * the wrong form, and an import config's refusals. Every other code is never a shape error: it compares files
 * (`identity.*`, `link.*`, `validation.project_mismatch`, `cycle.overlap`, `request.*`, `control.*`), is about the
 * project (`workflow.invalid`) or the body (`criteria.*`), is only a warning or a note, or is about a file that doesn't
 * parse (`malformed.*`, `refused.*`, `file.unreadable`), which has no frontmatter to check.
 */
const SHAPE_CODES = new Set([
	"validation.missing_key",
	"validation.wrong_type",
	"validation.bad_value",
	"import.config_invalid",
]);

/**
 * The corpus's errors under a shape code that come from a rule a schema can't say, by case, file and key. A new case
 * of such a rule is named here, with why.
 */
const NOT_SHAPE: readonly { case: string; file: string; key: string; why: string }[] = [
	{
		case: "workflows/custom",
		file: ".shipfr/issues/ATL-2-book-the-train.md",
		key: "status",
		why: "a status against the project's workflow",
	},
	{
		case: "workflows/not-the-projects",
		file: ".shipfr/issues/ATL-1-plan-a-weekend-trip.md",
		key: "status",
		why: "a status against the project's workflow",
	},
	{
		case: "workflows/preset",
		file: ".shipfr/issues/ATL-2-book-the-train.md",
		key: "status",
		why: "a status against the project's workflow",
	},
	{
		case: "invalid/cycle",
		file: ".shipfr/cycles/cycle-1.md",
		key: "ends",
		why: "ends before starts",
	},
	{
		case: "links/blocked-by",
		file: ".shipfr/issues/ATL-4-pack.md",
		key: "blocked_by",
		why: "the issue blocked by itself",
	},
	{
		case: "links/related-and-duplicates",
		file: ".shipfr/issues/ATL-2-book-the-train.md",
		key: "related",
		why: "the issue related to itself",
	},
	{
		case: "invalid/resolution",
		file: ".shipfr/requests/ATL-1-q1-resolution.md",
		key: "request_uid",
		why: "a resolution against its request",
	},
];

const FOLDER_KINDS: Readonly<Record<string, ProjectFileKind>> = {
	issues: "issue",
	workflows: "workflow",
	milestones: "milestone",
	epics: "epic",
	cycles: "cycle",
	releases: "release",
	views: "view",
	comments: "comment",
	reviews: "review",
	evidence: "evidence",
	"git-links": "git-link",
	requests: "request",
	controls: "control",
	executions: "execution",
	imports: "import",
};

/** A corpus file's kind, as its path gives it; a mounted document is a decision when its `id` is `decision-<n>`. */
function kindOf(path: string, frontmatter: Readonly<Record<string, unknown>>): ProjectFileKind {
	if (path === ".shipfr/project.md") return "project";
	const [top, folder = "", name = ""] = path.split("/");
	if (top !== ".shipfr") {
		return /^decision-[1-9][0-9]*$/.test(String(frontmatter.id)) ? "decision" : "document";
	}
	const kind = Object.hasOwn(FOLDER_KINDS, folder) ? FOLDER_KINDS[folder] : undefined;
	if (kind === undefined) throw new Error(`${path} has no kind`);
	if (kind === "request" && /-resolution\.md$/i.test(name)) return "request-resolution";
	if (kind === "control" && /-ack\.md$/i.test(name)) return "control-ack";
	return kind;
}

/** One corpus file's frontmatter, as ShipFR parses it; null when it has none that parses. */
function frontmatterOf(name: string, path: string): Readonly<Record<string, unknown>> | null {
	const bytes = readFileSync(new URL(path, projectFolder(name)));
	if (!path.startsWith(".shipfr/")) {
		const document = parseDocument(bytes, path.slice(path.lastIndexOf("/") + 1));
		return document.ok ? document.frontmatter : null;
	}
	const source = parseSource(bytes);
	return source.ok ? source.data : null;
}

const ajv = new Ajv2020({ strict: true, allErrors: true });
const AJV = new Map(PROJECT_FILE_KINDS.map((kind) => [kind, ajv.compile(FORMAT_SCHEMAS[kind])]));

/** A value checked against a kind's schema by core's checker, and whether ajv agrees. */
function schemaCheck(
	kind: ProjectFileKind,
	value: unknown,
): { faults: SchemaFault[]; ajv: boolean } {
	const faults: SchemaFault[] = [];
	checkSchema(FORMAT_SCHEMAS[kind], value, faults);
	return { faults, ajv: AJV.get(kind)?.(value) ?? false };
}

const NAMES = caseNames();

/**
 * Each kind's keys as core's rules name them, read apart from the schemas: its `FileRules`, with the keys a schema
 * also requires, or for an import config the keys core takes.
 */
const RULE_TABLES: readonly [ProjectFileKind, FileRules | readonly string[], readonly string[]][] =
	[
		["project", DESCRIPTOR_RULES, []],
		["issue", ISSUE_RULES, []],
		["workflow", WORKFLOW_RULES, []],
		["milestone", MILESTONE_RULES, []],
		["epic", rulesOf(EPIC), []],
		["cycle", rulesOf(CYCLE), []],
		["release", rulesOf(RELEASE), []],
		["view", rulesOf(VIEW), []],
		["comment", COMMENT_RULES, []],
		// A review's and evidence's `plan_revision` is required as a key, which may be null.
		["review", REVIEW_RULES, ["plan_revision"]],
		["evidence", EVIDENCE_RULES, ["plan_revision"]],
		["git-link", GIT_LINK_RULES, []],
		["request", REQUEST_RULES, []],
		["request-resolution", RESOLUTION_RULES, []],
		["control", CONTROL_RULES, []],
		["control-ack", ACK_RULES, []],
		["execution", EXECUTION_RULES, []],
		["import", IMPORT_KEYS, []],
	];

const hex = (n: number, digit = "0"): string => digit.repeat(n);

/**
 * Values on both sides of each pattern a `$def` gives, and of the IDs and slugs written inline. Every mutation sets a
 * string-valued path to each of them, so a pattern looser or stricter than core's rule fails the mutation test.
 */
const EDGES: Readonly<Record<string, readonly string[]>> = {
	uid: [
		"01890a5d-ac96-7740-8000-00000000000a",
		"01890A5D-AC96-7740-8000-00000000000A",
		"01890a5d-ac96-7740-8000-00000000000",
		"01890a5d-ac96-7740-8000-00000000000aa",
		"01890a5dac9677408000-00000000000a",
		"{01890a5d-ac96-7740-8000-00000000000a}",
	],
	timestamp: [
		"2024-02-29T23:59:59Z",
		"2023-02-29T00:00:00Z",
		"2026-12-10T10:00:00.5Z",
		"2026-12-10T10:00:00+05:30",
		"2026-12-10T10:00:00+00:00",
		"2026-12-10T10:00:60Z",
		"2026-12-10T24:00:00Z",
		"2026-12-10t10:00:00z",
		"2026-12-10T10:00:00",
		"2026-12-10 10:00:00Z",
	],
	date: [
		"2024-02-29",
		"2023-02-29",
		"1900-02-29",
		"2000-02-29",
		"2026-04-30",
		"2026-04-31",
		"2026-13-01",
		"2026-00-10",
		"2026-12-1",
		"0000-01-01",
		"20261210",
	],
	line: [
		"a",
		" a ",
		"\t",
		" ",
		"　",
		"​",
		"\u0085",
		"a\u0085",
		"a b",
		"a ",
		"a\rb",
		"a\nb",
		"a\u0000b",
		"😀",
	],
	agent: ["a", "a-1", "a".repeat(32), "a".repeat(33), "a".repeat(64), "A", "1a", "a_b", "-a"],
	sha256: [
		`sha256:${hex(64)}`,
		`sha256:${hex(64, "a")}`,
		`sha256:${hex(64, "A")}`,
		`sha256:${hex(63)}`,
		`sha256:${hex(65)}`,
		`SHA256:${hex(64)}`,
		`sha256:${hex(64, "g")}`,
	],
	seal: [
		`hmac-sha256:${hex(64)}`,
		`hmac-sha256:${hex(64, "A")}`,
		`hmac-sha256:${hex(63)}`,
		`hmac-sha256:${hex(65)}`,
	],
	commit: [hex(7), hex(6), hex(40, "a"), hex(64), hex(65), hex(7, "A"), hex(7, "g")],
	repository: ["ab", "a", "a".repeat(32), "a".repeat(33), "a-", "1a", "Ab", "a_b"],
	execution_id: [
		"ATL-1-e1",
		"ATL-1.2-e3",
		"ATL-1-e0",
		"ATL-1-e01",
		"AB-1-e1",
		"A-1-e1",
		"ATL-01-e1",
		"ATL-1-E1",
	],
	branch: [
		"main",
		"feat/x",
		"x".repeat(255),
		"x".repeat(256),
		"-x",
		"a..b",
		"a.lock",
		"a.lock/b",
		"refs/x",
		"a/",
		"a.",
		"a b",
		"@",
		"a@{b",
		"a//b",
		".a",
		"a/.b",
		"a~b",
		"a:b",
		"/a",
		"é",
	],
	path: [
		"a/b",
		"x".repeat(1024),
		"x".repeat(1025),
		"/a",
		"C:x",
		"a\\b",
		"a//b",
		"./a",
		"a/..",
		"a/./b",
		"a/",
		"a\nb",
		"...",
		".a",
	],
	option_key: ["a", "1", "a-b", "-a", "A", "a_b", "a".repeat(32), "a".repeat(33)],
	issue_id: [
		"ATL-1",
		"AB-1",
		"A-1",
		"ABCDEFGHIJ-1",
		"ABCDEFGHIJK-1",
		"ATL-0",
		"ATL-01",
		"ATL-1.1",
		"ATL-1.0",
		"ATL-1.",
		"atl-1",
		"A1-1",
		"1A-1",
	],
	record_id: [
		"m-1",
		"m-0",
		"m-01",
		"e-1",
		"cycle-1",
		"r-1",
		"v-1",
		"ATL-1-c1",
		"ATL-1-r1",
		"ATL-1-ev1",
		"ATL-1-g1",
		"ATL-1-q1",
		"ATL-1-q1-resolution",
		"ATL-1-k1",
		"AC-1",
		"AC-01",
	],
	url: [
		"https://github.com/example/atlas/pull/7",
		"https://GitHub.com/example/atlas/pull/7",
		"https://github.com/example/atlas/pull/7/",
		"https://github.com/example/atlas/pull/7?x=1",
		"https://github.com/example/atlas/pull/7#top",
		"https://user@github.com/example/atlas/pull/7",
		"http://github.com/example/atlas/pull/7",
		"http://ci.example.com/runs/42",
		"HTTPS://ci.example.com/runs/42",
		"https://ci.example.com",
		"ftp://ci.example.com/runs/42",
		"mailto:dana@example.com",
		"trips/weekend.md",
		"/trips/weekend.md",
		"../trips.md",
	],
	slug: [
		"a",
		"any",
		"a_b",
		"a-b",
		"A",
		"1a",
		"a".repeat(32),
		"a".repeat(33),
		"todo",
		"done",
		"in_progress",
	],
};
const EDGE_STRINGS = [...new Set(Object.values(EDGES).flat())];

/** A path dropped: a mapping's key removed, or a list's item taken out. */
const DROP = Symbol("drop");

/** Values every path is set to, of each JSON type, and the numbers YAML gives that JSON has no form for. */
const VALUES: readonly unknown[] = [
	null,
	0,
	-1,
	1,
	1.5,
	12345,
	Number.MAX_VALUE,
	Number.POSITIVE_INFINITY,
	Number.NEGATIVE_INFINITY,
	Number.NaN,
	"",
	" ",
	"x",
	"two\nlines",
	true,
	false,
	[],
	["x"],
	[1],
	[null],
	[{}],
	{},
	{ a: 1 },
	{ shipfr: {} },
	{ acme: {} },
	{ "acme.tools-1": { a: 1 } },
	{ Acme: {} },
];

/** Changes of a string that keep it close: its case, a character more or less, white space around it. */
function variantsOf(value: string): string[] {
	return [
		value.toUpperCase(),
		value.toLowerCase(),
		`${value}x`,
		`${value}0`,
		`${value}-`,
		value.slice(0, -1),
		value.slice(1),
		`x${value}`,
		` ${value}`,
		`${value} `,
		`${value}\n`,
		value.repeat(2),
	];
}

type Path = readonly (string | number)[];

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A copy of a value with the value at a path set, or dropped; nothing else changes. */
function withValue(value: unknown, path: Path, next: unknown): unknown {
	const [step, ...rest] = path;
	if (step === undefined) return next;
	if (Array.isArray(value)) {
		const copy = [...value];
		if (rest.length === 0 && next === DROP) copy.splice(step as number, 1);
		else copy[step as number] = withValue(copy[step as number], rest, next);
		return copy;
	}
	const record = value as Record<string, unknown>;
	if (rest.length === 0 && next === DROP) {
		const { [step as string]: _dropped, ...without } = record;
		return without;
	}
	return { ...record, [step]: withValue(record[step as string], rest, next) };
}

function shortValue(value: unknown): string {
	if (typeof value === "number" && !Number.isFinite(value)) return String(value);
	const text = JSON.stringify(value) ?? String(value);
	return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

/**
 * A value's structure: its mappings' keys, its lists' lengths, its booleans, and the type of every other value. Two
 * files of one structure have the same paths to mutate, so one of them is enough.
 */
function structureOf(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(structureOf);
	if (isRecord(value)) {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, structureOf(item)]));
	}
	return typeof value === "boolean" || value === null ? value : typeof value;
}

/** A valid corpus file under `.shipfr/`: one a read alone gives no shape error, and one of each structure. */
interface Base {
	readonly name: string;
	readonly path: string;
	readonly kind: ProjectFileKind;
	readonly data: Record<string, unknown>;
	readonly source: Extract<ReturnType<typeof parseSource>, { ok: true }>;
	readonly owner: FileOwner;
}

/** Whether a read of a file with this frontmatter gives it no shape error. */
function judge(
	base: Pick<Base, "path" | "source" | "owner">,
	data: Record<string, unknown>,
): boolean {
	const read = { kind: "read" as const, source: { ...base.source, data }, modifiedAt: null };
	return !(fileDiagnostics(base.path, read, base.owner) ?? []).some(
		(d) => d.severity === "error" && SHAPE_CODES.has(d.code),
	);
}

function basesOf(): Base[] {
	const bases = new Map<string, Base>();
	for (const name of NAMES) {
		const owner = ownerOf(name);
		if (owner === null) continue;
		for (const path of Object.keys(expectedOf(name).files)) {
			if (!path.startsWith(".shipfr/")) continue;
			const source = parseSource(readFileSync(new URL(path, projectFolder(name))));
			if (!source.ok || !judge({ path, source, owner }, source.data)) continue;
			const kind = kindOf(path, source.data);
			const key = JSON.stringify([kind, structureOf(source.data)]);
			if (!bases.has(key)) bases.set(key, { name, path, kind, data: source.data, source, owner });
		}
	}
	return [...bases.values()];
}

const BASES = basesOf();
const MUTATED_KINDS = [...new Set(BASES.map((base) => base.kind))].sort();

/** One path of a base to mutate, with the values it is set to. */
interface Mutation {
	readonly base: Base;
	/** The base's frontmatter, or a copy with a key no base has set to the least it can be, to reach inside it. */
	readonly data: Readonly<Record<string, unknown>>;
	readonly path: Path;
	readonly values: readonly unknown[];
}

/** A data path as the schema names it: each list item `*`. */
const patternOf = (path: Path): string =>
	path.map((step) => (typeof step === "number" ? "*" : step)).join(".");

/**
 * Every path a kind's schema names a key or a list item at, as patterns (`criteria.*.id`): through `properties`,
 * `items`, `$ref` and every branch (`allOf`, `anyOf`, `oneOf`, `then`).
 */
function schemaPatterns(kind: ProjectFileKind): Set<string> {
	const schema = FORMAT_SCHEMAS[kind];
	const found = new Set<string>();
	const seen = new Set<string>();
	const visit = (node: SchemaNode | undefined, at: readonly string[]): void => {
		if (node === undefined) return;
		if (node.$ref !== undefined) {
			const name = node.$ref.slice("#/$defs/".length);
			const key = `${name} ${at.join(".")}`;
			if (!seen.has(key)) {
				seen.add(key);
				visit(schema.$defs?.[name], at);
			}
		}
		for (const [key, child] of Object.entries(node.properties ?? {})) {
			found.add([...at, key].join("."));
			visit(child, [...at, key]);
		}
		if (node.items !== undefined) {
			found.add([...at, "*"].join("."));
			visit(node.items, [...at, "*"]);
		}
		for (const branch of [...(node.allOf ?? []), ...(node.anyOf ?? []), ...(node.oneOf ?? [])]) {
			visit(branch, at);
		}
		visit(node.then, at);
	};
	visit(schema, []);
	return found;
}

/**
 * The values a path is set to: every type, every edge value, the values its schema lists (`enum`, `const`), every value
 * a corpus file of its kind holds there, and near copies of a string it held.
 */
function valuesFor(kind: ProjectFileKind, path: Path, was: unknown): unknown[] {
	const seeds = SEEDS.get(kind);
	const pattern = patternOf(path);
	const last = path.at(-1);
	const named = [
		...(seeds?.get(pattern) ?? []),
		// A key of a mapping the schema types by `additionalProperties`, such as an import's columns.
		...(typeof last === "string" ? (seeds?.get(`${patternOf(path.slice(0, -1))}.?`) ?? []) : []),
	];
	const known = [...named, was].filter((value) => typeof value === "string");
	const values = [
		...(was === undefined ? [] : [DROP]),
		...VALUES,
		...EDGE_STRINGS,
		...named,
		// Every word of each table contracts gives that holds a value seen here: all of a key's values, read apart from its schema.
		...WORD_TABLES.filter((table) => known.some((value) => table.includes(value))).flat(),
		...(typeof was === "string" ? variantsOf(was) : []),
		...(typeof was === "number" || was === undefined ? numbersNear(was) : []),
	];
	const seen = new Set<string>();
	return values.filter((value) => {
		const key =
			value === DROP ? "drop" : typeof value === "number" ? String(value) : JSON.stringify(value);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

/** The tables of words contracts exports (a list of strings, or a mapping of each word to true), such as the outcomes. */
const WORD_TABLES: readonly (readonly string[])[] = Object.values(CONTRACTS).flatMap(
	(value): string[][] => {
		if (Array.isArray(value)) {
			return value.length > 0 && value.every((each) => typeof each === "string") ? [value] : [];
		}
		if (
			isRecord(value) &&
			Object.keys(value).length > 0 &&
			Object.values(value).every((each) => each === true)
		) {
			return [Object.keys(value)];
		}
		return [];
	},
);

/** Whole numbers at the bounds a rule might set, and next to the number a path held. */
function numbersNear(was: number | undefined): number[] {
	const bounds = [
		2, 3, 4, 5, 6, 7, 8, 9, 10, 31, 32, 33, 63, 64, 65, 99, 100, 101, 255, 256, 500, 501, 1000,
	];
	return was === undefined ? bounds : [...bounds, was - 1, was + 1, was * 10];
}

/** For each kind and path pattern, the values its schema lists and every value a corpus file holds there. */
const SEEDS = seedsOf();

function seedsOf(): Map<ProjectFileKind, Map<string, unknown[]>> {
	const seeds = new Map<ProjectFileKind, Map<string, unknown[]>>();
	const addTo = (kind: ProjectFileKind, pattern: string, value: unknown): void => {
		const kindSeeds = seeds.get(kind) ?? new Map<string, unknown[]>();
		seeds.set(kind, kindSeeds);
		kindSeeds.set(pattern, [...(kindSeeds.get(pattern) ?? []), value]);
	};
	for (const kind of PROJECT_FILE_KINDS) {
		const schema = FORMAT_SCHEMAS[kind];
		const seen = new Set<string>();
		const visit = (node: SchemaNode | undefined, at: readonly string[]): void => {
			if (node === undefined) return;
			const pattern = at.join(".");
			if (node.$ref !== undefined && !seen.has(`${node.$ref} ${pattern}`)) {
				seen.add(`${node.$ref} ${pattern}`);
				visit(schema.$defs?.[node.$ref.slice("#/$defs/".length)], at);
			}
			if (node.const !== undefined) addTo(kind, pattern, node.const);
			for (const value of node.enum ?? []) addTo(kind, pattern, value);
			for (const [key, child] of Object.entries(node.properties ?? {})) visit(child, [...at, key]);
			if (node.items !== undefined) visit(node.items, [...at, "*"]);
			if (typeof node.additionalProperties === "object")
				visit(node.additionalProperties, [...at, "?"]);
			for (const branch of [...(node.allOf ?? []), ...(node.anyOf ?? []), ...(node.oneOf ?? [])]) {
				visit(branch, at);
			}
			visit(node.then, at);
		};
		visit(schema, []);
	}
	for (const name of NAMES) {
		for (const path of Object.keys(expectedOf(name).files)) {
			const frontmatter = frontmatterOf(name, path);
			if (frontmatter === null) continue;
			const kind = kindOf(path, frontmatter);
			const visit = (value: unknown, at: Path): void => {
				if (at.length > 0) addTo(kind, patternOf(at), value);
				if (Array.isArray(value)) {
					for (const [index, item] of value.entries()) visit(item, [...at, index]);
				} else if (isRecord(value))
					for (const [key, item] of Object.entries(value)) visit(item, [...at, key]);
			};
			visit(frontmatter, []);
		}
	}
	return seeds;
}

/**
 * Each base's mutations: every path it has; every key the schema names that a mapping of it lacks; and an item more at
 * the end of every list. A key or item no base has is so set in each base that could hold it.
 */
function mutationsOf(base: Base, patterns: ReadonlySet<string>): Mutation[] {
	const mutations: Mutation[] = [];
	const childrenOf = (pattern: string): string[] => {
		const prefix = pattern === "" ? "" : `${pattern}.`;
		return [...patterns]
			.filter((each) => each.startsWith(prefix) && !each.slice(prefix.length).includes("."))
			.map((each) => each.slice(prefix.length));
	};
	// The least value with what a pattern's children name: a list of the least item, or a mapping.
	const seedOf = (pattern: string): unknown => {
		const children = childrenOf(pattern);
		if (children.includes("*")) {
			return childrenOf(`${pattern}.*`).length > 0 ? [seedOf(`${pattern}.*`)] : [];
		}
		return {};
	};
	const visit = (data: Readonly<Record<string, unknown>>, value: unknown, at: Path): void => {
		const add = (path: Path, was: unknown): void => {
			mutations.push({ base, data, path, values: valuesFor(base.kind, path, was) });
		};
		if (Array.isArray(value)) {
			value.forEach((item, index) => {
				add([...at, index], item);
				visit(data, item, [...at, index]);
			});
			add([...at, value.length], undefined);
		} else if (isRecord(value)) {
			for (const [key, item] of Object.entries(value)) {
				add([...at, key], item);
				visit(data, item, [...at, key]);
			}
			for (const key of childrenOf(patternOf(at))) {
				if (key === "*" || Object.hasOwn(value, key)) continue;
				const path = [...at, key];
				add(path, undefined);
				if (childrenOf(patternOf(path)).length > 0) {
					const seed = seedOf(patternOf(path));
					visit(withValue(data, path, seed) as Record<string, unknown>, seed, path);
				}
			}
		}
	};
	visit(base.data, base.data, []);
	return mutations;
}

/** The mutations of each kind, at most about 3,000 to a test, so each test stays short on a loaded machine. */
const CHUNKS = MUTATED_KINDS.flatMap((kind) => {
	const patterns = schemaPatterns(kind);
	const chunks: { kind: ProjectFileKind; part: number; of: number; mutations: Mutation[] }[] = [];
	let size = Number.POSITIVE_INFINITY;
	for (const base of BASES.filter((each) => each.kind === kind)) {
		for (const mutation of mutationsOf(base, patterns)) {
			if (size + mutation.values.length > 3000) {
				chunks.push({ kind, part: chunks.length + 1, of: 0, mutations: [] });
				size = 0;
			}
			chunks.at(-1)?.mutations.push(mutation);
			size += mutation.values.length;
		}
	}
	return chunks.map((chunk) => ({ ...chunk, of: chunks.length }));
});

/**
 * The rules a mutation can break that compare one value of a file with another, which no JSON Schema says: a file
 * breaking one passes its schema and a read refuses it. Each names exactly when it is broken, so it excuses nothing
 * else.
 */
const NOT_SHAPE_RULES: readonly {
	kind: ProjectFileKind;
	why: string;
	/** Whether a file breaks the rule; `home` is the UID of the project it is judged against. */
	broken: (data: Readonly<Record<string, unknown>>, home: string) => boolean;
	/** A valid file changed to break the rule, from the first base `on` takes (any base of the kind without it). */
	example: (data: Readonly<Record<string, unknown>>) => Record<string, unknown>;
	on?: (data: Readonly<Record<string, unknown>>) => boolean;
}[] = [
	{
		kind: "project",
		why: "a forked_from naming the project's own uid",
		broken: ({ uid, forked_from: forks }) =>
			Array.isArray(forks) && forks.some((fork) => isRecord(fork) && fork.uid === uid),
		example: (data) => ({ ...data, forked_from: [{ uid: data.uid, at: "2026-12-09T10:00:00Z" }] }),
	},
	{
		kind: "issue",
		why: "a blocked_by entry naming the issue itself",
		broken: ({ uid, blocked_by: entries }, home) => namesItself(entries, uid, home),
		example: (data) => ({ ...data, blocked_by: [data.uid] }),
	},
	{
		kind: "issue",
		why: "a related entry naming the issue itself",
		broken: ({ uid, related }, home) => namesItself(related, uid, home),
		example: (data) => ({ ...data, related: [data.uid] }),
	},
	{
		kind: "request",
		why: "two options with one key",
		broken: ({ options }) => hasTwice(listOf(options).map((option) => option.key)),
		example: (data) => {
			const [first, second, ...rest] = listOf(data.options);
			return { ...data, options: [first, { ...second, key: first?.key }, ...rest] };
		},
		on: (data) => listOf(data.options).length >= 2,
	},
	{
		kind: "evidence",
		why: "two criteria with one id",
		broken: ({ criteria }) => hasTwice(listOf(criteria).map((criterion) => criterion.id)),
		example: (data) => {
			const [first] = listOf(data.criteria);
			return { ...data, criteria: [first, { ...first }] };
		},
	},
	{
		kind: "import",
		why: "two sources mapped to a target that takes one",
		broken: (data) =>
			mappingsOf(data).some((targets) =>
				hasTwice(targets.filter((target) => target !== "?" && !MANY_TARGETS.has(String(target)))),
			),
		example: (data) => ({ ...data, columns: { ...listOf([data.columns])[0], Other: "title" } }),
		on: (data) => data.source === "csv",
	},
	{
		kind: "import",
		why: "no source mapped to title or to status, with none undecided",
		broken: (data) => {
			if (data.source !== "csv" && data.source !== "json") return false;
			const targets = mappingsOf(data)[0] ?? [];
			return !targets.includes("?") && !(targets.includes("title") && targets.includes("status"));
		},
		example: (data) => {
			// Title's column goes, and each undecided one is skipped, so nothing is left open.
			const { Title: _title, ...rest } = listOf([data.columns])[0] ?? {};
			const columns = Object.fromEntries(
				Object.entries(rest).map(([from, to]) => [from, to === "?" ? "skip" : to]),
			);
			return { ...data, columns };
		},
		on: (data) => data.source === "csv" && isRecord(data.columns) && data.columns.Title === "title",
	},
	{
		kind: "cycle",
		why: "ends before starts",
		broken: ({ starts, ends }) =>
			typeof starts === "string" &&
			typeof ends === "string" &&
			date(starts) === null &&
			ends < starts,
		example: (data) => ({ ...data, ends: "2000-01-01" }),
	},
	{
		kind: "workflow",
		why: "a next naming no state of the workflow",
		broken: ({ states }) => {
			const slugs = new Set(statesOf(states).map((state) => state.slug));
			return statesOf(states).some(
				(state) => Array.isArray(state.next) && state.next.some((slug) => !slugs.has(slug)),
			);
		},
		example: (data) => withState(data, 0, { next: ["nowhere"] }),
	},
	{
		kind: "workflow",
		why: "two states with one slug",
		broken: ({ states }) => hasTwice(statesOf(states).map((state) => state.slug)),
		example: (data) => {
			const [first, second] = statesOf(data.states);
			// The second state takes the first's slug, and every next naming it names the first.
			const states = statesOf(data.states).map((state, index) => ({
				...state,
				slug: index === 1 ? first?.slug : state.slug,
				next: Array.isArray(state.next)
					? state.next.map((slug) => (slug === second?.slug ? first?.slug : slug))
					: state.next,
			}));
			return { ...data, states };
		},
	},
	{
		kind: "workflow",
		why: "two states with one label, ignoring case",
		broken: ({ states }) =>
			hasTwice(
				statesOf(states).map((state) =>
					typeof state.label === "string" ? state.label.toLowerCase() : state.label,
				),
			),
		example: (data) =>
			withState(data, 1, { label: String(statesOf(data.states)[0]?.label).toUpperCase() }),
	},
];

/** Whether a kind's rules are a list of its keys (an import config's) rather than its `FileRules`. */
function isKeyList(rules: FileRules | readonly string[]): rules is readonly string[] {
	return Array.isArray(rules);
}

/** The targets that take several sources in an import's columns, paths or keys (core's import-config.ts). */
const MANY_TARGETS: ReadonlySet<string> = new Set(["labels", "blocked_by", "field", "skip"]);

/** An import config's mappings of sources to targets, by the key its reader maps them in: the targets of each. */
function mappingsOf(data: Readonly<Record<string, unknown>>): unknown[][] {
	const key = data.source === "csv" ? "columns" : data.source === "json" ? "paths" : "keys";
	const mapping = data[key];
	return isRecord(mapping) ? [Object.values(mapping)] : [];
}

/** The mappings in a list. */
function listOf(value: unknown): Record<string, unknown>[] {
	return Array.isArray(value) ? value.filter(isRecord) : [];
}

/** Whether a list of links names the issue itself: its UID, or a mapping of the home project and its UID. */
function namesItself(entries: unknown, uid: unknown, home: string): boolean {
	return (
		Array.isArray(entries) &&
		entries.some((entry) =>
			isRecord(entry) ? entry.project_uid === home && entry.issue_uid === uid : entry === uid,
		)
	);
}

/** A workflow's file with one state's keys changed. */
function withState(
	data: Readonly<Record<string, unknown>>,
	at: number,
	keys: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
	const states = statesOf(data.states).map((state, index) =>
		index === at ? { ...state, ...keys } : state,
	);
	return { ...data, states };
}

/** A workflow's states that are mappings. */
function statesOf(states: unknown): Record<string, unknown>[] {
	return Array.isArray(states) ? states.filter(isRecord) : [];
}

function hasTwice(values: readonly unknown[]): boolean {
	const strings = values.filter((value) => typeof value === "string");
	return new Set(strings).size < strings.length;
}

/** Whether JSON holds a value as it is: YAML's `.inf`, `-.inf` and `.nan` have no JSON form. */
function isJson(value: unknown): boolean {
	if (typeof value === "number") return Number.isFinite(value);
	if (Array.isArray(value)) return value.every(isJson);
	return isRecord(value) ? Object.values(value).every(isJson) : true;
}

describe("the file format's schemas", () => {
	it("are one valid draft 2020-12 schema per file kind, named by its $id", () => {
		expect(Object.keys(FORMAT_SCHEMAS)).toStrictEqual([...PROJECT_FILE_KINDS]);
		for (const kind of PROJECT_FILE_KINDS) {
			const schema = FORMAT_SCHEMAS[kind];
			expect(ajv.validateSchema(schema), kind).toBe(true);
			expect(schema.$schema).toBe(SCHEMA_DRAFT);
			expect(schema.$id).toBe(`urn:shipfr:format:1:${kind}`);
			expect(schema.$id).toBe(formatSchemaId(kind));
			expect(schema.title).toBe(kind);
			expect(schema.type).toBe("object");
			// Open to unknown keys where format 1 keeps them: all but the import config, which ShipFR refuses.
			expect(schema.additionalProperties, kind).toBe(kind === "import" ? false : undefined);
		}
	});

	it("name every key core's rules name, and require the keys core requires", () => {
		for (const [kind, rules, alsoRequired] of RULE_TABLES) {
			if (isKeyList(rules)) {
				expect(Object.keys(FORMAT_SCHEMAS[kind].properties ?? {}).sort(), kind).toStrictEqual(
					[...rules].sort(),
				);
				continue;
			}
			const schema = FORMAT_SCHEMAS[kind];
			const keys = ["schema_version", ...Object.keys(rules.keys), ...rules.reserved].sort();
			expect(Object.keys(schema.properties ?? {}).sort(), kind).toStrictEqual(keys);
			const required = Object.entries(rules.keys)
				.filter(([, rule]) => rule.required)
				.map(([key]) => key);
			expect([...(schema.required ?? [])].sort(), kind).toStrictEqual(
				["schema_version", ...required, ...alsoRequired].sort(),
			);
		}
		const state = FORMAT_SCHEMAS.workflow.$defs?.state as SchemaNode;
		expect(Object.keys(state.properties ?? {}).sort()).toStrictEqual([...STATE_KEYS].sort());
	});

	it("pass every corpus file with no shape error and fail every one with one, as ajv does", () => {
		const found: string[] = [];
		const listed = new Set<string>();
		let failed = 0;
		let passed = 0;
		for (const name of NAMES) {
			for (const [path, file] of Object.entries(expectedOf(name).files)) {
				const frontmatter = frontmatterOf(name, path);
				if (frontmatter === null) continue;
				const kind = kindOf(path, frontmatter);
				const shape = file.diagnostics.filter((d) => {
					if (d.severity !== "error" || !SHAPE_CODES.has(d.code)) return false;
					const excused = NOT_SHAPE.find(
						(n) => n.case === name && n.file === path && n.key === d.key,
					);
					if (excused !== undefined) listed.add(`${name} ${path} ${d.key}`);
					return excused === undefined;
				});
				const { faults, ajv: ajvPasses } = schemaCheck(kind, frontmatter);
				const passes = faults.length === 0;
				if (passes !== ajvPasses) found.push(`${name}: ${path}: ajv says ${ajvPasses}`);
				if (shape.length > 0 && passes) {
					found.push(
						`${name}: ${path}: passes the ${kind} schema, but has ${shape.map((d) => `${d.code} (${d.key})`).join(", ")}`,
					);
				}
				if (shape.length === 0 && !passes) {
					found.push(
						`${name}: ${path}: has no shape error, but fails the ${kind} schema: ${faults.map((f) => faultMessage(f, "The frontmatter")).join(" ")}`,
					);
				}
				if (passes) passed++;
				else failed++;
			}
		}
		expect(found).toStrictEqual([]);
		// Every excused error is one the corpus has, so the list can't hide a stale entry.
		expect([...listed].sort()).toStrictEqual(
			NOT_SHAPE.map((n) => `${n.case} ${n.file} ${n.key}`).sort(),
		);
		expect(passed).toBeGreaterThan(100);
		expect(failed).toBeGreaterThan(30);
	});

	it("take exactly the dates and timestamps core takes, over the whole calendar", () => {
		const defs = FORMAT_SCHEMAS.cycle.$defs ?? {};
		const datePattern = new RegExp(defs.date?.pattern ?? "", "u");
		const timestampPattern = new RegExp(defs.timestamp?.pattern ?? "", "u");
		const found: string[] = [];
		const pad = (n: number, width: number): string => String(n).padStart(width, "0");
		const dates: string[] = [];
		// 28 to 30 February in every year, for the leap years; every month and day 0 to 32 in years of each kind.
		for (let year = 0; year <= 9999; year++) {
			for (const day of [28, 29, 30]) dates.push(`${pad(year, 4)}-02-${day}`);
		}
		for (const year of [0, 1900, 2000, 2023, 2024, 9999]) {
			for (let month = 0; month <= 13; month++) {
				for (let day = 0; day <= 32; day++)
					dates.push(`${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`);
			}
		}
		for (const value of dates) {
			if (datePattern.test(value) !== (date(value) === null)) found.push(`date ${value}`);
		}
		const days = [
			"0000-02-29",
			"0004-02-29",
			"0100-02-29",
			"1900-02-28",
			"1900-02-29",
			"2000-02-29",
			"2023-02-29",
			"2024-02-29",
			"2026-04-30",
			"2026-04-31",
			"2026-12-31",
			"2026-13-01",
			"2026-00-01",
			"2100-02-29",
			"2400-02-29",
			"9999-12-31",
		];
		const times = [
			"00:00:00",
			"09:05:07",
			"23:59:59",
			"24:00:00",
			"23:60:00",
			"23:59:60",
			"9:00:00",
			"12:00",
		];
		const ends = [
			"Z",
			".5Z",
			".123456789Z",
			".Z",
			"z",
			"",
			"+00:00",
			"+05:30",
			"-00:00",
			"Z ",
			" Z",
		];
		for (const day of days) {
			for (const time of times) {
				for (const end of ends) {
					for (const value of [
						`${day}T${time}${end}`,
						`${day}t${time}${end}`,
						`${day} ${time}${end}`,
					]) {
						if (timestampPattern.test(value) !== (timestamp(value) === null)) {
							found.push(`timestamp ${value}`);
						}
					}
				}
			}
		}
		expect(found).toStrictEqual([]);
		// Every year's 28 February, the 2,425 leap years' 29th, and the six years' real days.
		expect(dates.filter((value) => date(value) === null).length).toBe(10_000 + 2_425 + 6 * 365 + 3);
	});

	it("hold edge values on both sides of every pattern a $def gives", () => {
		const found: string[] = [];
		const patterns = new Map<string, string>();
		for (const kind of PROJECT_FILE_KINDS) {
			for (const [name, node] of Object.entries(FORMAT_SCHEMAS[kind].$defs ?? {})) {
				if (node.pattern !== undefined) patterns.set(name, node.pattern);
			}
		}
		for (const [name, pattern] of patterns) {
			const edges = Object.hasOwn(EDGES, name) ? EDGES[name] : undefined;
			if (edges === undefined) {
				found.push(`$defs.${name} has no edge values`);
				continue;
			}
			const regex = new RegExp(pattern, "u");
			if (!edges.some((edge) => regex.test(edge))) found.push(`$defs.${name}: no edge passes`);
			if (!edges.some((edge) => !regex.test(edge))) found.push(`$defs.${name}: no edge fails`);
		}
		expect(found).toStrictEqual([]);
	});

	it.each(CHUNKS)(
		"fail mutated valid $kind files (part $part of $of) exactly when a read gives an error, at every path, as ajv does",
		({ kind, mutations: planned }) => {
			const found: string[] = [];
			let mutations = 0;
			for (const { base, data: before, path, values } of planned) {
				for (const value of values) {
					const data = withValue(before, path, value) as Record<string, unknown>;
					mutations++;
					const verdict = judge(base, data);
					const { faults, ajv: ajvPasses } = schemaCheck(kind, data);
					const schema = faults.length === 0;
					const broken = schema
						? NOT_SHAPE_RULES.filter(
								(rule) => rule.kind === kind && rule.broken(data, base.owner.uid),
							)
						: [];
					const shown = `${base.name}: ${base.path}: ${path.join(".")} ${value === DROP ? "dropped" : `= ${shortValue(value)}`}`;
					// ajv reads JSON, which has no infinite number and no NaN: it is asked only of data JSON holds.
					if (schema !== ajvPasses && isJson(data)) found.push(`${shown}: ajv says ${ajvPasses}`);
					const expected = schema && broken.length === 0;
					if (verdict !== expected) {
						found.push(
							`${shown}: core ${verdict ? "accepts" : "refuses"} it; the ${kind} schema ${schema ? "passes" : `fails: ${faults.map((f) => faultMessage(f, "The frontmatter")).join(" ")}`}${broken.length > 0 ? `; it breaks ${broken.map((rule) => rule.why).join(", ")}` : ""}`,
						);
					}
				}
			}
			expect(found.slice(0, 40)).toStrictEqual([]);
			expect(mutations).toBeGreaterThan(0);
		},
	);

	it.each(NOT_SHAPE_RULES)(
		"excuse only $why, a rule core keeps and the $kind schema can't say",
		(rule) => {
			const base = BASES.find((each) => each.kind === rule.kind && (rule.on?.(each.data) ?? true));
			if (base === undefined) throw new Error(`no valid ${rule.kind} file to break`);
			const data = rule.example(base.data);
			expect(rule.broken(base.data, base.owner.uid)).toBe(false);
			expect(rule.broken(data, base.owner.uid)).toBe(true);
			expect(schemaCheck(rule.kind, data).faults).toStrictEqual([]);
			expect(judge(base, data)).toBe(false);
		},
	);

	it.each(RULE_TABLES)(
		"start from a valid file holding each key core's rules name for a %s",
		(kind, rules) => {
			const held = new Set(
				BASES.filter((base) => base.kind === kind).flatMap((base) => Object.keys(base.data)),
			);
			const keys = isKeyList(rules) ? rules : ["schema_version", ...Object.keys(rules.keys)];
			expect(keys.filter((key) => !held.has(key))).toStrictEqual([]);
		},
	);

	it("mutate a valid file of every kind under .shipfr/", () => {
		expect(MUTATED_KINDS).toStrictEqual(
			PROJECT_FILE_KINDS.filter((kind) => kind !== "document" && kind !== "decision").sort(),
		);
	});
});

/** The project a case's files are judged against, read from its descriptor; null when it has no usable `uid`. */
function ownerOf(name: string): FileOwner | null {
	const source = parseSource(readFileSync(new URL(".shipfr/project.md", projectFolder(name))));
	if (!source.ok) return null;
	const { uid, key, forked_from: forks } = source.data;
	if (typeof uid !== "string" || !/^[0-9a-f-]{36}$/.test(uid)) return null;
	return {
		uid,
		key: typeof key === "string" ? key : null,
		forked_from: Array.isArray(forks) ? (forks as ForkedFrom[]) : [],
		descriptor: { file: ".shipfr/project.md", revision: source.revision },
	};
}
