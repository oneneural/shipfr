import type { ParsedSource } from "@shipfr/contracts";
import { parseSource } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { viewExecution } from "../src/executions.ts";
import type { SourceRead } from "../src/ports.ts";
import { ATLAS_UID, uid } from "./memory-ports.ts";

// SHIP-410.2: an execution file is checked once per revision, while the reader gives back the same frozen parse, as the
// store does. A view depends on the parse, the file's name and the UIDs its project owns, and on nothing else.

const NAME = "ATL-1-e1.md";
const OWNER = { uid: ATLAS_UID, descriptor: { file: ".shipfr/project.md", revision: null } };

function text(phase = "building"): string {
	return [
		"---",
		"schema_version: 1",
		`uid: "${uid(901)}"`,
		'id: "ATL-1-e1"',
		`project_uid: "${ATLAS_UID}"`,
		`issue_uid: "${uid(1)}"`,
		'actor: "dana"',
		'via: "cli"',
		"generation: 1",
		'started_at: "2026-12-01T08:00:00Z"',
		"---",
		"",
		"## Progress 1",
		"",
		"- At: 2026-12-01T09:00:00Z",
		`- Phase: ${phase}`,
		"",
		"Under way.",
		"",
	].join("\n");
}

function read(from: string, frozen = true): Extract<SourceRead, { kind: "read" }> {
	const source: ParsedSource = parseSource(new TextEncoder().encode(from));
	return {
		kind: "read",
		source: frozen ? Object.freeze(source) : source,
		modifiedAt: "2026-12-01T09:00:00.000Z",
	};
}

describe("viewExecution on a parse that can't change", () => {
	it("gives the same view while the parse is the same, and one no caller can change", () => {
		const one = read(text());
		const first = viewExecution(NAME, one, OWNER);
		expect(viewExecution(NAME, { ...one }, { ...OWNER })).toBe(first);
		expect(first).toStrictEqual(viewExecution(NAME, read(text(), false), OWNER));
		expect(() => (first.diagnostics as unknown[]).push({})).toThrow(TypeError);
		expect(() => (first.body as unknown as { entries: unknown[] }).entries.push({})).toThrow(
			TypeError,
		);
	});

	it("checks a changed file again", () => {
		const phase = (from: string): string | undefined =>
			viewExecution(NAME, read(from), OWNER).body?.entries[0]?.facts[1]?.[1];
		expect(phase(text())).toBe("building");
		expect(phase(text("reviewing"))).toBe("reviewing");
	});

	it("checks the same parse again under another name, or for a project that owns other UIDs", () => {
		const one = read(text());
		const codes = (name: string, owner: Parameters<typeof viewExecution>[2]): string[] =>
			viewExecution(name, one, owner).diagnostics.map(({ code }) => code);
		expect(codes(NAME, OWNER)).toStrictEqual([]);
		expect(codes("ATL-2-e1.md", OWNER)).toContain("identity.file_name_mismatch");
		expect(codes(NAME, { ...OWNER, uid: uid(77) })).toContain("validation.project_mismatch");
		const forked = [{ uid: ATLAS_UID, key: "ATL", at: "2026-12-01T00:00:00Z" }];
		expect(codes(NAME, { ...OWNER, uid: uid(77), forked_from: forked as never })).toStrictEqual([]);
		expect(codes(NAME, OWNER)).toStrictEqual([]);
	});

	it("keeps no view of a parse that could change", () => {
		const one = read(text(), false);
		expect(viewExecution(NAME, one, OWNER)).not.toBe(viewExecution(NAME, one, OWNER));
	});
});
