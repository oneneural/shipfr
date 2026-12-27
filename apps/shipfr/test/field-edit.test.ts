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

/** A machine with the fields, atlas and messy projects registered. */
async function registered() {
	const m = machine();
	const fields = m.project("fields");
	const atlas = m.project("atlas");
	const messy = m.project("messy");
	for (const project of [fields, atlas, messy]) await m.run(["project", "add"], project);
	return { m, fields, atlas, messy };
}

/**
 * One field edit through the CLI: the fixture file, the arguments after the ID, and the oracle: whole-value
 * replacements (`from` must occur exactly once) and lines inserted before the closing `---`, in order.
 */
interface Case {
	readonly name: string;
	readonly file: string;
	readonly args: readonly string[];
	readonly replace: readonly (readonly [string, string])[];
	readonly insert?: readonly string[];
}

const STYLES = [
	{ n: 1, file: "FLD-1-plain.md", title: "Plain values", q: (v: string) => v },
	{
		n: 2,
		file: "FLD-2-double-quoted.md",
		title: "Double-quoted values",
		q: (v: string) => `"${v}"`,
	},
	{
		n: 3,
		file: "FLD-3-single-quoted.md",
		title: "Single-quoted values",
		q: (v: string) => `'${v}'`,
	},
	{ n: 4, file: "FLD-4-comments.md", title: "Values with comments", q: (v: string) => v },
] as const;

const MULTI = ["--title", "Multi edit", "--status", "review", "--priority", "low"] as const;
const MULTI_ALL = [...MULTI, "--assignee", "lee", "--due", "2027-02-28"] as const;

const CASES: readonly Case[] = [
	...STYLES.flatMap(({ n, file, title, q }): Case[] => [
		{
			name: `FLD-${n}-title`,
			file,
			args: ["--title", "New title"],
			replace: [[`title: ${q(title)}`, `title: ${q("New title")}`]],
		},
		{
			name: `FLD-${n}-priority`,
			file,
			args: ["--priority", "Urgent"],
			replace: [[`priority: ${q("high")}`, `priority: ${q("urgent")}`]],
		},
		{
			name: `FLD-${n}-assignee`,
			file,
			args: ["--assignee", "ship-cl"],
			replace: [[`assignee: ${q("dana")}`, `assignee: ${q("ship-cl")}`]],
		},
		{
			name: `FLD-${n}-due`,
			file,
			args: ["--due", "2027-01-31"],
			replace: [[`due: ${q("2026-12-15")}`, `due: ${q("2027-01-31")}`]],
		},
		{
			name: `FLD-${n}-clear`,
			file,
			args: ["--clear", "priority,assignee", "--clear", "due"],
			replace: [
				[`priority: ${q("high")}`, "priority: null"],
				[`assignee: ${q("dana")}`, "assignee: null"],
				[`due: ${q("2026-12-15")}`, "due: null"],
			],
		},
	]),
	{
		name: "FLD-1-title-needs-quotes",
		file: "FLD-1-plain.md",
		args: ["--title", "Fix: the #1 bug"],
		replace: [["title: Plain values", 'title: "Fix: the #1 bug"']],
	},
	{
		name: "FLD-2-title-escapes",
		file: "FLD-2-double-quoted.md",
		args: ["--title", 'Say "hi" \\ bye'],
		replace: [['title: "Double-quoted values"', 'title: "Say \\"hi\\" \\\\ bye"']],
	},
	{
		name: "FLD-3-title-apostrophe",
		file: "FLD-3-single-quoted.md",
		args: ["--title", "Won't fix"],
		replace: [["title: 'Single-quoted values'", "title: 'Won''t fix'"]],
	},
	{
		name: "FLD-5-set-nulls",
		file: "FLD-5-nulls.md",
		args: ["--priority", "low", "--assignee", "lee", "--due", "2027-01-31"],
		replace: [
			["priority: null", "priority: low"],
			["assignee: ~", "assignee: lee"],
			["due:", 'due: "2027-01-31"'],
		],
	},
	{
		name: "FLD-6-insert-priority",
		file: "FLD-6-missing.md",
		args: ["--priority", "urgent"],
		replace: [],
		insert: ["priority: urgent"],
	},
	{
		name: "FLD-6-insert-assignee",
		file: "FLD-6-missing.md",
		args: ["--assignee", "ship-cl"],
		replace: [],
		insert: ["assignee: ship-cl"],
	},
	{
		name: "FLD-6-insert-due",
		file: "FLD-6-missing.md",
		args: ["--due", "2027-01-31"],
		replace: [],
		insert: ['due: "2027-01-31"'],
	},
	{
		name: "FLD-6-multi",
		file: "FLD-6-missing.md",
		args: MULTI_ALL,
		replace: [
			['title: "Only the required keys"', 'title: "Multi edit"'],
			["status: todo", "status: review"],
		],
		insert: ["priority: low", "assignee: lee", 'due: "2027-02-28"'],
	},
	...(
		[
			["FLD-7-crlf.md", "title: CRLF newlines", "title: Multi edit", true],
			["FLD-8-bom-crlf.md", 'title: "A byte order mark and CRLF"', 'title: "Multi edit"', true],
			["FLD-9-mixed-newlines.md", "title: Mixed newlines", "title: Multi edit", false],
			["FLD-10-no-final-newline.md", "title: No final newline", "title: Multi edit", false],
		] as const
	).map(
		([file, from, to, insertDue]): Case => ({
			name: `${file.split("-").slice(0, 2).join("-")}-multi`,
			file,
			args: MULTI_ALL,
			replace: [
				[from, to],
				["status: todo", "status: review"],
				["priority: high", "priority: low"],
				["assignee: dana", "assignee: lee"],
				...(insertDue ? [] : [["due: 2026-12-15", "due: 2027-02-28"] as const]),
			],
			...(insertDue ? { insert: ['due: "2027-02-28"'] } : {}),
		}),
	),
	{
		name: "FLD-11-multi",
		file: "FLD-11-closing-at-eof.md",
		args: MULTI_ALL,
		replace: [
			["title: Closing at the end", "title: Multi edit"],
			["status: todo", "status: review"],
			["priority: high", "priority: low"],
		],
		insert: ["assignee: lee", 'due: "2027-02-28"'],
	},
	{
		name: "FLD-12-multi",
		file: "FLD-12-unicode.md",
		args: ["--title", "Zoë's café ✨", "--assignee", "Łukasz", "--due", "2027-02-28"],
		replace: [
			["title: Ünïcödé タイトル 👀", "title: Zoë's café ✨"],
			["assignee: Zoë", "assignee: Łukasz"],
			["due: 2026-12-15", "due: 2027-02-28"],
		],
	},
];

/** The original bytes with each `from` replaced by its `to`, and `insert` lines added before the closing line. */
function oracle(original: Buffer, { replace, insert = [] }: Case): Buffer {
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
	if (insert.length === 0) return bytes;
	const text = bytes.toString("utf8");
	// The closing line is the first `---` line after the opening one (which may follow a byte order mark).
	const closing = /^---[ \t]*\r?$/gm;
	closing.lastIndex = text.indexOf("\n") + 1;
	const second = closing.exec(text);
	if (second === null) throw new Error("no closing delimiter");
	const at = Buffer.byteLength(text.slice(0, second.index));
	const newline = text.slice(second.index - 2, second.index) === "\r\n" ? "\r\n" : "\n";
	const lines = insert.map((line) => `${line}${newline}`).join("");
	return Buffer.concat([bytes.subarray(0, at), Buffer.from(lines), bytes.subarray(at)]);
}

describe("shipfr issue edit: title, priority, assignee and due", () => {
	it("has a golden file for every case", () => {
		const goldens = readdirSync(new URL("./fixtures/fields-expected/", import.meta.url));
		if (!update) expect(goldens.sort()).toStrictEqual(CASES.map((c) => `${c.name}.md`).sort());
	});

	it.each(CASES)("$name: changes only the asked values", async (testCase) => {
		const { m, fields } = await registered();
		const file = join(fields, ISSUES, testCase.file);
		const original = readFileSync(file);
		const mode = statSync(file).mode;
		const before = snapshot(fields);
		const id = testCase.file.split("-").slice(0, 2).join("-");

		const run = await m.run(["issue", "edit", id, ...testCase.args], fields);
		expect(run).toMatchObject({ code: 0, stderr: "" });

		const edited = readFileSync(file);
		const golden = new URL(`./fixtures/fields-expected/${testCase.name}.md`, import.meta.url);
		if (update && !existsSync(golden)) writeFileSync(golden, edited);
		// The checked-in golden file, read by hand.
		expect(edited.equals(fixtureBytes(`fields-expected/${testCase.name}.md`))).toBe(true);
		// An independent oracle: the original bytes with only the asked values replaced or lines inserted.
		expect(edited.equals(oracle(original, testCase))).toBe(true);
		expect(statSync(file).mode).toBe(mode);

		// Only that file changed, under the same name (a title change never renames it); no lock or temp file is left.
		const after = snapshot(fields);
		const changed = Object.keys(after).filter((path) => after[path] !== before[path]);
		expect(changed.sort()).toStrictEqual([`./${ISSUES}`, `./${ISSUES}/${testCase.file}`].sort());
		expect(Object.keys(after).sort()).toStrictEqual(Object.keys(before).sort());
		expect(readdirSync(join(m.data, "locks"))).toStrictEqual([]);

		// The file is still valid v1 and reads back as asked.
		const shown = success<IssueShow>(await m.run(["issue", "show", id, "--json"], fields));
		expect(shown.data.issue).toMatchObject({ valid: true, diagnostics: [] });
	});

	it("prints each changed field and the new revision, then the IssueEdit envelope with --json", async () => {
		const { m, atlas } = await registered();
		const file = join(atlas, ISSUES, "ATL-42-add-email-sign-in.md");
		const before = revision(readFileSync(file));
		const run = await m.run(
			[
				"issue",
				"edit",
				"atl-42",
				"--title",
				"Add email and passkey sign-in",
				"--priority",
				"urgent",
				"--assignee",
				"dana",
				"--due",
				"2026-12-31",
			],
			join(atlas, "src"),
		);
		const after = revision(readFileSync(file));
		expect(run).toStrictEqual({
			code: 0,
			stdout: [
				`ATL  Atlas  ${tilded("dev", "atlas")}`,
				"",
				"ATL-42  Add email and passkey sign-in",
				'Title     "Add email sign-in" -> "Add email and passkey sign-in"',
				"Priority  High -> Urgent",
				"Assignee  ship-cl -> dana",
				"Due       2026-12-15 -> 2026-12-31",
				`Revision  ${short(after)} (was ${short(before)})`,
				"File      .shipfr/issues/ATL-42-add-email-sign-in.md",
				"",
			].join("\n"),
			stderr: "",
		});
		expect(existsSync(file)).toBe(true);

		const json = await m.run(
			["issue", "edit", "ATL-42", "--status", "review", "--clear", "assignee,due", "--json"],
			atlas,
		);
		expect(json.stderr).toBe("");
		expect(success<IssueEdit>(json)).toMatchObject({
			command: "issue.edit",
			data: {
				issue: {
					id: "ATL-42",
					title: "Add email and passkey sign-in",
					status: "review",
					priority: "urgent",
					assignee: null,
					valid: true,
				},
				change: "replaced",
				changes: [
					{ field: "status", previous: "todo", value: "review" },
					{ field: "assignee", previous: "dana", value: null },
					{ field: "due", previous: "2026-12-31", value: null },
				],
				previous_status: "todo",
				previous_revision: after,
				revision: revision(readFileSync(file)),
			},
		});
		const text = readFileSync(file, "utf8");
		expect(text).toContain("\nassignee: null\n");
		expect(text).toContain("\ndue: null\n");
	});

	it("lists only the fields that changed, and writes nothing when none did", async () => {
		const { m, atlas } = await registered();
		const partly = await m.run(
			["issue", "edit", "ATL-42", "--title", "Add email sign-in", "--priority", "low"],
			atlas,
		);
		expect(partly.stdout).toContain("Priority  High -> Low\n");
		expect(partly.stdout).not.toContain("Title");

		const before = snapshot(atlas);
		const file = join(atlas, ISSUES, "ATL-42-add-email-sign-in.md");
		const none = await m.run(
			["issue", "edit", "ATL-42", "--title", "Add email sign-in", "--assignee", "ship-cl"],
			atlas,
		);
		expect(none).toStrictEqual({
			code: 0,
			stdout: [
				`ATL  Atlas  ${tilded("dev", "atlas")}`,
				"",
				"ATL-42 already has these values; nothing written.",
				`Revision  ${short(revision(readFileSync(file)))}`,
				"",
			].join("\n"),
			stderr: "",
		});
		const json = await m.run(["issue", "edit", "ATL-43", "--clear", "assignee", "--json"], atlas);
		expect(success<IssueEdit>(json).data).toMatchObject({ change: "unchanged", changes: [] });
		expect(snapshot(atlas)).toStrictEqual(before);
	});

	it.each([
		[["--clear", "title"], "An issue's title can't be cleared; give a new one with --title."],
		[["--title", ""], "An issue's title can't be cleared or empty."],
		[["--title", " padded"], "is not a valid title"],
		[["--assignee", "a\nb"], "is not a valid assignee"],
		[["--priority", "p0"], '"p0" is not a priority. Use one of urgent, high, medium, low.'],
		[["--due", "2026-02-30"], "is not a date"],
		[["--due", "31/12/2026"], "is not a date"],
		[["--clear", "due", "--due", "2026-12-31"], "Set --due or clear it, not both."],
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

	it("fails a stale --expected-revision with exit 4, even when every value already matches", async () => {
		const { m, atlas } = await registered();
		const file = join(atlas, ISSUES, "ATL-42-add-email-sign-in.md");
		const old = revision(readFileSync(file));
		writeFileSync(file, readFileSync(file, "utf8").replace('reviewer: "dana"', 'reviewer: "lee"'));
		const before = snapshot(atlas);
		for (const args of [
			["--title", "Something new"],
			["--title", "Add email sign-in", "--priority", "high"],
		]) {
			const run = await m.run(
				["issue", "edit", "ATL-42", ...args, "--expected-revision", old, "--json"],
				atlas,
			);
			expect(run.code).toBe(4);
			expect(failed(run).error).toMatchObject({
				code: "conflict.stale_revision",
				details: { current_revision: revision(readFileSync(file)) },
			});
		}
		expect(snapshot(atlas)).toStrictEqual(before);
	});

	it.each([
		["an invalid file", "MSY-2", 5, "validation.failed"],
		["a malformed file", "MSY-9", 5, "validation.failed"],
		["a newer-schema file", "MSY-11", 5, "schema.unsupported"],
		["a file sharing its uid", "MSY-5", 5, "validation.failed"],
	])("refuses a field edit of %s, writing nothing", async (_what, ref, code, error) => {
		const { m, messy } = await registered();
		const before = snapshot(messy);
		const run = await m.run(["issue", "edit", ref, "--priority", "high", "--json"], messy);
		expect(run.code).toBe(code);
		expect(failed(run).error.code).toBe(error);
		expect(snapshot(messy)).toStrictEqual(before);
	});

	it.each([
		["FLD-13", ["--priority", "low"], "refused.value_alias", "priority"],
		["FLD-14", ["--assignee", "lee"], "refused.value_anchor", "assignee"],
		["FLD-15", ["--due", "2027-01-31"], "refused.value_tag", "due"],
		["FLD-16", ["--title", "One line"], "refused.value_multiline", "title"],
	])(
		"refuses %s, which the splice can't edit, with edit.refused naming the key",
		async (ref, args, code, key) => {
			const { m, fields } = await registered();
			const before = snapshot(fields);
			const run = await m.run(
				["issue", "edit", ref, "--status", "done", ...args, "--json"],
				fields,
			);
			expect(run.code).toBe(5);
			expect(failed(run).error).toMatchObject({
				code: "edit.refused",
				hint: `Write \`${key}\` as one plain value in an editor; the problem below says what stops ShipFR.`,
				details: { diagnostics: [expect.objectContaining({ code, key })] },
			});
			expect(snapshot(fields)).toStrictEqual(before);
		},
	);

	it.skipIf(isRoot)(
		"reports io.failure (exit 6) for a read-only issues folder, with the old file and no temporary file",
		async () => {
			const { m, atlas } = await registered();
			const folder = join(atlas, ISSUES);
			const before = snapshot(atlas);
			const writable = readOnlyFolder(folder);
			try {
				const run = await m.run(["issue", "edit", "ATL-43", "--title", "New", "--json"], atlas);
				expect(run.code).toBe(6);
				expect(failed(run).error.code).toBe("io.failure");
			} finally {
				writable();
			}
			expect(snapshot(atlas)).toStrictEqual(before);
		},
	);

	it("never loses a change when two writers of different fields race with the same revision", async () => {
		for (let round = 0; round < 10; round += 1) {
			const { m, atlas } = await registered();
			const file = join(atlas, ISSUES, "ATL-43-show-trip-dates-in-the-header.md");
			const rev = revision(readFileSync(file));
			const [a, b] = await Promise.all([
				turn(() =>
					m.run(
						["issue", "edit", "ATL-43", "--title", "From A", "--expected-revision", rev],
						atlas,
					),
				),
				turn(() =>
					m.run(
						["issue", "edit", "ATL-43", "--priority", "high", "--expected-revision", rev],
						atlas,
					),
				),
			]);
			const said = saidBy(a, b);
			expect([a.code, b.code].sort(), said).toStrictEqual([0, 4]);
			const text = readFileSync(file, "utf8");
			if (a.code === 0) {
				expect(text, said).toContain('title: "From A"');
				expect(text, said).not.toContain("priority:");
			} else {
				expect(text, said).toContain("\npriority: high\n");
				expect(text, said).toContain('title: "Show trip dates in the header"');
			}
		}
	});
});
