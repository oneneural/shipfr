import { parseSource } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { type FileOwner, upgradeErrors } from "../src/upgrade-rules.ts";
import { ATLAS_UID, issueText, uid } from "./memory-ports.ts";

// ADR 0037 C12: the upgrade judges one file by the rules its kind's read judges it by, those outside the key tables
// included, so a step never writes a file that a read then judges invalid.

const encoder = new TextEncoder();
const FORMER = uid(950);

const OWNER: FileOwner = {
	uid: ATLAS_UID,
	key: "ATL",
	forked_from: [{ uid: FORMER, at: "2026-11-01T09:00:00Z" }],
	descriptor: { file: ".shipfr/project.md", revision: null },
};

/** `code (key)` of each error the upgrade finds in the file, sorted. */
function errors(path: string, text: string): string[] {
	const source = parseSource(encoder.encode(text));
	if (!source.ok) throw new Error(`${path} doesn't parse`);
	return upgradeErrors(path, source, OWNER)
		.map((d) => `${d.code} (${d.key ?? ""})`)
		.sort();
}

/** A record of an issue: its own lines, then who wrote it and when. */
function record(lines: readonly string[], body = "", project = ATLAS_UID): string {
	return [
		"---",
		"schema_version: 1",
		`project_uid: "${project}"`,
		`issue_uid: "${uid(1)}"`,
		...lines,
		"actor: dana",
		"via: web",
		"created_at: 2026-11-02T09:00:00Z",
		"---",
		body,
	].join("\n");
}

const SHA = `sha256:${"7".repeat(64)}`;

describe("upgradeErrors", () => {
	it("needs a Git link's target key for its kind", () => {
		const link = (kind: string, target: readonly string[]) =>
			record([`uid: "${uid(801)}"`, "id: ATL-1-g1", `kind: ${kind}`, "source: told", ...target]);
		const path = ".shipfr/git-links/ATL-1-g1.md";
		expect(errors(path, link("branch", ["branch: atl-1"]))).toStrictEqual([]);
		expect(errors(path, link("branch", []))).toStrictEqual(["validation.missing_key (kind)"]);
		expect(errors(path, link("commit", ["branch: atl-1"]))).toStrictEqual([
			"validation.missing_key (kind)",
		]);
		expect(errors(path, link("pull_request", ["number: 3"]))).toStrictEqual([
			"validation.missing_key (kind)",
		]);
	});

	it("needs evidence's plan_revision, null or a revision, and a body of at most 64 KiB", () => {
		const evidence = (plan: readonly string[], body = "") =>
			record(
				[
					`uid: "${uid(802)}"`,
					"id: ATL-1-ev1",
					"criteria:",
					"  - id: AC-1",
					`    text_sha256: "${SHA}"`,
					...plan,
					"outcome: passed",
					"provenance: observed",
					"source: pnpm test",
				],
				body,
			);
		const path = ".shipfr/evidence/ATL-1-ev1.md";
		expect(errors(path, evidence(["plan_revision: null"]))).toStrictEqual([]);
		expect(errors(path, evidence([`plan_revision: "${SHA}"`]))).toStrictEqual([]);
		expect(errors(path, evidence([]))).toStrictEqual(["validation.missing_key (plan_revision)"]);
		expect(errors(path, evidence(["plan_revision: null"], "x".repeat(64 * 1024)))).toStrictEqual(
			[],
		);
		expect(
			errors(path, evidence(["plan_revision: null"], "x".repeat(64 * 1024 + 1))),
		).toStrictEqual(["validation.bad_value ()"]);
	});

	it("judges a decision's empty options and a question's options as the read does", () => {
		const request = (kind: string, options: readonly string[]) =>
			record([
				`uid: "${uid(803)}"`,
				"id: ATL-1-q1",
				`kind: ${kind}`,
				"title: Train or car?",
				...options,
				"answer_by: person",
			]);
		const path = ".shipfr/requests/ATL-1-q1.md";
		const two = [
			"options:",
			"  - key: train",
			"    label: Train",
			"  - key: car",
			"    label: Car",
		];
		expect(errors(path, request("decision", two))).toStrictEqual([]);
		expect(errors(path, request("decision", ["options: []"]))).toStrictEqual([
			"validation.bad_value (options)",
		]);
		expect(errors(path, request("decision", []))).toStrictEqual([
			"validation.missing_key (options)",
		]);
		expect(errors(path, request("question", []))).toStrictEqual([]);
		expect(errors(path, request("question", ["options: []"]))).toStrictEqual([]);
		expect(errors(path, request("question", two))).toStrictEqual([
			"validation.bad_value (options)",
		]);
	});

	it("needs a review's keys for its decision, and a person for a review of the plan", () => {
		const review = (lines: readonly string[], via = "web") =>
			record([`uid: "${uid(804)}"`, "id: ATL-1-r1", ...lines]).replace("via: web", `via: ${via}`);
		const path = ".shipfr/reviews/ATL-1-r1.md";
		expect(errors(path, review(["decision: approved", `plan_revision: "${SHA}"`]))).toStrictEqual(
			[],
		);
		expect(errors(path, review(["decision: approved", "plan_revision: null"]))).toStrictEqual([
			"validation.missing_key (plan_revision)",
		]);
		expect(errors(path, review(["decision: approved"]))).toStrictEqual([
			"validation.missing_key (plan_revision)",
		]);
		expect(
			errors(path, review(["decision: approved", `plan_revision: "${SHA}"`], "mcp claude-code")),
		).toStrictEqual(["validation.bad_value (via)"]);
		expect(
			errors(path, review(["decision: changes_requested", `plan_revision: "${SHA}"`])),
		).toStrictEqual(["validation.missing_key (reason)"]);
		expect(
			errors(
				path,
				review(["decision: override", "plan_revision: null", "refused: []", "reason: Late."]),
			),
		).toStrictEqual(["validation.missing_key (move)", "validation.missing_key (refused)"]);
		expect(
			errors(
				path,
				review(["decision: reopened", "plan_revision: null", "move: { from: done, to: todo }"]),
			),
		).toStrictEqual([]);
	});

	it("compares a record's project_uid with the project and its forks", () => {
		const comment = (project: string) =>
			record([`uid: "${uid(805)}"`, "id: ATL-1-c1"], "Hi.\n", project);
		const path = ".shipfr/comments/ATL-1-c1.md";
		expect(errors(path, comment(ATLAS_UID))).toStrictEqual([]);
		expect(errors(path, comment(FORMER))).toStrictEqual([]);
		expect(errors(path, comment(uid(990)))).toStrictEqual([
			"validation.project_mismatch (project_uid)",
		]);
		expect(
			errors(".shipfr/issues/ATL-1-a.md", issueText(1, { project_uid: `"${uid(990)}"` })),
		).toStrictEqual(["validation.project_mismatch (project_uid)"]);
		expect(errors(".shipfr/issues/OPS-1-a.md", issueText(1, { id: "OPS-1" }))).toStrictEqual([
			"validation.project_mismatch (id)",
		]);
	});

	it("judges a resolution, a control and an acknowledgement on their own", () => {
		const resolution = record([
			`uid: "${uid(806)}"`,
			"id: ATL-1-q1-resolution",
			`request_uid: "${uid(803)}"`,
			`request_revision: "${SHA}"`,
			"outcome: withdrawn",
			"option: train",
		]);
		expect(errors(".shipfr/requests/ATL-1-q1-resolution.md", resolution)).toStrictEqual([
			"validation.bad_value (option)",
		]);
		const control = record([`uid: "${uid(807)}"`, "id: ATL-1-e1-c1", "kind: pause"]);
		expect(errors(".shipfr/controls/ATL-1-e1-c1.md", control)).toStrictEqual([
			"validation.bad_value (kind)",
			"validation.missing_key (execution_uid)",
		]);
		const ack = record([
			`uid: "${uid(808)}"`,
			"id: ATL-1-e1-c1-ack",
			`control_uid: "${uid(807)}"`,
			"outcome: done",
		]);
		expect(errors(".shipfr/controls/ATL-1-e1-c1-ack.md", ack)).toStrictEqual([
			"validation.bad_value (outcome)",
		]);
	});
});
