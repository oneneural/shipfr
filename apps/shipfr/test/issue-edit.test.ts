import { createHash } from "node:crypto";
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { link, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { IssueEdit, IssueShow } from "@shipfr/contracts";
import type { FileOps } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { readOnlyFolder } from "../../../test/read-only-folder.ts";
import { failed, fixtureBytes, machine, snapshot, success } from "./harness.ts";
import { saidBy, turn } from "./racing.ts";
import { tilded } from "./tilde.ts";

const revision = (bytes: Uint8Array): string =>
	`sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const short = (rev: string): string => rev.slice(0, "sha256:".length + 12);
const isRoot = process.getuid?.() === 0;
const ISSUES = ".shipfr/issues";

/** A machine with the edits, atlas and messy projects registered. */
async function registered() {
	const m = machine();
	const edits = m.project("edits");
	const atlas = m.project("atlas");
	const messy = m.project("messy");
	for (const project of [edits, atlas, messy]) await m.run(["project", "add"], project);
	return { m, edits, atlas, messy };
}

/** Each file of the edits fixture whose status ShipFR can splice, with its golden result. */
const GOLDEN = readdirSync(new URL("./fixtures/edits-expected/", import.meta.url)).sort();

describe("shipfr issue edit --status", () => {
	it("finds golden files for every editable variant", () => {
		expect(GOLDEN.length).toBe(14);
	});

	it.each(GOLDEN)("changes only the status value of %s", async (name) => {
		const { m, edits } = await registered();
		const file = join(edits, ISSUES, name);
		const original = readFileSync(file);
		const mode = statSync(file).mode;
		const before = snapshot(edits);
		const id = name.split("-").slice(0, 2).join("-");

		const run = await m.run(["issue", "edit", id, "--status", "in_progress"], edits);
		expect(run).toMatchObject({ code: 0, stderr: "" });

		const edited = readFileSync(file);
		// The checked-in golden file, reviewed by hand.
		expect(edited.equals(fixtureBytes(`edits-expected/${name}`))).toBe(true);
		// An independent oracle: the original bytes with only the status value replaced.
		const valueStart = original.indexOf("\nstatus: ") + "\nstatus: ".length;
		const quote = original[valueStart] === 0x22 || original[valueStart] === 0x27 ? 1 : 0;
		const oracle = Buffer.concat([
			original.subarray(0, valueStart + quote),
			Buffer.from("in_progress"),
			original.subarray(valueStart + quote + "todo".length),
		]);
		expect(edited.equals(oracle)).toBe(true);
		expect(statSync(file).mode).toBe(mode);

		// Nothing else in the project changed, and no temporary or lock file is left.
		const after = snapshot(edits);
		const changed = Object.keys(after).filter((path) => after[path] !== before[path]);
		expect(changed.sort()).toStrictEqual([`./${ISSUES}`, `./${ISSUES}/${name}`].sort());
		expect(Object.keys(after).sort()).toStrictEqual(Object.keys(before).sort());
		expect(readdirSync(join(m.data, "locks"))).toStrictEqual([]);
	});

	it("prints the project, the issue, the status change and the new revision", async () => {
		const { m, atlas } = await registered();
		const file = join(atlas, ISSUES, "ATL-42-add-email-sign-in.md");
		const before = revision(readFileSync(file));
		const run = await m.run(
			["issue", "edit", "atl-42", "--status", "In Progress"],
			join(atlas, "src"),
		);
		const after = revision(readFileSync(file));
		expect(run).toStrictEqual({
			code: 0,
			stdout: [
				`ATL  Atlas  ${tilded("dev", "atlas")}`,
				"",
				"ATL-42  Add email sign-in",
				"Status    To Do -> In Progress",
				`Revision  ${short(after)} (was ${short(before)})`,
				"File      .shipfr/issues/ATL-42-add-email-sign-in.md",
				"",
			].join("\n"),
			stderr: "",
		});
		expect(readFileSync(file, "utf8")).toContain("\nstatus: in_progress\n");
	});

	it("prints the IssueEdit envelope with --json, by UID", async () => {
		const { m, atlas } = await registered();
		const file = join(atlas, ISSUES, "ATL-31-design-the-session-flow.md");
		const before = revision(readFileSync(file));
		const run = await m.run(
			["issue", "edit", "019B3FA1-2CE8-7000-8000-000000000031", "--status", "review", "--json"],
			atlas,
		);
		expect(run.stderr).toBe("");
		const envelope = success<IssueEdit>(run);
		expect(envelope).toMatchObject({
			command: "issue.edit",
			data: {
				project: { key: "ATL", path: atlas, state: "ok" },
				issue: { id: "ATL-31", status: "review", valid: true },
				change: "replaced",
				previous_status: "in_progress",
				previous_revision: before,
				revision: revision(readFileSync(file)),
			},
			meta: { warnings: [] },
		});
	});

	it("writes nothing when the issue already has the status", async () => {
		const { m, atlas } = await registered();
		const before = snapshot(atlas);
		const file = join(atlas, ISSUES, "ATL-31-design-the-session-flow.md");
		const run = await m.run(["issue", "edit", "ATL-31", "--status", "in-progress"], atlas);
		expect(run).toStrictEqual({
			code: 0,
			stdout: [
				`ATL  Atlas  ${tilded("dev", "atlas")}`,
				"",
				"ATL-31 already has these values; nothing written.",
				`Revision  ${short(revision(readFileSync(file)))}`,
				"",
			].join("\n"),
			stderr: "",
		});
		expect(
			success<IssueEdit>(
				await m.run(["issue", "edit", "ATL-31", "--status", "in_progress", "--json"], atlas),
			).data.change,
		).toBe("unchanged");
		expect(snapshot(atlas)).toStrictEqual(before);
	});

	it("edits with the revision issue show printed, full or short", async () => {
		const { m, atlas } = await registered();
		const shown = success<IssueShow>(await m.run(["issue", "show", "ATL-43", "--json"], atlas));
		const rev = shown.data.issue.revision ?? "";
		const first = await m.run(
			["issue", "edit", "ATL-43", "--status", "review", "--expected-revision", short(rev)],
			atlas,
		);
		expect(first.code).toBe(0);
		const next =
			success<IssueShow>(await m.run(["issue", "show", "ATL-43", "--json"], atlas)).data.issue
				.revision ?? "";
		const second = await m.run(
			["issue", "edit", "ATL-43", "--status", "done", "--expected-revision", next, "--json"],
			atlas,
		);
		expect(success<IssueEdit>(second).data).toMatchObject({
			change: "replaced",
			previous_revision: next,
		});
	});

	it("fails with conflict.stale_revision (exit 4), leaving the file untouched, when the revision no longer matches", async () => {
		const { m, atlas } = await registered();
		const file = join(atlas, ISSUES, "ATL-43-show-trip-dates-in-the-header.md");
		const old = revision(readFileSync(file));
		// Someone edits the file in an editor after the caller read it.
		writeFileSync(
			file,
			readFileSync(file, "utf8").replace("Show trip dates", "Show the trip dates"),
		);
		const current = revision(readFileSync(file));
		const before = snapshot(atlas);

		const text = await m.run(
			["issue", "edit", "ATL-43", "--status", "done", "--expected-revision", old],
			atlas,
		);
		expect(text).toStrictEqual({
			code: 4,
			stdout: "",
			stderr: [
				`error: ATL-43 changed since revision ${short(old)}: it is now ${short(current)}. Nothing was written. (conflict.stale_revision)`,
				"hint: Run `shipfr issue show ATL-43` to see the change, then edit again.",
				"",
			].join("\n"),
		});
		const json = await m.run(
			["issue", "edit", "ATL-43", "--status", "done", "--expected-revision", short(old), "--json"],
			atlas,
		);
		expect(json.code).toBe(4);
		expect(failed(json).error).toStrictEqual({
			code: "conflict.stale_revision",
			category: "conflict",
			message: `ATL-43 changed since revision ${short(old)}: it is now ${short(current)}. Nothing was written.`,
			hint: "Run `shipfr issue show ATL-43` to see the change, then edit again.",
			retryable: false,
			details: {
				file: ".shipfr/issues/ATL-43-show-trip-dates-in-the-header.md",
				expected_revision: short(old),
				current_revision: current,
			},
		});
		expect(snapshot(atlas)).toStrictEqual(before);
	});

	it.each([
		["an invalid file", "MSY-2", 5, "validation.failed", "validation.bad_value"],
		["a malformed file", "MSY-9", 5, "validation.failed", "malformed.yaml"],
		["a newer-schema file", "MSY-11", 5, "schema.unsupported", "schema.unsupported"],
		["a file sharing its uid", "MSY-5", 5, "validation.failed", "identity.duplicate_uid"],
		["the copy sharing that uid", "MSY-6", 5, "validation.failed", "identity.duplicate_uid"],
		["another project's file", "MSY-7", 5, "validation.failed", "validation.project_mismatch"],
		["a readable ID two files share", "MSY-4", 4, "identity.ambiguous_id", null],
	])(
		"refuses %s with its diagnostics, writing nothing",
		async (_what, ref, code, error, diagnostic) => {
			const { m, messy } = await registered();
			const before = snapshot(messy);
			const run = await m.run(["issue", "edit", ref, "--status", "done", "--json"], messy);
			expect(run.code).toBe(code);
			const envelope = failed(run);
			expect(envelope.error.code).toBe(error);
			if (diagnostic !== null) {
				const codes = (envelope.error.details.diagnostics as { code: string }[]).map((d) => d.code);
				expect(codes).toContain(diagnostic);
			}
			const text = await m.run(["issue", "edit", ref, "--status", "done"], messy);
			expect(text.code).toBe(code);
			expect(text.stdout).toBe("");
			expect(text.stderr).toContain(`(${error})`);
			expect(snapshot(messy)).toStrictEqual(before);
		},
	);

	it("edits one of two files sharing a readable ID by its UID", async () => {
		const { m, messy } = await registered();
		const run = await m.run(
			["issue", "edit", "019b3fa1-2ce8-7000-8000-000000000514", "--status", "done"],
			messy,
		);
		expect(run.code).toBe(0);
		expect(readFileSync(join(messy, ISSUES, "MSY-4-second.md"), "utf8")).toContain("status: done");
		expect(readFileSync(join(messy, ISSUES, "MSY-4-first.md"), "utf8")).toContain("status: todo");
	});

	it.each([
		["EDT-15", "refused.value_alias"],
		["EDT-16", "refused.value_anchor"],
		["EDT-17", "refused.value_tag"],
	])(
		"refuses %s, which the splice can't edit, with edit.refused (exit 5)",
		async (ref, diagnostic) => {
			const { m, edits } = await registered();
			const before = snapshot(edits);
			const run = await m.run(["issue", "edit", ref, "--status", "done"], edits);
			expect(run.code).toBe(5);
			expect(run.stderr).toContain("(edit.refused)");
			expect(run.stderr).toContain(`(${diagnostic})`);
			expect(snapshot(edits)).toStrictEqual(before);
		},
	);

	it("refuses writes in a project whose descriptor is newer, even to a valid issue", async () => {
		const { m, atlas } = await registered();
		const descriptor = join(atlas, ".shipfr", "project.md");
		writeFileSync(
			descriptor,
			readFileSync(descriptor, "utf8").replace("schema_version: 1", "schema_version: 2"),
		);
		const before = snapshot(atlas);
		const run = await m.run(["issue", "edit", "ATL-43", "--status", "done", "--json"], atlas);
		expect(run.code).toBe(5);
		expect(failed(run).error).toMatchObject({
			code: "schema.unsupported",
			details: { file: ".shipfr/project.md" },
		});
		expect(snapshot(atlas)).toStrictEqual(before);
	});

	it.each([
		[
			["issue", "edit", "ATL-43"],
			"issue edit needs a change: --title, --milestone, --no-milestone, --epic, --no-epic, --cycle, --no-cycle, --release, --no-release, --status, --priority, --assignee, --delegate, --no-delegate, --add-label, --remove-label, --labels, --add-doc, --remove-doc, --estimate, --due, --body-file, --clear or --input, such as --status in_progress; or only --expected-revision to check it.",
		],
		[["issue", "edit", "ATL-43", "--status", "doing"], '"doing" is not a status.'],
		[
			["issue", "edit", "ATL-43", "--status", "done", "--expected-revision", "abc"],
			'"abc" is not a revision',
		],
		[["issue", "edit", "--status", "done"], "Missing required argument 'ref'."],
		// A unit named after a name every object inherits is a unit like any other unknown one, never an internal error.
		[
			["issue", "edit", "ATL-43", "--estimate", "3 constructor"],
			'"constructor" is not an estimate unit',
		],
		[["issue", "edit", "ATL-43", "--estimate", "3 __proto__"], '"3 __proto__" is not an estimate'],
		[["issue", "edit", "ATL-43", "--estimate", "3 toString"], '"toString" is not an estimate unit'],
	])("rejects bad input with exit 2: %j", async (args, message) => {
		const { m, atlas } = await registered();
		const before = snapshot(atlas);
		const run = await m.run([...args, "--json"], atlas);
		expect(run.code).toBe(2);
		expect(failed(run).error).toMatchObject({
			code: "invalid_input",
			message: expect.stringContaining(message),
		});
		expect(failed(run).command).toBe("issue.edit");
		expect(snapshot(atlas)).toStrictEqual(before);
	});

	it("says a built-in name is no estimate unit in the human output too", async () => {
		const { m, atlas } = await registered();
		const run = await m.run(["issue", "edit", "ATL-43", "--estimate", "3 constructor"], atlas);
		expect(run.code).toBe(2);
		expect(run.stderr).toContain('"constructor" is not an estimate unit: use ');
		expect(run.stderr).not.toContain("internal");
		expect(run.stderr).not.toContain("bug in ShipFR");
	});

	it("fails with not_found.issue (exit 3) and scope.no_project outside a project (exit 3)", async () => {
		const { m, atlas } = await registered();
		expect((await m.run(["issue", "edit", "ATL-99", "--status", "done"], atlas)).code).toBe(3);
		expect((await m.run(["issue", "edit", "ATL-43", "--status", "done"], m.home)).code).toBe(3);
		const elsewhere = await m.run(
			["issue", "edit", "ATL-43", "--status", "done", "--project", "ATL"],
			m.home,
		);
		expect(elsewhere.code).toBe(0);
	});

	it.skipIf(isRoot)(
		"reports io.failure (exit 6) for a read-only issues folder, with the old file and no temporary file",
		async () => {
			const { m, atlas } = await registered();
			const folder = join(atlas, ISSUES);
			const before = snapshot(atlas);
			const writable = readOnlyFolder(folder);
			try {
				const run = await m.run(["issue", "edit", "ATL-43", "--status", "done", "--json"], atlas);
				expect(run.code).toBe(6);
				expect(failed(run).error).toMatchObject({ code: "io.failure", category: "io_failure" });
			} finally {
				writable();
			}
			expect(snapshot(atlas)).toStrictEqual(before);
		},
	);

	it.skipIf(isRoot)("refuses a read-only issue file (exit 6) and leaves it as it is", async () => {
		const { m, atlas } = await registered();
		const file = join(atlas, ISSUES, "ATL-43-show-trip-dates-in-the-header.md");
		chmodSync(file, 0o444);
		const before = snapshot(atlas);
		const run = await m.run(["issue", "edit", "ATL-43", "--status", "done"], atlas);
		expect(run.code).toBe(6);
		expect(run.stderr).toContain(
			"is read-only for this user; ShipFR leaves it as it is. (io.failure)",
		);
		expect(snapshot(atlas)).toStrictEqual(before);
	});

	it("reports io.failure (exit 6) on a full disk, with the old file complete and no temporary file", async () => {
		const { m, atlas } = await registered();
		const before = snapshot(atlas);
		const run = await m.run(
			["issue", "edit", "ATL-43", "--status", "done", "--json"],
			atlas,
			fullDisk(),
		);
		expect(run.code).toBe(6);
		expect(failed(run).error).toMatchObject({
			code: "io.failure",
			message: expect.stringContaining("ENOSPC"),
			details: { errno: "ENOSPC" },
		});
		// Every file is as it was and no entry was added; only the folder's mtime shows a temporary file came and went.
		const { [`./${ISSUES}`]: _folder, ...after } = snapshot(atlas);
		const { [`./${ISSUES}`]: _before, ...files } = before;
		expect(after).toStrictEqual(files);
		expect(existsSync(join(m.data, "locks"))).toBe(true);
		expect(readdirSync(join(m.data, "locks"))).toStrictEqual([]);
	});

	it("never loses a change when two writers race with the same revision: one wins, one is stale", async () => {
		for (let round = 0; round < 10; round += 1) {
			const { m, atlas } = await registered();
			const file = join(atlas, ISSUES, "ATL-43-show-trip-dates-in-the-header.md");
			const rev = revision(readFileSync(file));
			const [a, b] = await Promise.all([
				turn(() =>
					m.run(
						["issue", "edit", "ATL-43", "--status", "review", "--expected-revision", rev, "--json"],
						atlas,
					),
				),
				turn(() =>
					m.run(
						["issue", "edit", "ATL-43", "--status", "done", "--expected-revision", rev, "--json"],
						atlas,
					),
				),
			]);
			const codes = [a.code, b.code].sort();
			expect(codes, saidBy(a, b)).toStrictEqual([0, 4]);
			const winner = a.code === 0 ? "review" : "done";
			const loser = a.code === 0 ? b : a;
			expect(failed(loser).error.code).toBe("conflict.stale_revision");
			expect(readFileSync(file, "utf8")).toContain(`\nstatus: ${winner}\n`);
			expect(failed(loser).error.details.current_revision).toBe(revision(readFileSync(file)));
		}
	});
});

/** Filesystem calls where writing the temporary file fails as on a full disk. */
function fullDisk(): FileOps {
	return {
		async open(path, flags, mode) {
			const handle = await open(path, flags, mode);
			if (!path.endsWith(".tmp")) return handle;
			return {
				writeFile: async () => {
					throw Object.assign(new Error("ENOSPC: no space left on device, write"), {
						code: "ENOSPC",
					});
				},
				chmod: (m) => handle.chmod(m),
				sync: () => handle.sync(),
				close: () => handle.close(),
			};
		},
		rename,
		link,
		unlink,
	};
}
