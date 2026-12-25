import type {
	BulkItem,
	CycleMoveUnfinished,
	Diagnostic,
	ErrorCode,
	HealthReport,
	IssueBulkEdit,
	McpCheck,
	ShipfrError,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { diagnosticLines } from "../src/human/format.ts";
import { printable } from "../src/human/plain.ts";
import * as human from "../src/human.ts";
import { createStyle } from "../src/style.ts";

// SHIP-380: no error or warning the CLI prints can paint or move the reader's terminal through text it repeats, such
// as a path given or a file's title. Its control characters print as `\uXXXX`, as in the text reports.

/** Red, a carriage return, a line that looks like an error, C1's CSI and a right-to-left override. */
const BAD = "a\u001b[31mX\r\nerror: forged\u009b2J\u202e";
const SAFE = "a\\u001b[31mX\\u000d\\u000aerror: forged\\u009b2J\\u202e";

const plainCtx: human.HumanContext = { style: createStyle(false), home: "/home/dana" };
const colourCtx: human.HumanContext = { style: createStyle(true), home: "/home/dana" };

/** Fails on any control character but the line feeds the renderer itself writes. */
function expectSafe(text: string): void {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this looks for.
	expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e]/);
	expect(text).toContain(SAFE);
	expect(text).not.toMatch(/^error: forged/m);
}

/** The text without the styling ShipFR paints itself. */
function unpainted(text: string): string {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: the styles' own escapes.
	return text.replace(/\u001b\[(?:1|2|22|31|32|33|39)m/g, "");
}

const failure = (code: ErrorCode, details: ShipfrError["details"] = {}): ShipfrError => ({
	code,
	message: `No project at ${BAD}.`,
	hint: `Look in ${BAD}.`,
	details,
});

const warning: Diagnostic = {
	code: "link.unresolved",
	severity: "warning",
	message: `See ${BAD}.`,
};

describe("an error's text", () => {
	it("escapes control characters in its message and hint, one line each", () => {
		expect(human.failure(failure("not_found.project"), plainCtx)).toBe(
			`error: No project at ${SAFE}. (not_found.project)\nhint: Look in ${SAFE}.\n`,
		);
	});

	it("keeps its own colour, and paints nothing the text asks for", () => {
		const text = human.failure(failure("not_found.project"), colourCtx);
		expect(text.startsWith(colourCtx.style.error("error:"))).toBe(true);
		expect(unpainted(text)).toBe(human.failure(failure("not_found.project"), plainCtx));
	});

	it.each<[string, ErrorCode, Record<string, unknown>]>([
		[
			"a refused move's states and reasons",
			"workflow.transition_refused",
			{ issue: BAD, labels: { from: BAD, to: BAD }, reasons: [{ message: BAD }] },
		],
		["a claim's lease end", "conflict.claim_held", { expires_at: BAD }],
		["its diagnostics", "validation.failed" as ErrorCode, { diagnostics: [warning] }],
		[
			"the issues with an unmapped status",
			"workflow.unmapped_status",
			{ issues: [{ id: BAD, status: BAD, title: BAD, file: BAD }] },
		],
		[
			"an ambiguous heading's candidates",
			"invalid_input",
			{
				reason: "ambiguous_heading",
				candidates: [{ line: 1, level: 2, text: BAD, parents: [BAD] }],
			},
		],
		[
			"a document's headings",
			"not_found.heading",
			{ headings: [{ line: 1, level: 2, text: BAD, parents: [] }] },
		],
		[
			"an ambiguous ID's candidates",
			"identity.ambiguous_id",
			{ candidates: [{ id: BAD, uid: BAD, file: BAD }] },
		],
		[
			"the candidate projects",
			"identity.ambiguous_key" as ErrorCode,
			{ candidates: [{ key: BAD, name: BAD, path: `/home/dana/${BAD}`, uid: BAD }] },
		],
	])("escapes %s", (_what, code, details) => {
		const lines = human.failure(failure(code, details), plainCtx).split("\n").slice(1, -2);
		expect(lines.length).toBeGreaterThan(0);
		expectSafe(lines.join("\n"));
	});

	it("leaves the error it was given as it was, for --json", () => {
		const error = failure("not_found.project", { path: BAD, list: [BAD] });
		const before = structuredClone(error);
		human.failure(error, plainCtx);
		expect(error).toStrictEqual(before);
	});

	it("prints text without control characters as it is", () => {
		const message = "Can't read ~/dév/日本/🚀 «x»: it isn't there.";
		expect(human.failure({ code: "io.failure", message }, plainCtx)).toBe(
			`error: ${message} (io.failure)\n`,
		);
	});
});

describe("printable", () => {
	it("copies plain data with every string escaped, and nothing else changed", () => {
		const given = { a: BAD, n: 1, no: null, yes: true, gone: undefined, deep: [{ b: [BAD] }] };
		expect(printable(given)).toStrictEqual({
			a: SAFE,
			n: 1,
			no: null,
			yes: true,
			gone: undefined,
			deep: [{ b: [SAFE] }],
		});
	});

	it("keeps a key named __proto__ as data", () => {
		const given = JSON.parse('{"__proto__":{"x":"y"}}') as object;
		const copy = printable(given);
		expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
		expect(JSON.stringify(copy)).toBe('{"__proto__":{"x":"y"}}');
	});
});

describe("an error or warning printed inside other output", () => {
	it("is escaped as a warning and as a file's problem", () => {
		expectSafe(human.warnings([warning], plainCtx));
		expectSafe(diagnosticLines([warning], plainCtx));
	});

	it("is escaped in issue bulk: the failed ref, its error and an item's warnings", () => {
		const item = (more: Partial<BulkItem>): BulkItem => ({
			ref: "ATL-1",
			project: null,
			issue: null,
			result: "changed",
			revision: null,
			error: null,
			warnings: [],
			...more,
		});
		const counts = { changed: 1, unchanged: 0, failed: 1, not_reached: 0 };
		const bulk: IssueBulkEdit = {
			dry_run: false,
			change: { priority: "high" },
			items: [
				item({ ref: BAD, result: "failed", error: { code: "not_found.issue", message: BAD } }),
				item({ warnings: [warning] }),
			],
			projects: [{ project: null, ...counts }],
			counts,
		};
		const text = human.issueBulk(bulk, plainCtx);
		expectSafe(text);
		expect(text).toContain(`  ${SAFE}  failed: not_found.issue: ${SAFE}\n`);
		expect(text).toContain(`    warning: link.unresolved: See ${SAFE}.\n`);
	});

	it("is escaped in cycle move-unfinished", () => {
		const link = {
			uid: "u",
			id: "cycle-1",
			name: "One",
			starts: "2026-11-29",
			ends: "2026-12-12",
			phase: "current",
			resolved: true,
		};
		const moved = {
			project: { uid: "p", key: "ATL", name: "Atlas", path: "/home/dana/atlas", state: "ok" },
			from: link,
			to: { ...link, id: "cycle-2" },
			dry_run: false,
			issues: [
				{
					issue: { id: "ATL-1", title: BAD, file: ".shipfr/issues/ATL-1-a.md" },
					result: "failed",
					revision: null,
					error: { code: "io.failure", message: BAD },
				},
			],
			counts: { changed: 0, unchanged: 0, failed: 1 },
		} as unknown as CycleMoveUnfinished;
		const text = human.cycleMoveUnfinished(moved, plainCtx);
		expectSafe(text);
		expect(text).toContain(`  ATL-1  ${SAFE}  failed: io.failure: ${SAFE}\n`);
	});

	it("is escaped in mcp doctor's and doctor's checks, with their fixes", () => {
		const check = { name: "project", status: "warn", message: BAD, hint: BAD, details: {} };
		const [line, hint] = human.mcpChecks([check as McpCheck], plainCtx).split("\n");
		expect(line).toBe(`warn  project  ${SAFE}`);
		expect(hint).toBe(`               ${SAFE}`);

		const report = {
			checks: [
				{
					group: "projects",
					name: "files",
					status: "fail",
					code: "io.failure",
					message: BAD,
					fix: BAD,
					details: {},
				},
			],
			summary: { ok: 0, warn: 0, fail: 1, skipped: 0 },
		} as unknown as HealthReport;
		const text = human.healthReport(report, plainCtx);
		expectSafe(text);
		expect(text).toContain(`fix: ${SAFE}\n`);
	});

	it("is escaped in the questions project add and relocate ask", () => {
		const details = {
			key: BAD,
			uid: BAD,
			registered_path: BAD,
			path: BAD,
			differs: { paths: [BAD], more: 0 },
		};
		expectSafe(human.copyQuestion(failure("project.copy_found", details), plainCtx));
		expectSafe(human.differencesQuestion(failure("project.copy_found", details), plainCtx));
	});
});
