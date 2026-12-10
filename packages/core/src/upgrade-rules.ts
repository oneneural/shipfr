import type { Diagnostic } from "@shipfr/contracts";
import { COMMENT_RULES } from "./comments.ts";
import { ACK_RULES, CONTROL_RULES, isControlName } from "./controls.ts";
import { CYCLE, datesOrderErrors } from "./cycles.ts";
import { EPIC } from "./epics.ts";
import { EVIDENCE_RULES } from "./evidence.ts";
import { EXECUTION_RULES } from "./executions.ts";
import { type FileRules, type ReadSource, validateFrontmatter } from "./frontmatter-rules.ts";
import { GIT_LINK_RULES } from "./git-links.ts";
import { type ImportReader, readImportConfig } from "./import-config.ts";
import { viewIssue } from "./issue-view.ts";
import { MILESTONE_RULES } from "./milestones.ts";
import { rulesOf } from "./planning-records.ts";
import { RELEASE } from "./releases.ts";
import { REQUEST_RULES } from "./requests.ts";
import { validateDescriptor } from "./validate-descriptor.ts";
import { validateWorkflow } from "./validate-workflow.ts";
import { VIEW } from "./views.ts";

// The rules one file an upgrade plans must keep (ADR 0032): a step never writes a file that fails validation
// afterwards, and a file that already breaks a rule is left and listed, not upgraded.

const RULES: Readonly<Record<string, FileRules>> = {
	".shipfr/milestones": MILESTONE_RULES,
	".shipfr/epics": rulesOf(EPIC),
	".shipfr/releases": rulesOf(RELEASE),
	".shipfr/views": rulesOf(VIEW),
	".shipfr/comments": COMMENT_RULES,
	".shipfr/evidence": EVIDENCE_RULES,
	".shipfr/git-links": GIT_LINK_RULES,
	".shipfr/requests": REQUEST_RULES,
	".shipfr/executions": EXECUTION_RULES,
};

/**
 * The errors this ShipFR finds in one record or the descriptor on its own, as its reads judge it, but for
 * `schema_version`, which the upgrade judges itself: a file a step moved to the next version is judged by the rest.
 * `home` is the descriptor's `uid`, which an issue's link entries are judged by. Rules that compare files (identity,
 * links) and an issue's status against the workflow are not judged here.
 */
export function upgradeErrors(
	path: string,
	source: ReadSource,
	home: string,
): readonly Diagnostic[] {
	const slash = path.lastIndexOf("/");
	const folder = path.slice(0, slash);
	const name = path.slice(slash + 1);
	const found =
		path === ".shipfr/project.md"
			? validateDescriptor(source).diagnostics
			: folder === ".shipfr/issues"
				? viewIssue(name, { kind: "read", source, modifiedAt: null }, home).detail.diagnostics
				: folder === ".shipfr/cycles"
					? cycleErrors(source)
					: folder === ".shipfr/workflows"
						? validateWorkflow(source).diagnostics
						: folder === ".shipfr/imports"
							? importErrors(source, path)
							: folder === ".shipfr/controls"
								? validateFrontmatter(source, isControlName(name) ? CONTROL_RULES : ACK_RULES)
										.diagnostics
								: Object.hasOwn(RULES, folder)
									? validateFrontmatter(source, RULES[folder] as FileRules).diagnostics
									: [];
	return found.filter((d) => d.severity === "error" && d.key !== "schema_version");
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
