import { describe, expect, it } from "vitest";
import {
	appendExecutionEntry,
	formatExecutionEntry,
	formatNewFile,
	type NewExecutionEntry,
	parseSource,
	readExecutionBody,
	revisionOf,
} from "../src/index.ts";
import { fixture } from "./cases.ts";

const decoder = new TextDecoder();
const example = fixture("format-v1-executions/ATL-44-e1");

/** ADR 0014's example, entry by entry, as the commands that write it would give them. */
const ENTRIES: readonly NewExecutionEntry[] = [
	{
		heading: "Progress 1",
		facts: [
			["At", "2026-12-03T10:05:00Z"],
			["Phase", "plan"],
		],
		text: "Read the issue and the trip page. Plan: a links table, a public route, then revoking from the trip page.",
		fields: [["Links", "- ATL-46\n- https://github.com/acme/atlas/pull/88"]],
	},
	{
		heading: "Progress 2",
		facts: [
			["At", "2026-12-03T10:30:00Z"],
			["Phase", "build"],
		],
		text: "The public route serves a shared trip without signing in (AC-1).",
		fields: [["Blocker", "Should a revoked link say the trip is no longer shared, or answer 404?"]],
	},
	{
		heading: "Handoff 1",
		facts: [
			["At", "2026-12-03T10:50:00Z"],
			["Branch", "atl-44-share-links"],
			["Revision", "4f2c9e1"],
		],
		text: "\n\nThe session's context is nearly full, so a fresh session takes over.\n\n",
		fields: [
			["Done", "- The links table and the public route. AC-1 is checked."],
			["Remaining", "- AC-2 and AC-4: revoking a link, and the message a revoked link shows."],
			["Files", "- src/share/links.ts\n- src/routes/shared-trip.ts"],
			[
				"Decisions",
				'- A revoked link says "This trip is no longer shared" rather than answering 404 (Dana, in review).',
			],
			["Checks run", "- `pnpm test src/share`: 14 passed."],
			["Problems", "- The trip page test is slow (about 4 s) because it builds the whole map."],
			["Next step", "Add the revoke button to the trip page, then the revoked-link message."],
		],
	},
	{
		heading: "Resumed 1",
		facts: [
			["At", "2026-12-03T10:55:00Z"],
			["Session", "019b3fa1-2ce8-7000-8000-000000000a02"],
			["Actor", "dana"],
			["Via", "mcp claude-code"],
			["Generation", "4"],
		],
	},
	{
		heading: "Progress 3",
		facts: [
			["At", "2026-12-03T11:20:00Z"],
			["Phase", "test"],
		],
		text: "The owner revokes a link from the trip page, and a revoked link shows the message. AC-2 and AC-4 are checked.",
	},
	{
		heading: "Submitted",
		facts: [
			["At", "2026-12-03T11:40:00Z"],
			["Branch", "atl-44-share-links"],
			["Revision", "9d81b07"],
			["To", "review"],
		],
		text: "Anyone with the link sees the trip read-only, and the owner revokes it from the trip page. AC-3 was removed: links don't expire in this release.",
	},
];

/** The file as `execution start` opens it: the frontmatter and no entries. */
function opened(): Uint8Array {
	return formatNewFile([
		{ key: "schema_version", value: 1 },
		{ key: "uid", value: "019b3fa1-2ce8-7000-8000-000000000501", quote: true },
		{ key: "id", value: "ATL-44-e1", quote: true },
		{ key: "project_uid", value: "019b3fa1-2ce8-7000-8000-000000000001", quote: true },
		{ key: "issue_uid", value: "019b3fa1-2ce8-7000-8000-000000000044", quote: true },
		{ key: "agent", value: "ship-cl", quote: true },
		{ key: "actor", value: "dana", quote: true },
		{ key: "via", value: "mcp claude-code", quote: true },
		{ key: "session", value: "019b3fa1-2ce8-7000-8000-000000000a01", quote: true },
		{ key: "generation", value: 3 },
		{ key: "started_at", value: "2026-12-03T10:00:00Z", quote: true },
	]);
}

function append(
	bytes: Uint8Array,
	entry: NewExecutionEntry,
	end?: { ended_at: string; outcome: string },
): Uint8Array {
	const result = appendExecutionEntry(bytes, { entry, ...(end === undefined ? {} : { end }) });
	if (!result.ok) throw new Error(result.message);
	expect(result.revision).toBe(revisionOf(result.bytes));
	return result.bytes;
}

describe("writing ADR 0014's example", () => {
	it("opening, then six appends (the last with the end), gives the fixture byte for byte", () => {
		let bytes = opened();
		ENTRIES.forEach((entry, i) => {
			const last = i === ENTRIES.length - 1;
			bytes = append(
				bytes,
				entry,
				last ? { ended_at: "2026-12-03T11:40:00Z", outcome: "submitted" } : undefined,
			);
		});
		expect(decoder.decode(bytes)).toBe(decoder.decode(example));
	});

	it("each append keeps every byte before it", () => {
		let bytes = opened();
		for (const entry of ENTRIES.slice(0, -1)) {
			const next = append(bytes, entry);
			expect(next.subarray(0, bytes.length)).toStrictEqual(bytes);
			bytes = next;
		}
	});

	it("adds a newline first to a file that doesn't end with one, and writes the file's newline", () => {
		const crlf = new TextEncoder().encode('---\r\nid: "X-1-e1"\r\n---\r\nNotes');
		const out = decoder.decode(append(crlf, { heading: "Ended", facts: [["At", "t"]] }));
		expect(out).toBe('---\r\nid: "X-1-e1"\r\n---\r\nNotes\r\n\r\n## Ended\r\n\r\n- At: t\r\n');
	});

	it("inserts ended_at and outcome before the closing ---, keeping the rest", () => {
		const out = decoder.decode(
			append(
				opened(),
				{
					heading: "Ended",
					facts: [
						["At", "2026-12-03T11:00:00Z"],
						["Reason", "revoked"],
						["By", "dana"],
					],
				},
				{ ended_at: "2026-12-03T11:00:00Z", outcome: "revoked" },
			),
		);
		expect(out).toContain(
			'started_at: "2026-12-03T10:00:00Z"\nended_at: "2026-12-03T11:00:00Z"\noutcome: revoked\n---\n\n## Ended\n\n- At: 2026-12-03T11:00:00Z\n- Reason: revoked\n- By: dana\n',
		);
	});

	it("refuses an end the frontmatter can't take, and writes nothing", () => {
		const bad = new TextEncoder().encode("no frontmatter\n");
		const result = appendExecutionEntry(bad, {
			entry: { heading: "Ended", facts: [] },
			end: { ended_at: "t", outcome: "expired" },
		});
		expect(result.ok).toBe(false);
	});

	it("formats an entry without text or fields as its heading and facts", () => {
		expect(formatExecutionEntry({ heading: "Ended", facts: [["At", "t"]] })).toBe(
			"## Ended\n\n- At: t\n",
		);
		expect(
			formatExecutionEntry({ heading: "Progress 1", facts: [], text: "", fields: [["Links", ""]] }),
		).toBe("## Progress 1\n");
	});
});

describe("reading entries", () => {
	const parsed = parseSource(example);
	if (!parsed.ok) throw new Error("the example doesn't parse");
	const read = readExecutionBody(parsed.body);

	it("reads ADR 0014's example as the entries it was written from", () => {
		expect(read.preamble).toBe("");
		expect(read.unknown).toStrictEqual([]);
		expect(read.entries.map(({ kind, n }) => [kind, n])).toStrictEqual([
			["Progress", 1],
			["Progress", 2],
			["Handoff", 1],
			["Resumed", 1],
			["Progress", 3],
			["Submitted", null],
		]);
		read.entries.forEach((entry, i) => {
			const written = ENTRIES[i] as NewExecutionEntry;
			expect(entry.facts).toStrictEqual(written.facts);
			expect(entry.text).toBe((written.text ?? "").trim());
			expect(entry.fields).toStrictEqual(written.fields ?? []);
		});
	});

	it("gives each entry's heading line in the body", () => {
		const lines = parsed.body.split("\n");
		for (const entry of read.entries) expect(lines[entry.line - 1]).toMatch(/^## /);
	});

	it("keeps a preamble and reports other level-2 headings, which end the entry before them", () => {
		const body = [
			"Notes by hand.",
			"",
			"## Progress 1",
			"",
			"- At: t1",
			"",
			"Text.",
			"",
			"## Notes",
			"",
			"Kept, not an entry.",
			"",
			"## Ended",
			"",
			"- At: t2",
			"- Reason: expired",
		].join("\n");
		const out = readExecutionBody(body);
		expect(out.preamble).toBe("Notes by hand.");
		expect(out.unknown).toStrictEqual([{ heading: "Notes", line: 9 }]);
		expect(out.entries.map((e) => [e.kind, e.text])).toStrictEqual([
			["Progress", "Text."],
			["Ended", ""],
		]);
		expect(out.entries[1]?.facts).toStrictEqual([
			["At", "t2"],
			["Reason", "expired"],
		]);
	});

	it("reads no heading inside fenced code, and keeps the fence in the text", () => {
		const body = "\n## Progress 1\n\n- At: t\n\n```md\n## Ended\n### Done\n```\n";
		const out = readExecutionBody(body);
		expect(out.entries).toHaveLength(1);
		expect(out.entries[0]?.text).toBe("```md\n## Ended\n### Done\n```");
		expect(out.entries[0]?.fields).toStrictEqual([]);
	});

	it("reads CRLF bodies", () => {
		const out = readExecutionBody("\r\n## Ended\r\n\r\n- At: t\r\n- Reason: released\r\n");
		expect(out.entries[0]?.facts).toStrictEqual([
			["At", "t"],
			["Reason", "released"],
		]);
	});

	it("doesn't read a numbered Submitted or a zero-padded number as an entry", () => {
		const out = readExecutionBody("## Submitted 1\n\n## Handoff 01\n");
		expect(out.entries).toStrictEqual([]);
		expect(out.unknown.map((u) => u.heading)).toStrictEqual(["Submitted 1", "Handoff 01"]);
	});
});
