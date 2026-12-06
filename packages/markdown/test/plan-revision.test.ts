import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { planTextRevision, readPlan } from "../src/index.ts";

const sha = (text: string): string =>
	`sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;

const PLAN = "1. Add a share token.\n2. Render the trip read-only.";

describe("readPlan (ADR 0026)", () => {
	it("hashes the plan's lines joined by LF, without the blank lines around them", () => {
		const body = `## Goal\n\nShare a trip.\n\n## Plan\n\n${PLAN}\n\n## Notes\n\nnone\n`;
		expect(readPlan(body)).toEqual({ title: "Plan", heading: 4, revision: sha(PLAN), text: PLAN });
	});

	it("reads CRLF as LF, so a change of line endings is the same plan", () => {
		const lf = `## Plan\n\n${PLAN}\n`;
		const crlf = lf.replaceAll("\n", "\r\n");
		expect(readPlan(crlf)?.revision).toBe(sha(PLAN));
		expect(readPlan(crlf)?.revision).toBe(readPlan(lf)?.revision);
	});

	it("ignores blank lines, whitespace-only ones too, at both ends of the text", () => {
		const tight = `## Plan\n${PLAN}`;
		const loose = `## Plan\n\n   \n${PLAN}\n\t\n\n\n## Notes\n`;
		expect(readPlan(loose)?.revision).toBe(readPlan(tight)?.revision);
	});

	it("changes with any other edit: a word, a blank line inside, trailing spaces, an appended entry", () => {
		const base = readPlan(`## Plan\n\n${PLAN}\n`)?.revision;
		const edits = [
			`## Plan\n\n${PLAN.replace("token", "tokens")}\n`,
			`## Plan\n\n${PLAN.replace("\n", "\n\n")}\n`,
			`## Plan\n\n${PLAN} \n`,
			`## Plan\n\n${PLAN}\n\n2026-12-06 ship-cl: and a third step\n`,
		];
		for (const body of edits) {
			const revision = readPlan(body)?.revision;
			if (revision === base || revision === undefined) expect(body).toBe("a different plan");
		}
	});

	it("is null with no Plan section, or a blank one", () => {
		expect(readPlan("")).toBeNull();
		expect(readPlan("## Goal\n\nShare a trip.\n")).toBeNull();
		expect(readPlan("## Plan\n")).toBeNull();
		expect(readPlan("## Plan\n\n  \n\n## Notes\n\nx\n")).toBeNull();
	});

	it("reads an imported Implementation Plan, and prefers Plan as issue note does", () => {
		expect(readPlan(`## Implementation Plan\n\n${PLAN}\n`)).toEqual({
			title: "Implementation Plan",
			heading: 0,
			revision: sha(PLAN),
			text: PLAN,
		});
		const both = `## Implementation Plan\n\nold\n\n## plan ##\n\n${PLAN}\n`;
		expect(readPlan(both)).toEqual({ title: "plan", heading: 4, revision: sha(PLAN), text: PLAN });
		// A blank Plan is the plan issue note writes to, so the imported one doesn't stand in for it.
		expect(readPlan(`## Plan\n\n## Implementation Plan\n\n${PLAN}\n`)).toBeNull();
	});

	it("uses the first of two Plan headings, and never a heading inside fenced code", () => {
		const body = `\`\`\`\n## Plan\nfenced\n\`\`\`\n\n## Plan\n\n${PLAN}\n\n## Plan\n\nsecond\n`;
		expect(readPlan(body)).toEqual({ title: "Plan", heading: 5, revision: sha(PLAN), text: PLAN });
	});

	it("ends the plan at the next level-1 or level-2 heading, keeping ### headings in it", () => {
		const text = `### Steps\n\n${PLAN}`;
		expect(readPlan(`## Plan\n\n${text}\n\n# Appendix\n\nx\n`)?.revision).toBe(sha(text));
	});
});

describe("planTextRevision", () => {
	it("gives a plan text's revision by the same rule, so a kept copy can be compared", () => {
		expect(planTextRevision(`\n${PLAN}\r\n\r\n`)).toBe(sha(PLAN));
		expect(planTextRevision(" \n\n")).toBeNull();
	});
});
