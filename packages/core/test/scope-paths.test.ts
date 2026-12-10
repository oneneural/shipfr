import { win32 } from "node:path";
import type { ProjectDetail } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import type { ContentReader, GitReader, MachinePaths } from "../src/ports.ts";
import { resolveProject } from "../src/scope.ts";

// A command finds its project by the machine path rules the content reader carries (ADR 0036, call 7): on Windows a
// path names a registered project in any case and with either separator (SHIP-364.3).

const fold = (path: string): string => win32.normalize(path).replace(/\\+$/, "").toLowerCase();
const WINDOWS: MachinePaths = {
	resolve: (cwd, ref) => win32.resolve(cwd, ref),
	same: (a, b) => fold(a) === fold(b),
	inside: (root, path) => fold(path) === fold(root) || fold(path).startsWith(`${fold(root)}\\`),
};

const project = (path: string, state: ProjectDetail["state"]): ProjectDetail =>
	({
		uid: "019b3fa1-2ce8-7000-8000-000000000001",
		key: "ATL",
		name: "Atlas",
		path,
		state,
	}) as ProjectDetail;

/** A machine where only `folders` exist, each holding a project descriptor, with the Windows rules. */
function content(folders: readonly string[]): ContentReader {
	return {
		paths: WINDOWS,
		async resolveDirectory(base: string, path: string) {
			const asked = WINDOWS.resolve(base, path);
			return folders.find((folder) => WINDOWS.same(folder, asked)) ?? null;
		},
		async findProjectRoot(start: string) {
			return folders.find((folder) => WINDOWS.inside(folder, start)) ?? null;
		},
	} as unknown as ContentReader;
}

const noGit = { inspect: async () => ({ kind: "none" }) } as unknown as GitReader;

describe("finding a project by its Windows path", () => {
	it("finds an unavailable project from its path in another case, with either separator", async () => {
		const gone = project("C:\\Users\\dana\\dev\\atlas", "missing");
		for (const ref of ["c:\\users\\dana\\dev\\atlas", "C:/Users/Dana/dev/atlas/", "dev\\atlas"]) {
			const found = await resolveProject(
				{ cwd: "C:\\Users\\dana", project: ref },
				[gone],
				content([]),
				noGit,
			);
			expect(found).toMatchObject({ ok: true, value: { path: gone.path } });
		}
	});

	it("finds the registered project from a folder inside it whose path differs in case", async () => {
		const atlas = project("C:\\Users\\dana\\dev\\atlas", "ok");
		const found = await resolveProject(
			{ cwd: "c:\\users\\dana\\DEV\\atlas\\src" },
			[atlas],
			{
				...content(["C:\\Users\\dana\\dev\\atlas"]),
				resolveDirectory: async () => "c:\\users\\dana\\DEV\\atlas\\src",
			} as unknown as ContentReader,
			noGit,
		);
		expect(found).toMatchObject({ ok: true, value: { path: atlas.path } });
	});
});
