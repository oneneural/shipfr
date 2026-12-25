import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { failed, machine, type Run } from "./harness.ts";

// SHIP-380: a path given with control characters in it can't act on the terminal through the error that names it. The
// text prints them as `\uXXXX`; `--json` names the path as it is.

/** A name that would paint the rest of the line red, then forge an error line of its own. */
const NAME = "a\u001b[31mX\nerror: forged";
const SAFE = "a\\u001b[31mX\\u000aerror: forged";

/** Windows allows no control character in a file's name. */
const noSuchNames = process.platform === "win32" ? "Windows has no such file names" : undefined;

/** Both streams hold the path escaped, no other control character than line feeds, and no forged line. */
function expectSafe(run: Run): void {
	const text = run.stdout + run.stderr;
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this looks for.
	expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
	expect(text).not.toMatch(/^error: forged/m);
	expect(text).toContain(SAFE);
	expect(run.stderr).toMatch(/^error: /);
}

describe("a path with control characters", () => {
	it.each([
		["project check", ["project", "check", `p/${NAME}`]],
		["project add", ["project", "add", `p/${NAME}`]],
		["import check", ["import", "check", `p/${NAME}`]],
	])("%s of one that isn't there: escaped in the error (AC-1, AC-2)", async (_name, args) => {
		const m = machine();
		const text = await m.run(args);
		expect(text.code).not.toBe(0);
		expectSafe(text);

		const json = await m.run([...args, "--json"]);
		expect(json.code).toBe(text.code);
		expect(json.stderr).toBe("");
		expect(failed(json).error.message).toContain(NAME);
	});

	it.skipIf(noSuchNames !== undefined)(
		skipped("one that is there: escaped in the report and in the error (AC-1, AC-2)", noSuchNames),
		async () => {
			const m = machine();
			const folder = m.folder(join("p", NAME));
			// No project in it.
			expectSafe(await m.run(["project", "check", `p/${NAME}`]));
			expectSafe(await m.run(["project", "add", `p/${NAME}`]));

			// A bundle whose check prints before the error.
			writeFileSync(join(folder, "bundle.jsonl"), "{}\n");
			const checked = await m.run(["import", "check", `p/${NAME}`]);
			expect(checked.code).toBe(5);
			expect(checked.stdout).toContain(SAFE);
			expectSafe(checked);

			// A project whose descriptor is broken.
			mkdirSync(join(folder, ".shipfr"));
			writeFileSync(join(folder, ".shipfr", "project.md"), "---\nschema: 1\n---\n");
			const broken = await m.run(["project", "check", `p/${NAME}`]);
			expect(broken.code).toBe(5);
			expect(broken.stdout).toContain(SAFE);
			expectSafe(broken);
			expectSafe(await m.run(["project", "add", `p/${NAME}`]));
		},
	);
});
