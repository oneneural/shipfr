import type { Diagnostic, ProjectDetail } from "@shipfr/contracts";
import { viewComment } from "./comments.ts";
import { isControlName, viewAckFile, viewControlFile } from "./controls.ts";
import { CYCLE, datesOrderErrors } from "./cycles.ts";
import { EPIC } from "./epics.ts";
import { viewEvidence } from "./evidence.ts";
import { viewExecution } from "./executions.ts";
import { ownedText, ownsProjectUid, type ProjectOwner } from "./forks.ts";
import {
	type FileRules,
	locate,
	type ReadSource,
	validateFrontmatter,
} from "./frontmatter-rules.ts";
import { viewGitLink } from "./git-links.ts";
import { type ImportReader, readImportConfig } from "./import-config.ts";
import { keyOfId } from "./issue-ids.ts";
import { viewIssue } from "./issue-view.ts";
import { unreadableDiagnostic } from "./limits.ts";
import { MILESTONE_RULES } from "./milestones.ts";
import { rulesOf } from "./planning-records.ts";
import type { SourceRead } from "./ports.ts";
import { RELEASE } from "./releases.ts";
import { requestOfResolution, resolutionFileOf, viewRequestFile } from "./requests.ts";
import { reviewFileOf } from "./reviews.ts";
import { validateDescriptor } from "./validate-descriptor.ts";
import { validateWorkflow } from "./validate-workflow.ts";
import { isProjectKey, uid as uidRule } from "./values.ts";
import { VIEW } from "./views.ts";

// The rules one file of `.shipfr/` follows on its own, as its kind's read judges it (ADR 0037 C12): what an upgrade
// judges before and after a step (ADR 0032), so a step never writes a file that a read then judges invalid, and what
// `checkProjectFiles` gives a record that no rule compares with another file.

/** The project a file is judged against: its UID and forks for `project_uid`, its key for an issue's `id`. */
export type FileOwner = ProjectOwner & Pick<ProjectDetail, "key">;

/** The planning folders, each by its keys' rules; their read compares `project_uid` with the project, as here. */
const PLANNING: Readonly<Record<string, FileRules>> = {
	".shipfr/milestones": MILESTONE_RULES,
	".shipfr/epics": rulesOf(EPIC),
	".shipfr/releases": rulesOf(RELEASE),
	".shipfr/views": rulesOf(VIEW),
};

type Read = Exclude<SourceRead, { kind: "missing" }>;

/**
 * Every diagnostic a read gives one file of `.shipfr/` (`path`, from the project root) judged on its own, by the rules
 * of the kind its folder and name give: null for a path that has no kind. Rules that compare files (identity, links,
 * a resolution against its request, an acknowledgement against its control), an issue's status against the workflow
 * and a seal are not judged here.
 */
export function fileDiagnostics(
	path: string,
	read: Read,
	owner: FileOwner,
): readonly Diagnostic[] | null {
	const slash = path.lastIndexOf("/");
	const folder = path.slice(0, slash);
	const name = path.slice(slash + 1);
	if (path === ".shipfr/project.md") return sourceRules(path, read, validateDescriptorOf);
	switch (folder) {
		case ".shipfr/issues": {
			const { detail } = viewIssue(name, read, owner.uid);
			return read.kind === "read" && read.source.ok
				? [...detail.diagnostics, ...issueProject(read.source, detail.id, owner)]
				: detail.diagnostics;
		}
		case ".shipfr/workflows":
			return sourceRules(path, read, (source) => validateWorkflow(source).diagnostics);
		case ".shipfr/cycles":
			return sourceRules(path, read, (source) => [
				...cycleErrors(source),
				...projectOf(source, owner),
			]);
		case ".shipfr/imports":
			return sourceRules(path, read, (source) => importErrors(source, path));
		case ".shipfr/comments":
			return viewComment(name, read, owner).diagnostics;
		case ".shipfr/reviews":
			return reviewFileOf(name, read, owner).diagnostics;
		case ".shipfr/evidence":
			return viewEvidence(name, read, owner).diagnostics;
		case ".shipfr/git-links":
			return viewGitLink(name, read, owner).view.diagnostics;
		case ".shipfr/requests":
			return requestOfResolution(name) === null
				? viewRequestFile(name, read, owner).diagnostics
				: resolutionFileOf(name, read, owner).diagnostics;
		case ".shipfr/controls":
			return isControlName(name)
				? viewControlFile(name, read, owner).diagnostics
				: viewAckFile(name, read, owner).diagnostics;
		case ".shipfr/executions":
			return viewExecution(name, read, owner).diagnostics;
	}
	if (!Object.hasOwn(PLANNING, folder)) return null;
	const rules = PLANNING[folder] as FileRules;
	return sourceRules(path, read, (source) => [
		...validateFrontmatter(source, rules).diagnostics,
		...projectOf(source, owner),
	]);
}

/**
 * The errors this ShipFR finds in one file of `.shipfr/` on its own, as its read judges it (`fileDiagnostics`), but for
 * `schema_version`, which the upgrade judges itself: a file a step moved to the next version is judged by the rest.
 */
export function upgradeErrors(
	path: string,
	source: ReadSource,
	owner: FileOwner,
): readonly Diagnostic[] {
	const found = fileDiagnostics(path, { kind: "read", source, modifiedAt: null }, owner) ?? [];
	return found.filter((d) => d.severity === "error" && d.key !== "schema_version");
}

/** A kind judged from its parsed source: an unreadable file is `file.unreadable`, one that doesn't parse its own. */
function sourceRules(
	path: string,
	read: Read,
	judge: (source: ReadSource) => readonly Diagnostic[],
): readonly Diagnostic[] {
	if (read.kind === "unreadable") return [unreadableDiagnostic(path, read)];
	return read.source.ok ? judge(read.source) : read.source.diagnostics;
}

function validateDescriptorOf(source: ReadSource): readonly Diagnostic[] {
	return validateDescriptor(source).diagnostics;
}

/** An import config judged by the reader its own `source:` names (ADR 0019), a bundle's when it names none it knows. */
function importErrors(source: ReadSource, path: string): readonly Diagnostic[] {
	const named = source.data.source;
	const reader: ImportReader =
		named === "csv" || named === "json" || named === "markdown" ? named : "bundle";
	const read = readImportConfig(source, path, reader);
	return read.ok ? [] : read.diagnostics;
}

/** A cycle file judged as a read judges it on its own: its keys, then `ends` against `starts`. */
function cycleErrors(source: ReadSource): readonly Diagnostic[] {
	const validation = validateFrontmatter(source, rulesOf(CYCLE));
	const values: Record<string, unknown> = {};
	for (const key of ["starts", "ends"]) {
		if (!validation.brokenKeys.has(key)) values[key] = source.data[key];
	}
	return [...validation.diagnostics, ...datesOrderErrors(values, source)];
}

/**
 * A planning record's or an issue's `project_uid` against the project (ADR 0034), as their reads judge it with the
 * other files: a value that breaks its own rule is not compared.
 */
function projectOf(source: ReadSource, owner: ProjectOwner): Diagnostic[] {
	const recorded = source.data.project_uid;
	if (typeof recorded !== "string" || uidRule(recorded) !== null) return [];
	if (ownsProjectUid(owner, recorded)) return [];
	return [
		{
			code: "validation.project_mismatch",
			severity: "error",
			message: `\`project_uid\` is ${recorded}, but this project's uid is ${ownedText(owner)}; the file may have been copied from another project.`,
			...locate(source)("project_uid"),
		},
	];
}

/**
 * An issue's `project_uid`, and its `id`'s key against the project's (ADR 0001), as `issue show` judges them; `id` is
 * the issue's where it follows its rule.
 */
function issueProject(source: ReadSource, id: string | null, owner: FileOwner): Diagnostic[] {
	const found = projectOf(source, owner);
	const projectKey = owner.key !== null && isProjectKey(owner.key) ? owner.key : null;
	if (id === null || projectKey === null || keyOfId(id) === projectKey) return found;
	return [
		...found,
		{
			code: "validation.project_mismatch",
			severity: "error",
			message: `\`id\` ${id} uses the key ${keyOfId(id)}, but this project's key is ${projectKey}.`,
			...locate(source)("id"),
		},
	];
}
