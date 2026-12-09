import { plainText } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { findSecrets, maskSecrets } from "../src/index.ts";
import { fieldAt } from "../src/secret-writes.ts";
import { newSecrets } from "../src/secrets.ts";
import { PLANTED, planted } from "./secret-values.ts";

// SHIP-346.4, ADR 0033: the secret detector. Every planted value is made at run time (secret-values.ts), so no
// scanner mistakes this repository for a leak.

describe("the secret patterns", () => {
	it("finds each named pattern, and answers where, never the value", () => {
		for (const [pattern, value] of Object.entries(PLANTED)) {
			const text = `Before.\nThe value: ${value} and after.\n`;
			const found = findSecrets(text);
			if (found.length !== 1 || found[0]?.pattern !== pattern) {
				expect({ pattern, found }).toBe("one match of its own pattern");
			}
			expect(found[0]).toStrictEqual({
				pattern,
				line: 2,
				column: 12,
				start: text.indexOf(value),
				end: text.indexOf(value) + value.length,
			});
			expect(JSON.stringify(found)).not.toContain(value.slice(4, 20));
		}
	});

	it("matches a private key block through its END line, and a lone header", () => {
		const block = planted.privateKeyBlock();
		const text = `Key:\n${block}\nDone.\n`;
		const [match] = findSecrets(text);
		expect(match).toMatchObject({ pattern: "private_key", line: 2, column: 1 });
		expect(text.slice(match?.start, match?.end)).toBe(block);
		expect(findSecrets(planted.privateKeyHeader())).toMatchObject([{ pattern: "private_key" }]);
	});

	it("stays linear on many key headers without an END: 1 MiB within 5 times a plain pass over it", () => {
		const header = planted.privateKeyHeader();
		const text = `${header}\n`.repeat(Math.ceil(1_048_576 / (header.length + 1)));
		const cpu = (work: () => unknown): number => {
			const usage = process.cpuUsage();
			work();
			const used = process.cpuUsage(usage);
			return (used.user + used.system) / 1000;
		};
		const median = (values: number[]): number =>
			values.sort((a, b) => a - b)[values.length >> 1] ?? 0;
		const plain: number[] = [];
		const cost: number[] = [];
		let found = 0;
		for (let i = 0; i < 5; i += 1) {
			plain.push(cpu(() => text.replace(/[^\n]/g, "•").length));
			cost.push(cpu(() => (found = findSecrets(text).length)));
		}
		if (found !== text.split("\n").length - 1) expect(found).toBe(text.split("\n").length - 1);
		if (median(cost) > 5 * median(plain)) {
			expect({ plain: median(plain), cost: median(cost) }).toBe("within 5 times the plain pass");
		}
	});

	it("matches a block only up to the next header, and a header's END only within 16 KiB", () => {
		const block = planted.privateKeyBlock();
		const [first, , , end] = block.split("\n");
		const two = `${first}\n${first}\n${block.split("\n").slice(1).join("\n")}`;
		expect(findSecrets(two).map((match) => two.slice(match.start, match.end))).toStrictEqual([
			first,
			`${first}\n${block.split("\n").slice(1).join("\n")}`,
		]);
		const far = `${first}\n${"x".repeat(17_000)}\n${end}`;
		const [lone] = findSecrets(far);
		expect(far.slice(lone?.start, lone?.end)).toBe(first);
	});

	it("matches only a value that stands alone, never one inside a longer word", () => {
		const github = PLANTED.github_token;
		for (const text of [
			`x${github}`,
			`${github}x`,
			`${github}9`,
			`_${github}`,
			`${PLANTED.aws_access_key}Q`,
			`${PLANTED.npm_token}z`,
			`a${PLANTED.google_api_key}`,
			`${PLANTED.gitlab_token}-more`,
		]) {
			if (findSecrets(text).length > 0) expect(text).toBe("no match");
		}
		for (const text of [`(${github})`, `"${github}"`, `token=${github};`, `${github}.`]) {
			if (findSecrets(text).length !== 1) expect(text).toBe("one match");
		}
	});

	it("never matches placeholders, hashes, UUIDs, commit IDs or prose", () => {
		for (const text of [
			"ghp_<token>",
			"ghp_xxxxxxxx",
			"Set GITHUB_TOKEN=ghp_... in your shell.",
			"sk-ant-<your key>",
			"AKIA<16 characters>",
			"-----BEGIN PUBLIC KEY-----",
			"-----BEGIN CERTIFICATE-----",
			"sha256:4e10b3767f5e0a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123",
			"019b3fa1-2ce8-7000-8000-000000000001",
			"f81603d3e0a1b2c3d4e5f60718293a4b5c6d7e8f",
			"The npm_ prefix, the xoxb- prefix and eyJ alone are not tokens.",
			"eyJhbGciOiJIUzI1NiJ9 alone is one part, not a JWT.",
		]) {
			if (findSecrets(text).length > 0) expect(text).toBe("no match");
		}
	});

	it("finds ShipFR's own live credentials wherever they appear, and nothing shorter than 16", () => {
		const token = planted.serviceToken();
		expect(findSecrets(`curl -H "Authorization: Bearer ${token}"`, [token])).toMatchObject([
			{ pattern: "shipfr_credential", line: 1 },
		]);
		// Run into other text, a live credential is still found (SHIP-346.5 review): it can't be an ordinary word.
		for (const text of [`x-${token}-y`, `id_${token}`, `x${token}y`, `${token}${token}`]) {
			const found = findSecrets(text, [token]);
			const want = text.split(token).length - 1;
			if (found.length !== want || found.some((m) => text.slice(m.start, m.end) !== token)) {
				expect({ text, found }).toBe(`${want} whole matches of the token`);
			}
		}
		expect(findSecrets("a short one", ["short"])).toStrictEqual([]);
		expect(findSecrets(token)).toStrictEqual([]);
	});

	it("finds a live credential in a body's plain text, where `_` at its edges or beside a `-` reads as emphasis", () => {
		const middle = "3DYXu2vwS88DyLgdxD6UANpgviYxgoLqHZKENcdIL";
		for (const token of [
			`_${middle}`,
			`${middle}_`,
			`__${middle}_`,
			`3DYXu2vw-_S88DyLgdxD6UANpgviYxgoLqHZKENcdILo`,
			`3DYXu2vw_-S88DyLgdxD6UANpgviYxgoLqHZKENcdILo`,
		]) {
			for (const body of [
				`Use ${token} to call it.`,
				`${token}`,
				`(${token})`,
				`id${token}x`,
				`- ${token}`,
			]) {
				// What the search index holds of the body (core's entry text), masked as the store masks it.
				const indexed = maskSecrets(plainText(body).text, [token]);
				const pieces = token.split(/[-_]+/).filter((piece) => piece.length >= 8);
				if (pieces.some((piece) => indexed.includes(piece))) {
					expect({ token, body, indexed }).toBe("the token masked");
				}
			}
		}
	});

	it("keeps one match where two overlap, in order", () => {
		const token = PLANTED.github_token;
		const found = findSecrets(`${token}\n${PLANTED.slack_token}\n`, [token]);
		expect(found.map((match) => [match.pattern, match.line])).toStrictEqual([
			["github_token", 1],
			["slack_token", 2],
		]);
	});
});

describe("masking", () => {
	it("replaces each secret with • of the same length, keeping line breaks and the rest", () => {
		const block = planted.privateKeyBlock();
		const text = `# Keys\n\n${PLANTED.github_token} and\n${block}\nend`;
		const masked = maskSecrets(text);
		expect(masked).toHaveLength(text.length);
		expect(masked.split("\n")).toHaveLength(text.split("\n").length);
		expect(masked.startsWith("# Keys\n\n••••")).toBe(true);
		expect(masked).toContain(" and\n");
		expect(masked).not.toContain(PLANTED.github_token);
		expect(masked).not.toContain("PRIVATE KEY");
		expect(findSecrets(masked)).toStrictEqual([]);
		expect(maskSecrets("Nothing here.")).toBe("Nothing here.");
	});
});

describe("what a write adds", () => {
	it("counts only a secret the file didn't hold before, wherever it moved", () => {
		const token = PLANTED.github_token;
		expect(newSecrets(null, `a ${token}`)).toHaveLength(1);
		expect(newSecrets(`old ${token}\n`, `new line\nold ${token}\n`)).toStrictEqual([]);
		expect(newSecrets(`old ${token}\n`, `old ${token}\n${PLANTED.npm_token}`)).toMatchObject([
			{ pattern: "npm_token", line: 2 },
		]);
	});

	it("names the part of the file a line is in", () => {
		const text = '---\ntitle: "A"\nlabels:\n  - x\n---\nBody line.\n';
		expect(fieldAt(text, 2)).toBe("title");
		expect(fieldAt(text, 4)).toBe("labels");
		expect(fieldAt(text, 6)).toBe("body");
		expect(fieldAt("No frontmatter.\n", 1)).toBe("body");
	});
});
