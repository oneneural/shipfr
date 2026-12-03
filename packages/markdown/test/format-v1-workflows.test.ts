import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { editSource, parseIssue, revisionOf } from "../src/index.ts";
import { fixture } from "./cases.ts";

// The examples of workflows, acceptance criteria and blocks (docs/adr/0012-workflows-acceptance-criteria-and-blocks.md).
const workflow = "format-v1-workflows/delivery";
const criteriaIssue = "format-v1-workflows/ATL-44-share-a-trip-by-link";
const blockedIssue = "format-v1-workflows/ATL-45-send-trip-reminders";
const adr = fileURLToPath(
	new URL("../../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md", import.meta.url),
);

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
	const result = parseIssue(fixture(name));
	if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
	return { data: result.data, body: result.body };
}

interface Item {
	readonly id: string | null;
	readonly text: string;
	readonly checked: boolean;
	readonly removed: boolean;
}

/**
 * An independent reading of the ADR's rules for criteria sections and items, so the examples are known to mean what
 * the ADR says. W.5 builds the real reader in core; this stays as its oracle.
 */
function criteria(body: string): { ac: Item[]; dod: Item[] } {
	const found: { ac: Item[]; dod: Item[] } = { ac: [], dod: [] };
	let section: "ac" | "dod" | null = null;
	let fence: string | null = null;
	for (const line of body.split(/\r?\n/)) {
		const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
		if (fence !== null) {
			if (opener !== undefined && opener[0] === fence[0] && opener.length >= fence.length)
				fence = null;
			continue;
		}
		if (opener !== undefined) {
			fence = opener;
			continue;
		}
		const heading = /^(#{1,2}) (.*?)(?: #+)?\s*$/.exec(line);
		if (heading !== null) {
			const title = (heading[2] ?? "").trim().toLowerCase();
			section =
				heading[1] === "##" && title === "acceptance criteria"
					? "ac"
					: heading[1] === "##" && title === "definition of done"
						? "dod"
						: null;
			continue;
		}
		if (section === null) continue;
		const item = /^[-*+] \[([ xX])\] (.*)$/.exec(line);
		if (item === null) continue;
		const rest = item[2] ?? "";
		const prefix = section === "ac" ? "AC" : "DOD";
		const id = new RegExp(`^(${prefix}-[1-9][0-9]*):? (.*)$`).exec(rest);
		const text = (id === null ? rest : (id[2] ?? "")).trim();
		const struck = /^~~(.+)~~$/.exec(text);
		found[section].push({
			id: id === null ? null : (id[1] ?? null),
			text: struck === null ? text : (struck[1] ?? ""),
			checked: item[1] !== " ",
			removed: struck !== null,
		});
	}
	return found;
}

describe("ADR 0012 shows each example byte for byte", () => {
	it.each([workflow, criteriaIssue, blockedIssue])("%s", (name) => {
		expect(Buffer.from(inlineExample(name), "utf8").equals(Buffer.from(fixture(name)))).toBe(true);
	});
});

describe("the ADR 0012 examples parse with @shipfr/markdown", () => {
	it("reads the workflow file", () => {
		expect(parsed(workflow).data).toStrictEqual({
			schema_version: 1,
			name: "Atlas delivery",
			description: "The software preset, with Specification and Validation left out.",
			states: [
				{ slug: "triage", label: "Triage", category: "backlog", next: ["ready", "canceled"] },
				{
					slug: "ready",
					label: "Ready",
					category: "unstarted",
					next: ["in_progress", "triage", "canceled"],
				},
				{
					slug: "in_progress",
					label: "In Progress",
					category: "started",
					next: ["review", "ready", "canceled"],
					requires: ["claim", "prerequisites"],
				},
				{
					slug: "review",
					label: "Review",
					category: "review",
					next: ["done", "in_progress", "canceled"],
					requires: ["acceptance_criteria", "definition_of_done"],
				},
				{ slug: "done", label: "Done", category: "done", next: ["ready"] },
				{ slug: "canceled", label: "Canceled", category: "canceled", next: ["triage"] },
			],
			definition_of_done: ["Tests cover the change", "The docs the change affects are updated"],
		});
	});

	it("the workflow file keeps the ADR's rules for states", () => {
		const states = parsed(workflow).data.states as readonly {
			slug: string;
			label: string;
			category: string;
			next: readonly string[];
		}[];
		const slugs = states.map((state) => state.slug);
		expect(new Set(slugs).size).toBe(slugs.length);
		expect(new Set(states.map((state) => state.label.toLowerCase())).size).toBe(states.length);
		for (const state of states) {
			expect(state.slug).toMatch(/^[a-z][a-z0-9_]{0,31}$/);
			for (const next of state.next)
				expect(slugs.filter((slug) => slug !== state.slug)).toContain(next);
		}
		expect(states.some((state) => state.category === "done")).toBe(true);
	});

	it("reads the issue with acceptance criteria and Definition of Done", () => {
		const { data, body } = parsed(criteriaIssue);
		expect(data).toStrictEqual({
			schema_version: 1,
			uid: "019b3fa1-2ce8-7000-8000-000000000044",
			id: "ATL-44",
			project_uid: "019b3fa1-2ce8-7000-8000-000000000001",
			title: "Share a trip by link",
			status: "in_progress",
			created_at: "2026-12-03T09:00:00Z",
		});

		const { ac, dod } = criteria(body);
		expect(ac).toStrictEqual([
			{
				id: "AC-1",
				text: "The link opens the trip without signing in.",
				checked: true,
				removed: false,
			},
			{
				id: "AC-2",
				text: "A revoked link says the trip is no longer shared.",
				checked: false,
				removed: false,
			},
			{ id: "AC-3", text: "The link expires after seven days.", checked: false, removed: true },
			{
				id: "AC-4",
				text: "The owner revokes the link from the trip page.",
				checked: false,
				removed: false,
			},
		]);
		expect(dod).toStrictEqual([
			{ id: "DOD-1", text: "Tests cover the change", checked: true, removed: false },
			{
				id: "DOD-2",
				text: "The docs the change affects are updated",
				checked: false,
				removed: false,
			},
		]);

		// The progress and the refused move's reasons the ADR gives for this example.
		const live = (items: Item[]): Item[] => items.filter((item) => !item.removed);
		expect([live(ac).filter((item) => item.checked).length, live(ac).length]).toStrictEqual([1, 3]);
		expect([live(dod).filter((item) => item.checked).length, live(dod).length]).toStrictEqual([
			1, 2,
		]);
		expect(
			[...live(ac), ...live(dod)].filter((item) => !item.checked).map((item) => item.id),
		).toStrictEqual(["AC-2", "AC-4", "DOD-2"]);

		// The Definition of Done was copied from the workflow, in order.
		expect(dod.map((item) => item.text)).toStrictEqual(parsed(workflow).data.definition_of_done);
	});

	it("reads the blocked issue", () => {
		expect(parsed(blockedIssue).data).toStrictEqual({
			schema_version: 1,
			uid: "019b3fa1-2ce8-7000-8000-000000000045",
			id: "ATL-45",
			project_uid: "019b3fa1-2ce8-7000-8000-000000000001",
			title: "Send trip reminders by email",
			status: "in_progress",
			created_at: "2026-12-03T09:10:00Z",
			blocked: true,
			blocked_type: "decision",
			blocked_reason: "Which email provider sends the reminders?",
			blocked_owner: "dana",
			blocked_next_action: "Dana picks a provider; the agent then resumes.",
		});
	});
});

describe("blocking and unblocking the example by splicing (ADR 0012, Blocked)", () => {
	const encoder = new TextEncoder();
	const decoder = new TextDecoder();
	const edit = (text: string, fields: Parameters<typeof editSource>[1]["fields"]): string => {
		const bytes = encoder.encode(text);
		const result = editSource(bytes, { fields, expectedRevision: revisionOf(bytes) });
		if (!result.ok) throw new Error(JSON.stringify(result.error));
		return decoder.decode(result.bytes);
	};
	const example = decoder.decode(fixture(blockedIssue));
	const keys = [
		"blocked: true\n",
		"blocked_type: decision\n",
		'blocked_reason: "Which email provider sends the reminders?"\n',
		'blocked_owner: "dana"\n',
		'blocked_next_action: "Dana picks a provider; the agent then resumes."\n',
	];
	const unblockedExample = keys.reduce((text, line) => text.replace(line, ""), example);

	it("inserts the missing keys before the closing --- in the table's order, byte for byte", () => {
		expect(unblockedExample).not.toContain("blocked");
		const blocked = edit(unblockedExample, [
			{ key: "blocked", value: true },
			{ key: "blocked_type", value: "decision" },
			{ key: "blocked_reason", value: "Which email provider sends the reminders?", quote: true },
			{ key: "blocked_owner", value: "dana", quote: true },
			{
				key: "blocked_next_action",
				value: "Dana picks a provider; the agent then resumes.",
				quote: true,
			},
		]);
		expect(blocked).toBe(example);
	});

	it("unblocks with false and null, keeping every line", () => {
		const unblocked = edit(example, [
			{ key: "blocked", value: false },
			{ key: "blocked_type", value: null },
			{ key: "blocked_reason", value: null },
			{ key: "blocked_owner", value: null },
			{ key: "blocked_next_action", value: null },
		]);
		expect(unblocked.split("\n")).toHaveLength(example.split("\n").length);
		expect(unblocked).toContain(
			"blocked: false\nblocked_type: null\nblocked_reason: null\nblocked_owner: null\nblocked_next_action: null\n---\n",
		);
		expect(unblocked.replace(/^blocked[^\n]*\n/gm, "")).toBe(unblockedExample);
	});
});

describe("the criteria oracle follows the ADR's edge rules", () => {
	it("ignores fenced code, nested items and other sections, and keeps items without an ID", () => {
		const body = [
			"## Acceptance criteria",
			"",
			"- [ ] AC-1 Counts.",
			"  - [ ] AC-9 Nested: part of AC-1, not an item.",
			"* [X] Checked, without an ID.",
			"- [ ] DOD-1 The other section's prefix: no ID here.",
			"```",
			"- [ ] AC-2 Inside fenced code.",
			"```",
			"### A level-3 heading stays in the section",
			"+ [ ] AC-3: With a colon.",
			"## Notes",
			"- [ ] AC-4 After the section.",
			"",
		].join("\n");
		expect(criteria(body).ac).toStrictEqual([
			{ id: "AC-1", text: "Counts.", checked: false, removed: false },
			{ id: null, text: "Checked, without an ID.", checked: true, removed: false },
			{
				id: null,
				text: "DOD-1 The other section's prefix: no ID here.",
				checked: false,
				removed: false,
			},
			{ id: "AC-3", text: "With a colon.", checked: false, removed: false },
		]);
	});
});
