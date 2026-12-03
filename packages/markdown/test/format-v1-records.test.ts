import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument, parseSource } from "../src/index.ts";
import { fixture } from "./cases.ts";

// The examples of dotted IDs, milestones, decisions, SHIP's workflow file and the Backlog.md import
// (docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md). These tests check the
// examples agree with the ADR and with each other: the imported issue is what the ADR's mapping makes of its Backlog.md
// source. The code that builds each part is SHIP-282.5 to SHIP-282.10's.
const adr = fileURLToPath(
	new URL(
		"../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md",
		import.meta.url,
	),
);
const CHILD = "format-v1-records/ATL-42.1-send-the-sign-in-code-by-email";
const MILESTONE = "format-v1-records/m-1-email-sign-in";
const DECISION = "format-v1-records/decision-3-send-sign-in-codes-through-one-email-provider";
const WORKFLOW = "format-v1-records/ship";
const PROJECT = "format-v1-records/project";
const SOURCE = "format-v1-records/backlog-ship-13.7";
const IMPORTED = "format-v1-records/SHIP-13.7-prove-shipfr-works-with-the-network-off-and-script";
const IMPORTED_MILESTONE = "format-v1-records/m-0-m1-offline-delivery-loop";
const IMPORTED_DECISION =
	"format-v1-records/decision-33-the-m1-offline-run-uses-scripted-agents-with";
const IMPORTED_DOC = "format-v1-records/doc-3-architecture-and-tech-stack";
const ALL = [
	CHILD,
	MILESTONE,
	DECISION,
	WORKFLOW,
	PROJECT,
	SOURCE,
	IMPORTED,
	IMPORTED_MILESTONE,
	IMPORTED_DECISION,
	IMPORTED_DOC,
];

const ATL_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const SHIP_UID = "019b4a2c-5f10-7000-8000-000000000001";
/** ADR 0017's ID form: the key, `-`, a number, then any `.number`, none with leading zeros. */
const DOTTED_ID = /^[A-Z][A-Z0-9]{1,9}-[1-9][0-9]*(\.[1-9][0-9]*)*$/;
const RECORD_ID = /^[a-z][a-z0-9]*-[1-9][0-9]*$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The example the ADR shows after `<!-- fixture: <name>.md -->`, inside a four-backtick fence. */
function inlineExample(name: string): string {
	const lines = readFileSync(adr, "utf8").split("\n");
	const marker = lines.indexOf(`<!-- fixture: ${name}.md -->`);
	expect(marker, `the ADR has no example marked ${name}.md`).toBeGreaterThan(-1);
	expect(lines[marker + 1]).toMatch(/^````\w*$/);
	const end = lines.indexOf("````", marker + 2);
	expect(end).toBeGreaterThan(marker);
	return `${lines.slice(marker + 2, end).join("\n")}\n`;
}

function parsed(name: string): { data: Readonly<Record<string, unknown>>; body: string } {
	const result = parseSource(fixture(name));
	if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
	return { data: result.data, body: result.body };
}

/** RFC 9562 UUIDv5: SHA-1 of the namespace's 16 bytes and the name, with the version and variant bits set. */
function uuidV5(namespace: string, name: string): string {
	const hash = createHash("sha1")
		.update(Buffer.from(namespace.replaceAll("-", ""), "hex"))
		.update(name, "utf8")
		.digest()
		.subarray(0, 16);
	hash[6] = ((hash[6] ?? 0) & 0x0f) | 0x50;
	hash[8] = ((hash[8] ?? 0) & 0x3f) | 0x80;
	const hex = hash.toString("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** ADR 0017's ID order: the numbers from left to right. */
function byId(a: string, b: string): number {
	const numbers = (id: string): number[] =>
		id
			.slice(id.indexOf("-") + 1)
			.split(".")
			.map(Number);
	const left = numbers(a);
	const right = numbers(b);
	for (let i = 0; i < Math.max(left.length, right.length); i++) {
		const difference = (left[i] ?? -1) - (right[i] ?? -1);
		if (difference !== 0) return difference;
	}
	return 0;
}

/**
 * An independent reading of the ADR's three body changes, so the imported example is known to be what the mapping
 * makes of its source: marker lines removed, `#n` criteria to `AC-n`, headings inside a marked section one level lower.
 */
function importBody(body: string): string {
	const out: string[] = [];
	let section: string | null = null;
	let fence: string | null = null;
	for (const line of body.split("\n")) {
		const marker = /^<!-- (?:SECTION:([A-Z_]+)|(AC|DOD)):(BEGIN|END) -->$/.exec(line);
		if (marker !== null) {
			section = marker[3] === "BEGIN" ? (marker[1] ?? marker[2] ?? null) : null;
			continue;
		}
		if (section === null) {
			out.push(line);
			continue;
		}
		const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
		if (fence !== null || opener !== undefined) {
			if (fence === null) fence = opener ?? null;
			else if (opener !== undefined && opener[0] === fence[0] && opener.length >= fence.length)
				fence = null;
			out.push(line);
			continue;
		}
		if (section === "AC" || section === "DOD") {
			out.push(line.replace(/^([-*+] \[[ xX]\] )#([1-9][0-9]*) /, `$1${section}-$2 `));
			continue;
		}
		if (/^(#|#{6}) /.test(line)) throw new Error(`a heading the demotion can't reverse: ${line}`);
		out.push(/^#{2,5} /.test(line) ? `#${line}` : line);
	}
	return out.join("\n");
}

/** The ADR's frontmatter mapping for one task, given the imported milestones and documents it names. */
function importTask(
	source: Readonly<Record<string, unknown>>,
	documents: Readonly<Record<string, string>>,
	projectUid: string,
): Record<string, unknown> {
	const list = (key: string): string[] => (source[key] as string[] | undefined) ?? [];
	const uid = (name: string): string => uuidV5(projectUid, name);
	const assignees = list("assignee");
	const first = assignees[0];
	const assignee = first === undefined ? undefined : first.replace(/^@/, "");
	const linked = [...list("documentation"), ...list("references")]
		.map((entry) => documents[entry])
		.filter((path): path is string => path !== undefined);
	const backlog: Record<string, unknown> = {};
	if (assignees.length > 1 || (first !== undefined && first !== assignee))
		backlog.assignee = assignees;
	for (const key of ["updated_date", "ordinal", "references", "documentation", "modified_files"])
		if (source[key] !== undefined) backlog[key] = source[key];
	const status = {
		Backlog: "backlog",
		"To Do": "todo",
		"In Progress": "in_progress",
		Review: "review",
		Done: "done",
	}[source.status as string];
	return {
		schema_version: 1,
		uid: uid(`task:${source.id as string}`),
		id: source.id,
		project_uid: projectUid,
		title: source.title,
		status,
		created_at: source.created_date,
		...(source.type === undefined ? {} : { type: source.type }),
		...(assignee === undefined ? {} : { assignee }),
		...(list("labels").length === 0 ? {} : { labels: list("labels") }),
		...(source.parent_task_id === undefined
			? {}
			: { parent_uid: uid(`task:${source.parent_task_id as string}`) }),
		...(source.milestone === undefined
			? {}
			: { milestone_uid: uid(`milestone:${source.milestone as string}`) }),
		...(list("dependencies").length === 0
			? {}
			: { blocked_by: list("dependencies").map((id) => uid(`task:${id}`)) }),
		...(linked.length === 0 ? {} : { documents: [...new Set(linked)] }),
		...(Object.keys(backlog).length === 0 ? {} : { extensions: { backlog } }),
	};
}

describe("ADR 0017 shows each example byte for byte", () => {
	it.each(ALL)("%s", (name) => {
		expect(Buffer.from(inlineExample(name), "utf8").equals(Buffer.from(fixture(name)))).toBe(true);
	});
});

describe("dotted child IDs", () => {
	it("the child has a dotted ID, its parent and its milestone", () => {
		const { data, body } = parsed(CHILD);
		expect(data.id).toMatch(DOTTED_ID);
		expect(data).toMatchObject({
			id: "ATL-42.1",
			project_uid: ATL_UID,
			type: "task",
			parent_uid: "019b3fa1-2ce8-7000-8000-000000000042",
			milestone_uid: parsed(MILESTONE).data.uid,
			documents: ["decisions/decision-3-send-sign-in-codes-through-one-email-provider.md"],
		});
		expect(data.type).toMatch(/^[a-z][a-z0-9-]{0,31}$/);
		// Two appended entries: `<date> <who>: <text>`, separated by one blank line, at the end of Notes.
		const notes = body.slice(body.indexOf("## Notes\n"));
		expect(notes).toBe(
			"## Notes\n\n2026-12-03 dana: The provider is settled in decision-3.\n\n2026-12-04 ship-cl: Sent through the provider's test mode; real sends wait for the key.\n",
		);
	});

	it("the form takes dotted IDs and refuses leading zeros", () => {
		for (const id of ["SHIP-282", "SHIP-282.2", "SHIP-282.2.1", "ATL-42.10"])
			expect(id).toMatch(DOTTED_ID);
		for (const id of ["SHIP-282.", "SHIP-282.02", "SHIP-0.1", "SHIP-282..2", "ship-282.2"])
			expect(id).not.toMatch(DOTTED_ID);
	});

	it("IDs sort by their numbers from left to right", () => {
		const ids = ["SHIP-283", "SHIP-282.10", "SHIP-282", "SHIP-282.2", "SHIP-282.1"];
		expect(ids.sort(byId)).toStrictEqual([
			"SHIP-282",
			"SHIP-282.1",
			"SHIP-282.2",
			"SHIP-282.10",
			"SHIP-283",
		]);
	});
});

describe("milestones", () => {
	it.each([
		[MILESTONE, ATL_UID],
		[IMPORTED_MILESTONE, SHIP_UID],
	])("%s has the milestone keys", (name, projectUid) => {
		const { data } = parsed(name);
		expect(data.schema_version).toBe(1);
		expect(data.id).toMatch(/^m-(0|[1-9][0-9]*)$/);
		expect(data.project_uid).toBe(projectUid);
		expect(["open", "done"]).toContain(data.status);
		expect(typeof data.title).toBe("string");
	});

	it("the imported milestone has the UUIDv5 of its Backlog.md ID and no created_at", () => {
		const { data, body } = parsed(IMPORTED_MILESTONE);
		expect(data).toStrictEqual({
			schema_version: 1,
			uid: uuidV5(SHIP_UID, "milestone:m-0"),
			id: "m-0",
			project_uid: SHIP_UID,
			title: "M1 Offline delivery loop",
			status: "open",
		});
		expect(body.startsWith("\n## Description\n\n")).toBe(true);
	});
});

describe("decisions and record IDs", () => {
	it.each([
		[DECISION, "decisions/decision-3-send-sign-in-codes-through-one-email-provider.md", DATE],
		[
			IMPORTED_DECISION,
			"decisions/decision-33-the-m1-offline-run-uses-scripted-agents-with.md",
			TIMESTAMP,
		],
	])("%s is a decision record", (name, path, dateForm) => {
		const document = parseDocument(fixture(name), path.slice(path.lastIndexOf("/") + 1));
		if (!document.ok) throw new Error(document.reason);
		const data = document.frontmatter ?? {};
		expect(data.id).toMatch(RECORD_ID);
		expect(String(data.id).startsWith("decision-")).toBe(true);
		expect(path.slice(path.lastIndexOf("/") + 1).startsWith(`${String(data.id)}-`)).toBe(true);
		expect(data.date).toMatch(dateForm);
		expect(["proposed", "accepted", "rejected", "superseded"]).toContain(data.status);
		expect(document.title).toBe(data.title);
	});

	it("the imported tracker document keeps its Backlog.md keys under extensions.backlog", () => {
		const document = parseDocument(fixture(IMPORTED_DOC), "doc-3-architecture-and-tech-stack.md");
		if (!document.ok) throw new Error(document.reason);
		expect(document.frontmatter).toStrictEqual({
			id: "doc-3",
			title: "Architecture and tech stack",
			extensions: {
				backlog: {
					type: "specification",
					created_date: "2026-11-29T08:03:54Z",
					updated_date: "2026-12-02T13:05:48Z",
				},
			},
		});
	});

	it("the imported decision's body is its source's without the marker lines", () => {
		const body = Buffer.from(fixture(IMPORTED_DECISION)).toString("utf8");
		expect(body).not.toContain("<!--");
		expect(body).toContain("## Context\n\n\nSHIP-13 AC 3:");
	});
});

describe("SHIP's workflow file", () => {
	const states = (): readonly {
		slug: string;
		label: string;
		category: string;
		next: readonly string[];
		requires?: readonly string[];
	}[] => parsed(WORKFLOW).data.states as never;

	it("has Backlog.md's statuses plus Canceled, with M2's gates", () => {
		expect(
			states().map((state) => [state.slug, state.label, state.category, state.requires ?? []]),
		).toStrictEqual([
			["backlog", "Backlog", "backlog", []],
			["todo", "To Do", "unstarted", []],
			["in_progress", "In Progress", "started", ["claim", "prerequisites"]],
			["review", "Review", "review", ["acceptance_criteria", "definition_of_done"]],
			["done", "Done", "done", []],
			["canceled", "Canceled", "canceled", []],
		]);
		const config = (
			parsed(PROJECT).data.extensions as { backlog: { config: { statuses: string[] } } }
		).backlog.config;
		expect(states().map((state) => state.label)).toStrictEqual([...config.statuses, "Canceled"]);
	});

	it("keeps ADR 0012's rules for states", () => {
		const slugs = states().map((state) => state.slug);
		for (const state of states())
			for (const next of state.next)
				expect(slugs.filter((slug) => slug !== state.slug)).toContain(next);
		expect(parsed(PROJECT).data.workflow).toBe("ship.md");
	});
});

describe("the Backlog.md import", () => {
	const documents = {
		"doc-3": "docs/doc-3-architecture-and-tech-stack.md",
		"decision-33": "decisions/decision-33-the-m1-offline-run-uses-scripted-agents-with.md",
	};

	it("maps the source's frontmatter as the ADR's table says", () => {
		const source = parsed(SOURCE).data;
		expect(parsed(IMPORTED).data).toStrictEqual(importTask(source, documents, SHIP_UID));
	});

	it("the UIDs are UUIDv5 of the Backlog.md IDs in the project's UID", () => {
		const { data } = parsed(IMPORTED);
		expect(data.uid).toBe("c9c586c2-8dda-5f90-9e1f-73c7ce7bc128");
		expect(data.parent_uid).toBe(uuidV5(SHIP_UID, "task:SHIP-13"));
		expect(data.milestone_uid).toBe(parsed(IMPORTED_MILESTONE).data.uid);
		expect(String(data.uid)[14]).toBe("5");
	});

	it("maps the body: markers removed, AC-n, headings inside sections one level lower", () => {
		expect(parsed(IMPORTED).body).toBe(importBody(parsed(SOURCE).body));
		expect(parsed(IMPORTED).body).toContain("\n### Open points\n");
		expect(parsed(IMPORTED).body).toContain("\n- [x] AC-2 A test proves");
	});

	it("records the origin once on the descriptor, with no machine path", () => {
		const { data } = parsed(PROJECT);
		const origin = (data.extensions as { backlog: { import: Record<string, unknown> } }).backlog
			.import;
		expect(origin.source_revision).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(origin.started_at).toMatch(TIMESTAMP);
		expect(origin.completed_at).toMatch(TIMESTAMP);
		expect(JSON.stringify(data)).not.toMatch(/\/(Users|home)\//);
	});
});
