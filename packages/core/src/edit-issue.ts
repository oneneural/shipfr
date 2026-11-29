import type {
	EditableField,
	EditIssueInput,
	FieldChange,
	IssueDetail,
	IssueEdit,
	IssueStatus,
	IssueSummary,
	Outcome,
	ProjectDetail,
} from "@shipfr/contracts";
import { parseAskedValues } from "./edit-values.ts";
import { fileNameId, summarizeIssue } from "./issue-view.ts";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import type { ContentStore, ProjectLocks } from "./ports.ts";
import { DESCRIPTOR_FILE, viewProject } from "./project-view.ts";

/** A full revision, or `sha256:` and at least the first 12 hex digits of one, as `issue show` prints it. */
const REVISION = /^sha256:[0-9a-f]{12,64}$/i;
const FULL_REVISION_LENGTH = "sha256:".length + 64;

interface EditPorts {
	readonly content: ContentStore;
	readonly locks: ProjectLocks;
}

/**
 * Changes an issue's title, status, priority, assignee and due date in one write (SHIP-25's single-value fields,
 * SHIP-35, SHIP-64). Every value is checked first. Under the project lock, core reads the project and every issue
 * file again, refuses a file ShipFR must not write, checks the expected revision, and asks the writer to splice only
 * the values that differ into bytes that still have the revision core read, so no change made after that read is
 * ever overwritten.
 */
export async function editIssue(
	ports: EditPorts,
	project: ProjectDetail,
	input: Omit<EditIssueInput, "scope">,
): Promise<Outcome<IssueEdit>> {
	const asked = parseAskedValues(input);
	if (!asked.ok) return asked;
	const ref = parseIssueRef(input.ref);
	if (!ref.ok) return ref;
	const expected = parseExpectedRevision(input.expected_revision);
	if (!expected.ok) return expected;

	return ports.locks.withProjectLock(project.uid, async () => {
		// Read again under the lock: another writer may have changed the project since it was resolved.
		const current = await viewProject(ports.content, project);
		const writable = checkProjectWritable(current);
		if (!writable.ok) return writable;
		const loaded = await loadIssues(ports.content, current);
		if (!loaded.ok) return loaded;
		const found = findIssue(loaded.value, ref.value, current, "Edit");
		if (!found.ok) return found;
		const { name, detail } = found.value;
		// A file without a readable `id` is named by the ID its file name starts with, as `issue show` finds it.
		const shown = detail.id ?? fileNameId(name) ?? detail.uid ?? name;

		if (detail.state === "read_only") {
			return failure(
				"schema.unsupported",
				`${shown} (${detail.file}) uses a newer file format than this ShipFR supports, so it is never written.`,
				{
					hint: "Update ShipFR to edit it.",
					details: { file: detail.file, diagnostics: detail.diagnostics },
				},
			);
		}
		if (detail.state === "invalid" || detail.revision === null || detail.status === null) {
			return failure(
				"validation.failed",
				`${shown} (${detail.file}) has problems, so ShipFR won't write it until they are fixed.`,
				{
					hint: `Fix the errors below in an editor; \`shipfr issue show ${shown}\` lists them.`,
					details: { file: detail.file, diagnostics: detail.diagnostics },
				},
			);
		}

		// The revision is checked before deciding whether anything changes, so a stale caller always hears of it.
		const revision = detail.revision;
		const previousStatus: IssueStatus = detail.status;
		if (expected.value !== null && !revision.startsWith(expected.value)) {
			return stale(shown, detail.file, expected.value, revision);
		}
		const before = currentValues(detail);
		const changes: FieldChange[] = [];
		for (const [field, value] of asked.value) {
			if (before[field] !== value) changes.push({ field, previous: before[field], value });
		}
		const result = (changed: readonly FieldChange[], now: string): IssueEdit => ({
			project: refOf(current),
			issue: applied(summarizeIssue(detail), changed),
			change: changed.length === 0 ? "unchanged" : "replaced",
			changes: changed,
			previous_status: previousStatus,
			previous_revision: revision,
			revision: now,
		});
		if (changes.length === 0) return success(result([], revision));

		const write = await ports.content.editIssueFields(current.path, name, {
			fields: changes.map(({ field, value }) =>
				field === "due" ? { key: field, value, quote: true } : { key: field, value },
			),
			expectedRevision: revision,
		});
		switch (write.kind) {
			case "written":
				return success(result(changes, write.revision));
			case "unchanged":
				return success(result([], revision));
			case "stale":
				// Changed by another program between core's read and the write.
				return stale(shown, detail.file, expected.value ?? revision, write.currentRevision);
			case "missing":
				return failure(
					"not_found.issue",
					`${detail.file} was removed while ShipFR was editing it.`,
					{ details: { ref: input.ref, file: detail.file } },
				);
			case "refused": {
				const key = write.diagnostics.find((d) => d.key !== undefined)?.key;
				const hint =
					key === undefined
						? "The problem below says what stops ShipFR."
						: `Write \`${key}\` as one plain value in an editor; the problem below says what stops ShipFR.`;
				return failure(
					"edit.refused",
					`${shown} (${detail.file}) is written in a way ShipFR can't change by replacing one value, so it was not edited.`,
					{ hint, details: { file: detail.file, diagnostics: write.diagnostics } },
				);
			}
		}
	});
}

/** The values of the editable fields as core read them from the file. */
function currentValues(detail: IssueDetail): Readonly<Record<EditableField, string | null>> {
	return {
		title: detail.title,
		status: detail.status,
		priority: detail.priority,
		assignee: detail.assignee,
		due: detail.due,
	};
}

/** The summary with the changed values in place. */
function applied(summary: IssueSummary, changes: readonly FieldChange[]): IssueSummary {
	let next = summary;
	for (const { field, value } of changes) {
		if (field === "due") continue;
		next = { ...next, [field]: value };
	}
	return next;
}

/** Writes need a project whose descriptor is valid v1: not missing, not newer, not invalid (ADR 0001). */
function checkProjectWritable(project: ProjectDetail): Outcome<null> {
	const shown = project.key ?? project.path;
	switch (project.state) {
		case "ok":
			return success(null);
		case "missing":
			return failure(
				"not_found.project",
				project.diagnostics[0]?.message ?? `The project at ${project.path} can't be read.`,
				{
					hint: "Run `shipfr project list` to see the registered projects.",
					details: { uid: project.uid, path: project.path },
				},
			);
		case "read_only":
			return failure(
				"schema.unsupported",
				`${shown} uses a newer file format than this ShipFR supports, so its files are never written.`,
				{
					hint: "Update ShipFR to edit it.",
					details: { file: DESCRIPTOR_FILE, diagnostics: project.diagnostics },
				},
			);
		case "invalid":
			return failure(
				"validation.failed",
				`${DESCRIPTOR_FILE} of ${shown} has problems, so ShipFR won't write the project's files until they are fixed.`,
				{
					hint: "Run `shipfr project show` to see them.",
					details: { file: DESCRIPTOR_FILE, diagnostics: project.diagnostics },
				},
			);
	}
}

function stale(shown: string, file: string, expected: string, current: string): Outcome<IssueEdit> {
	return failure(
		"conflict.stale_revision",
		`${shown} changed since revision ${short(expected)}: it is now ${short(current)}. Nothing was written.`,
		{
			hint: `Run \`shipfr issue show ${shown}\` to see the change, then edit again.`,
			details: { file, expected_revision: expected, current_revision: current },
		},
	);
}

function parseExpectedRevision(value: string | undefined): Outcome<string | null> {
	if (value === undefined) return success(null);
	const text = value.trim();
	if (!REVISION.test(text)) {
		return failure(
			"invalid_input",
			`"${value}" is not a revision: use sha256: and at least the first 12 hex digits, as \`shipfr issue show\` prints it.`,
			{ details: { expected_revision: value } },
		);
	}
	return success(text.toLowerCase());
}

function short(revision: string): string {
	return revision.length === FULL_REVISION_LENGTH
		? revision.slice(0, "sha256:".length + 12)
		: revision;
}
