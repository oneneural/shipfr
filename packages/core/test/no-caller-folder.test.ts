import { NO_CALLER_FOLDER, type ProjectDetail } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { readPlace } from "../src/execution-places.ts";
import type { ContentReader, GitReader, MachinePaths } from "../src/ports.ts";
import { resolveProject } from "../src/scope.ts";

// A caller with no folder on this machine (a call the service gets from another one, ADR 0022): its project is found by
// key or UID, and neither the disk nor Git is asked anything for it.

const untouched = <T>(what: string): T =>
	new Proxy(
		{},
		{
			get: (_, key) => {
				throw new Error(`${what}.${String(key)} was asked`);
			},
		},
	) as T;
const content = untouched<ContentReader>("content");
const git = untouched<GitReader>("git");

const project = (n: number, key: string | null, state: ProjectDetail["state"] = "ok") =>
	({
		uid: `019b3fa1-2ce8-7000-8000-00000000000${n}`,
		key,
		name: key,
		path: `/home/dana/dev/p${n}`,
		state,
	}) as ProjectDetail;
const atlas = project(1, "ATL");
const gone = project(2, null, "missing");
const projects = [atlas, gone, project(3, "TWO"), project(4, "TWO")];
const find = (ref?: string) =>
	resolveProject(
		{ cwd: NO_CALLER_FOLDER, ...(ref === undefined ? {} : { project: ref }) },
		projects,
		content,
		git,
	);

describe("a caller with no folder on this machine", () => {
	it("finds a project by its key in any case or its UID, an unavailable one too", async () => {
		for (const [ref, found] of [
			["ATL", atlas],
			["atl", atlas],
			[atlas.uid.toUpperCase(), atlas],
			[gone.uid, gone],
		] as const) {
			expect(await find(ref)).toMatchObject({ ok: true, value: found });
		}
		expect(await find("two")).toMatchObject({ ok: false, error: { code: "scope.ambiguous" } });
	});

	it("gets one answer for anything else, without the disk or Git being asked", async () => {
		const answers = new Set<string>();
		for (const ref of [
			undefined,
			"",
			".",
			"NOPE",
			"home",
			atlas.path,
			gone.path,
			"\\\\host\\share",
			"019b3fa1-2ce8-7000-8000-0000000000ff",
		]) {
			answers.add(JSON.stringify(await find(ref)));
		}
		expect([...answers]).toHaveLength(1);
		expect(JSON.parse([...answers][0] ?? "")).toMatchObject({
			ok: false,
			error: { code: "not_found.project" },
		});
	});

	it("has no checkout to read when it starts or submits work", async () => {
		const paths = untouched<MachinePaths>("paths");
		expect(await readPlace(git, paths, NO_CALLER_FOLDER, { read: "always" })).toMatchObject({
			ok: true,
			value: { kind: "none" },
		});
	});
});
