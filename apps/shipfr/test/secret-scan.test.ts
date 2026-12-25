import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findSecrets } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { DEFAULT_SEED, FULL, writeFixture, writeHomeProjects } from "../scripts/bench-fixture.ts";
import { markdownFiles } from "../scripts/private-refs.ts";

// SHIP-346.4, ADR 0033: the secret detector must not cry wolf on ordinary text. The repo's own docs, every test
// fixture and the 19.7 bench workspace hold no secret, so none of them may match.

const repo = fileURLToPath(new URL("../../..", import.meta.url));

/** `file:line pattern` for each match, so a failure names where to look (never the value). */
function matches(file: string, text: string): string[] {
	return findSecrets(text).map((match) => `${file}:${match.line} ${match.pattern}`);
}

function fixtureFiles(): string[] {
	const run = spawnSync("git", ["ls-files", "-z", "--", "*test/fixtures/*"], {
		cwd: repo,
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
	if (run.status !== 0) throw new Error(`git ls-files failed: ${run.stderr}`);
	return run.stdout.split("\0").filter((file) => file !== "");
}

describe("the secret detector on text that holds no secret", () => {
	it("matches nothing in the repo's Markdown", () => {
		const files = markdownFiles(repo);
		expect(files.length).toBeGreaterThan(50);
		const found = files.flatMap((file) => matches(file, readFileSync(join(repo, file), "utf8")));
		expect(found).toStrictEqual([]);
	});

	it("matches nothing in the test fixtures", () => {
		const files = fixtureFiles();
		expect(files.length).toBeGreaterThan(100);
		const found = files.flatMap((file) => {
			const bytes = readFileSync(join(repo, file));
			return bytes.includes(0) ? [] : matches(file, bytes.toString("utf8"));
		});
		expect(found).toStrictEqual([]);
	});

	it("matches nothing in the bench workspace", () => {
		const found: string[] = [];
		let files = 0;
		writeFixture("/bench", { seed: DEFAULT_SEED, ...FULL }, (path, text) => {
			files += 1;
			if (findSecrets(text).length > 0) found.push(...matches(path, text));
		});
		expect(files).toBeGreaterThan(11_000);
		writeHomeProjects("/bench", DEFAULT_SEED, false, (path, text) => {
			if (findSecrets(text).length > 0) found.push(...matches(path, text));
		});
		expect(found).toStrictEqual([]);
	});
});
