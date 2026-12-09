import { describe, expect, it } from "vitest";
import { type EditSourceResult, forkDescriptor, parseSource, revisionOf } from "../src/index.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const bytes = (text: string): Uint8Array => encoder.encode(text);

const OLD = "01a2578a-82c5-72aa-8d91-cb9ea7b85f95";
const NEW = "01a25797-5515-7230-8fef-fe07d6cc28f1";
const AT = "2026-12-09T10:00:00Z";

function text(result: EditSourceResult): string {
	if (!result.ok) throw new Error(JSON.stringify(result.error));
	return decoder.decode(result.bytes);
}

function fork(source: string, extra: { name?: string } = {}): EditSourceResult {
	const input = bytes(source);
	return forkDescriptor(input, {
		uid: NEW,
		from: { uid: OLD, at: AT },
		...extra,
		expectedRevision: revisionOf(input),
	});
}

const DESCRIPTOR = `---
schema_version: 1
uid: "${OLD}" # set once
key: "ATL"
name: "Atlas"
created_at: "2026-01-01T00:00:00Z"
---

# Atlas

Body kept.
`;

describe("forkDescriptor (ADR 0034)", () => {
	it("replaces the uid and inserts forked_from after it, every other byte kept", () => {
		expect(text(fork(DESCRIPTOR))).toBe(`---
schema_version: 1
uid: "${NEW}" # set once
forked_from:
  - uid: "${OLD}"
    at: "${AT}"
key: "ATL"
name: "Atlas"
created_at: "2026-01-01T00:00:00Z"
---

# Atlas

Body kept.
`);
	});

	it("prepends to a forked_from list a fork of a fork already holds, at its indentation", () => {
		const twice = `---
uid: ${OLD}
forked_from:
- uid: "01a25700-0000-7000-8000-000000000000" # the first
  at: "2026-11-01T00:00:00Z"
key: ATL
---
`;
		const result = fork(twice);
		expect(text(result)).toBe(`---
uid: ${NEW}
forked_from:
- uid: "${OLD}"
  at: "${AT}"
- uid: "01a25700-0000-7000-8000-000000000000" # the first
  at: "2026-11-01T00:00:00Z"
key: ATL
---
`);
		if (!result.ok) throw new Error("refused");
		const parsed = parseSource(result.bytes);
		expect(parsed.ok && parsed.data.forked_from).toEqual([
			{ uid: OLD, at: AT },
			{ uid: "01a25700-0000-7000-8000-000000000000", at: "2026-11-01T00:00:00Z" },
		]);
		expect(result.edited).toEqual([
			{ key: "uid", how: "replaced" },
			{ key: "forked_from", how: "replaced" },
		]);
	});

	it("changes the name only when one is given", () => {
		expect(text(fork(DESCRIPTOR, { name: "Atlas fork" }))).toContain('name: "Atlas fork"\n');
		expect(text(fork(DESCRIPTOR))).toContain('name: "Atlas"\n');
	});

	it("keeps a byte order mark, and every other byte", () => {
		const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...bytes(DESCRIPTOR)]);
		const result = forkDescriptor(withBom, {
			uid: NEW,
			from: { uid: OLD, at: AT },
			expectedRevision: revisionOf(withBom),
		});
		if (!result.ok) throw new Error(JSON.stringify(result.error));
		expect([...result.bytes.slice(0, 3)]).toStrictEqual([0xef, 0xbb, 0xbf]);
		expect(decoder.decode(result.bytes.slice(3))).toBe(text(fork(DESCRIPTOR)));
	});

	it("keeps CRLF line breaks", () => {
		const crlf = DESCRIPTOR.replaceAll("\n", "\r\n");
		expect(text(fork(crlf))).toContain(`forked_from:\r\n  - uid: "${OLD}"\r\n    at: "${AT}"\r\n`);
	});

	it("is refused on a stale revision, writing nothing", () => {
		const result = forkDescriptor(bytes(DESCRIPTOR), {
			uid: NEW,
			from: { uid: OLD, at: AT },
			expectedRevision: revisionOf(bytes("other")),
		});
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.code).toBe("conflict.stale_revision");
	});

	it("puts the list under a forked_from that holds none ([], null, no value), every other byte kept", () => {
		const cases: [string, string][] = [
			["forked_from: []", "forked_from:"],
			["forked_from: [ ]", "forked_from:"],
			["forked_from: null", "forked_from:"],
			["forked_from: ~", "forked_from:"],
			["forked_from:", "forked_from:"],
			["forked_from: [] # none yet", "forked_from: # none yet"],
			["forked_from:   # none yet", "forked_from:   # none yet"],
		];
		for (const [line, kept] of cases) {
			const result = fork(DESCRIPTOR.replace("key:", `${line}\nkey:`));
			expect(text(result), line).toBe(
				DESCRIPTOR.replace(`"${OLD}" # set once`, `"${NEW}" # set once`).replace(
					"key:",
					`${kept}\n  - uid: "${OLD}"\n    at: "${AT}"\nkey:`,
				),
			);
			expect(result.ok && result.edited, line).toContainEqual({
				key: "forked_from",
				how: "replaced",
			});
		}
		const last = DESCRIPTOR.replace(
			'"2026-01-01T00:00:00Z"\n',
			'"2026-01-01T00:00:00Z"\nforked_from: []\n',
		);
		expect(text(fork(last))).toContain(`forked_from:\n  - uid: "${OLD}"\n    at: "${AT}"\n---\n`);
		const crlf = DESCRIPTOR.replace("key:", "forked_from: []\nkey:").replaceAll("\n", "\r\n");
		expect(text(fork(crlf))).toContain(
			`forked_from:\r\n  - uid: "${OLD}"\r\n    at: "${AT}"\r\nkey:`,
		);
	});

	it("is refused when forked_from is a flow list with items, a scalar, or an empty list with an anchor or tag", () => {
		for (const value of [`["${OLD}"]`, "nope", "7", "&none []", "!!seq []"]) {
			const before = DESCRIPTOR.replace("key:", `forked_from: ${value}\nkey:`);
			const result = fork(before);
			expect(result.ok, value).toBe(false);
		}
		const below = fork(DESCRIPTOR.replace("key:", "forked_from:\n  []\nkey:"));
		expect(below.ok).toBe(false);
	});

	it("is refused on malformed frontmatter", () => {
		const result = fork("---\nuid: [\n---\n");
		expect(result.ok).toBe(false);
	});
});
