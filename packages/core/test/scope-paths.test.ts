import type { ProjectDetail } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import type { ContentReader, GitReader } from "../src/ports.ts";
import { resolveProject } from "../src/scope.ts";
import { WINDOWS_PATHS as WINDOWS } from "./windows-paths.ts";

// A command finds its project by the machine path rules the content reader carries (ADR 0036, call 7): on Windows a
// path names a registered project in any case and with either separator (SHIP-364.3).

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

describe("finding a project by this machine's share of its drive (SHIP-388)", () => {
	const registered = "C:\\Users\\dana\\dev\\atlas";

	/**
	 * A machine where the project's descriptor is at `registered`, reached also by the UNC paths `shares` name, which
	 * the system keeps in their own spelling, as Windows' realpath does for `\\localhost\C$\…`.
	 */
	function shared(shares: readonly string[]): ContentReader {
		const roots = [registered, ...shares];
		return {
			paths: WINDOWS,
			async resolveDirectory(base: string, path: string) {
				return WINDOWS.resolve(base, path);
			},
			async findProjectRoot(start: string) {
				return roots.find((root) => WINDOWS.inside(root, start) && start.startsWith(root)) ?? null;
			},
			async readDescriptor() {
				return {
					kind: "read",
					source: { ok: true, data: { uid: "019b3fa1-2ce8-7000-8000-000000000001", key: "ATL" } },
				};
			},
		} as unknown as ContentReader;
	}

	it("finds the project registered at C:\\ from \\\\localhost\\C$\\ and \\\\127.0.0.1\\c$\\, in a folder or by name", async () => {
		const atlas = project(registered, "ok");
		const shares = [
			"\\\\localhost\\C$\\Users\\dana\\dev\\atlas",
			"\\\\127.0.0.1\\c$\\users\\dana\\dev\\atlas",
		];
		const reader = shared(shares);
		for (const share of shares) {
			for (const scope of [
				{ cwd: share },
				{ cwd: `${share}\\src` },
				{ cwd: "C:\\Users\\dana", project: share },
			]) {
				const found = await resolveProject(scope, [atlas], reader, noGit);
				expect(found, JSON.stringify(scope)).toMatchObject({
					ok: true,
					value: { path: registered },
				});
			}
		}
	});

	it("never takes another machine's share for the project registered at C:\\", async () => {
		const atlas = project(registered, "ok");
		const share = "\\\\server\\C$\\Users\\dana\\dev\\atlas";
		const found = await resolveProject({ cwd: `${share}\\src` }, [atlas], shared([share]), noGit);
		expect(found).toMatchObject({ ok: false, error: { code: "conflict.project_moved" } });
	});
});
