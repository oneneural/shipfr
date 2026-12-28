import { type Dirent, readdirSync, readFileSync } from "node:fs";
import type { ForkedFrom, ProjectCheck } from "@shipfr/contracts";
import { PROJECT_FILE_KINDS } from "@shipfr/contracts";
import { parseSource } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import {
	caseNames,
	differences,
	type Expected,
	expectedOf,
	projectFolder,
	shapeProblems,
} from "../../../test/conformance.ts";
import { loadIssueComments } from "../src/comments.ts";
import { loadControls } from "../src/control-records.ts";
import { controlViewOf } from "../src/controls.ts";
import { loadIssueEvidence } from "../src/evidence.ts";
import { loadExecutions } from "../src/executions.ts";
import { loadIssueGitLinks } from "../src/git-links.ts";
import { type ImportReader, readImportConfig } from "../src/import-config.ts";
import { checkProjectFiles } from "../src/project-check.ts";
import { findRequest, loadRequests, requestNameId, requestViewOf } from "../src/requests.ts";
import { loadIssueReviews } from "../src/reviews.ts";
import { type FileOwner, upgradeErrors } from "../src/upgrade-rules.ts";
import { MemoryShipfrFiles } from "./archive-memory.ts";
import { MemoryContent, MemorySeals } from "./memory-ports.ts";

// The conformance corpus (docs/format/conformance/, ADR 0037): every case's project is read in memory as ShipFR's
// reads read it, and the result must be its expected.json. The store's conformance test reads the same cases through
// ShipFR's own file readers, so their rules on what is listed are tested too.

const ROOT = "/case";

/** Every regular file under `folder`, by its path from it, with `/` separators. */
function filesUnder(folder: URL, prefix = ""): [string, Buffer][] {
	return readdirSync(folder, { withFileTypes: true }).flatMap((entry: Dirent) => {
		const path = `${prefix}${entry.name}`;
		if (entry.isDirectory()) return filesUnder(new URL(`${entry.name}/`, folder), `${path}/`);
		return entry.isFile() ? [[path, readFileSync(new URL(entry.name, folder))]] : [];
	});
}

/** How each record folder's file is put in memory. */
const FOLDERS: Readonly<
	Record<string, (content: MemoryContent, name: string, bytes: Buffer) => void>
> = {
	workflows: (c, n, b) => c.workflow(ROOT, n, b),
	issues: (c, n, b) => c.issue(ROOT, n, b),
	milestones: (c, n, b) => c.milestone(ROOT, n, b),
	epics: (c, n, b) => c.epic(ROOT, n, b),
	cycles: (c, n, b) => c.cycle(ROOT, n, b),
	releases: (c, n, b) => c.release(ROOT, n, b),
	views: (c, n, b) => c.view(ROOT, n, b),
	comments: (c, n, b) => c.comment(ROOT, n, b),
	reviews: (c, n, b) => c.review(ROOT, n, b),
	evidence: (c, n, b) => c.evidenceFile(ROOT, n, b),
	"git-links": (c, n, b) => c.gitLink(ROOT, n, b),
	requests: (c, n, b) => c.requestFile(ROOT, n, b),
	controls: (c, n, b) => c.controlFile(ROOT, n, b),
	executions: (c, n, b) => c.execution(ROOT, n, b),
	imports: (c, n, b) => c.importConfig(ROOT, n, b),
};

/**
 * A case's project in memory, as the store lists it: a record folder's `*.md` files directly in it, never a name
 * starting with `.`; every file under `.shipfr/` in its listing; every other file as a file of the project.
 */
function projectOf(name: string) {
	const content = new MemoryContent();
	const files = new MemoryShipfrFiles();
	content.folder(ROOT);
	for (const [path, bytes] of filesUnder(projectFolder(name))) {
		const segments = path.split("/");
		if (segments[0] !== ".shipfr") {
			content.document(ROOT, path, bytes);
			continue;
		}
		// The listing leaves out names starting with `.`, and the folders they name.
		if (segments.slice(1).some((segment) => segment.startsWith("."))) continue;
		files.set(path, bytes);
		if (path === ".shipfr/project.md") {
			content.descriptors.set(ROOT, bytes);
			continue;
		}
		const [, folder, file] = segments;
		if (segments.length !== 3 || folder === undefined || file === undefined) continue;
		if (!file.endsWith(".md") || !Object.hasOwn(FOLDERS, folder)) continue;
		FOLDERS[folder]?.(content, file, bytes);
	}
	// No key: a sealed review or resolution is one this machine can't check, as for another tool's files.
	return { content, files, seals: new MemorySeals() };
}

async function checkOf(name: string): Promise<ProjectCheck> {
	const checked = await checkProjectFiles(projectOf(name), ROOT);
	if (!checked.ok) throw new Error(`${name}: ${checked.error.code}: ${checked.error.message}`);
	return checked.value;
}

/** The project a case's files are judged against, read from its descriptor; null when it has no usable `uid`. */
function ownerOf(name: string): FileOwner | null {
	const bytes = readFileSync(new URL(".shipfr/project.md", projectFolder(name)));
	const source = parseSource(bytes);
	if (!source.ok) return null;
	const { uid, key, forked_from: forks } = source.data;
	if (typeof uid !== "string" || !/^[0-9a-f-]{36}$/.test(uid)) return null;
	return {
		uid,
		key: typeof key === "string" ? key : null,
		forked_from: Array.isArray(forks) ? (forks as ForkedFrom[]) : [],
		descriptor: { file: ".shipfr/project.md", revision: source.revision },
	};
}

/**
 * The errors only a rule that compares files gives, which the upgrade, judging one file, can't: duplicates, and a
 * resolution's request against its request file.
 */
function comparesFiles(kind: string, d: { code: string; key?: string }): boolean {
	if (d.code === "identity.duplicate_uid" || d.code === "workflow.invalid") return true;
	return (
		kind === "request-resolution" &&
		d.code === "validation.bad_value" &&
		(d.key === "request_uid" || d.key === "issue_uid")
	);
}

/** Kinds whose read adds no rule but duplicates beyond the file's own: their errors and the upgrade's are the same. */
const ON_THEIR_OWN = new Set<string>(
	PROJECT_FILE_KINDS.filter((kind) => !["issue", "document", "decision"].includes(kind)),
);

/** A diagnostic as the reads and the check are compared: every field, the message and line included. */
type Shown = { code: string; severity: string; key?: string; message: string; line?: number };
const fully = (d: Shown): string =>
	`${d.severity} ${d.code} (${d.key ?? ""}) line ${d.line ?? ""}: ${d.message}`;

/** The issue ID an issue's record file name starts with (`ATL-1` for `ATL-1-c2.md`), for the loaders by issue. */
const ISSUE_RECORD = /^(.+)-(?:c|r|ev|g)[0-9]+\.md$/;

/**
 * What ShipFR's own reads give each record file of a case, by path and kind, through the loaders the commands use
 * (`issue show`'s comments, reviews, evidence and Git links, `request list` and `request show`, `control list`, the
 * executions) and an import's own config reader. The check builds on the per-file rules; this holds it to the reads themselves.
 */
async function readsOf(
	name: string,
	owner: FileOwner,
): Promise<Map<string, { kind: string; diagnostics: readonly Shown[] }>> {
	const { content, files, seals } = projectOf(name);
	const found = new Map<string, { kind: string; diagnostics: readonly Shown[] }>();
	const ok = <T>(outcome: { ok: true; value: T } | { ok: false }): T => {
		if (!outcome.ok) throw new Error(`${name}: a read failed`);
		return outcome.value;
	};
	const issueIds = (folder: string): string[] => [
		...new Set(
			[...files.files.keys()].flatMap((path) => {
				if (!path.startsWith(`.shipfr/${folder}/`)) return [];
				const id = ISSUE_RECORD.exec(path.slice(folder.length + 9))?.[1];
				return id === undefined ? [] : [id];
			}),
		),
	];
	// By issue, as `issue show` reads them; a uid of null keeps every file the name gives the issue.
	for (const id of issueIds("comments")) {
		for (const file of ok(await loadIssueComments(content, ROOT, owner, { id, uid: null }))) {
			found.set(file.file, { kind: "comment", diagnostics: file.diagnostics });
		}
	}
	for (const id of issueIds("reviews")) {
		const reads = { content, seals, runtime: null };
		for (const file of ok(await loadIssueReviews(reads, ROOT, owner, { id, uid: null })).files) {
			found.set(file.file, { kind: "review", diagnostics: file.diagnostics });
		}
	}
	for (const id of issueIds("evidence")) {
		for (const file of ok(await loadIssueEvidence(content, ROOT, owner, { id, uid: null }))) {
			found.set(file.file, { kind: "evidence", diagnostics: file.diagnostics });
		}
	}
	for (const id of issueIds("git-links")) {
		for (const file of ok(await loadIssueGitLinks(content, ROOT, owner, { id, uid: null }))) {
			found.set(file.view.file, { kind: "git-link", diagnostics: file.view.diagnostics });
		}
	}
	for (const record of ok(await loadRequests({ content, seals }, ROOT, owner))) {
		const view = requestViewOf(record, new Map());
		found.set(view.file, { kind: "request", diagnostics: view.diagnostics });
		if (view.resolution !== null) {
			found.set(view.resolution.file, {
				kind: "request-resolution",
				diagnostics: view.resolution.diagnostics,
			});
		}
	}
	// The list reads only names in the IDs' own case; `request show` finds a file named in another by its `id`.
	for (const path of files.files.keys()) {
		const file = /^\.shipfr\/requests\/([^/]+-q[0-9]+\.md)$/i.exec(path)?.[1];
		if (file === undefined || requestNameId(file) !== null) continue;
		const read = await content.readRequestFile(ROOT, file);
		if (read.kind !== "read" || !read.source.ok) continue;
		if (typeof read.source.data.id !== "string") continue;
		const ref = { kind: "id", id: read.source.data.id } as const;
		const record = ok(await findRequest({ content, seals }, ROOT, owner, ref));
		if (record === null) continue;
		const view = requestViewOf(record, new Map());
		found.set(view.file, { kind: "request", diagnostics: view.diagnostics });
	}
	const context = {
		attempts: new Map(),
		dispatched: new Map(),
		fileless: new Map(),
		keys: new Set<string>(),
		issueIds: new Map(),
	};
	// The files alone: nothing here was given on this machine.
	const reader = {
		readControls: async () => ({ kind: "read", controls: [], answers: [] }) as const,
	};
	for (const record of ok(await loadControls({ content, seals, reader }, { ...owner, path: ROOT }))
		.records) {
		const view = controlViewOf(record, context);
		found.set(view.file, { kind: "control", diagnostics: view.diagnostics });
		if (view.ack !== null) {
			found.set(view.ack.file, { kind: "control-ack", diagnostics: view.ack.diagnostics });
		}
	}
	for (const file of ok(await loadExecutions(content, ROOT, owner))) {
		found.set(file.file, { kind: "execution", diagnostics: file.diagnostics });
	}
	// An import reads its config with the reader the command names: here, the one the file's `source` names.
	for (const path of files.files.keys()) {
		if (!/^\.shipfr\/imports\/[^/]+\.md$/.test(path)) continue;
		const read = await content.readImportConfig(ROOT, path.slice(".shipfr/imports/".length));
		if (read.kind !== "read" || !read.source.ok) throw new Error(`${name}: ${path} can't be read`);
		const named = read.source.data.source;
		const reader: ImportReader =
			named === "csv" || named === "json" || named === "markdown" ? named : "bundle";
		const config = readImportConfig(read.source, path, reader);
		found.set(path, { kind: "import", diagnostics: config.ok ? [] : config.diagnostics });
	}
	return found;
}

/** The record kinds the reads above reach. */
const RECORD_KINDS = [
	"comment",
	"review",
	"evidence",
	"git-link",
	"request",
	"request-resolution",
	"control",
	"control-ack",
	"execution",
	"import",
];

const NAMES = caseNames();

describe("the conformance corpus", () => {
	it("holds cases", () => {
		expect(NAMES.length).toBeGreaterThan(0);
	});

	it.each(NAMES)("%s", async (name) => {
		expect(differences(name, expectedOf(name), await checkOf(name))).toStrictEqual([]);
	});

	it("names the case and the file when one expected code changes", async () => {
		const name = "links/blocked-by";
		const path = ".shipfr/issues/ATL-1-plan-a-weekend-trip.md";
		const expected = expectedOf(name);
		const file = expected.files[path];
		const [first, ...rest] = file?.diagnostics ?? [];
		if (file === undefined || first === undefined) throw new Error(`${path} lists nothing`);
		const changed: Expected = {
			files: {
				...expected.files,
				[path]: { ...file, diagnostics: [{ ...first, code: "link.unresolve" }, ...rest] },
			},
		};
		expect(differences(name, changed, await checkOf(name))).toStrictEqual([
			`${name}: ${path}: missing warning link.unresolve (blocked_by)`,
			`${name}: ${path}: unexpected warning link.unresolved (blocked_by)`,
		]);
	});

	it("refuses an expected.json with a key its shape doesn't have", () => {
		const path = ".shipfr/project.md";
		expect(
			shapeProblems("x/y", {
				files: {
					[path]: {
						valid: true,
						diagnostics: [
							{ code: "a.b", severity: "warning", key: "uid", line: 3 },
							{ code: "a.c", severity: "info" },
						],
						notes: [],
					},
				},
				version: 1,
			}),
		).toStrictEqual([
			`x/y: expected.json: unknown key "version"`,
			`x/y: ${path}: unknown key "notes"`,
			`x/y: ${path}: diagnostics[0]: unknown key "line"`,
			`x/y: ${path}: diagnostics[1]: severity is not error, warning or note`,
		]);
		expect(shapeProblems("x/y", { files: { [path]: { valid: "yes" } } })).toStrictEqual([
			`x/y: ${path}: valid is not true or false`,
			`x/y: ${path}: diagnostics is not a list`,
		]);
	});

	it("has a valid file and a file with an error or warning of every kind", async () => {
		const kinds = new Map<string, { valid: boolean; diagnosed: boolean }>();
		for (const name of NAMES) {
			for (const file of (await checkOf(name)).files) {
				const seen = kinds.get(file.kind) ?? { valid: false, diagnosed: false };
				kinds.set(file.kind, {
					valid:
						seen.valid ||
						(file.state !== "invalid" && file.diagnostics.every((d) => d.severity === "note")),
					diagnosed: seen.diagnosed || file.diagnostics.some((d) => d.severity !== "note"),
				});
			}
		}
		// A document is never invalid: every problem it can have is a warning.
		const covered = [...kinds]
			.filter(([, seen]) => seen.valid && seen.diagnosed)
			.map(([kind]) => kind);
		expect(covered.sort()).toStrictEqual([...new Set(PROJECT_FILE_KINDS)].sort());
	});

	it("is judged by the upgrade as by the check, so an upgrade never writes a file a read judges invalid", async () => {
		const found: string[] = [];
		for (const name of NAMES) {
			const owner = ownerOf(name);
			if (owner === null) continue;
			for (const file of (await checkOf(name)).files) {
				if (!file.path.startsWith(".shipfr/")) continue;
				const source = parseSource(readFileSync(new URL(file.path, projectFolder(name))));
				// A file that doesn't parse is never upgraded.
				if (!source.ok) continue;
				const shown = (d: { code: string; key?: string }) =>
					`${d.code}${d.key ? ` (${d.key})` : ""}`;
				const upgrade = upgradeErrors(file.path, source, owner).map(shown).sort();
				const check = file.diagnostics.filter((d) => d.severity === "error");
				// Every error the upgrade finds, a read gives.
				for (const error of upgrade) {
					if (!check.some((d) => shown(d) === error)) {
						found.push(`${name}: ${file.path}: the upgrade's ${error} isn't the check's`);
					}
				}
				if (!ON_THEIR_OWN.has(file.kind)) continue;
				// Every error a read gives of the file alone, the upgrade finds.
				for (const d of check) {
					if (d.key === "schema_version" || comparesFiles(file.kind, d)) continue;
					if (!upgrade.includes(shown(d))) {
						found.push(`${name}: ${file.path}: the check's ${shown(d)} isn't the upgrade's`);
					}
				}
			}
		}
		expect(found).toStrictEqual([]);
	});

	it("gives each record file what ShipFR's own reads give it, message and line included", async () => {
		const found: string[] = [];
		const reached = new Set<string>();
		for (const name of NAMES) {
			const owner = ownerOf(name);
			if (owner === null) continue;
			const reads = await readsOf(name, owner);
			for (const file of (await checkOf(name)).files) {
				if (!RECORD_KINDS.includes(file.kind)) continue;
				const read = reads.get(file.path);
				if (read === undefined) {
					found.push(`${name}: ${file.path}: no read gives it`);
					continue;
				}
				reached.add(file.kind);
				const check = file.diagnostics.map(fully).sort();
				const want = read.diagnostics.map(fully).sort();
				if (read.kind !== file.kind || check.join("\n") !== want.join("\n")) {
					found.push(
						`${name}: ${file.path}: the check gives ${file.kind} ${JSON.stringify(check)}, the read ${read.kind} ${JSON.stringify(want)}`,
					);
				}
			}
		}
		expect(found).toStrictEqual([]);
		expect([...reached].sort()).toStrictEqual([...RECORD_KINDS].sort());
	});
});
