import {
	type Diagnostic,
	type Outcome,
	type ProjectDetail,
	WORKFLOW_PRESETS,
	type WorkflowDefinition,
	type WorkflowPreset,
	type WorkflowState,
	type WorkflowView,
} from "@shipfr/contracts";
import { sortDiagnostics } from "./frontmatter-rules.ts";
import { refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import type { ContentReader } from "./ports.ts";
import { DESCRIPTOR_FILE } from "./project-view.ts";
import { validateWorkflow } from "./validate-workflow.ts";

const WORKFLOWS_FOLDER = ".shipfr/workflows";
/** `<name>.md`: a lowercase letter, then lowercase letters, digits and hyphens, the name at most 64 characters. */
const FILE_VALUE = /^[a-z][a-z0-9-]{0,63}\.md$/;

/** A project's workflow as ShipFR reads it now: a preset, a valid file, or why neither (ADR 0012). */
export interface ProjectWorkflow {
	/** The descriptor's `workflow` value when it is a string; null when omitted or null. */
	readonly setting: string | null;
	readonly source: "preset" | "file" | null;
	/** Relative to the project root; null for a preset or a value that names no file. */
	readonly file: string | null;
	readonly revision: string | null;
	readonly descriptorRevision: string | null;
	/** Null while invalid: issue writes are refused (`workflow.invalid`) and statuses are checked only for form. */
	readonly definition: WorkflowDefinition | null;
	readonly diagnostics: readonly Diagnostic[];
	readonly body: string | null;
}

/** The workflow the project's descriptor names now, read again from the registered checkout (ADR 0008). */
export async function readWorkflow(
	content: ContentReader,
	project: Pick<ProjectDetail, "path">,
): Promise<ProjectWorkflow> {
	const read = await content.readDescriptor(project.path);
	if (read.kind !== "read" || !read.source.ok) {
		// The project itself can't be read; its own diagnostics say so, and nothing is written to it.
		return resolveWorkflow(content, project, undefined, null, undefined);
	}
	const { source } = read;
	return resolveWorkflow(
		content,
		project,
		source.data.workflow,
		source.revision,
		source.keyLines.get("workflow"),
	);
}

/** What a `workflow` value names: a preset, a valid file, or an invalid workflow with the reasons. */
export async function resolveWorkflow(
	content: ContentReader,
	project: Pick<ProjectDetail, "path">,
	value: unknown,
	descriptorRevision: string | null,
	line?: number,
): Promise<ProjectWorkflow> {
	const setting = typeof value === "string" ? value : null;
	const base = {
		setting,
		descriptorRevision,
		revision: null,
		body: null,
	};
	const invalid = (
		message: string,
		rest: Partial<ProjectWorkflow> = {},
		before: readonly Diagnostic[] = [],
	): ProjectWorkflow => ({
		...base,
		source: null,
		file: null,
		...rest,
		definition: null,
		// First the project's error, which points into the descriptor; then the workflow file's own, in file order.
		diagnostics: [
			{
				code: "workflow.invalid",
				severity: "error",
				message,
				key: "workflow",
				...(line === undefined ? {} : { line }),
			},
			...sortDiagnostics(before),
		],
	});

	if (value === undefined || value === null) {
		return {
			...base,
			source: "preset",
			file: null,
			definition: WORKFLOW_PRESETS.simple,
			diagnostics: [],
		};
	}
	if (typeof value !== "string") {
		return invalid(
			`\`workflow\` in ${DESCRIPTOR_FILE} must be simple, software or <name>.md; found ${Array.isArray(value) ? "a list" : typeof value === "object" ? "a mapping" : JSON.stringify(value)}. Issue writes are refused until it is fixed.`,
		);
	}
	if (Object.hasOwn(WORKFLOW_PRESETS, value)) {
		return {
			...base,
			source: "preset",
			file: null,
			definition: WORKFLOW_PRESETS[value as WorkflowPreset],
			diagnostics: [],
		};
	}
	if (!FILE_VALUE.test(value)) {
		return invalid(
			`\`workflow\` in ${DESCRIPTOR_FILE} is ${JSON.stringify(value)}, which names no preset or workflow file: use simple, software or <name>.md (a lowercase letter, then lowercase letters, digits and hyphens). Issue writes are refused until it is fixed.`,
		);
	}
	const file = `${WORKFLOWS_FOLDER}/${value}`;
	const read = await content.readWorkflowFile(project.path, value);
	if (read.kind === "missing") {
		return invalid(
			`\`workflow\` names ${file}, which doesn't exist. Issue writes are refused until it is there or \`workflow\` names another.`,
			{ source: "file", file },
		);
	}
	if (read.kind === "unreadable") {
		return invalid(
			`${file} can't be read: ${read.message}. Issue writes are refused until it can.`,
			{
				source: "file",
				file,
			},
		);
	}
	const { source } = read;
	if (!source.ok) {
		return invalid(
			`${file} can't be parsed, so the project's workflow is invalid. Issue writes are refused until it is fixed.`,
			{ source: "file", file, revision: source.revision },
			source.diagnostics,
		);
	}
	const checked = validateWorkflow(source);
	const rest = { source: "file" as const, file, revision: source.revision, body: source.body };
	if (checked.newerSchema) {
		return invalid(
			`${file} uses a newer schema than this ShipFR supports, so its states can't be read. Issue writes are refused until ShipFR is updated.`,
			rest,
			checked.diagnostics,
		);
	}
	if (checked.definition === null) {
		return invalid(
			`${file} has errors, so the project's workflow is invalid. Issue writes are refused until they are fixed.`,
			rest,
			checked.diagnostics,
		);
	}
	return { ...base, ...rest, definition: checked.definition, diagnostics: checked.diagnostics };
}

/** The workflow's states, in workflow order; none while it is invalid. */
export function statesOf(workflow: ProjectWorkflow): readonly WorkflowState[] {
	return workflow.definition?.states ?? [];
}

export function viewWorkflow(project: ProjectDetail, workflow: ProjectWorkflow): WorkflowView {
	const { definition } = workflow;
	return {
		project: refOf(project),
		workflow: workflow.setting,
		source: workflow.source,
		file: workflow.file,
		revision: workflow.revision,
		descriptor_revision: workflow.descriptorRevision,
		valid: definition !== null,
		name: definition?.name ?? null,
		description: definition?.description ?? null,
		states: definition?.states ?? [],
		definition_of_done: definition?.definition_of_done ?? [],
		diagnostics: workflow.diagnostics,
		body: workflow.body,
	};
}

/** Refuses an issue write while the project's workflow is invalid (ADR 0012); reads and descriptor writes go on. */
export function checkWorkflowValid(
	project: Pick<ProjectDetail, "key" | "path">,
	workflow: ProjectWorkflow,
): Outcome<WorkflowDefinition> {
	if (workflow.definition !== null) return success(workflow.definition);
	return failure(
		"workflow.invalid",
		`The workflow of ${project.key ?? project.path} is invalid, so ShipFR writes no issue until it is fixed.`,
		{
			hint: "Run `shipfr workflow validate` to see why; fix the file, or choose another with `shipfr workflow use simple`.",
			details: {
				workflow: workflow.setting,
				file: workflow.file,
				diagnostics: workflow.diagnostics,
			},
		},
	);
}

const normalize = (word: string): string =>
	word
		.trim()
		.toLowerCase()
		.replace(/[\s-]+/g, "_");

/** The state a word names, by slug or by label, in any case; undefined when it names none. */
export function findState(
	word: string,
	states: readonly WorkflowState[],
): WorkflowState | undefined {
	const wanted = normalize(word);
	return states.find((s) => s.slug === wanted || normalize(s.label) === wanted);
}

/**
 * One of the workflow's states by its slug or label, in any case, with spaces or hyphens for underscores. Anything
 * else is `invalid_input` listing the states (`details.states`).
 */
export function parseState(word: string, states: readonly WorkflowState[]): Outcome<string> {
	const state = findState(word, states);
	if (state !== undefined) return success(state.slug);
	const slugs = states.map((s) => s.slug).join(", ");
	const labels = states.map((s) => s.label).join(", ");
	return failure(
		"invalid_input",
		`"${word.trim()}" is not a status. Use one of ${slugs} (or ${labels}).`,
		{
			details: {
				status: word.trim(),
				allowed: states.map((s) => s.slug),
				states: states.map(({ slug, label }) => ({ slug, label })),
			},
		},
	);
}
