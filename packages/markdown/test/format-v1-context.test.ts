import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument, parseIssue, revisionOf } from "../src/index.ts";
import { fixture } from "./cases.ts";

// The context pack examples (docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md): the inputs, and the two
// packs SHIP-278.3 takes as its goldens. These tests check the examples agree with themselves and with the ADR's
// rules; the code that builds a pack is SHIP-278.3's.
const adr = fileURLToPath(
	new URL(
		"../../../docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md",
		import.meta.url,
	),
);
const ATL51 = "format-v1-context/ATL-51-email-the-owner-when-a-shared-trip-is-opened";
const ATL50 = "format-v1-context/ATL-50-send-email-through-the-chosen-provider";
const EXECUTION = "format-v1-context/ATL-51-e1";
const SHARING = "format-v1-context/sharing";
const WORKFLOW = "format-v1-workflows/delivery";
const PACK = "format-v1-context/ATL-51.context";
const SMALL = "format-v1-context/ATL-51.context-2048";
const INLINE = [ATL51, ATL50, EXECUTION, SHARING, PACK, SMALL];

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

function text(name: string): string {
	return Buffer.from(fixture(name)).toString("utf8");
}

function bytes(value: string): number {
	return Buffer.byteLength(value, "utf8");
}

/** A pack split at its first section heading: the header (not counted in the budget) and the content (counted). */
function split(name: string): { header: string; content: string } {
	const whole = text(name);
	const at = whole.indexOf("\n## Issue\n");
	expect(at).toBeGreaterThan(-1);
	return { header: whole.slice(0, at + 1), content: whole.slice(at + 1) };
}

function headerFact(header: string, label: string): string {
	const line = header.split("\n").find((l) => l.startsWith(`- ${label}: `));
	expect(line, label).toBeDefined();
	return (line ?? "").slice(`- ${label}: `.length);
}

/** The lines of `content` from the line `from` up to, not including, the line `to` (or the end), as one part. */
function slice(content: string, from: string, to: string | null): string {
	const lines = content.split("\n");
	const start = lines.indexOf(from);
	const end = to === null ? lines.length : lines.indexOf(to, start + 1);
	expect(start, from).toBeGreaterThan(-1);
	expect(end, String(to)).toBeGreaterThan(start);
	return `${lines.slice(start, end).join("\n").replace(/\n+$/, "")}\n`;
}

/** The text inside the fenced block that follows the line `after` in `content`. */
function fenced(content: string, after: string): string {
	const lines = content.split("\n");
	const open = lines.indexOf("```markdown", lines.indexOf(after));
	const close = lines.indexOf("```", open + 1);
	expect(open).toBeGreaterThan(-1);
	expect(close).toBeGreaterThan(open);
	return lines.slice(open + 1, close).join("\n");
}

describe("ADR 0015 shows the context examples byte for byte", () => {
	for (const name of INLINE) {
		it(name, () => {
			expect(Buffer.from(inlineExample(name), "utf8").equals(Buffer.from(fixture(name)))).toBe(
				true,
			);
		});
	}
});

describe("the ADR 0015 inputs", () => {
	it("are valid issue, execution and document files of one project", () => {
		const parsed = [ATL51, ATL50, EXECUTION].map((name) => {
			const result = parseIssue(fixture(name));
			if (!result.ok) throw new Error(`${name}: ${JSON.stringify(result.diagnostics)}`);
			return result.data;
		});
		const [atl51, atl50, execution] = parsed;
		for (const data of parsed)
			expect(data?.project_uid).toBe("019b3fa1-2ce8-7000-8000-000000000001");
		expect(atl51?.blocked_by).toStrictEqual([atl50?.uid]);
		expect(atl51?.documents).toStrictEqual(["docs/sharing.md", "docs/email-style.md"]);
		expect(execution?.issue_uid).toBe(atl51?.uid);
		expect(execution?.id).toBe(`${String(atl51?.id)}-e1`);
		const doc = parseDocument(fixture(SHARING), "sharing.md");
		expect(doc.ok && doc.title).toBe("Sharing a trip");
	});
});

describe("the ADR 0015 packs", () => {
	const sources = [ATL51, ATL50, EXECUTION, SHARING, WORKFLOW];
	const revisions = new Map(sources.map((name) => [revisionOf(fixture(name)), name]));

	for (const [name, budget] of [
		[PACK, 49152],
		[SMALL, 2048],
	] as const) {
		const { header, content } = split(name);

		it(`${name}: the header's size, estimate and pack revision describe the content`, () => {
			const size = bytes(content);
			expect(headerFact(header, "Size")).toBe(
				`${size} bytes of a ${budget}-byte budget, about ${Math.ceil(size / 4)} tokens (an estimate: bytes divided by 4, not a tokenizer's count)`,
			);
			expect(size).toBeLessThanOrEqual(budget);
			expect(headerFact(header, "Pack revision")).toBe(revisionOf(Buffer.from(content, "utf8")));
			const leftOut = header
				.split("\n")
				.filter((l) => /^- .+ \((?:issue body|last handoff|document)\): /.test(l));
			expect(headerFact(header, "Left out")).toBe(String(leftOut.length));
		});

		it(`${name}: every revision it names is the SHA-256 of a source`, () => {
			const named = [...text(name).matchAll(/sha256:[0-9a-f]{64}/g)].map((m) => m[0]);
			const packRevision = headerFact(header, "Pack revision");
			for (const revision of named.filter((r) => r !== packRevision)) {
				expect(revisions.has(revision), revision).toBe(true);
			}
		});

		it(`${name}: no fenced text closes its fence early`, () => {
			let inside = false;
			for (const line of content.split("\n")) {
				if (line === "```markdown") inside = true;
				else if (line === "```") inside = false;
				else if (inside) expect(line.startsWith("```")).toBe(false);
			}
			expect(inside).toBe(false);
		});
	}

	const { content } = split(PACK);

	it("quotes each source's text as the file holds it, blank lines at the ends trimmed", () => {
		const body = parseIssue(fixture(ATL51));
		if (!body.ok) throw new Error("ATL-51 doesn't parse");
		expect(fenced(content, "## Issue")).toBe(body.body.trim());
		const execution = text(EXECUTION);
		expect(fenced(content, "## Last handoff")).toBe(
			execution.slice(execution.indexOf("## Handoff 1")).trim(),
		);
		expect(fenced(content, "## Documents")).toBe(text(SHARING).trim());
	});

	it("names the revisions of the right sources", () => {
		const named = (after: string): string | undefined =>
			content
				.split("\n")
				.slice(content.split("\n").indexOf(after))
				.find((l) => l.startsWith("- Revision: sha256:"))
				?.slice("- Revision: ".length);
		expect(named("## Issue")).toBe(revisionOf(fixture(ATL51)));
		expect(named("## Completion")).toBe(revisionOf(fixture(WORKFLOW)));
		expect(named("## Last handoff")).toBe(revisionOf(fixture(EXECUTION)));
		expect(named("### ATL-50: Send email through the chosen provider")).toBe(
			revisionOf(fixture(ATL50)),
		);
		expect(named("### docs/sharing.md: Sharing a trip")).toBe(revisionOf(fixture(SHARING)));
	});

	it("fills the 2048-byte pack by the ADR's order, from the same parts", () => {
		const facts = slice(content, "## Issue", "```markdown");
		const body = slice(content, "```markdown", "## Criteria");
		const criteria = slice(content, "## Criteria", "## Completion");
		const completion = slice(content, "## Completion", "## Last handoff");
		const handoff = slice(content, "## Last handoff", "## Prerequisites");
		const prerequisites = slice(content, "## Prerequisites", "## Documents");
		const documents = slice(content, "## Documents", null);
		// The full pack is its parts with one blank line between them.
		expect([facts, body, criteria, completion, handoff, prerequisites, documents].join("\n")).toBe(
			content,
		);

		const required = bytes(facts) + bytes(criteria) + bytes(completion) + 2;
		expect(required).toBe(1607);
		let left = 2048 - required;
		// The handoff doesn't fit, and fewer than 512 bytes of its text would be kept: left out.
		expect(bytes(handoff) + 1).toBeGreaterThan(left);
		expect(bytes(fenced(content, "## Last handoff"))).toBeLessThan(512);
		// ATL-50 fits with its heading.
		expect(bytes(prerequisites) + 1).toBeLessThanOrEqual(left);
		left -= bytes(prerequisites) + 1;
		// The document's row (with its heading) doesn't, so neither does its text; nor does the issue body.
		const row = slice(content, "### docs/sharing.md: Sharing a trip", "```markdown");
		expect(bytes("## Documents\n") + 1 + bytes(row) + 1).toBeGreaterThan(left);
		expect(bytes(body) + 1).toBeGreaterThan(left);

		expect(split(SMALL).content).toBe([facts, criteria, completion, prerequisites].join("\n"));
		const small = split(SMALL).header;
		const documentPart = bytes(documents) - bytes("## Documents\n") - 1;
		expect(small).toContain(`- ATL-51 (issue body): budget, ${bytes(body)} bytes;`);
		expect(small).toContain(
			`- ATL-51-e1 Handoff 1 (last handoff): budget, ${bytes(handoff)} bytes;`,
		);
		expect(small).toContain(`- docs/sharing.md (document): budget, ${documentPart} bytes;`);
	});
});
