import { describe, expect, it } from "vitest";
import { DEFAULT_SEED, HOME_PROJECTS, writeHomeProjects } from "../scripts/bench-fixture.ts";

// SHIP-410.2: the benchmark times Home over the same projects with every issue and with the open ones alone, so the
// second must be the first with files left out and none changed.

function files(openOnly: boolean): Map<string, string> {
	const written = new Map<string, string>();
	writeHomeProjects("/bench", DEFAULT_SEED, openOnly, (path, text) => written.set(path, text));
	return written;
}

const count = (written: ReadonlyMap<string, string>, folder: string): number =>
	[...written.keys()].filter((path) => path.replaceAll("\\", "/").includes(folder)).length;

describe("the projects Home is timed over", () => {
	it("are the same for the same seed, and the open ones alone are a part of them", () => {
		const all = files(false);
		const open = files(true);
		expect(files(false)).toStrictEqual(all);
		for (const [path, text] of open) if (all.get(path) !== text) expect.fail(`${path} differs`);
		for (const { key, issues, open: left, executions } of HOME_PROJECTS) {
			const folder = `/${key.toLowerCase()}/.shipfr`;
			expect(count(all, `${folder}/issues/`)).toBe(issues);
			expect(count(open, `${folder}/issues/`)).toBe(left);
			expect(count(all, `${folder}/executions/`)).toBe(executions);
			expect(count(open, `${folder}/requests/`)).toBe(count(all, `${folder}/requests/`));
		}
	});
});
