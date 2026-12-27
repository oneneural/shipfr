import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IssueEdit, IssueShow } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { readOnlyFolder } from "../../../test/read-only-folder.ts";
import { failed, fixtureBytes, machine, snapshot, success } from "./harness.ts";
import { saidBy, turn } from "./racing.ts";
import { tilded } from "./tilde.ts";

// Set SHIPFR_UPDATE_GOLDEN=1 to write missing golden files; read every new one against its fixture before committing.
const update = process.env.SHIPFR_UPDATE_GOLDEN === "1";
const ISSUES = ".shipfr/issues";
const isRoot = process.getuid?.() === 0;
const revision = (bytes: Uint8Array): string =>
	`sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const short = (rev: string): string => rev.slice(0, "sha256:".length + 12);

/** A machine with the lists, atlas and messy projects registered. */
async function registered() {
	const m = machine();
	const lists = m.project("lists");
	const atlas = m.project("atlas");
	const messy = m.project("messy");
	for (const project of [lists, atlas, messy]) await m.run(["project", "add"], project);
	return { m, lists, atlas, messy };
}

/**
 * One edit through the CLI: the fixture file, the arguments after the ID, what standard input holds, and the
 * oracle: replacements of exact text (each `from` occurs exactly once), applied in order to the original bytes.
 */
interface Case {
	readonly name: string;
	readonly file: string;
	readonly args: readonly string[];
	readonly stdin?: string;
	readonly replace: readonly (readonly [string, string])[];
}

const BLOCK = "labels:\n  - backend\n  - 'security'\n";
const ESTIMATE = "estimate:\n  value: 3\n  unit: points\n";

const CASES: readonly Case[] = [
	{
		name: "LST-1-add",
		file: "LST-1-block-list.md",
		args: ["--add-label", "ux"],
		replace: [["  - 'security'\n", "  - 'security'\n  - ux\n"]],
	},
	{
		name: "LST-1-remove",
		file: "LST-1-block-list.md",
		args: ["--remove-label", "backend"],
		replace: [["  - backend\n", ""]],
	},
	{
		name: "LST-1-add-remove",
		file: "LST-1-block-list.md",
		args: ["--add-label", "ux,needs: review", "--remove-label", "backend"],
		replace: [
			["  - backend\n", ""],
			["  - 'security'\n", "  - 'security'\n  - ux\n  - \"needs: review\"\n"],
		],
	},
	{
		name: "LST-1-reorder",
		file: "LST-1-block-list.md",
		args: ["--labels", "security,backend"],
		replace: [["  - backend\n  - 'security'\n", "  - 'security'\n  - backend\n"]],
	},
	{
		name: "LST-1-clear",
		file: "LST-1-block-list.md",
		args: ["--clear", "labels"],
		replace: [[BLOCK, "labels: null\n"]],
	},
	{
		name: "LST-1-estimate",
		file: "LST-1-block-list.md",
		args: ["--estimate", "2.5 days"],
		replace: [
			["  value: 3\n", "  value: 2.5\n"],
			["  unit: points\n", "  unit: days\n"],
		],
	},
	{
		name: "LST-1-clear-estimate",
		file: "LST-1-block-list.md",
		args: ["--clear", "estimate"],
		replace: [[ESTIMATE, "estimate: null\n"]],
	},
	{
		name: "LST-1-body",
		file: "LST-1-block-list.md",
		args: ["--body-file", "-"],
		stdin: "# A heading that is not the title\n\n---\nstatus: done\n",
		replace: [
			[
				"\n## Notes\n\nBody of LST-1.\n",
				"# A heading that is not the title\n\n---\nstatus: done\n",
			],
		],
	},
	{
		name: "LST-1-multi",
		file: "LST-1-block-list.md",
		args: [
			"--title",
			"Multi edit",
			"--priority",
			"high",
			"--add-label",
			"ux",
			"--estimate",
			"5 points",
			"--body-file",
			"-",
		],
		stdin: "New body.\n",
		replace: [
			["title: Block list\n", "title: Multi edit\n"],
			["  - 'security'\n", "  - 'security'\n  - ux\n"],
			["  value: 3\n  unit: points\n---\n", "  value: 5\n  unit: points\npriority: high\n---\n"],
			["\n## Notes\n\nBody of LST-1.\n", "New body.\n"],
		],
	},
	{
		name: "LST-2-add",
		file: "LST-2-zero-indent.md",
		args: ["--add-label", "gamma"],
		replace: [["- beta\n", "- beta\n- gamma\n"]],
	},
	{
		name: "LST-2-estimate",
		file: "LST-2-zero-indent.md",
		args: ["--estimate", "1hour"],
		replace: [["{value: 3, unit: points}", "{value: 1, unit: hours}"]],
	},
	{
		name: "LST-3-add",
		file: "LST-3-flow-tight.md",
		args: ["--add-label", "ux"],
		replace: [["[backend,security] # kept", "[backend,security,ux] # kept"]],
	},
	{
		name: "LST-3-remove-all",
		file: "LST-3-flow-tight.md",
		args: ["--remove-label", "backend,security"],
		replace: [["[backend,security] # kept", "null # kept"]],
	},
	{
		name: "LST-3-estimate",
		file: "LST-3-flow-tight.md",
		args: ["--estimate", "4 Hours"],
		replace: [['{ value: 2, unit: "days" }', '{ value: 4, unit: "hours" }']],
	},
	{
		name: "LST-4-replace",
		file: "LST-4-flow-spaced.md",
		args: ["--labels", "security,ux"],
		replace: [['[ backend, "security" ]', '[ "security", ux ]']],
	},
	{
		name: "LST-4-estimate",
		file: "LST-4-flow-spaced.md",
		args: ["--estimate", "2 days"],
		replace: [
			["  value: 8\n", "  value: 2\n"],
			['  unit: "hours"\n', '  unit: "days"\n'],
		],
	},
	{
		name: "LST-5-set",
		file: "LST-5-empty.md",
		args: ["--add-label", "a,b c", "--estimate", "3points"],
		replace: [
			["labels: []\n", "labels: [a, b c]\n"],
			["estimate: null\n", "estimate: { value: 3, unit: points }\n"],
		],
	},
	{
		name: "LST-6-set",
		file: "LST-6-nulls.md",
		args: ["--labels", "a,x[1]", "--estimate", "1 day"],
		replace: [
			["labels: ~\n", 'labels: [a, "x[1]"]\n'],
			["estimate:\n", "estimate: { value: 1, unit: days }\n"],
		],
	},
	{
		name: "LST-7-insert",
		file: "LST-7-missing.md",
		args: ["--add-label", "a", "--estimate", "2 hours"],
		replace: [
			[
				'created_at: "2026-11-30T10:00:00Z"\n',
				'created_at: "2026-11-30T10:00:00Z"\nlabels: [a]\nestimate: { value: 2, unit: hours }\n',
			],
		],
	},
	{
		name: "LST-8-multi",
		file: "LST-8-crlf.md",
		args: [
			"--add-label",
			"ux",
			"--remove-label",
			"backend",
			"--estimate",
			"1 day",
			"--body-file",
			"-",
		],
		stdin: "New body\nline two\n",
		replace: [
			["  - backend\r\n", ""],
			["  - security\r\n", "  - security\r\n  - ux\r\n"],
			["  value: 3\r\n  unit: points\r\n", "  value: 1\r\n  unit: days\r\n"],
			["---\r\n\r\nBody of LST-8.\r\n", "---\r\nNew body\r\nline two\r\n"],
		],
	},
	{
		name: "LST-9-multi",
		file: "LST-9-bom-crlf.md",
		args: ["--add-label", "x", "--body-file", "-"],
		stdin: "Ünïcödé 👀\n",
		replace: [
			["[backend, security]", "[backend, security, x]"],
			["---\r\n\r\nBody of LST-9.\r\n", "---\r\nÜnïcödé 👀\r\n"],
		],
	},
	{
		name: "LST-10-multi",
		file: "LST-10-closing-at-eof.md",
		args: ["--add-label", "b", "--body-file", "-"],
		stdin: "First body.\n",
		replace: [["  - a\n---", "  - a\n  - b\n---\nFirst body.\n"]],
	},
	{
		name: "LST-11-add",
		file: "LST-11-mixed-newlines.md",
		args: ["--add-label", "c"],
		replace: [["  - b\r\n", "  - b\r\n  - c\r\n"]],
	},
];

/** The original bytes with each `from` replaced by its `to`, in order. */
function oracle(original: Buffer, { replace }: Case): Buffer {
	let bytes = original;
	for (const [from, to] of replace) {
		const needle = Buffer.from(from);
		const at = bytes.indexOf(needle);
		expect(at, from).toBeGreaterThan(-1);
		expect(bytes.indexOf(needle, at + 1), from).toBe(-1);
		bytes = Buffer.concat([
			bytes.subarray(0, at),
			Buffer.from(to),
			bytes.subarray(at + needle.length),
		]);
	}
	return bytes;
}

const idOf = (file: string): string => file.split("-").slice(0, 2).join("-");

/** The revision of the issue file whose name starts with `ref`, as its bytes are now: a new body names it (ADR 0035). */
const at = (root: string, ref: string): string => {
	const name = readdirSync(join(root, ISSUES)).find((file) => file.startsWith(`${ref}-`)) ?? ref;
	return revision(readFileSync(join(root, ISSUES, name)));
};

/** `--expected-revision` with the file's revision, for args that replace the body. */
const read = (root: string, ref: string, args: readonly string[]): string[] =>
	args.includes("--body-file") ? ["--expected-revision", at(root, ref)] : [];

describe("shipfr issue edit: labels, estimate and body", () => {
	it("has a golden file for every case", () => {
		const goldens = readdirSync(new URL("./fixtures/lists-expected/", import.meta.url));
		if (!update) expect(goldens.sort()).toStrictEqual(CASES.map((c) => `${c.name}.md`).sort());
	});

	it.each(CASES)("$name: changes only the asked values", async (testCase) => {
		const { m, lists } = await registered();
		const file = join(lists, ISSUES, testCase.file);
		const original = readFileSync(file);
		const mode = statSync(file).mode;
		const before = snapshot(lists);
		const id = idOf(testCase.file);
		const title = success<IssueShow>(await m.run(["issue", "show", id, "--json"], lists)).data.issue
			.title;

		const run = await m.run(
			["issue", "edit", id, ...testCase.args, ...read(lists, id, testCase.args)],
			lists,
			undefined,
			testCase.stdin,
		);
		expect(run).toMatchObject({ code: 0, stderr: "" });

		const edited = readFileSync(file);
		const golden = new URL(`./fixtures/lists-expected/${testCase.name}.md`, import.meta.url);
		if (update && !existsSync(golden)) writeFileSync(golden, edited);
		// The checked-in golden file, read by hand.
		expect(edited.equals(fixtureBytes(`lists-expected/${testCase.name}.md`))).toBe(true);
		// An independent oracle: the original bytes with only the asked values replaced.
		expect(edited.equals(oracle(original, testCase))).toBe(true);
		expect(statSync(file).mode).toBe(mode);

		// Only that file changed, under the same name; no lock or temp file is left.
		const after = snapshot(lists);
		const changed = Object.keys(after).filter((path) => after[path] !== before[path]);
		expect(changed.sort()).toStrictEqual([`./${ISSUES}`, `./${ISSUES}/${testCase.file}`].sort());
		expect(Object.keys(after).sort()).toStrictEqual(Object.keys(before).sort());
		expect(readdirSync(join(m.data, "locks"))).toStrictEqual([]);

		// The file is still valid v1, and a body heading never became the title.
		const shown = success<IssueShow>(await m.run(["issue", "show", id, "--json"], lists));
		expect(shown.data.issue).toMatchObject({ valid: true });
		expect(shown.data.issue.diagnostics.filter((d) => d.severity !== "note")).toStrictEqual([]);
		if (!testCase.args.includes("--title")) expect(shown.data.issue.title).toBe(title);
	});

	it("prints labels, the estimate and the body's lines, then the envelope with --json", async () => {
		const { m, atlas } = await registered();
		const file = join(atlas, ISSUES, "ATL-42-add-email-sign-in.md");
		const before = revision(readFileSync(file));
		const run = await m.run(
			[
				"issue",
				"edit",
				"ATL-42",
				"--add-label",
				"ux",
				"--remove-label",
				"backend",
				"--estimate",
				"2.5 days",
				"--body-file",
				"-",
				"--expected-revision",
				before,
			],
			join(atlas, "src"),
			undefined,
			"## Goal\n\nPasskeys.\n",
		);
		const after = revision(readFileSync(file));
		expect(run).toStrictEqual({
			code: 0,
			stdout: [
				`ATL  Atlas  ${tilded("dev", "atlas")}`,
				"",
				"ATL-42  Add email sign-in",
				"Labels    backend, security -> security, ux",
				"Estimate  3 points -> 2.5 days",
				"Body      19 lines -> 3 lines",
				`Revision  ${short(after)} (was ${short(before)})`,
				"File      .shipfr/issues/ATL-42-add-email-sign-in.md",
				"",
			].join("\n"),
			stderr: "",
		});

		const json = await m.run(
			[
				"issue",
				"edit",
				"ATL-42",
				"--clear",
				"labels,estimate",
				"--body-file",
				"-",
				"--expected-revision",
				after,
				"--json",
			],
			atlas,
			undefined,
			"Short.\n",
		);
		expect(json.stderr).toBe("");
		expect(success<IssueEdit>(json)).toMatchObject({
			command: "issue.edit",
			data: {
				issue: { id: "ATL-42", labels: [], valid: true },
				change: "replaced",
				changes: [
					{ field: "labels", previous: ["security", "ux"], value: [] },
					{ field: "estimate", previous: { value: 2.5, unit: "days" }, value: null },
					{ field: "body", previous: "## Goal\n\nPasskeys.\n", value: "Short.\n" },
				],
				previous_revision: after,
				revision: revision(readFileSync(file)),
			},
		});
		const text = readFileSync(file, "utf8");
		expect(text).toContain("\nlabels: null\nestimate: null\ndue:");
		expect(text.endsWith("---\nShort.\n")).toBe(true);
	});

	it("reads the body from a file relative to the current folder", async () => {
		const { m, atlas } = await registered();
		writeFileSync(join(atlas, "src", "notes.md"), "From a file.\n");
		const run = await m.run(
			[
				"issue",
				"edit",
				"ATL-43",
				"--body-file",
				"notes.md",
				"--expected-revision",
				at(atlas, "ATL-43"),
			],
			join(atlas, "src"),
		);
		expect(run.code).toBe(0);
		expect(
			readFileSync(join(atlas, ISSUES, "ATL-43-show-trip-dates-in-the-header.md"), "utf8"),
		).toMatch(/---\nFrom a file\.\n$/);
	});

	it("writes nothing when the labels, estimate and body already match", async () => {
		const { m, atlas } = await registered();
		const before = snapshot(atlas);
		const file = join(atlas, ISSUES, "ATL-42-add-email-sign-in.md");
		const body = readFileSync(file, "utf8").split("---\n").slice(2).join("---\n");
		const run = await m.run(
			[
				"issue",
				"edit",
				"ATL-42",
				"--add-label",
				"backend",
				"--remove-label",
				"nope",
				"--estimate",
				"3 points",
				"--body-file",
				"-",
				"--expected-revision",
				at(atlas, "ATL-42"),
				"--json",
			],
			atlas,
			undefined,
			body,
		);
		expect(success<IssueEdit>(run).data).toMatchObject({ change: "unchanged", changes: [] });
		expect(snapshot(atlas)).toStrictEqual(before);
	});

	it.each([
		[["--estimate", "0 points"], "is not an estimate value"],
		[["--estimate", "-1 points"], "is not an estimate"],
		[["--estimate", "abc"], "is not an estimate"],
		[["--estimate", "3 weeks"], '"weeks" is not an estimate unit'],
		[["--labels", ""], "Give at least one label"],
		[["--labels", "a,a"], 'The label "a" is given more than once.'],
		[["--labels", "a", "--add-label", "b"], "not both"],
		[["--add-label", "x", "--remove-label", "x"], 'The label "x" is both added and removed.'],
		[["--clear", "labels", "--add-label", "x"], "Set the labels or clear them, not both."],
		[["--clear", "body"], "The body can't be cleared"],
		[["--body-file", "missing.md"], "Can't read the body from missing.md"],
	])("rejects %j with exit 2, writing nothing", async (args, message) => {
		const { m, atlas } = await registered();
		const before = snapshot(atlas);
		const run = await m.run(["issue", "edit", "ATL-42", ...args, "--json"], atlas);
		expect(run.code).toBe(2);
		expect(failed(run).error).toMatchObject({
			code: "invalid_input",
			message: expect.stringContaining(message),
		});
		const text = await m.run(["issue", "edit", "ATL-42", ...args], atlas);
		expect(text.code).toBe(2);
		expect(snapshot(atlas)).toStrictEqual(before);
	});

	it.each([
		["invalid UTF-8", new Uint8Array([0x61, 0xff, 0x62]), "not valid UTF-8"],
		["a NUL byte", new TextEncoder().encode("a\0b"), "without NUL characters"],
	])("rejects a body with %s with exit 2, writing nothing", async (_what, input, message) => {
		const { m, atlas } = await registered();
		const before = snapshot(atlas);
		const run = await m.run(
			["issue", "edit", "ATL-42", "--body-file", "-", "--json"],
			atlas,
			undefined,
			input,
		);
		expect(run.code).toBe(2);
		expect(failed(run).error.message).toContain(message);
		expect(snapshot(atlas)).toStrictEqual(before);
	});

	it("fails a stale --expected-revision with exit 4, even when nothing would change", async () => {
		const { m, atlas } = await registered();
		const file = join(atlas, ISSUES, "ATL-42-add-email-sign-in.md");
		const old = revision(readFileSync(file));
		writeFileSync(file, readFileSync(file, "utf8").replace('reviewer: "dana"', 'reviewer: "lee"'));
		const before = snapshot(atlas);
		for (const args of [
			["--add-label", "ux"],
			["--add-label", "backend"],
			["--estimate", "3 points"],
		]) {
			const run = await m.run(
				["issue", "edit", "ATL-42", ...args, "--expected-revision", old, "--json"],
				atlas,
			);
			expect(run.code).toBe(4);
			expect(failed(run).error.code).toBe("conflict.stale_revision");
		}
		expect(snapshot(atlas)).toStrictEqual(before);
	});

	it.each([
		["an invalid file", "MSY-2", "validation.failed"],
		["a malformed file", "MSY-9", "validation.failed"],
		["a newer-schema file", "MSY-11", "schema.unsupported"],
		["a file sharing its uid", "MSY-5", "validation.failed"],
	])(
		"refuses a label, estimate or body edit of %s with exit 5, writing nothing",
		async (_what, ref, code) => {
			const { m, messy } = await registered();
			const before = snapshot(messy);
			for (const args of [
				["--add-label", "x"],
				["--estimate", "1 day"],
				["--body-file", "-"],
			]) {
				const run = await m.run(
					["issue", "edit", ref, ...args, ...read(messy, ref, args), "--json"],
					messy,
					undefined,
					"x\n",
				);
				expect(run.code).toBe(5);
				expect(failed(run).error.code).toBe(code);
			}
			expect(snapshot(messy)).toStrictEqual(before);
		},
	);

	it.each([
		["LST-12", ["--add-label", "c"], "refused.value_comment", "labels"],
		["LST-13", ["--add-label", "c"], "refused.value_comment", "labels"],
		["LST-14", ["--estimate", "1 day"], "refused.value_comment", "estimate"],
		["LST-14", ["--clear", "estimate"], "refused.value_comment", "estimate"],
		["LST-15", ["--add-label", "c"], "refused.value_anchor", "labels"],
		["LST-16", ["--add-label", "c"], "refused.value_alias", "labels"],
		["LST-17", ["--add-label", "c"], "refused.value_tag", "labels"],
		["LST-18", ["--add-label", "c"], "refused.value_multiline", "labels"],
		["LST-12", ["--clear", "labels"], "refused.value_comment", "labels"],
	])(
		"refuses %s %j, which the splice can't edit safely, with exit 5",
		async (ref, args, code, key) => {
			const { m, lists } = await registered();
			const before = snapshot(lists);
			const run = await m.run(["issue", "edit", ref, "--status", "done", ...args, "--json"], lists);
			expect(run.code).toBe(5);
			expect(failed(run).error).toMatchObject({
				code: "edit.refused",
				details: { diagnostics: [expect.objectContaining({ code, key })] },
			});
			expect(snapshot(lists)).toStrictEqual(before);
		},
	);

	it.skipIf(isRoot)(
		"reports io.failure (exit 6) for a body edit in a read-only issues folder, leaving the old file and no temp",
		async () => {
			const { m, atlas } = await registered();
			const folder = join(atlas, ISSUES);
			const before = snapshot(atlas);
			const rev = at(atlas, "ATL-43");
			const writable = readOnlyFolder(folder);
			try {
				const run = await m.run(
					["issue", "edit", "ATL-43", "--body-file", "-", "--expected-revision", rev, "--json"],
					atlas,
					undefined,
					"x\n",
				);
				expect(run.code).toBe(6);
				expect(failed(run).error.code).toBe("io.failure");
			} finally {
				writable();
			}
			expect(snapshot(atlas)).toStrictEqual(before);
		},
	);

	it("never loses a change when a label edit and a body edit race with the same revision", async () => {
		for (let round = 0; round < 10; round += 1) {
			const { m, atlas } = await registered();
			const file = join(atlas, ISSUES, "ATL-42-add-email-sign-in.md");
			const rev = revision(readFileSync(file));
			const [a, b] = await Promise.all([
				turn(() =>
					m.run(
						["issue", "edit", "ATL-42", "--add-label", "from-a", "--expected-revision", rev],
						atlas,
					),
				),
				turn(() =>
					m.run(
						["issue", "edit", "ATL-42", "--body-file", "-", "--expected-revision", rev],
						atlas,
						undefined,
						"From B\n",
					),
				),
			]);
			expect([a.code, b.code].sort(), saidBy(a, b)).toStrictEqual([0, 4]);
			const text = readFileSync(file, "utf8");
			if (a.code === 0) {
				expect(text).toContain("  - from-a\n");
				expect(text).not.toContain("From B");
			} else {
				expect(text.endsWith("---\nFrom B\n")).toBe(true);
				expect(text).not.toContain("from-a");
			}
		}
	});
});
