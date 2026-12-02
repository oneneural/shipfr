import {
	existsSync,
	linkSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { link, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { NewIssueFile, WriteJournal, WritePlan } from "@shipfr/core";
import { PortFailure } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createFileContentStore, type FileOps } from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

// SHIP-67: a writer records its plan in the journal before it touches anything, and settles what a write that
// stopped mid-way left behind.

const NAME = "ATL-1-add-sign-in.md";
const TEXT = [
	"---",
	"schema_version: 1",
	'uid: "019b3fa1-2ce8-7000-8000-000000000042"',
	'id: "ATL-1"',
	'project_uid: "019b3fa1-2ce8-7000-8000-000000000001"',
	'title: "Add sign-in"',
	"status: todo",
	'created_at: "2026-11-29T10:05:00Z"',
	"---",
	"Body.",
	"",
].join("\n");
const FILE: NewIssueFile = {
	fields: [
		{ key: "schema_version", value: 1 },
		{ key: "uid", value: "019b3fa1-2ce8-7000-8000-000000000042", quote: true },
		{ key: "id", value: "ATL-1", quote: true },
		{ key: "project_uid", value: "019b3fa1-2ce8-7000-8000-000000000001", quote: true },
		{ key: "title", value: "Add sign-in", quote: true },
		{ key: "status", value: "todo" },
		{ key: "created_at", value: "2026-11-29T10:05:00Z", quote: true },
	],
	body: "Body.\n",
};
const TEMP = /^\.ATL-1-add-sign-in\.md\.\d+\.[0-9a-f]{8}\.tmp$/;

function project(): string {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr", "issues"), { recursive: true });
	return root;
}

const issues = (root: string): string => join(root, ".shipfr", "issues");

/** A journal that records each plan with what `.shipfr/issues/` held at that moment. */
function recording(
	root: string,
	fail?: Error,
): { journal: WriteJournal; seen: [WritePlan, string[]][] } {
	const seen: [WritePlan, string[]][] = [];
	return {
		seen,
		journal: {
			begin: async (plan) => {
				seen.push([plan, readdirSync(issues(root)).sort()]);
				if (fail !== undefined) throw fail;
			},
		},
	};
}

/** File calls that stop the write at its rename or link, leaving what a killed process leaves. */
function stopAt(step: "rename" | "link"): FileOps {
	const stop = new Error("stopped");
	return {
		open,
		unlink,
		rename: step === "rename" ? () => Promise.reject(stop) : rename,
		link: step === "link" ? () => Promise.reject(stop) : link,
	};
}

describe("a write records its plan before it touches the file", () => {
	it("an edit: its file, the new revision, the temporary file, the keys and body it changes", async () => {
		const root = project();
		writeFileSync(join(issues(root), NAME), TEXT);
		const { journal, seen } = recording(root);
		const write = await createFileContentStore().editIssueFields(
			root,
			NAME,
			{
				fields: [{ key: "status", value: "done" }],
				expectedRevision: revisionOf(Buffer.from(TEXT)),
			},
			journal,
		);
		expect(write.kind).toBe("written");
		const [[plan, before]] = seen as [[WritePlan, string[]]];
		expect(before).toStrictEqual([NAME]);
		expect(plan).toMatchObject({ file: NAME, edited: ["status"], body: null });
		expect(plan.newRevision).toBe(revisionOf(readFileSync(join(issues(root), NAME))));
		expect(plan.temps).toHaveLength(1);
		expect(plan.temps[0]).toMatch(TEMP);
	});

	it("a create: the name, the revision of its bytes and both temporary files, before the folder is made", async () => {
		const root = tempFolder();
		mkdirSync(join(root, ".shipfr"));
		mkdirSync(issues(root));
		const { journal, seen } = recording(root);
		const write = await createFileContentStore().createIssueFile(root, NAME, FILE, journal);
		const [[plan, before]] = seen as [[WritePlan, string[]]];
		expect(before).toStrictEqual([]);
		expect(write).toStrictEqual({ kind: "created", revision: plan.newRevision });
		expect(plan.newRevision).toBe(revisionOf(readFileSync(join(issues(root), NAME))));
		expect(plan.temps).toHaveLength(2);
		for (const temp of plan.temps) expect(temp).toMatch(TEMP);
		expect(readdirSync(issues(root))).toStrictEqual([NAME]);
	});

	it("touches nothing when the journal can't record it", async () => {
		const root = project();
		writeFileSync(join(issues(root), NAME), TEXT);
		const before = snapshot(root);
		const refused = new PortFailure({ code: "store.runtime_invalid", message: "damaged" });
		const store = createFileContentStore();
		await expect(
			store.editIssueFields(
				root,
				NAME,
				{
					fields: [{ key: "status", value: "done" }],
					expectedRevision: revisionOf(Buffer.from(TEXT)),
				},
				recording(root, refused).journal,
			),
		).rejects.toBe(refused);
		await expect(
			store.createIssueFile(root, "ATL-2-x.md", FILE, recording(root, refused).journal),
		).rejects.toBe(refused);
		expect(snapshot(root)).toStrictEqual(before);
	});
});

describe("settling an interrupted write", () => {
	it("back: removes its temporary files and leaves the file as it is", async () => {
		const root = project();
		writeFileSync(join(issues(root), NAME), TEXT);
		const { journal, seen } = recording(root);
		const store = createFileContentStore({ fileOps: stopAt("rename") });
		await expect(
			store.editIssueFields(
				root,
				NAME,
				{
					fields: [{ key: "status", value: "done" }],
					expectedRevision: revisionOf(Buffer.from(TEXT)),
				},
				journal,
			),
		).rejects.toThrow();
		const [[plan]] = seen as [[WritePlan, string[]]];
		// A killed process leaves its temporary file; this one removed its own, so put one back.
		writeFileSync(join(issues(root), plan.temps[0] ?? ""), "new bytes");
		await createFileContentStore().settleWrite(root, plan, "back");
		expect(readdirSync(issues(root))).toStrictEqual([NAME]);
		expect(readFileSync(join(issues(root), NAME), "utf8")).toBe(TEXT);
	});

	it("forward: a create stopped after its link gets the copy in place, same bytes, never linked", async () => {
		const root = project();
		const { journal, seen } = recording(root);
		await createFileContentStore().createIssueFile(root, NAME, FILE, journal);
		const [[plan]] = seen as [[WritePlan, string[]]];
		const [claim = "", copy = ""] = plan.temps;
		const bytes = readFileSync(join(issues(root), NAME));
		// As the process left it when killed just after the link: the claim linked to the name, the copy beside it.
		linkSync(join(issues(root), NAME), join(issues(root), claim));
		writeFileSync(join(issues(root), copy), bytes);
		expect(statSync(join(issues(root), NAME)).nlink).toBe(2);
		await createFileContentStore().settleWrite(root, plan, "forward");
		expect(readdirSync(issues(root))).toStrictEqual([NAME]);
		expect(readFileSync(join(issues(root), NAME))).toStrictEqual(bytes);
		expect(statSync(join(issues(root), NAME)).nlink).toBe(1);
	});

	it("forward: leaves a file whose bytes differ from the temporary file's, and still removes the temporary file", async () => {
		const root = project();
		writeFileSync(join(issues(root), NAME), TEXT);
		const temp = `.${NAME}.42.0123abcd.tmp`;
		writeFileSync(join(issues(root), temp), "other bytes");
		await createFileContentStore().settleWrite(root, { file: NAME, temps: [temp] }, "forward");
		expect(readdirSync(issues(root))).toStrictEqual([NAME]);
		expect(readFileSync(join(issues(root), NAME), "utf8")).toBe(TEXT);
	});

	it("never removes a name that isn't one of the writer's temporary files for that file", async () => {
		const root = project();
		const outside = join(root, "keep.txt");
		writeFileSync(outside, "keep");
		writeFileSync(join(issues(root), NAME), TEXT);
		writeFileSync(join(issues(root), "ATL-2-b.md"), TEXT);
		writeFileSync(join(issues(root), ".ATL-2-b.md.42.0123abcd.tmp"), "theirs");
		mkdirSync(join(issues(root), `.${NAME}.42.0000000f.tmp`));
		symlinkSync(outside, join(issues(root), `.${NAME}.42.000000ff.tmp`));
		const before = snapshot(root);
		await createFileContentStore().settleWrite(
			root,
			{
				file: NAME,
				temps: [
					"../../keep.txt",
					"ATL-2-b.md",
					".ATL-2-b.md.42.0123abcd.tmp",
					`.${NAME}.42.0000000f.tmp`,
					`.${NAME}.42.000000ff.tmp`,
					`.${NAME}.x.0123abcd.tmp`,
				],
			},
			"forward",
		);
		await createFileContentStore().settleWrite(root, { file: "../keep.txt", temps: [] }, "back");
		expect(snapshot(root)).toStrictEqual(before);
		expect(existsSync(outside)).toBe(true);
	});
});
