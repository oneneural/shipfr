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
import { checkProjectFiles } from "../src/project-check.ts";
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
});
