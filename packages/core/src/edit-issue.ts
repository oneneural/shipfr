import type {
	EditIssueInput,
	Estimate,
	FieldChange,
	IssueDetail,
	IssueEdit,
	IssueStatus,
	IssueSummary,
	Outcome,
	ProjectDetail,
	TextField,
} from "@shipfr/contracts";
import { type AskedValues, nextLabels, parseAskedValues } from "./edit-values.ts";
import { fileNameId, summarizeIssue } from "./issue-view.ts";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import type { ContentStore, FieldEdit, ProjectLocks } from "./ports.ts";
import { DESCRIPTOR_FILE, viewProject } from "./project-view.ts";

/** A full revision, or `sha256:` and at least the first 12 hex digits of one, as `issue show` prints it. */
const REVISION = /^sha256:[0-9a-f]{12,64}$/i;
const FULL_REVISION_LENGTH = "sha256:".length + 64;

interface EditPorts {
	readonly content: ContentStore;
	readonly locks: ProjectLocks;
}

/**
 * Changes an issue's title, status, priority, assignee, labels, estimate, due date and body in one write (SHIP-25,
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
		const changes = changesOf(asked.value, detail);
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

		const body = changes.find((change) => change.field === "body");
		const write = await ports.content.editIssueFields(current.path, name, {
			fields: changes.flatMap(fieldEdit),
			...(body === undefined ? {} : { body: body.value }),
			expectedRevision: revision,
		});
		switch (write.kind) {
			case "written":
				return success(result(writtenChanges(changes, write.edited, write.body), write.revision));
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
				const problem = write.diagnostics.find((d) => d.key !== undefined);
				const hint = refusedHint(problem?.key, problem?.code);
				return failure(
					"edit.refused",
					`${shown} (${detail.file}) is written in a way ShipFR can't change by replacing one value, so it was not edited.`,
					{ hint, details: { file: detail.file, diagnostics: write.diagnostics } },
				);
			}
		}
	});
}

/**
 * The fields whose value would change, in `EDITABLE_FIELDS` order, compared with what core read under the lock:
 * text as strings, labels as ordered lists, the estimate by value and unit, the body as text.
 */
function changesOf(asked: AskedValues, detail: IssueDetail): FieldChange[] {
	const changes: FieldChange[] = [];
	const text = (field: TextField): void => {
		const value = asked.text.get(field);
		const previous = textValue(detail, field);
		if (value !== undefined && value !== previous) changes.push({ field, previous, value });
	};
	text("title");
	text("status");
	text("priority");
	text("assignee");
	if (asked.labels !== undefined) {
		const value = nextLabels(detail.labels, asked.labels);
		const same =
			value.length === detail.labels.length &&
			value.every((label, i) => label === detail.labels[i]);
		if (!same) changes.push({ field: "labels", previous: detail.labels, value });
	}
	if (asked.estimate !== undefined && !sameEstimate(asked.estimate, detail.estimate)) {
		changes.push({ field: "estimate", previous: detail.estimate, value: asked.estimate });
	}
	text("due");
	if (asked.body !== undefined && asked.body !== detail.body) {
		changes.push({ field: "body", previous: detail.body ?? "", value: asked.body });
	}
	return changes;
}

function textValue(detail: IssueDetail, field: TextField): string | null {
	switch (field) {
		case "title":
			return detail.title;
		case "status":
			return detail.status;
		case "priority":
			return detail.priority;
		case "assignee":
			return detail.assignee;
		case "due":
			return detail.due;
	}
}

function sameEstimate(a: Estimate | null, b: Estimate | null): boolean {
	return a === null || b === null ? a === b : a.value === b.value && a.unit === b.unit;
}

/** What the writer is asked to write for one change; the body goes separately. Dates are quoted where written new. */
function fieldEdit(change: FieldChange): FieldEdit[] {
	switch (change.field) {
		case "body":
			return [];
		case "labels":
			return [{ key: "labels", value: change.value.length === 0 ? null : change.value }];
		case "estimate":
			return [
				{
					key: "estimate",
					value:
						change.value === null ? null : { value: change.value.value, unit: change.value.unit },
				},
			];
		case "due":
			return [{ key: "due", value: change.value, quote: true }];
		default:
			return [{ key: change.field, value: change.value }];
	}
}

/**
 * The changes whose bytes the writer changed: a body that differs only in its line breaks is not one. The body's
 * new value is the text as written.
 */
function writtenChanges(
	changes: readonly FieldChange[],
	edited: readonly string[],
	body: string | null,
): FieldChange[] {
	return changes.flatMap((change): FieldChange[] => {
		if (change.field === "body") return body === null ? [] : [{ ...change, value: body }];
		return edited.includes(change.field) ? [change] : [];
	});
}

/** The summary with the changed values in place. */
function applied(summary: IssueSummary, changes: readonly FieldChange[]): IssueSummary {
	let next = summary;
	for (const change of changes) {
		switch (change.field) {
			case "title":
				next = { ...next, title: change.value };
				break;
			case "status":
				next = { ...next, status: change.value as IssueStatus };
				break;
			case "priority":
				next = { ...next, priority: change.value as IssueSummary["priority"] };
				break;
			case "assignee":
				next = { ...next, assignee: change.value };
				break;
			case "labels":
				next = { ...next, labels: change.value };
				break;
			default:
				break;
		}
	}
	return next;
}

/** What to do about a file the splice refused, by the refused key and why. */
function refusedHint(key: string | undefined, code: string | undefined): string {
	const below = "the problem below says what stops ShipFR.";
	if (key === undefined) return "The problem below says what stops ShipFR.";
	return code === "refused.value_comment"
		? `Move the comment out of \`${key}\` in an editor, or make the change there; ${below}`
		: `Write \`${key}\` as one plain value in an editor; ${below}`;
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
