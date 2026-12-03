import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseIssue } from "../src/index.ts";
import { fixture } from "./cases.ts";

// The execution example (docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md).
const execution = "format-v1-executions/ATL-44-e1";
const issue = "format-v1-workflows/ATL-44-share-a-trip-by-link";
const adr = fileURLToPath(
	new URL(
		"../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md",
		import.meta.url,
	),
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

interface Entry {
	readonly kind: string;
	readonly n: number | null;
	readonly facts: ReadonlyMap<string, string>;
	readonly text: string;
	readonly fields: ReadonlyMap<string, string>;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const ENTRY = /^## (?:(Progress|Handoff|Resumed) ([1-9]\d*)|(Submitted|Ended))$/;
const FACT = /^- ([A-Z][a-z]*(?: [a-z]+)*): (.+)$/;

/**
 * An independent reading of the ADR's entry rules: an entry is a level-2 heading of a known form outside fenced code,
 * running to the next level-1 or level-2 heading; then its facts (`- Label: value`), its text up to the first level-3
 * heading, and its level-3 fields. The task that builds executions puts the real reader in core; this stays as its
 * oracle.
 */
function entries(body: string): readonly Entry[] {
	const found: { heading: RegExpExecArray; lines: string[] }[] = [];
	let fence: string | null = null;
	for (const line of body.split("\n")) {
		const marker = FENCE.exec(line)?.[1];
		if (marker !== undefined) {
			if (fence === null) fence = marker;
			else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
		}
		const heading = fence === null && marker === undefined ? ENTRY.exec(line) : null;
		if (heading !== null) found.push({ heading, lines: [] });
		else found.at(-1)?.lines.push(line);
	}
	return found.map(({ heading, lines }) => {
		const facts = new Map<string, string>();
		let i = 0;
		while (lines[i] === "") i++;
		for (let fact = FACT.exec(lines[i] ?? ""); fact !== null; fact = FACT.exec(lines[++i] ?? "")) {
			facts.set(fact[1] as string, fact[2] as string);
		}
		const sections = lines.slice(i).join("\n").split(/^### /m);
		const fields = new Map<string, string>();
		for (const section of sections.slice(1)) {
			const [name = "", ...rest] = section.split("\n");
			fields.set(name, rest.join("\n").trim());
		}
		return {
			kind: heading[1] ?? (heading[3] as string),
			n: heading[2] === undefined ? null : Number(heading[2]),
			facts,
			text: (sections[0] ?? "").trim(),
			fields,
		};
	});
}

/** The ADR's rule for an agent's text: no heading of level 1 to 3 and no setext heading outside fences, no open fence. */
function textRefusal(text: string): string | null {
	let fence: string | null = null;
	let previous = "";
	for (const line of text.split("\n")) {
		const marker = FENCE.exec(line)?.[1];
		if (marker !== undefined) {
			if (fence === null) fence = marker;
			else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
		} else if (fence === null) {
			if (/^ {0,3}#{1,3}(?:[ \t]|$)/.test(line)) return "heading";
			if (/^ {0,3}(?:=+|-+)[ \t]*$/.test(line) && previous.trim() !== "") return "setext";
		}
		previous = fence === null ? line : "";
	}
	return fence === null ? null : "fence";
}

describe("ADR 0014 shows the execution example byte for byte", () => {
	it(execution, () => {
		expect(
			Buffer.from(inlineExample(execution), "utf8").equals(Buffer.from(fixture(execution))),
		).toBe(true);
	});
});

describe("the ADR 0014 execution example", () => {
	const { data, body } = parsed(execution);
	const read = entries(body);

	it("parses its frontmatter with @shipfr/markdown", () => {
		expect(data).toStrictEqual({
			schema_version: 1,
			uid: "019b3fa1-2ce8-7000-8000-000000000501",
			id: "ATL-44-e1",
			project_uid: "019b3fa1-2ce8-7000-8000-000000000001",
			issue_uid: "019b3fa1-2ce8-7000-8000-000000000044",
			agent: "ship-cl",
			actor: "dana",
			via: "mcp claude-code",
			session: "019b3fa1-2ce8-7000-8000-000000000a01",
			generation: 3,
			started_at: "2026-12-03T10:00:00Z",
			ended_at: "2026-12-03T11:40:00Z",
			outcome: "submitted",
		});
	});

	it("belongs to ADR 0012's ATL-44, and its ID is that issue's ID and a number", () => {
		const atl44 = parsed(issue).data;
		expect(data.issue_uid).toBe(atl44.uid);
		expect(data.project_uid).toBe(atl44.project_uid);
		expect(data.id).toBe(`${String(atl44.id)}-e1`);
	});

	it("has its entries in order, each kind numbered from 1, ending with Submitted", () => {
		expect(read.map(({ kind, n }) => `${kind}${n === null ? "" : ` ${n}`}`)).toStrictEqual([
			"Progress 1",
			"Progress 2",
			"Handoff 1",
			"Resumed 1",
			"Progress 3",
			"Submitted",
		]);
	});

	it("gives every entry an At fact, in time order, inside the execution's start and end", () => {
		const times = read.map((entry) => entry.facts.get("At"));
		for (const at of times) expect(at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
		expect([...times].sort()).toStrictEqual(times);
		expect(String(times[0]) > String(data.started_at)).toBe(true);
		expect(times.at(-1)).toBe(data.ended_at);
	});

	it("has the facts and fields each kind allows, and every required one", () => {
		const allowed: Readonly<Record<string, { facts: string[]; fields: string[]; text: boolean }>> =
			{
				Progress: { facts: ["At", "Phase"], fields: ["Links", "Blocker"], text: true },
				Handoff: {
					facts: ["At", "Branch", "Revision"],
					fields: [
						"Done",
						"Remaining",
						"Files",
						"Decisions",
						"Checks run",
						"Problems",
						"Next step",
						"Open input",
					],
					text: false,
				},
				Resumed: {
					facts: ["At", "Session", "Actor", "Via", "Generation"],
					fields: [],
					text: false,
				},
				Submitted: { facts: ["At", "Branch", "Revision", "To"], fields: [], text: true },
			};
		for (const entry of read) {
			const rule = allowed[entry.kind];
			expect(rule, entry.kind).toBeDefined();
			if (rule === undefined) continue;
			expect([...entry.facts.keys()].every((fact) => rule.facts.includes(fact))).toBe(true);
			// Fields appear in the table's order.
			const names = [...entry.fields.keys()];
			expect(names).toStrictEqual(rule.fields.filter((name) => names.includes(name)));
			if (rule.text) expect(entry.text).not.toBe("");
		}
		const handoff = read.find((entry) => entry.kind === "Handoff");
		for (const required of ["Done", "Remaining", "Next step"]) {
			expect(handoff?.fields.get(required)).toBeTruthy();
		}
		expect(read.find((entry) => entry.kind === "Resumed")?.facts.size).toBe(5);
		expect(read.at(-1)?.facts.get("To")).toBe("review");
	});

	it("moves to the next claim generation and session when resumed", () => {
		const resumed = read.find((entry) => entry.kind === "Resumed");
		expect(Number(resumed?.facts.get("Generation"))).toBe(Number(data.generation) + 1);
		expect(resumed?.facts.get("Session")).not.toBe(data.session);
		expect(resumed?.facts.get("Session")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
	});

	it("was waiting while Progress 2 was its last entry: it has a Blocker", () => {
		expect(read[1]?.fields.has("Blocker")).toBe(true);
		expect(read[0]?.fields.has("Blocker")).toBe(false);
	});

	it("holds no text an agent could not have sent", () => {
		for (const entry of read) {
			expect(textRefusal(entry.text)).toBeNull();
			for (const value of entry.fields.values()) expect(textRefusal(value)).toBeNull();
		}
	});
});

describe("the entry oracle follows the ADR's rules", () => {
	it("doesn't read a heading inside fenced code as an entry", () => {
		const body = [
			"",
			"## Progress 1",
			"",
			"- At: 2026-12-03T10:05:00Z",
			"",
			"```",
			"## Ended",
			"```",
			"",
		];
		expect(entries(body.join("\n")).map((entry) => entry.kind)).toStrictEqual(["Progress"]);
	});

	it("doesn't read an unknown level-2 heading or a numbered Submitted as an entry", () => {
		const body = ["## Notes", "", "## Submitted 1", "", "## Handoff 01", ""].join("\n");
		expect(entries(body)).toStrictEqual([]);
	});

	it.each([
		["a level-2 heading", "Done.\n\n## Next\n"],
		["a level-3 heading", "### Done\n"],
		["a level-1 heading", "# Title\n"],
		["a setext heading", "Title\n-----\n"],
		["an open fence", "```ts\nconst a = 1;\n"],
	])("refuses agent text with %s", (_, text) => {
		expect(textRefusal(text)).not.toBeNull();
	});

	it.each([
		["a level-4 heading", "#### Detail\n\nText.\n"],
		["a heading in fenced code", "```md\n## Ended\n```\n"],
		["a thematic break after a blank line", "Text.\n\n---\n"],
		["a list", "- one\n- two\n"],
	])("accepts agent text with %s", (_, text) => {
		expect(textRefusal(text)).toBeNull();
	});
});
