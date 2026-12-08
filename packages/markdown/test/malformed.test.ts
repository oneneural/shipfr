import { describe, expect, it } from "vitest";
import { parseIssue, parseYamlFile, revisionOf } from "../src/index.ts";
import { fixture, malformedCases, type RejectCase, refusedCases, setStatus } from "./cases.ts";

function expectNoEdit({ name, code, line }: RejectCase, errorCode: "malformed" | "refused"): void {
	const original = fixture(name);
	const result = setStatus(original, { status: "done", expectedRevision: revisionOf(original) });

	expect(result.ok).toBe(false);
	if (result.ok) return;
	expect("bytes" in result).toBe(false);
	expect(result.error.code).toBe(errorCode);
	if (result.error.code !== errorCode) return;
	const [first] = result.error.diagnostics;
	expect(first).toMatchObject({ code, line });
	expect(first?.message.length).toBeGreaterThan(10);
}

describe("malformed files produce a diagnostic naming the problem and its line, and are not edited", () => {
	it.each(malformedCases)("$name: $code on line $line", (testCase) => {
		expectNoEdit(testCase, "malformed");
		const parsed = parseIssue(fixture(testCase.name));
		expect(parsed.ok).toBe(false);
		if (!parsed.ok)
			expect(parsed.diagnostics[0]).toMatchObject({ code: testCase.code, line: testCase.line });
	});

	it("names a duplicate key", () => {
		const result = parseIssue(fixture("duplicate-keys"));
		expect(result.ok ? null : result.diagnostics[0]?.message).toContain('"status"');
	});
});

describe("well-formed files ShipFR won't edit are refused with a diagnostic, and are not edited", () => {
	it.each(refusedCases)("$name: $code on line $line", (testCase) => {
		expectNoEdit(testCase, "refused");
	});

	it("still reads refused files that parse", () => {
		expect(parseIssue(fixture("status-anchor"))).toMatchObject({ ok: true, status: "ready" });
		expect(parseIssue(fixture("flow-mapping"))).toMatchObject({ ok: true, status: "ready" });
	});

	it("does not mistake a nested status for the issue's status", () => {
		expect(parseIssue(fixture("status-only-nested"))).toMatchObject({
			ok: true,
			status: undefined,
		});
	});
});

describe("YAML safety", () => {
	it("refuses an alias bomb instead of expanding it", () => {
		const lines = ["---", 'a: &a ["x","x","x","x","x","x","x","x","x","x"]'];
		for (let i = 0; i < 8; i += 1) {
			const ref = i === 0 ? "a" : `b${i - 1}`;
			lines.push(`b${i}: &b${i} [${Array(10).fill(`*${ref}`).join(",")}]`);
		}
		lines.push("status: ready", "---", "");
		const result = parseIssue(new TextEncoder().encode(lines.join("\n")));
		expect(result.ok ? null : result.diagnostics[0]?.code).toBe("malformed.yaml");
	});

	it("keeps an unknown tag as data and does not run anything", () => {
		const bytes = new TextEncoder().encode('---\nx: !js/function "() => 1"\nstatus: ready\n---\n');
		expect(parseIssue(bytes)).toMatchObject({ ok: true, data: { x: "() => 1" } });
	});
});

// SHIP-346.5, ADR 0033: a YAML diagnostic's message is the parser's own words with no code frame (`prettyErrors`
// off), so it never quotes the file, and a log line that names one shows nothing of what the file holds.
describe("a YAML diagnostic never quotes the file", () => {
	const planted = ["gh", "p_", "Zx9".repeat(12)].join("");
	const texts = [
		`title: a: ${planted}\n`,
		`title: [${planted}\nnext: x\n`,
		`title: "${planted}\n`,
		`title: ${planted}\ntitle: ${planted}\n`,
		`title: !tag ${planted}\n  bad: indent\n`,
	];
	it.each(texts)("%#", (text) => {
		const encoder = new TextEncoder();
		const messages = [
			...diagnosticsOf(parseYamlFile(encoder.encode(text))),
			...diagnosticsOf(parseIssue(encoder.encode(`---\n${text}---\nBody.\n`))),
		];
		expect(messages.length).toBeGreaterThan(0);
		for (const message of messages) {
			if (message.includes(planted) || message.includes("\n")) expect(message).toBe("no quote");
		}
	});
});

function diagnosticsOf(result: {
	ok: boolean;
	diagnostics?: readonly { message: string }[];
}): string[] {
	return result.ok ? [] : (result.diagnostics ?? []).map((d) => d.message);
}
