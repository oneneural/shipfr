import { readdirSync, readFileSync, statSync } from "node:fs";
import { WORKFLOW_PRESETS, type WorkflowPreset } from "@shipfr/contracts";
import { parseSource } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import type { FileRules, ReadSource } from "../src/frontmatter-rules.ts";
import { DESCRIPTOR_RULES, validateDescriptor } from "../src/validate-descriptor.ts";
import { ISSUE_RULES, validateIssue } from "../src/validate-issue.ts";
import {
	RESERVED,
	STATE_KEYS,
	validateWorkflow,
	WORKFLOW_RULES,
} from "../src/validate-workflow.ts";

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

describe("every marked descriptor, issue and workflow has no error", () => {
	const marked = EXAMPLES.flatMap((example) => (example.path === null ? [] : [example.path]));
	it.each(marked)("%s", (path) => {
		const source = parse(new URL(path, corpus));
		const errors = judge(path, source).filter((d) => d.severity === "error");
		expect(errors).toStrictEqual([]);
	});
});

/** The diagnostics a file's own rules give, by its kind; an issue's status against its case's workflow. */
function judge(path: string, source: ReadSource) {
	if (path.endsWith("/.shipfr/project.md")) return validateDescriptor(source).diagnostics;
	if (path.includes("/.shipfr/workflows/")) return validateWorkflow(source).diagnostics;
	if (path.includes("/.shipfr/issues/")) {
		return validateIssue(source, statesOf(path.slice(0, path.indexOf("/.shipfr/")))).diagnostics;
	}
	throw new Error(`${path}: the test doesn't know this kind of file yet`);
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
		const key = /^`([a-z_]+)`$/.exec(cells[1] ?? "")?.[1];
		if (key === undefined) throw new Error(`${page}: a row of ${marker} names no key: ${line}`);
		rows.set(key, cells[2] ?? "");
	}
	return rows;
}

const sorted = (keys: Iterable<string>): string[] => [...keys].sort();

describe("the key tables list every key the validators define or reserve", () => {
	const kinds: [string, string, FileRules][] = [
		["descriptor", "project.md", DESCRIPTOR_RULES],
		["issue", "issues.md", ISSUE_RULES],
		["workflow", "workflows.md", WORKFLOW_RULES],
	];

	it.each(kinds)("%s", (kind, page, rules) => {
		const keys = table(page, `keys: ${kind}`);
		const reserved = table(page, `reserved: ${kind}`);
		// Every key the validator knows is in one of the two tables, and no other.
		expect(sorted([...keys.keys(), ...reserved.keys()])).toStrictEqual(
			sorted(["schema_version", ...Object.keys(rules.keys), ...rules.reserved]),
		);
		// A key the spec reserves is reserved in the code. The spec may give a meaning to a key the generic checks
		// keep as reserved (the descriptor's `workflow` and an issue's `rank`, judged elsewhere), never the other way.
		expect(sorted(reserved.keys()).filter((key) => !rules.reserved.has(key))).toStrictEqual([]);
		for (const [key, required] of keys) {
			const expected = key === "schema_version" || rules.keys[key]?.required === true;
			expect([key, required]).toStrictEqual([key, expected ? "yes" : "no"]);
		}
	});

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
