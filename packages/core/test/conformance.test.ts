import { type Dirent, readdirSync, readFileSync } from "node:fs";
import type { ProjectCheck } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { checkProjectFiles } from "../src/project-check.ts";
import { MemoryShipfrFiles } from "./archive-memory.ts";
import { MemoryContent } from "./memory-ports.ts";

// The conformance corpus (docs/format/conformance/, ADR 0037): every case's project is read as ShipFR's reads read
// it, and the result must be its expected.json: each file's validity, every error and warning by code, severity and
// key, and every note it lists. Messages, lines and the order of diagnostics are informative.

const CASES = new URL("../../../docs/format/conformance/cases/", import.meta.url);
const ROOT = "/case";

/** A warning of a reader's own, never part of the format: no case lists it, and none is compared. */
const READERS_OWN = new Set(["content.secret_suspected"]);

interface ExpectedDiagnostic {
	readonly code: string;
	readonly severity: "error" | "warning" | "note";
	readonly key?: string;
}

interface ExpectedFile {
	readonly valid: boolean;
	readonly diagnostics: readonly ExpectedDiagnostic[];
}

interface Expected {
	readonly files: Readonly<Record<string, ExpectedFile>>;
}

/** Every case, as `<group>/<name>`, sorted. */
function caseNames(): string[] {
	return readdirSync(CASES, { withFileTypes: true })
		.filter((group) => group.isDirectory())
		.flatMap((group) =>
			readdirSync(new URL(`${group.name}/`, CASES), { withFileTypes: true })
				.filter((entry) => entry.isDirectory())
				.map((entry) => `${group.name}/${entry.name}`),
		)
		.sort();
}

/** Every regular file under `folder`, by its path from it, with `/` separators. */
function filesUnder(folder: URL, prefix = ""): [string, Buffer][] {
	return readdirSync(folder, { withFileTypes: true }).flatMap((entry: Dirent) => {
		const path = `${prefix}${entry.name}`;
		if (entry.isDirectory()) return filesUnder(new URL(`${entry.name}/`, folder), `${path}/`);
		return entry.isFile() ? [[path, readFileSync(new URL(entry.name, folder))]] : [];
	});
}

/**
 * A case's project in memory, as the store lists it: a record folder's `*.md` files directly in it, never a name
 * starting with `.`; every file under `.shipfr/` in its listing; every other file as a file of the project.
 */
function projectOf(name: string): { content: MemoryContent; files: MemoryShipfrFiles } {
	const content = new MemoryContent();
	const files = new MemoryShipfrFiles();
	content.folder(ROOT);
	for (const [path, bytes] of filesUnder(new URL(`${name}/project/`, CASES))) {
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
		if (segments.length !== 3 || file === undefined || !file.endsWith(".md")) continue;
		if (folder === "workflows") content.workflow(ROOT, file, bytes);
		else if (folder === "issues") content.issue(ROOT, file, bytes);
		else if (folder === "milestones") content.milestone(ROOT, file, bytes);
		else if (folder === "epics") content.epic(ROOT, file, bytes);
		else if (folder === "cycles") content.cycle(ROOT, file, bytes);
		else if (folder === "releases") content.release(ROOT, file, bytes);
		else if (folder === "views") content.view(ROOT, file, bytes);
	}
	return { content, files };
}

/** One diagnostic as the corpus compares it. */
function shown(d: ExpectedDiagnostic): string {
	return `${d.severity} ${d.code}${d.key === undefined ? "" : ` (${d.key})`}`;
}

/**
 * Every way the check's answer differs from a case's expected.json, each naming the case and the file: a file listed
 * on one side only, another validity, an error or warning missing or extra, or a listed note not given.
 */
function differences(name: string, expected: Expected, check: ProjectCheck): string[] {
	const found: string[] = [];
	const given = new Map(check.files.map((file) => [file.path, file]));
	for (const path of Object.keys(expected.files)) {
		if (!given.has(path)) found.push(`${name}: ${path}: expected, but not reported`);
	}
	for (const file of check.files) {
		const want = Object.hasOwn(expected.files, file.path) ? expected.files[file.path] : undefined;
		if (want === undefined) {
			found.push(`${name}: ${file.path}: reported, but not in expected.json`);
			continue;
		}
		const valid = file.state !== "invalid";
		if (valid !== want.valid) {
			found.push(`${name}: ${file.path}: valid is ${valid}, expected ${want.valid}`);
		}
		const actual = file.diagnostics
			.filter((d) => !READERS_OWN.has(d.code))
			.map((d) =>
				shown({
					code: d.code,
					severity: d.severity,
					...(d.key === undefined ? {} : { key: d.key }),
				}),
			);
		const left = [...actual];
		for (const d of want.diagnostics) {
			const at = left.indexOf(shown(d));
			if (at === -1) found.push(`${name}: ${file.path}: missing ${shown(d)}`);
			else left.splice(at, 1);
		}
		// A reader may give notes the case doesn't list, never an error or a warning.
		for (const extra of left) {
			if (!extra.startsWith("note ")) found.push(`${name}: ${file.path}: unexpected ${extra}`);
		}
	}
	return found;
}

function expectedOf(name: string): Expected {
	return JSON.parse(readFileSync(new URL(`${name}/expected.json`, CASES), "utf8")) as Expected;
}

async function checkOf(name: string): Promise<ProjectCheck> {
	const checked = await checkProjectFiles(projectOf(name), ROOT);
	if (!checked.ok) throw new Error(`${name}: ${checked.error.code}: ${checked.error.message}`);
	return checked.value;
}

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

	it("has a valid file and a file with an error or warning of every project kind", async () => {
		const kinds = new Map<string, { valid: boolean; diagnosed: boolean }>();
		for (const name of NAMES) {
			for (const file of (await checkOf(name)).files) {
				const seen = kinds.get(file.kind) ?? { valid: false, diagnosed: false };
				kinds.set(file.kind, {
					valid: seen.valid || (file.state !== "invalid" && file.diagnostics.length === 0),
					diagnosed: seen.diagnosed || file.diagnostics.some((d) => d.severity !== "note"),
				});
			}
		}
		// A document is never invalid: every problem it can have is a warning.
		const covered = [...kinds]
			.filter(([, seen]) => seen.valid && seen.diagnosed)
			.map(([kind]) => kind);
		expect(covered.sort()).toStrictEqual([
			"cycle",
			"decision",
			"document",
			"epic",
			"issue",
			"milestone",
			"project",
			"release",
			"view",
			"workflow",
		]);
	});
});
