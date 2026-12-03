import type { MilestoneProgress, WorkflowState } from "@shipfr/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type IssueRefs, Markdown } from "../src/components/markdown.tsx";
import { mayNameRecords, splitIssueRefs } from "../src/components/markdown-extras.ts";
import { projectViewOf } from "../src/components/sidebar.tsx";
import { decisionRecords, recordStatusTone } from "../src/docs.ts";
import { recordTargets } from "../src/issue-refs.ts";
import {
	doneWithOpen,
	milestonePercent,
	milestoneProgressText,
	milestoneRef,
} from "../src/milestones.ts";
import { locationText } from "../src/state.ts";
import { PRESET_STATES } from "../src/statuses.ts";

// SHIP-282.11: record IDs in rendered text, decisions in the docs, milestones, and where a project lives.

const STATES: readonly WorkflowState[] = PRESET_STATES;

const DOCS = [
	{
		id: "decision-42",
		path: "decisions/decision-42-shapes.md",
		title: "Shapes",
		status: "accepted",
	},
	{ id: "doc-1", path: "docs/doc-1-roadmap.md", title: "Roadmap", status: null },
	{ id: "decision-7", path: "decisions/decision-7-a.md", title: "A", status: "proposed" },
	{ id: "decision-7", path: "decisions/decision-7-b.md", title: "B", status: "rejected" },
	{ id: null, path: "docs/readme.md", title: "Readme", status: null },
];

const TARGETS = recordTargets(DOCS, "SHIP");

const REFS: IssueRefs = {
	keys: new Set(["SHIP"]),
	find: (id) =>
		id === "SHIP-271.4"
			? {
					id,
					title: "Child",
					status: "done",
					states: STATES,
					href: "/projects/SHIP/issues/SHIP-271.4",
				}
			: null,
	open: () => {},
	records: new Set(TARGETS.keys()),
	findRecord: (id) => TARGETS.get(id) ?? null,
};

const render = (text: string): string =>
	renderToStaticMarkup(createElement(Markdown, { text, issueRefs: REFS }));

describe("record IDs in rendered text", () => {
	it("names only the documents one ID belongs to, at their pages", () => {
		expect([...TARGETS.keys()]).toStrictEqual(["decision-42", "doc-1"]);
		expect(TARGETS.get("decision-42")).toStrictEqual({
			id: "decision-42",
			title: "Shapes",
			status: "accepted",
			href: "/projects/SHIP/docs/decisions/decision-42-shapes.md",
		});
	});

	it("cuts text at the known record IDs and issue IDs, in order", () => {
		const records = new Set(["decision-42", "doc-1"]);
		expect(
			splitIssueRefs("Per decision-42 and doc-1, SHIP-271.4 waits.", new Set(["SHIP"]), records),
		).toStrictEqual([
			{ text: "Per " },
			{ record: "decision-42" },
			{ text: " and " },
			{ record: "doc-1" },
			{ text: ", " },
			{ id: "SHIP-271.4", key: "SHIP" },
			{ text: " waits." },
		]);
		// Unknown, part of a file name, a path or a longer word, or a leading zero: text.
		for (const text of [
			"decision-9",
			"doc-1-roadmap.md",
			"docs/doc-1",
			"xdoc-1",
			"doc-1x",
			"doc-01",
			"doc-1.md",
			"DOC-1",
		]) {
			expect(splitIssueRefs(text, new Set(), records), text).toStrictEqual([{ text }]);
		}
		expect(splitIssueRefs("(doc-1).", new Set(), records)).toStrictEqual([
			{ text: "(" },
			{ record: "doc-1" },
			{ text: ")." },
		]);
	});

	it("reads the project's records only when the text has something of their form", () => {
		expect(mayNameRecords("See decision-42.")).toBe(true);
		expect(mayNameRecords("SHIP-271.4 and docs/readme.md")).toBe(false);
	});

	it("links decision-42, doc-1 and SHIP-271.4 to their pages, and leaves code alone", () => {
		const html = render("Per decision-42 and doc-1, SHIP-271.4 is done. `doc-1` stays code.");
		expect(html).toMatch(
			/<a href="\/projects\/SHIP\/docs\/decisions\/decision-42-shapes\.md" data-record-ref="decision-42" title="Shapes"/,
		);
		expect(html).toMatch(
			/<a href="\/projects\/SHIP\/docs\/docs\/doc-1-roadmap\.md" data-record-ref="doc-1"/,
		);
		expect(html).toMatch(
			/<a href="\/projects\/SHIP\/issues\/SHIP-271\.4" data-issue-ref="SHIP-271\.4"/,
		);
		expect(html).toMatch(/<code [^>]*>doc-1<\/code>/);
		expect(html.replace(/<[^>]+>/g, "")).toContain("decision-42· accepted");
	});

	it("leaves a duplicate ID as text", () => {
		expect(render("See decision-7.")).not.toContain("data-record-ref");
	});
});

describe("decisions in the docs", () => {
	it("lists the decision records by number, duplicates included", () => {
		expect(decisionRecords(DOCS).map((d) => d.path)).toStrictEqual([
			"decisions/decision-7-a.md",
			"decisions/decision-7-b.md",
			"decisions/decision-42-shapes.md",
		]);
	});

	it("draws each status in its tone", () => {
		expect(
			["accepted", "proposed", "rejected", "superseded", "draft"].map(recordStatusTone),
		).toStrictEqual(["done", "progress", "rejected", "muted", "muted"]);
	});
});

describe("milestones", () => {
	const progress = (done: number, open: number, canceled = 0): MilestoneProgress => ({
		done,
		open,
		total: done + open,
		canceled,
		by_status: [],
	});

	it("says how far a milestone is", () => {
		expect(milestoneProgressText(progress(3, 9, 1))).toBe("3 of 12 done · 9 open · 1 canceled");
		expect(milestoneProgressText(progress(2, 0))).toBe("2 of 2 done");
		expect(milestoneProgressText(progress(0, 0))).toBe("No issues");
		expect(milestonePercent(progress(1, 2))).toBe(33);
		expect(milestonePercent(progress(0, 0))).toBe(0);
	});

	it("says when a milestone marked done still has open issues", () => {
		expect(doneWithOpen({ status: "done", progress: progress(1, 2) })).toBe(
			"Marked done with 2 open issues",
		);
		expect(doneWithOpen({ status: "done", progress: progress(0, 1) })).toBe(
			"Marked done with 1 open issue",
		);
		expect(doneWithOpen({ status: "open", progress: progress(1, 2) })).toBeNull();
		expect(doneWithOpen({ status: "done", progress: progress(2, 0) })).toBeNull();
	});

	it("goes by its ID, else its UID", () => {
		expect(milestoneRef({ id: "m-1", uid: "u" })).toBe("m-1");
		expect(milestoneRef({ id: null, uid: "u" })).toBe("u");
		expect(milestoneRef({ id: null, uid: null })).toBeNull();
	});
});

describe("projects", () => {
	it("says where a project lives", () => {
		expect(locationText({ path: "/h/ShipFR/shipfr", location: "home" })).toBe(
			"In the home: /h/ShipFR/shipfr",
		);
		expect(locationText({ path: "/code/atlas", location: "folder" })).toBe(
			"Own folder: /code/atlas",
		);
	});

	it("knows which of a project's views a path shows", () => {
		expect(projectViewOf("/projects/SHIP")).toBe("issues");
		expect(projectViewOf("/projects/SHIP/issues/SHIP-1")).toBe("issues");
		expect(projectViewOf("/projects/SHIP/milestones")).toBe("milestones");
		expect(projectViewOf("/projects/SHIP/milestones/m-1")).toBe("milestones");
		expect(projectViewOf("/projects/SHIP/overview")).toBe("overview");
		expect(projectViewOf("/projects/SHIP/docs/a.md")).toBe("docs");
		expect(projectViewOf("/search")).toBeNull();
	});
});
