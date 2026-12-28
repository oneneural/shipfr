import type { Outcome, SearchResult } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { checkHealth } from "../src/health.ts";
import { createShipfr, PortFailure } from "../src/index.ts";
import { viewIssue } from "../src/issue-view.ts";
import type {
	DiagnosticsPorts,
	DocumentFile,
	DocumentRead,
	HealthPorts,
	SourceRead,
} from "../src/ports.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryIndex,
	MemoryRegistry,
	memoryPorts,
	RESEARCH_UID,
} from "./memory-ports.ts";

// SHIP-711: a file whose reading fails is left out of what a command does with the others, and one warning names it.
// Nothing is known that fails so today, so these files are made to.

const ROOT = "/dev/atlas";
const OTHER = "/dev/research";
const ADDED = "2026-11-01T09:00:00Z";
const scope = { cwd: ROOT, project: "ATL" };

/** Files in memory, of which reading some fails as a reader that goes too deep does. */
class FailingContent extends MemoryContent {
	/** The paths that fail, from the project root, with what they fail with. */
	readonly fails = new Map<string, Error>();
	/** Every read of a path that fails. */
	tries = 0;

	#check(path: string): void {
		const error = this.fails.get(path);
		if (error === undefined) return;
		this.tries += 1;
		throw error;
	}

	override async readIssueFile(root: string, name: string): Promise<SourceRead> {
		this.#check(`.shipfr/issues/${name}`);
		return super.readIssueFile(root, name);
	}

	override async readDocument(
		root: string,
		mount: string,
		file: DocumentFile,
		limit: number,
	): Promise<DocumentRead> {
		this.#check(file.path);
		return super.readDocument(root, mount, file, limit);
	}
}

const tooDeep = (): Error => new RangeError("Maximum call stack size exceeded");

function atlas(...fails: string[]) {
	const content = new FailingContent();
	content
		.descriptor(
			ROOT,
			descriptorText(ATLAS_UID, "ATL", "Atlas", [
				"documentation:",
				"  - key: docs",
				"    path: docs",
			]),
		)
		.issue(ROOT, "ATL-1-one.md", issueText(1, { title: '"Walrus one"' }))
		.issue(ROOT, "ATL-2-two.md", issueText(2, { title: '"Walrus two"' }))
		.document(ROOT, "docs/bad.md", "# Bad\n\nThe hidden walrus, see [the plan](plan.md).\n")
		.document(ROOT, "docs/links.md", "# Links\n\nSee [the plan](plan.md).\n")
		.document(ROOT, "docs/plan.md", "# Plan\n\nThe walrus plan.\n")
		.descriptor(OTHER, descriptorText(RESEARCH_UID, "RES", "Research"));
	for (const path of fails) content.fails.set(path, tooDeep());
	const registry = new MemoryRegistry().with(
		{ uid: ATLAS_UID, path: ROOT, added_at: ADDED },
		{ uid: RESEARCH_UID, path: OTHER, added_at: ADDED },
	);
	const index = new MemoryIndex();
	const ports = { ...memoryPorts(content, registry), index };
	return { content, index, ports, api: createShipfr(ports) };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

const where = (result: SearchResult): string[] =>
	result.hits.map((hit) => (hit.kind === "document" ? hit.path : (hit.id ?? "?"))).sort();

const unreadOf = <T>(outcome: Outcome<T>): string[] =>
	(outcome.ok ? outcome.warnings : [])
		.filter(({ code }) => code === "file.unreadable")
		.map(({ message }) => message);

const BAD =
	"ATL: ShipFR can't read the text of docs/bad.md, so its text and links are left out here. It is read again after a change.";

describe("a file whose reading fails", () => {
	it("never stops a search of its project or of all, is found by its path, and is named once", async () => {
		const { api } = atlas("docs/bad.md");
		for (const all of [false, true]) {
			const asked = all ? { scope: { cwd: OTHER }, all } : { scope };
			const found = await api.search({ ...asked, query: "walrus" });
			expect(where(value(found))).toEqual(["ATL-1", "ATL-2", "docs/plan.md"]);
			expect(unreadOf(found)).toEqual([BAD]);
		}
		const byPath = value(await api.search({ scope, query: "docs/bad.md" }));
		expect(where(byPath)).toEqual(["docs/bad.md"]);
	});

	it("is not read again until it changes, and is then indexed without anybody's help", async () => {
		const { api, content, index } = atlas("docs/bad.md");
		value(await api.search({ scope, query: "walrus" }));
		expect(content.tries).toBe(1);
		const again = await api.search({ scope, query: "walrus" });
		expect(unreadOf(again)).toEqual([BAD]);
		expect(content.tries).toBe(1);
		expect(value(await api.indexStatus({ scope })).projects).toMatchObject([
			{ state: "fresh", out_of_date: 0 },
		]);

		content.fails.clear();
		content.document(ROOT, "docs/bad.md", "# Bad\n\nA walrus that can be read.\n");
		const fixed = await api.search({ scope, query: "walrus" });
		expect(where(value(fixed))).toContain("docs/bad.md");
		expect(unreadOf(fixed)).toEqual([]);
		expect(
			[...(index.entries.get(ATLAS_UID) ?? [])].map(([, row]) => row.stamp),
		).not.toContainEqual(expect.stringContaining("unread"));
	});

	it("is read again by another version of ShipFR, and one that can read it indexes it", async () => {
		const { api, content, index } = atlas("docs/bad.md");
		value(await api.search({ scope, query: "walrus" }));
		index.version = "0.0.1-test";
		expect(value(await api.indexStatus({ scope })).projects).toMatchObject([{ out_of_date: 1 }]);
		expect(unreadOf(await api.search({ scope, query: "walrus" }))).toEqual([BAD]);
		expect(content.tries).toBe(2);
		index.version = "0.0.2-test";
		content.fails.clear();
		const found = await api.search({ scope, query: "walrus" });
		expect(where(value(found))).toContain("docs/bad.md");
		expect(unreadOf(found)).toEqual([]);
	});

	it("replaces the row an earlier version wrote, and leaves the other rows as they are", async () => {
		const { api, content, index } = atlas();
		value(await api.search({ scope, query: "walrus" }));
		const rows = new Map(index.entries.get(ATLAS_UID));
		content.document(ROOT, "docs/bad.md", "# Bad\n\nAnother walrus.\n");
		content.fails.set("docs/bad.md", tooDeep());
		const found = await api.search({ scope, query: "walrus" });
		expect(where(value(found))).toEqual(["ATL-1", "ATL-2", "docs/plan.md"]);
		expect(index.commits.at(-1)?.updates[0]?.put.map(({ entry }) => entry.path)).toEqual([
			"docs/bad.md",
		]);
		expect(index.entries.get(ATLAS_UID)?.get("document:docs/plan.md")).toBe(
			rows.get("document:docs/plan.md"),
		);
	});

	it("is named by a rebuild, and of many only the first are", async () => {
		const names = Array.from({ length: 50 }, (_, i) => `docs/odd-${String(i).padStart(2, "0")}.md`);
		const { api, content } = atlas(...names);
		for (const name of names) content.document(ROOT, name, "# Odd\n");
		const rebuilt = await api.rebuildIndex({ scope });
		expect(value(rebuilt).projects).toMatchObject([{ issues: 2, documents: 53 }]);
		expect(unreadOf(rebuilt)).toEqual([
			"ATL: ShipFR can't read the text of docs/odd-00.md, docs/odd-01.md, docs/odd-02.md, docs/odd-03.md, docs/odd-04.md and 45 more, so their text and links are left out here. They are read again after a change.",
		]);
		const found = await api.search({ scope, query: "walrus" });
		expect(value(found).total).toBeGreaterThan(0);
		expect(unreadOf(found)).toHaveLength(1);
	});

	it("leaves the other documents listed, shown and linked", async () => {
		const { api } = atlas("docs/bad.md");
		const listed = await api.listDocs({ scope });
		expect(value(listed).documents.map(({ path }) => path)).toEqual([
			"docs/links.md",
			"docs/plan.md",
		]);
		expect(unreadOf(listed)).toEqual([BAD]);
		const shown = await api.showDoc({ scope, path: "docs/plan.md" });
		expect(value(shown).linked_documents.map(({ path }) => path)).toEqual(["docs/links.md"]);
		expect(unreadOf(shown)).toEqual([BAD]);
		const links = await api.listDocLinks({ scope });
		expect(value(links).links.map(({ file }) => file)).toEqual(["docs/links.md"]);
		expect(unreadOf(links)).toEqual([BAD]);
	});

	it("is named by the doctor, which checks the links of the others", async () => {
		const { ports } = atlas("docs/bad.md");
		const health = {
			ranIn: "cli",
			inspectFolder: async () => ({ path: "/data", kind: "missing" }),
			schemas: { runtime: 1, index: 1, activity: 1 },
			readJournal: async () => ({ kind: "read", entries: [] }),
			seals: ports.seals,
		} as unknown as HealthPorts;
		const diagnostics = {
			inspectDataFolder: async () => ({
				path: "/data",
				exists: false,
				files: [],
				schemas: { runtime: null, index: null, activity: null },
			}),
			shipfr: { version: "0.13.0" },
			serviceStatus: async () => null,
		} as unknown as DiagnosticsPorts;
		const { checks } = value(
			await checkHealth({ ...ports, health, diagnostics, credentials: [] }, { scope }),
		);
		expect(
			checks.filter(({ name }) => name === "documents").map(({ status, code }) => [status, code]),
		).toEqual([
			["warn", "file.unreadable"],
			["ok", null],
		]);
		expect(checks.find(({ code }) => code === "file.unreadable")?.message).toBe(BAD);
	});

	it("says which file it is when it is the one asked for", async () => {
		const { api } = atlas("docs/bad.md", ".shipfr/issues/ATL-2-two.md");
		const doc = await api.showDoc({ scope, path: "docs/bad.md" });
		expect(doc.ok ? null : doc.error).toMatchObject({
			code: "not_found.document",
			message: expect.stringMatching(/docs\/bad\.md.*ShipFR can't read its text/),
		});
		const issue = value(await api.showIssue({ scope, ref: "ATL-2" })).issue;
		expect(issue).toMatchObject({ valid: false, file: ".shipfr/issues/ATL-2-two.md" });
		expect(issue.diagnostics).toMatchObject([
			{
				code: "file.unreadable",
				message: ".shipfr/issues/ATL-2-two.md can't be read: ShipFR can't read its text.",
			},
		]);
	});

	it("leaves the other issues shown, with the file named", async () => {
		const { api } = atlas(".shipfr/issues/ATL-2-two.md");
		const shown = await api.showIssue({ scope, ref: "ATL-1" });
		expect(value(shown).issue.title).toBe("Walrus one");
		expect(unreadOf(shown)).toEqual([BAD.replace("docs/bad.md", ".shipfr/issues/ATL-2-two.md")]);
		const found = await api.search({ scope, query: "walrus" });
		expect(where(value(found))).toEqual(["ATL-1", "docs/bad.md", "docs/plan.md"]);
	});

	it("is a file with a problem to every read of the issues, when its text is what fails", () => {
		const source = {
			get ok(): boolean {
				throw tooDeep();
			},
		} as unknown as Extract<SourceRead, { kind: "read" }>["source"];
		const read = { kind: "read", source, modifiedAt: ADDED } as Extract<
			SourceRead,
			{ kind: "read" }
		>;
		expect(viewIssue("ATL-3-three.md", read, ATLAS_UID).detail).toMatchObject({
			valid: false,
			diagnostics: [{ code: "file.unreadable" }],
		});
	});

	it("is not what a failure of the machine is taken for", async () => {
		const { api, content } = atlas();
		const busy = new PortFailure({ code: "store.locked", message: "The store is busy." });
		content.fails.set("docs/bad.md", busy);
		const found = await api.search({ scope, query: "walrus" });
		expect(found.ok ? null : found.error.code).toBe("store.locked");
	});
});
