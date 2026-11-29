import type { EditIssueInput, IssueEdit, Outcome, ProjectDetail } from "@shipfr/contracts";
import { fileNameId, summarizeIssue } from "./issue-view.ts";
import { findIssue, loadIssues, parseIssueRef, parseStatus, refOf } from "./issues.ts";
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
 * Sets an issue's status (SHIP-25's status part, SHIP-35, SHIP-64). Under the project lock, core reads the project
 * and every issue file again, refuses a file ShipFR must not write, checks the expected revision, and asks the
 * writer to splice the one value into bytes that still have the revision core read, so no change made after that
 * read is ever overwritten.
 */
export async function editIssue(
	ports: EditPorts,
	project: ProjectDetail,
	input: Pick<EditIssueInput, "ref" | "status" | "expected_revision">,
): Promise<Outcome<IssueEdit>> {
	const status = parseStatus(input.status);
	if (!status.ok) return status;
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

		const revision = detail.revision;
		if (expected.value !== null && !revision.startsWith(expected.value)) {
			return stale(shown, detail.file, expected.value, revision);
		}
		const summary = summarizeIssue(detail);
		const previous = { previous_status: detail.status, previous_revision: revision };
		if (detail.status === status.value) {
			return success({
				project: refOf(current),
				issue: summary,
				change: "unchanged",
				...previous,
				revision,
			});
		}

		const write = await ports.content.setIssueStatus(current.path, name, {
			status: status.value,
			expectedRevision: revision,
		});
		switch (write.kind) {
			case "written":
				return success({
					project: refOf(current),
					issue: { ...summary, status: status.value },
					change: "replaced",
					...previous,
					revision: write.revision,
				});
			case "unchanged":
				return success({
					project: refOf(current),
					issue: { ...summary, status: status.value },
					change: "unchanged",
					...previous,
					revision,
				});
			case "stale":
				// Changed by another program between core's read and the write.
				return stale(shown, detail.file, expected.value ?? revision, write.currentRevision);
			case "missing":
				return failure(
					"not_found.issue",
					`${detail.file} was removed while ShipFR was editing it.`,
					{ details: { ref: input.ref, file: detail.file } },
				);
			case "refused":
				return failure(
					"edit.refused",
					`${shown} (${detail.file}) is written in a way ShipFR can't change by replacing one value, so it was not edited.`,
					{
						hint: `Write \`status: ${status.value}\` as a plain value in an editor; the problem below says what stops ShipFR.`,
						details: { file: detail.file, diagnostics: write.diagnostics },
					},
				);
		}
	});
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
