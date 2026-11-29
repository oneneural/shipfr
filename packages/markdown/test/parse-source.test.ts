import { describe, expect, it } from "vitest";
import { parseSource } from "../src/index.ts";
import { fixture } from "./cases.ts";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

function parsed(bytes: Uint8Array) {
	const result = parseSource(bytes);
	if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
	return result;
}

describe("parseSource gives each top-level key's line", () => {
	it("on the v1 project example", () => {
		const { keyLines } = parsed(fixture("format-v1/project"));
		expect([...keyLines]).toStrictEqual([
			["schema_version", 2],
			["uid", 3],
			["key", 4],
			["name", 5],
			["description", 6],
			["created_at", 7],
			["extensions", 8],
		]);
	});

	it.each(["lf", "crlf", "bom", "bom-crlf", "mixed-newlines"])("with %s newlines", (name) => {
		const { keyLines } = parsed(fixture(name));
		expect(keyLines.get("schema_version")).toBe(2);
		expect(keyLines.get("uid")).toBe(3);
	});

	it("only for top-level keys", () => {
		const { keyLines } = parsed(encode("---\na: 1\nb:\n  c: 2\n---\n"));
		expect([...keyLines]).toStrictEqual([
			["a", 2],
			["b", 3],
		]);
	});
});

describe("parseSource gives the body after the closing line", () => {
	it("on the v1 project example", () => {
		expect(parsed(fixture("format-v1/project")).body).toBe(
			"\nAtlas plans trips for small groups. This overview is free Markdown: ShipFR shows it on the project page and never parses it.\n",
		);
	});

	it("keeps CRLF newlines in the body", () => {
		expect(parsed(encode("---\r\na: 1\r\n---\r\nline\r\n")).body).toBe("line\r\n");
	});

	it("is empty when the closing line ends the file", () => {
		expect(parsed(fixture("closing-at-eof")).body).toBe("");
		expect(parsed(fixture("empty-body")).body).toBe("");
	});

	it("keeps a missing final newline", () => {
		expect(parsed(encode("---\na: 1\n---\ntext")).body).toBe("text");
	});
});

describe("parseSource on a broken file", () => {
	it("returns error diagnostics with lines and the revision", () => {
		const result = parseSource(fixture("unterminated"));
		expect(result.ok).toBe(false);
		expect(result.revision).toMatch(/^sha256:[0-9a-f]{64}$/);
		if (!result.ok) {
			expect(result.diagnostics[0]).toMatchObject({
				code: "malformed.unterminated_frontmatter",
				severity: "error",
				line: 1,
			});
		}
	});
});
