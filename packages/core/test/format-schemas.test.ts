import { readFileSync } from "node:fs";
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
		const tables: readonly [ProjectFileKind, FileRules, readonly string[]][] = [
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
		];
		for (const [kind, rules, alsoRequired] of tables) {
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

	it("fail a mutated valid file exactly when a read gives it an error, as ajv does", () => {
		const values: readonly unknown[] = [
			null,
			0,
			-1,
			1.5,
			12345,
			"",
			" ",
			"x",
			"two\nlines",
			true,
			[],
			["x"],
			[1],
			{},
			{ a: 1 },
			{ shipfr: {} },
		];
		const found: string[] = [];
		let mutations = 0;
		for (const name of NAMES) {
			const owner = ownerOf(name);
			if (owner === null) continue;
			for (const path of Object.keys(expectedOf(name).files)) {
				if (!path.startsWith(".shipfr/")) continue;
				const bytes = readFileSync(new URL(path, projectFolder(name)));
				const source = parseSource(bytes);
				if (!source.ok) continue;
				const judge = (data: Record<string, unknown>): boolean => {
					const read = { kind: "read" as const, source: { ...source, data }, modifiedAt: null };
					const errors = (fileDiagnostics(path, read, owner) ?? []).filter(
						(d) => d.severity === "error" && SHAPE_CODES.has(d.code),
					);
					return errors.length === 0;
				};
				// Only a file a read alone gives no error is a base.
				if (!judge(source.data)) continue;
				const kind = kindOf(path, source.data);
				for (const key of Object.keys(source.data)) {
					const { [key]: _dropped, ...without } = source.data;
					for (const data of [
						without,
						...values.map((value) => ({ ...source.data, [key]: value })),
					]) {
						mutations++;
						const core = judge(data);
						const { faults, ajv: ajvPasses } = schemaCheck(kind, data);
						const schema = faults.length === 0;
						const shown = `${name}: ${path}: ${key} ${Object.hasOwn(data, key) ? `= ${JSON.stringify(data[key])}` : "dropped"}`;
						if (schema !== ajvPasses) found.push(`${shown}: ajv says ${ajvPasses}`);
						if (core !== schema) {
							found.push(
								`${shown}: core ${core ? "accepts" : "refuses"} it, the ${kind} schema ${schema ? "passes" : `fails: ${faults.map((f) => faultMessage(f, "The frontmatter")).join(" ")}`}`,
							);
						}
					}
				}
			}
		}
		expect(found).toStrictEqual([]);
		expect(mutations).toBeGreaterThan(5000);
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
