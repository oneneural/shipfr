import type { CreateIssueInput, IssueCreate, Outcome, ShipfrError } from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { slugOf } from "../src/create-issue.ts";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	NEW_UID,
} from "./memory-ports.ts";

const ROOT = "/dev/atlas";
const decoder = new TextDecoder();

function atlas(
	files: Record<string, string | { unreadable: string }> = {},
	descriptor = descriptorText(ATLAS_UID, "ATL", "Atlas"),
) {
	const content = new MemoryContent().descriptor(ROOT, descriptor);
	for (const [name, text] of Object.entries(files)) content.issue(ROOT, name, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api = createShipfr(ports);
	const create = (input: Omit<CreateIssueInput, "scope">): Promise<Outcome<IssueCreate>> =>
		api.createIssue({ scope: { cwd: ROOT }, ...input });
	const text = (name: string): string => decoder.decode(content.issueBytes(ROOT, name));
	return { api, ports, content, create, text };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("createIssue", () => {
	it("writes the next issue with the required keys, under the project lock, and reads it back", async () => {
		const { create, content, text, ports, api } = atlas({ "ATL-1-one.md": issueText(1) });
		const result = value(await create({ title: "Add email sign-in" }));
		const name = "ATL-2-add-email-sign-in.md";
		const expected = [
			"---",
			"schema_version: 1",
			`uid: "${NEW_UID}"`,
			'id: "ATL-2"',
			`project_uid: "${ATLAS_UID}"`,
			'title: "Add email sign-in"',
			"status: todo",
			'created_at: "2026-11-29T12:34:56Z"',
			"---",
			"",
		].join("\n");
		expect(text(name)).toBe(expected);
		expect(content.issueCreates.map(({ name: n, locked }) => [n, locked])).toStrictEqual([
			[name, true],
		]);
		expect(ports.locks.taken).toStrictEqual([ATLAS_UID]);
		expect(result.project).toStrictEqual({
			uid: ATLAS_UID,
			key: "ATL",
			name: "Atlas",
			path: ROOT,
			state: "ok",
		});
		expect(result.issue).toMatchObject({
			uid: NEW_UID,
			id: "ATL-2",
			title: "Add email sign-in",
			status: "todo",
			created_at: "2026-11-29T12:34:56Z",
			file: `.shipfr/issues/${name}`,
			state: "ok",
			valid: true,
			diagnostics: [],
			body: "",
			revision: revisionOf(new TextEncoder().encode(expected)),
		});
		const shown = value(await api.showIssue({ scope: { cwd: ROOT }, ref: "ATL-2" }));
		expect(shown.issue).toStrictEqual(result.issue);
	});

	it("writes every optional field in ADR 0001's order and form, and the body as given", async () => {
		const { create, text } = atlas();
		const result = value(
			await create({
				title: "Plan the offsite",
				status: "In Progress",
				priority: "HIGH",
				assignee: "no",
				labels: ["ops", "travel"],
				estimate: { value: 2.5, unit: "Day" },
				due: "2026-12-15",
				body: "## Goal\r\n\r\nBook it.\r\n",
			}),
		);
		expect(text("ATL-1-plan-the-offsite.md")).toBe(
			[
				"---",
				"schema_version: 1",
				`uid: "${NEW_UID}"`,
				'id: "ATL-1"',
				`project_uid: "${ATLAS_UID}"`,
				'title: "Plan the offsite"',
				"status: in_progress",
				'created_at: "2026-11-29T12:34:56Z"',
				"priority: high",
				'assignee: "no"',
				"labels:",
				"  - ops",
				"  - travel",
				"estimate:",
				"  value: 2.5",
				"  unit: days",
				'due: "2026-12-15"',
				"---",
				"## Goal",
				"",
				"Book it.",
				"",
			].join("\n"),
		);
		expect(result.issue).toMatchObject({
			status: "in_progress",
			priority: "high",
			assignee: "no",
			labels: ["ops", "travel"],
			estimate: { value: 2.5, unit: "days" },
			due: "2026-12-15",
			body: "## Goal\n\nBook it.\n",
			valid: true,
		});
	});

	it("writes no labels for an empty list, and no body H1", async () => {
		const { create, text } = atlas();
		value(await create({ title: "Fix it", labels: [] }));
		expect(text("ATL-1-fix-it.md")).not.toMatch(/labels|^# /m);
	});

	describe("numbers", () => {
		it.each([
			["no issues folder or files", {}, "ATL-1"],
			["gaps", { "ATL-1-a.md": issueText(1), "ATL-7-b.md": issueText(7) }, "ATL-8"],
			["an unreadable file, by its name", { "ATL-12-x.md": { unreadable: "EACCES" } }, "ATL-13"],
			["a file that can't be parsed, by its name", { "ATL-20-x.md": "---\n[\n---\n" }, "ATL-21"],
			[
				"a frontmatter id the name doesn't have",
				{ "renamed.md": issueText(30, { id: '"ATL-30"' }) },
				"ATL-31",
			],
			[
				"an id with leading zeros, which breaks its rule",
				{ "x.md": issueText(1, { id: '"ATL-042"' }) },
				"ATL-43",
			],
			["an id in lowercase", { "x.md": issueText(1, { id: '"atl-50"' }) }, "ATL-51"],
			["an id written as a number", { "x.md": issueText(1, { id: "60" }) }, "ATL-61"],
			["another key's id", { "x.md": issueText(1, { id: '"OLD-80"' }) }, "ATL-81"],
			["another key's file name", { "OLD-90-copied.md": issueText(1) }, "ATL-91"],
			["a lowercase name with the project's key", { "atl-9-x.md": issueText(1) }, "ATL-10"],
			["a name with leading zeros", { "ATL-007-x.md": issueText(1) }, "ATL-8"],
			["a lowercase name that is not an ID", { "release-2026-plan.md": issueText(3) }, "ATL-4"],
			[
				"a number beyond 2^53",
				{ "ATL-9007199254740993-x.md": issueText(1, { id: '"ATL-9007199254740993"' }) },
				"ATL-9007199254740994",
			],
		])("count %s", async (_case, files, id) => {
			const { create } = atlas(files);
			expect(value(await create({ title: "New" })).issue.id).toBe(id);
		});

		it("numbers again when a file appeared with the chosen name after the scan", async () => {
			const { create, content } = atlas({ "ATL-1-a.md": issueText(1) });
			let appeared = false;
			content.beforeIssueCreate = (root, name) => {
				if (appeared) return;
				appeared = true;
				content.issue(root, name, issueText(2));
			};
			const result = value(await create({ title: "New" }));
			expect(result.issue.id).toBe("ATL-3");
			expect(content.issueCreates.map(({ name }) => name)).toStrictEqual(["ATL-3-new.md"]);
		});

		it("gives up with conflict.issue_exists when the name keeps appearing", async () => {
			const { create, content } = atlas();
			// A file takes the name each time, but the scans never see it, so each picks the same name.
			content.beforeIssueCreate = (root, name) => content.issue(root, name, "x");
			const listed = content.listIssueFiles.bind(content);
			content.listIssueFiles = async (root) => {
				const read = await listed(root);
				return read.kind === "read" ? { kind: "read", names: [] } : read;
			};
			const failure = error(await create({ title: "New" }));
			expect(failure.code).toBe("conflict.issue_exists");
			expect(failure.details).toStrictEqual({ file: ".shipfr/issues/ATL-1-new.md" });
			expect(content.issueCreates).toStrictEqual([]);
		});
	});

	describe("refusals", () => {
		it.each<[string, Omit<CreateIssueInput, "scope">, string]>([
			["an empty title", { title: "  " }, "title"],
			["a title with a line break", { title: "a\nb" }, "title"],
			["a title with surrounding spaces", { title: " a" }, "title"],
			["an unknown status", { title: "a", status: "doing" }, "status"],
			["an unknown priority", { title: "a", priority: "p1" }, "priority"],
			["an empty assignee", { title: "a", assignee: "" }, "assignee"],
			["a label given twice", { title: "a", labels: ["x", "x"] }, "labels"],
			["an empty label", { title: "a", labels: [""] }, "label"],
			["an estimate of 0", { title: "a", estimate: { value: 0, unit: "points" } }, "estimate"],
			["an unknown unit", { title: "a", estimate: { value: 1, unit: "weeks" } }, "estimate"],
			["a due date that is not real", { title: "a", due: "2026-02-30" }, "due"],
			["a body with NUL", { title: "a", body: "x\0y" }, "body"],
		])("refuse %s before taking the lock", async (_case, input, field) => {
			const { create, content, ports } = atlas();
			const failure = error(await create(input));
			expect(failure.code).toBe("invalid_input");
			expect(JSON.stringify(failure.details ?? {})).toContain(field);
			expect(ports.locks.taken).toStrictEqual([]);
			expect(content.issueCreates).toStrictEqual([]);
		});

		it.each([
			["a newer schema", "schema_version: 2", "schema.unsupported"],
			["an invalid descriptor", "schema_version: one", "validation.failed"],
		])("refuse a project with %s", async (_case, line, code) => {
			const { create, content } = atlas(
				{},
				descriptorText(ATLAS_UID, "ATL", "Atlas").replace("schema_version: 1", line),
			);
			expect(error(await create({ title: "New" })).code).toBe(code);
			expect(content.issueCreates).toStrictEqual([]);
		});

		it("refuses when the issues folder can't be listed, since numbering can't be trusted", async () => {
			const { create, content } = atlas();
			content.unlistable.set(ROOT, "EACCES");
			expect(error(await create({ title: "New" })).code).toBe("io.failure");
			expect(content.issueCreates).toStrictEqual([]);
		});

		it("creates beside invalid files and duplicates, which it doesn't block on", async () => {
			const { create } = atlas({
				"ATL-1-a.md": issueText(1),
				"ATL-1-b.md": issueText(1),
				"ATL-2-bad.md": issueText(2, { status: "doing" }),
			});
			expect(value(await create({ title: "New" })).issue).toMatchObject({
				id: "ATL-3",
				valid: true,
			});
		});
	});
});

describe("slugOf", () => {
	it.each([
		["Add email sign-in", "add-email-sign-in"],
		["Fix: the #1 bug!!", "fix-the-1-bug"],
		["  --Hello   World--  ", "hello-world"],
		["Café über naïve", "cafe-uber-naive"],
		["東京", ""],
		["🚀", ""],
		["ﬁle", "file"],
		[
			"Make the onboarding flow work for teams with more than fifty members",
			"make-the-onboarding-flow-work-for-teams-with-more",
		],
		["a".repeat(60), "a".repeat(50)],
		[`${"a".repeat(50)} b`, "a".repeat(50)],
	])("%j gives %j", (title, slug) => {
		const result = slugOf(title);
		expect(result).toBe(slug);
		expect(result.length).toBeLessThanOrEqual(50);
	});

	it("names a title with no usable characters <id>.md", async () => {
		const { create, content } = atlas();
		value(await create({ title: "東京" }));
		expect(content.issueCreates.map(({ name }) => name)).toStrictEqual(["ATL-1.md"]);
	});
});

// SHIP-541: ShipFR adds the criteria after the body given, so a code block left open there would hide them.
describe("createIssue: criteria after a code block that is never closed", () => {
	const OPEN = "Steps:\n\n```\nnpm test\n";

	it("refuses the body with the block's line, writing nothing", async () => {
		const { create, content } = atlas();
		const refused = error(
			await create({ title: "Hidden", body: OPEN, acceptance_criteria: ["It works"] }),
		);
		expect(refused).toMatchObject({
			code: "invalid_input",
			details: { field: "body", reason: "unclosed_fence", line: 3 },
		});
		expect(refused.message).toContain("line 3");
		expect(content.issueCreates).toStrictEqual([]);
	});

	it("takes the body when the block is closed, when nothing is added, or when the items go above it", async () => {
		const closed = atlas();
		const made = value(
			await closed.create({
				title: "A",
				body: `${OPEN}\`\`\`\n`,
				acceptance_criteria: ["It works"],
			}),
		);
		expect(made.issue.criteria?.acceptance_criteria.total).toBe(1);
		const alone = atlas();
		expect(value(await alone.create({ title: "A", body: OPEN })).issue.body).toBe(OPEN);
		const above = atlas();
		const added = value(
			await above.create({
				title: "A",
				body: `## Acceptance criteria\n\n- [ ] AC-1 One\n\n${OPEN}`,
				acceptance_criteria: ["Two"],
			}),
		);
		expect(added.issue.criteria?.acceptance_criteria.total).toBe(2);
	});
});
