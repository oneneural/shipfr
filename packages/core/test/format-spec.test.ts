import { readdirSync, readFileSync, statSync } from "node:fs";
import {
	FORMAT_SCHEMAS,
	PROJECT_FILE_KINDS,
	type ProjectFileKind,
	WORKFLOW_PRESETS,
	type WorkflowPreset,
} from "@shipfr/contracts";
import { parseSource } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { COMMENT_RULES } from "../src/comments.ts";
import { ACK_RULES, CONTROL_RULES } from "../src/controls.ts";
import { CYCLE } from "../src/cycles.ts";
import { EPIC } from "../src/epics.ts";
import { EVIDENCE_RULES } from "../src/evidence.ts";
import { EXECUTION_RULES } from "../src/executions.ts";
import type { FileRules, ReadSource } from "../src/frontmatter-rules.ts";
import { GIT_LINK_RULES } from "../src/git-links.ts";
import { KEYS as IMPORT_KEYS } from "../src/import-config.ts";
import { MILESTONE_RULES } from "../src/milestones.ts";
import { rulesOf } from "../src/planning-records.ts";
import { readRecordKeys } from "../src/record-ids.ts";
import { RELEASE } from "../src/releases.ts";
import { REQUEST_RULES, RESOLUTION_RULES } from "../src/requests.ts";
import { REVIEW_RULES } from "../src/reviews.ts";
import { DESCRIPTOR_RULES, validateDescriptor } from "../src/validate-descriptor.ts";
import { ISSUE_RULES, validateIssue } from "../src/validate-issue.ts";
import {
	RESERVED,
	STATE_KEYS,
	validateWorkflow,
	WORKFLOW_RULES,
} from "../src/validate-workflow.ts";
import { VIEW } from "../src/views.ts";

// The published file format (docs/format/, ADR 0037): every example is a corpus file byte for byte, and the key
// tables list exactly the keys the validators define or reserve.

const spec = new URL("../../../docs/format/", import.meta.url);
const corpus = new URL("conformance/", spec);
const pages = readdirSync(spec)
	.filter((name) => name.endsWith(".md"))
	.sort();
const lines = (page: string): string[] => readFileSync(new URL(page, spec), "utf8").split("\n");

const MARKER = /^<!-- fixture: (\S+) -->$/;
const OPEN = /^````\w*$/;

interface Example {
	readonly page: string;
	readonly line: number;
	/** The corpus file, from `docs/format/conformance/`. */
	readonly path: string | null;
	readonly text: string;
}

/** Every four-backtick example of the spec, with the corpus file the marker on the line above names. */
function examples(): Example[] {
	const found: Example[] = [];
	for (const page of pages) {
		const all = lines(page);
		for (let i = 0; i < all.length; i += 1) {
			if (!OPEN.test(all[i] ?? "")) continue;
			const end = all.indexOf("````", i + 1);
			if (end === -1) throw new Error(`${page}:${i + 1}: an example is never closed`);
			const marker = MARKER.exec(all[i - 1] ?? "");
			found.push({
				page,
				line: i + 1,
				path: marker?.[1] ?? null,
				text: `${all.slice(i + 1, end).join("\n")}\n`,
			});
			i = end;
		}
	}
	return found;
}

const EXAMPLES = examples();
const where = (example: Example): string => `${example.page}:${example.line}`;

describe("every spec example is a corpus file", () => {
	it("each example has a fixture marker, and each marker an example", () => {
		expect(EXAMPLES.filter((example) => example.path === null).map(where)).toStrictEqual([]);
		const markers = pages.flatMap((page) =>
			lines(page).flatMap((line, i, all) =>
				MARKER.test(line) && !OPEN.test(all[i + 1] ?? "") ? [`${page}:${i + 1}`] : [],
			),
		);
		expect(markers).toStrictEqual([]);
		expect(EXAMPLES.length).toBeGreaterThan(0);
	});

	it("a marker is never followed by another kind of fence, and is never misspelt", () => {
		const loose = pages.flatMap((page) =>
			lines(page).flatMap((line, i, all) => {
				const at = `${page}:${i + 1}`;
				if (/^\s*<!--\s*fixture/.test(line) && !MARKER.test(line))
					return [`${at}: a misspelt marker`];
				if (
					MARKER.test(line) &&
					/^\s*(`{3,}|~{3,})/.test(all[i + 1] ?? "") &&
					!OPEN.test(all[i + 1] ?? "")
				) {
					return [`${at}: a marker above a fence that is not four backticks`];
				}
				if (/^````/.test(line) && !OPEN.test(line) && line !== "````")
					return [`${at}: an odd four-backtick fence`];
				return [];
			}),
		);
		expect(loose).toStrictEqual([]);
	});

	it.each(
		EXAMPLES.filter((example) => example.path !== null).map((example) => [where(example), example]),
	)("%s is byte-equal to its corpus file", (_, example) => {
		const file = readFileSync(new URL(example.path as string, corpus));
		expect(Buffer.from(example.text, "utf8").equals(file)).toBe(true);
	});

	it("every corpus file is under 4096 bytes, the lowest size limit a reader may set", () => {
		const large = corpusFiles(corpus).filter((file) => statSync(file).size >= 4096);
		expect(large.map((file) => file.pathname)).toStrictEqual([]);
	});
});

describe("every marked file is valid", () => {
	const marked = EXAMPLES.flatMap((example) => (example.path === null ? [] : [example.path]));
	it.each(marked)("%s", (path) => {
		// Its case says so, and `conformance.test.ts` holds ShipFR to its case: an example is never an invalid file.
		const at = path.indexOf("/project/");
		const expected = JSON.parse(
			readFileSync(new URL(`${path.slice(0, at)}/expected.json`, corpus), "utf8"),
		) as { files: Record<string, { valid: boolean }> };
		expect([path, expected.files[path.slice(at + "/project/".length)]?.valid]).toStrictEqual([
			path,
			true,
		]);
		// The descriptor, issues and workflows are judged here too, by their own rules.
		const errors = judge(path)?.filter((d) => d.severity === "error") ?? [];
		expect(errors).toStrictEqual([]);
	});
});

/** The diagnostics a descriptor's, issue's or workflow's own rules give; an issue's status against its workflow. */
function judge(path: string) {
	const source = (): ReadSource => parse(new URL(path, corpus));
	if (path.endsWith("/.shipfr/project.md")) return validateDescriptor(source()).diagnostics;
	if (path.includes("/.shipfr/workflows/")) return validateWorkflow(source()).diagnostics;
	if (path.includes("/.shipfr/issues/")) {
		return validateIssue(source(), statesOf(path.slice(0, path.indexOf("/.shipfr/")))).diagnostics;
	}
	return null;
}

/** The states of the workflow a case's descriptor names: a preset, or its workflow file. */
function statesOf(project: string): readonly string[] {
	const descriptor = parse(new URL(`${project}/.shipfr/project.md`, corpus));
	const named = descriptor.data.workflow;
	if (typeof named === "string" && named.endsWith(".md")) {
		const file = parse(new URL(`${project}/.shipfr/workflows/${named}`, corpus));
		const definition = validateWorkflow(file).definition;
		if (definition === null) throw new Error(`${project}: ${named} is invalid`);
		return definition.states.map((state) => state.slug);
	}
	const preset = WORKFLOW_PRESETS[(named as WorkflowPreset | undefined) ?? "simple"];
	return preset.states.map((state) => state.slug);
}

function parse(file: URL): ReadSource {
	const source = parseSource(readFileSync(file));
	if (!source.ok) throw new Error(`${file.pathname}: ${JSON.stringify(source.diagnostics)}`);
	return source;
}

describe("the diagnostics table", () => {
	// Each code's Key cell: the keys it names in backticks, "the key" for any key, and "none" for no key.
	const keyCells = new Map(
		lines("README.md").flatMap((line) => {
			const cells = line.split("|").map((cell) => cell.trim());
			const code = /^`([a-z_]+\.[a-z_]+)`$/.exec(cells[1] ?? "")?.[1];
			return code === undefined ? [] : [[code, cells[3] ?? ""] as const];
		}),
	);
	const given: { case: string; code: string; key: string | undefined }[] = [];
	for (const file of corpusFiles(new URL("cases/", corpus))) {
		if (!file.pathname.endsWith("/expected.json")) continue;
		const expected = JSON.parse(readFileSync(file, "utf8")) as {
			files: Record<string, { diagnostics: { code: string; key?: string }[] }>;
		};
		for (const { diagnostics } of Object.values(expected.files)) {
			for (const { code, key } of diagnostics) given.push({ case: file.pathname, code, key });
		}
	}

	it("lists every code a corpus case gives", () => {
		expect(
			sorted([...new Set(given.map((d) => d.code))].filter((c) => !keyCells.has(c))),
		).toStrictEqual([]);
	});

	it("gives the key every corpus diagnostic carries", () => {
		const wrong = given.filter(({ code, key }) => {
			const cell = keyCells.get(code);
			if (cell === undefined) return false;
			if (key === undefined) return !/\bnone\b/.test(cell);
			if (/\bthe key\b/.test(cell)) return false;
			return ![...cell.matchAll(/`([a-z0-9_]+)`/g)].some((m) => m[1] === key);
		});
		expect(wrong.map((d) => `${d.code} ${d.key ?? "(no key)"} in ${d.case}`)).toStrictEqual([]);
	});
});

function corpusFiles(folder: URL): URL[] {
	return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
		const url = new URL(entry.isDirectory() ? `${entry.name}/` : entry.name, folder);
		return entry.isDirectory() ? corpusFiles(url) : [url];
	});
}

/** The rows of the table after `<!-- <kind>: <name> -->` in a page: each key, and its Required cell. */
function table(page: string, marker: string): Map<string, string> {
	const all = lines(page);
	const at = all.indexOf(`<!-- ${marker} -->`);
	if (at === -1) throw new Error(`${page} has no table marked ${marker}`);
	const rows = new Map<string, string>();
	for (const line of all.slice(at + 3)) {
		if (!line.startsWith("|")) break;
		const cells = line.split("|").map((cell) => cell.trim());
		const key = /^`([a-z0-9_]+)`$/.exec(cells[1] ?? "")?.[1];
		if (key === undefined) throw new Error(`${page}: a row of ${marker} names no key: ${line}`);
		rows.set(key, cells[2] ?? "");
	}
	return rows;
}

const sorted = (keys: Iterable<string>): string[] => [...keys].sort();

/** Each file kind's page, the name its tables are marked with, and the rules core judges it by (none for a document). */
const KINDS: Readonly<
	Record<ProjectFileKind, readonly [page: string, marker: string, FileRules | null]>
> = {
	project: ["project.md", "descriptor", DESCRIPTOR_RULES],
	issue: ["issues.md", "issue", ISSUE_RULES],
	workflow: ["workflows.md", "workflow", WORKFLOW_RULES],
	milestone: ["planning.md", "milestone", MILESTONE_RULES],
	epic: ["planning.md", "epic", rulesOf(EPIC)],
	cycle: ["planning.md", "cycle", rulesOf(CYCLE)],
	release: ["planning.md", "release", rulesOf(RELEASE)],
	view: ["planning.md", "view", rulesOf(VIEW)],
	comment: ["records.md", "comment", COMMENT_RULES],
	review: ["records.md", "review", REVIEW_RULES],
	evidence: ["records.md", "evidence", EVIDENCE_RULES],
	"git-link": ["records.md", "git-link", GIT_LINK_RULES],
	request: ["records.md", "request", REQUEST_RULES],
	"request-resolution": ["records.md", "request-resolution", RESOLUTION_RULES],
	control: ["records.md", "control", CONTROL_RULES],
	"control-ack": ["records.md", "control-ack", ACK_RULES],
	execution: ["records.md", "execution", EXECUTION_RULES],
	import: ["imports.md", "import", null],
	document: ["documents.md", "document", null],
	decision: ["documents.md", "decision", null],
};

/** A table that may be left out: none when the page has no such marker. */
function tableOrNone(page: string, marker: string): Map<string, string> {
	return lines(page).includes(`<!-- ${marker} -->`) ? table(page, marker) : new Map();
}

describe("the key tables list every key the validators define or reserve", () => {
	it("every file kind has a key table", () => {
		expect(sorted(Object.keys(KINDS))).toStrictEqual(sorted(PROJECT_FILE_KINDS));
	});

	it.each(Object.entries(KINDS))("%s", (kind, [page, marker, rules]) => {
		const schema = FORMAT_SCHEMAS[kind as ProjectFileKind];
		const keys = table(page, `keys: ${marker}`);
		const reserved = tableOrNone(page, `reserved: ${marker}`);
		// Every key the validator knows is in one of the two tables, and no other: an import config's every key, and a
		// document's record and lifecycle keys, which the schema names as ShipFR reads them.
		const known =
			rules !== null
				? ["schema_version", ...Object.keys(rules.keys), ...rules.reserved]
				: kind === "import"
					? IMPORT_KEYS
					: Object.keys(schema.properties ?? {});
		expect(sorted([...keys.keys(), ...reserved.keys()])).toStrictEqual(sorted(known));
		// A key the spec reserves is reserved in the code. The spec may give a meaning to a key the generic checks
		// keep as reserved (the descriptor's `workflow` and an issue's `rank`, judged elsewhere), never the other way.
		const codeReserved = rules?.reserved ?? new Set<string>();
		expect(sorted(reserved.keys()).filter((key) => !codeReserved.has(key))).toStrictEqual([]);
		// Required as the schema requires it, which a test holds to ShipFR's rules: a key some values of another key
		// need (a decision's `options`, a Git link's target) is not.
		const required = new Set(schema.required ?? []);
		for (const [key, cell] of keys) {
			expect([key, cell]).toStrictEqual([key, required.has(key) ? "yes" : "no"]);
		}
	});

	it.each(["document", "decision"])(
		"%s: the keys a bad value of gives document.bad_value are the ones core's readRecordKeys checks",
		(marker) => {
			const rows = lines("documents.md");
			const at = rows.indexOf(`<!-- keys: ${marker} -->`);
			const badValue = new Map<string, boolean>();
			for (const line of rows.slice(at + 3)) {
				if (!line.startsWith("|")) break;
				const cells = line.split("|").map((cell) => cell.trim());
				const key = /^`([a-z0-9_]+)`$/.exec(cells[1] ?? "")?.[1] ?? "";
				badValue.set(key, (cells[5] ?? "").includes("`document.bad_value`"));
			}
			// Every key of the table with a value no rule takes, so each key core checks is named once.
			const read = readRecordKeys(Object.fromEntries([...badValue.keys()].map((key) => [key, {}])));
			expect(read.diagnostics.every((d) => d.code === "document.bad_value")).toBe(true);
			expect(sorted(new Set(read.diagnostics.map((d) => d.key ?? "")))).toStrictEqual(
				sorted([...badValue].filter(([, bad]) => bad).map(([key]) => key)),
			);
		},
	);

	it("a workflow's states", () => {
		const keys = table("workflows.md", "keys: workflow-state");
		expect(sorted(keys.keys())).toStrictEqual(sorted(STATE_KEYS));
		expect(sorted(table("workflows.md", "reserved: workflow").keys())).toStrictEqual(
			sorted(RESERVED),
		);
		// Required as the validator judges it: leaving the key out of a state is `validation.missing_key`.
		for (const [key, required] of keys) {
			const state: Record<string, string> = {
				slug: "done",
				label: '"Done"',
				category: "done",
				next: "any",
			};
			delete state[key];
			const body = Object.entries(state).map(([name, value], i) =>
				i === 0 ? `  - ${name}: ${value}` : `    ${name}: ${value}`,
			);
			const text = ["---", "schema_version: 1", 'name: "W"', "states:", ...body, "---", ""];
			const parsed = parseSource(new TextEncoder().encode(text.join("\n")));
			if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
			const missing = validateWorkflow(parsed).diagnostics.some(
				(d) => d.code === "validation.missing_key",
			);
			expect([key, required]).toStrictEqual([key, missing ? "yes" : "no"]);
		}
	});
});
