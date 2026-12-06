import {
	existsSync,
	linkSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { type NewIssueFile, PortFailure, type WritePlan } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createFileContentStore } from "../src/index.ts";
import { failing } from "./failing-ops.ts";
import { tempFolder } from "./temp.ts";

// SHIP-329.5, ADR 0026 (Overrides): an override's review is written with its issue edit, in one journaled write. The
// review is linked into place first, the issue file's replace commits both, and an issue that didn't land takes the
// review back.

const ISSUE = [
	"---",
	"schema_version: 1",
	'uid: "019b3fa1-2ce8-7000-8000-000000000042"',
	'id: "ATL-42"',
	'project_uid: "019b3fa1-2ce8-7000-8000-000000000001"',
	'title: "Add email sign-in"',
	"status: review",
	'created_at: "2026-11-29T10:05:00Z"',
	"---",
	"",
	"Body.",
	"",
].join("\n");
const NAME = "ATL-42-add-email-sign-in.md";
const REVIEW = "ATL-42-r1.md";
const FILE: NewIssueFile = {
	fields: [
		{ key: "schema_version", value: 1 },
		{ key: "id", value: "ATL-42-r1", quote: true },
		{ key: "decision", value: "override" },
		{ key: "plan_revision", value: null },
		{ key: "move", value: { from: "review", to: "done" } },
		{ key: "refused", value: [{ code: "acceptance_criteria", message: "AC-1 is not checked" }] },
		{ key: "reason", value: "Checked by hand.", quote: true },
	],
	body: "",
};
const REVIEW_TEXT = [
	"---",
	"schema_version: 1",
	'id: "ATL-42-r1"',
	"decision: override",
	"plan_revision: null",
	"move:",
	"  from: review",
	"  to: done",
	"refused:",
	"  - code: acceptance_criteria",
	"    message: AC-1 is not checked",
	'reason: "Checked by hand."',
	"---",
	"",
].join("\n");

function project(): { root: string; issue: string; reviews: string; original: Buffer } {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr", "issues"), { recursive: true });
	const issue = join(root, ".shipfr", "issues", NAME);
	writeFileSync(issue, ISSUE);
	return { root, issue, reviews: join(root, ".shipfr", "reviews"), original: readFileSync(issue) };
}

const moveToDone = (original: Uint8Array, review = true) => ({
	fields: [{ key: "status" as const, value: "done" }],
	expectedRevision: revisionOf(original),
	...(review ? { reviews: [{ name: REVIEW, file: FILE }] } : {}),
});

const names = (folder: string): string[] => (existsSync(folder) ? readdirSync(folder).sort() : []);

describe("an issue edit with its override's review (SHIP-329.5)", () => {
	it("writes both, journaled first with the review's temporary files, and leaves no temporary file", async () => {
		const { root, issue, reviews, original } = project();
		const plans: WritePlan[] = [];
		const written = await createFileContentStore().editIssueFields(
			root,
			NAME,
			moveToDone(original),
			{
				begin: async (plan) => {
					plans.push(plan);
					// Recorded before anything is written.
					expect(existsSync(reviews)).toBe(false);
				},
			},
		);
		expect(written).toMatchObject({
			kind: "written",
			reviewRevisions: [revisionOf(Buffer.from(REVIEW_TEXT))],
		});
		expect(readFileSync(issue, "utf8")).toBe(ISSUE.replace("status: review", "status: done"));
		expect(readFileSync(join(reviews, REVIEW), "utf8")).toBe(REVIEW_TEXT);
		expect(plans).toHaveLength(1);
		const temps = plans[0]?.temps ?? [];
		expect(temps).toHaveLength(3);
		expect(temps[0]).toMatch(/^\.ATL-42-add-email-sign-in\.md\.\d+\.[0-9a-f]{8}\.tmp$/);
		expect(
			temps.slice(1).every((t) => /^reviews\/\.ATL-42-r1\.md\.\d+\.[0-9a-f]{8}\.tmp$/.test(t)),
		).toBe(true);
		expect(names(join(root, ".shipfr", "issues"))).toStrictEqual([NAME]);
		expect(names(reviews)).toStrictEqual([REVIEW]);
	});

	it("writes neither when the review's name is taken: `review_exists`", async () => {
		const { root, issue, reviews, original } = project();
		mkdirSync(reviews);
		writeFileSync(join(reviews, REVIEW), "theirs\n");
		const written = await createFileContentStore().editIssueFields(
			root,
			NAME,
			moveToDone(original),
		);
		expect(written).toStrictEqual({ kind: "review_exists" });
		expect(readFileSync(issue)).toStrictEqual(original);
		expect(readFileSync(join(reviews, REVIEW), "utf8")).toBe("theirs\n");
		expect(names(reviews)).toStrictEqual([REVIEW]);
	});

	it("takes the review back when the issue changed just before its replace: stale, neither written", async () => {
		const { root, issue, reviews, original } = project();
		const theirs = ISSUE.replace("Body.", "Edited meanwhile.");
		const written = await createFileContentStore().editIssueFields(
			root,
			NAME,
			moveToDone(original),
			{
				begin: async () => {
					writeFileSync(issue, theirs);
				},
			},
		);
		expect(written).toStrictEqual({
			kind: "stale",
			currentRevision: revisionOf(Buffer.from(theirs)),
		});
		expect(readFileSync(issue, "utf8")).toBe(theirs);
		expect(names(reviews)).toStrictEqual([]);
	});

	it("takes the review back when the issue file can't be written, and leaves the issue as it was", async () => {
		const { root, issue, reviews, original } = project();
		// The review's two temporary files open first; the issue's is the third.
		const store = createFileContentStore({ fileOps: failing("writeFile", { temp: 3 }) });
		await expect(store.editIssueFields(root, NAME, moveToDone(original))).rejects.toBeInstanceOf(
			PortFailure,
		);
		expect(readFileSync(issue)).toStrictEqual(original);
		expect(names(reviews)).toStrictEqual([]);
		expect(names(join(root, ".shipfr", "issues"))).toStrictEqual([NAME]);
	});

	it("writes neither when the review can't be written", async () => {
		const { root, issue, reviews, original } = project();
		const store = createFileContentStore({ fileOps: failing("link") });
		await expect(store.editIssueFields(root, NAME, moveToDone(original))).rejects.toBeInstanceOf(
			PortFailure,
		);
		expect(readFileSync(issue)).toStrictEqual(original);
		expect(names(reviews)).toStrictEqual([]);
	});
});

// SHIP-329.6, ADR 0026 (Reopening): an override that reopens the issue writes two reviews with the move, the override's
// then the reopen's, all or none.
const REOPEN = "ATL-42-r2.md";
const REOPEN_FILE: NewIssueFile = {
	fields: [
		{ key: "schema_version", value: 1 },
		{ key: "id", value: "ATL-42-r2", quote: true },
		{ key: "decision", value: "reopened" },
		{ key: "plan_revision", value: null },
		{ key: "move", value: { from: "done", to: "in_progress" } },
	],
	body: "",
};
const withBoth = (original: Uint8Array) => ({
	fields: [{ key: "status" as const, value: "done" }],
	expectedRevision: revisionOf(original),
	reviews: [
		{ name: REVIEW, file: FILE },
		{ name: REOPEN, file: REOPEN_FILE },
	],
});

describe("an issue edit with two reviews (SHIP-329.6)", () => {
	it("writes all three, journaled with both reviews' temporary files, each revision in order", async () => {
		const { root, issue, reviews, original } = project();
		const plans: WritePlan[] = [];
		const written = await createFileContentStore().editIssueFields(root, NAME, withBoth(original), {
			begin: async (plan) => {
				plans.push(plan);
			},
		});
		expect(written.kind).toBe("written");
		const revisions = written.kind === "written" ? (written.reviewRevisions ?? []) : [];
		expect(revisions).toHaveLength(2);
		expect(revisions[0]).toBe(revisionOf(Buffer.from(REVIEW_TEXT)));
		expect(revisions[1]).toBe(revisionOf(readFileSync(join(reviews, REOPEN))));
		expect(readFileSync(issue, "utf8")).toBe(ISSUE.replace("status: review", "status: done"));
		expect(names(reviews)).toStrictEqual([REVIEW, REOPEN]);
		const temps = plans[0]?.temps ?? [];
		expect(temps).toHaveLength(5);
		expect(temps.filter((t) => t.startsWith("reviews/.ATL-42-r2.md."))).toHaveLength(2);
	});

	it("writes none when the second review's name is taken, taking the first back", async () => {
		const { root, issue, reviews, original } = project();
		mkdirSync(reviews);
		writeFileSync(join(reviews, REOPEN), "theirs\n");
		const written = await createFileContentStore().editIssueFields(root, NAME, withBoth(original));
		expect(written).toStrictEqual({ kind: "review_exists" });
		expect(readFileSync(issue)).toStrictEqual(original);
		expect(names(reviews)).toStrictEqual([REOPEN]);
		expect(readFileSync(join(reviews, REOPEN), "utf8")).toBe("theirs\n");
	});

	it("takes both back when the issue file can't be written", async () => {
		const { root, issue, reviews, original } = project();
		// Each review opens two temporary files first; the issue's is the fifth.
		const store = createFileContentStore({ fileOps: failing("writeFile", { temp: 5 }) });
		await expect(store.editIssueFields(root, NAME, withBoth(original))).rejects.toBeInstanceOf(
			PortFailure,
		);
		expect(readFileSync(issue)).toStrictEqual(original);
		expect(names(reviews)).toStrictEqual([]);
	});

	it("takes the first back when the second can't be written", async () => {
		const { root, issue, reviews, original } = project();
		// The second review's first temporary file is the third opened.
		const store = createFileContentStore({ fileOps: failing("writeFile", { temp: 3 }) });
		await expect(store.editIssueFields(root, NAME, withBoth(original))).rejects.toBeInstanceOf(
			PortFailure,
		);
		expect(readFileSync(issue)).toStrictEqual(original);
		expect(names(reviews)).toStrictEqual([]);
	});
});

describe("settling an override's review a killed write left (SHIP-329.5)", () => {
	/** The state a process killed between the review's link and the issue's replace leaves: both temporary files. */
	function killed(): { root: string; reviews: string; temps: string[] } {
		const { root, reviews } = project();
		mkdirSync(reviews);
		const claim = `.${REVIEW}.4242.0000000a.tmp`;
		const copy = `.${REVIEW}.4242.0000000b.tmp`;
		writeFileSync(join(reviews, claim), REVIEW_TEXT);
		writeFileSync(join(reviews, copy), REVIEW_TEXT);
		linkSync(join(reviews, claim), join(reviews, REVIEW));
		return { root, reviews, temps: [claim, copy] };
	}

	it("undoes it when the issue never moved: the review its temporary files prove ShipFR's goes, and they go", async () => {
		const { root, reviews, temps } = killed();
		await createFileContentStore().undoReviewWrite(root, { file: REVIEW, temps });
		expect(names(reviews)).toStrictEqual([]);
	});

	it("keeps a review it can't prove is ShipFR's, and still clears its temporary files", async () => {
		const { root, reviews, temps } = killed();
		// A person put their own file at the name: another file, with other bytes than the write's temporary files.
		unlinkSync(join(reviews, REVIEW));
		writeFileSync(join(reviews, REVIEW), "a person's file\n");
		await createFileContentStore().undoReviewWrite(root, { file: REVIEW, temps });
		expect(names(reviews)).toStrictEqual([REVIEW]);
		expect(readFileSync(join(reviews, REVIEW), "utf8")).toBe("a person's file\n");
	});

	it("finishes it when the issue moved: the review stays, whole, and the temporary files go", async () => {
		const { root, reviews, temps } = killed();
		await createFileContentStore().settleReviewWrite(root, { file: REVIEW, temps }, "forward");
		expect(names(reviews)).toStrictEqual([REVIEW]);
		expect(readFileSync(join(reviews, REVIEW), "utf8")).toBe(REVIEW_TEXT);
	});
});
