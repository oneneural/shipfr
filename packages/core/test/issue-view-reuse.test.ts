import type { IssueList, Outcome, ParsedSource } from "@shipfr/contracts";
import { parseSource, revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import { viewIssue } from "../src/issue-view.ts";
import type { SourceRead } from "../src/ports.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MEMORY_MTIME,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// A view of an issue file is checked once per revision and reused while the reader gives back the same frozen parse,
// as the store does. These reads go through a reader that does that, and must see every change made outside ShipFR.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };

/** Gives back the same frozen parse while an issue file's bytes are the same, as the store's reader does. */
class ReusingContent extends MemoryContent {
	private readonly parses = new Map<string, ParsedSource>();

	override async readIssueFile(root: string, name: string): Promise<SourceRead> {
		const read = await super.readIssueFile(root, name);
		if (read.kind !== "read") return read;
		const key = `${root}\0${name}`;
		const kept = this.parses.get(key);
		if (kept !== undefined && kept.revision === read.source.revision)
			return { ...read, source: kept };
		const bytes = this.issueBytes(root, name);
		const source = freeze(parseSource(bytes));
		this.parses.set(key, source);
		return { ...read, source };
	}
}

function freeze<T>(value: T): T {
	if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
	if (!(value instanceof Map)) for (const item of Object.values(value)) freeze(item);
	return Object.freeze(value);
}

function atlas(files: Record<string, string>) {
	const content = new ReusingContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	for (const [name, text] of Object.entries(files)) content.issue(ROOT, name, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	return { content, api: createShipfr(ports) };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

type Row = IssueList["issues"][number];

async function rows(api: ReturnType<typeof atlas>["api"]): Promise<Map<string, Row>> {
	const { issues } = value(await api.listIssues({ scope }));
	return new Map(issues.map((issue) => [issue.file.slice(".shipfr/issues/".length), issue]));
}

function codes(row: Row | undefined): string[] {
	return row === undefined ? [] : row.diagnostics.map((diagnostic) => diagnostic.code);
}

function read(text: string, modifiedAt = MEMORY_MTIME): Extract<SourceRead, { kind: "read" }> {
	return { kind: "read", source: freeze(parseSource(new TextEncoder().encode(text))), modifiedAt };
}

describe("viewIssue on a parse that can't change", () => {
	it("gives the same frozen view while the parse is the same, with each read's modification time", () => {
		const one = read(issueText(1));
		const first = viewIssue("ATL-1-one.md", one, ATLAS_UID, ["todo", "done"]);
		expect(viewIssue("ATL-1-one.md", { ...one }, ATLAS_UID, ["todo", "done"])).toBe(first);
		expect(Object.isFrozen(first)).toBe(true);
		expect(Object.isFrozen(first.detail)).toBe(true);
		expect(Object.isFrozen(first.detail.diagnostics)).toBe(true);
		expect(() => (first.detail.diagnostics as unknown[]).push({})).toThrow(TypeError);

		const touched = viewIssue(
			"ATL-1-one.md",
			{ ...one, modifiedAt: "2026-12-01T00:00:00.000Z" },
			ATLAS_UID,
			["todo", "done"],
		);
		expect(touched).not.toBe(first);
		expect(touched.detail).toStrictEqual({
			...first.detail,
			updated_at: "2026-12-01T00:00:00.000Z",
		});
		expect(first.detail.updated_at).toBe(MEMORY_MTIME);
	});

	it("checks the parse again for another name or another workflow", () => {
		const one = read(issueText(1, { status: "review" }));
		const named = viewIssue("ATL-1-one.md", one, ATLAS_UID, ["todo", "review"]);
		expect(named.detail.diagnostics).toStrictEqual([]);
		const other = viewIssue("ATL-1-renamed.md", one, ATLAS_UID, ["todo", "review"]);
		expect(other.detail.file).toBe(".shipfr/issues/ATL-1-renamed.md");
		const strict = viewIssue("ATL-1-one.md", one, ATLAS_UID, ["todo", "done"]);
		expect(strict.detail.status).toBeNull();
		expect(strict.detail.diagnostics.map(({ code }) => code)).toContain("validation.bad_value");
		expect(viewIssue("ATL-1-one.md", one, ATLAS_UID, ["todo", "review"])).toBe(named);
		expect(viewIssue("ATL-1-one.md", one, ATLAS_UID)).toStrictEqual(
			viewIssue("ATL-1-one.md", one, ATLAS_UID, null),
		);
	});

	it("keeps one view for a workflow that has its status and for no workflow, and each gives its own checks", () => {
		const workflows = [null, ["todo", "review"], ["review", "done"], ["done"]];
		for (const status of ["review", "Not A Slug", "[a]", "other"]) {
			for (const kept of workflows) {
				for (const wanted of workflows) {
					const text = issueText(1, { status });
					const one = read(text);
					const first = viewIssue("ATL-1-one.md", one, ATLAS_UID, kept);
					const second = viewIssue("ATL-1-one.md", one, ATLAS_UID, wanted);
					// What a check of its own gives: a parse that isn't frozen is never reused.
					const own = { ...one, source: parseSource(new TextEncoder().encode(text)) };
					expect(second).toStrictEqual(viewIssue("ATL-1-one.md", own, ATLAS_UID, wanted));
					const both = [kept, wanted].every((states) => states === null || states.includes(status));
					if (status === "review" && both) expect(second).toBe(first);
				}
			}
		}
	});

	it("checks the parse again for another project, which judges its link mappings", () => {
		const other = "019b3fa1-2ce8-7000-8000-00000000ffff";
		const one = read(
			issueText(1, { blocked_by: `[{ project_uid: "${other}", issue_uid: "${uid(2)}" }]` }),
		);
		const here = viewIssue("ATL-1-one.md", one, ATLAS_UID);
		expect(here.detail.blocked_by).toStrictEqual([]);
		expect(here.detail.cross_project_blocked_by).toStrictEqual([
			{ project_uid: other, issue_uid: uid(2) },
		]);
		const there = viewIssue("ATL-1-one.md", one, other);
		expect(there).not.toBe(here);
		expect(there.detail.blocked_by).toStrictEqual([uid(2)]);
		expect(viewIssue("ATL-1-one.md", one, ATLAS_UID)).toBe(here);
	});

	it("never reuses a view of a parse that could change", () => {
		const text = issueText(1);
		const loose: SourceRead = {
			kind: "read",
			source: parseSource(new TextEncoder().encode(text)),
			modifiedAt: MEMORY_MTIME,
		};
		const first = viewIssue("ATL-1-one.md", loose, ATLAS_UID);
		expect(viewIssue("ATL-1-one.md", loose, ATLAS_UID)).not.toBe(first);
		expect(Object.isFrozen(first)).toBe(false);
		expect(revisionOf(new TextEncoder().encode(text))).toBe(first.detail.revision);
	});
});

describe("issue reads with reused parses", () => {
	it("report a file made invalid outside ShipFR on the next read, and clear it once fixed", async () => {
		const good = issueText(1);
		const { content, api } = atlas({ "ATL-1-one.md": good, "ATL-2-two.md": issueText(2) });
		const before = await rows(api);
		expect(before.get("ATL-1-one.md")).toMatchObject({ valid: true, title: "Issue 1" });
		expect(await rows(api)).toStrictEqual(before);

		content.issue(ROOT, "ATL-1-one.md", issueText(1, { priority: "soon" }));
		const broken = (await rows(api)).get("ATL-1-one.md");
		expect(broken?.valid).toBe(false);
		expect(codes(broken)).toContain("validation.bad_value");

		content.issue(ROOT, "ATL-1-one.md", issueText(1, { title: '"Issue 1' }));
		const unparsed = (await rows(api)).get("ATL-1-one.md");
		expect(unparsed?.valid).toBe(false);
		expect(unparsed?.title).toBeNull();

		content.issue(ROOT, "ATL-1-one.md", good);
		const fixed = (await rows(api)).get("ATL-1-one.md");
		expect(fixed).toMatchObject({ valid: true, title: "Issue 1" });
		expect(codes(fixed)).toStrictEqual([]);
		expect((await rows(api)).get("ATL-2-two.md")).toStrictEqual(before.get("ATL-2-two.md"));
	});

	it("check across files on every read, even when no file in the pair changed its own view", async () => {
		const { content, api } = atlas({
			"ATL-1-one.md": issueText(1),
			"ATL-2-two.md": issueText(2),
		});
		expect(codes((await rows(api)).get("ATL-1-one.md"))).toStrictEqual([]);

		// ATL-1's bytes stay the same; another file taking its uid and id is reported on both.
		content.issue(ROOT, "ATL-2-two.md", issueText(2, { uid: `"${uid(1)}"`, id: '"ATL-1"' }));
		const clash = await rows(api);
		expect(codes(clash.get("ATL-1-one.md"))).toEqual(
			expect.arrayContaining(["identity.duplicate_uid", "identity.duplicate_id"]),
		);
		expect(clash.get("ATL-1-one.md")?.valid).toBe(false);

		// ATL-1 links to an issue that is then deleted, then written again.
		content.issue(ROOT, "ATL-2-two.md", issueText(2));
		content.issue(ROOT, "ATL-1-one.md", issueText(1, { blocked_by: `["${uid(2)}"]` }));
		expect(codes((await rows(api)).get("ATL-1-one.md"))).toStrictEqual([]);
		content.issues.get(ROOT)?.delete("ATL-2-two.md");
		expect(codes((await rows(api)).get("ATL-1-one.md"))).toContain("link.unresolved");
		content.issue(ROOT, "ATL-2-two.md", issueText(2));
		expect(codes((await rows(api)).get("ATL-1-one.md"))).toStrictEqual([]);
	});

	it("show a file under its new name after a rename outside ShipFR", async () => {
		const text = issueText(1);
		const { content, api } = atlas({ "ATL-1-one.md": text });
		expect([...(await rows(api)).keys()]).toStrictEqual(["ATL-1-one.md"]);
		content.issues.get(ROOT)?.delete("ATL-1-one.md");
		content.issue(ROOT, "ATL-1-moved.md", text);
		const moved = await rows(api);
		expect([...moved.keys()]).toStrictEqual(["ATL-1-moved.md"]);
		expect(moved.get("ATL-1-moved.md")?.file).toBe(".shipfr/issues/ATL-1-moved.md");
		content.issues.get(ROOT)?.delete("ATL-1-moved.md");
		content.issue(ROOT, "ATL-9-other.md", text);
		expect(codes((await rows(api)).get("ATL-9-other.md"))).toContain("identity.file_name_mismatch");
	});
});
