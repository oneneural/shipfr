import {
	type Diagnostic,
	WORKFLOW_CATEGORIES,
	WORKFLOW_GATES,
	type WorkflowCategory,
	type WorkflowDefinition,
	type WorkflowGate,
	type WorkflowState,
} from "@shipfr/contracts";
import {
	type FileRules,
	type FileValidation,
	hasError,
	locate,
	type ReadSource,
	sortDiagnostics,
	validateFrontmatter,
} from "./frontmatter-rules.ts";
import { extensions, isSingleLine, labels, singleLine, string } from "./values.ts";

/** A state's slug: a lowercase letter, then lowercase letters, digits and `_`, 1 to 32 characters (ADR 0012). */
const STATE_SLUG = /^[a-z][a-z0-9_]{0,31}$/;
const MAX_STATES = 32;
/** A state's keys (ADR 0012), exported, with `RESERVED` and `WORKFLOW_RULES`, for the spec's key tables' test. */
export const STATE_KEYS = new Set(["slug", "label", "category", "next", "requires"]);
/** Reserved for M4 at the top level and in a state: kept, not interpreted, not reported (ADR 0012). */
export const RESERVED = new Set(["checks", "approvals", "evidence"]);

/** The top-level keys of a workflow file (ADR 0012, Workflow files); `states` is checked state by state below. */
export const WORKFLOW_RULES: FileRules = {
	noun: "The workflow file",
	keys: {
		name: { required: true, check: singleLine },
		description: { required: false, check: string },
		states: {
			required: true,
			check: (value) =>
				Array.isArray(value)
					? value.length >= 1 && value.length <= MAX_STATES
						? null
						: { code: "validation.bad_value", expected: `a list of 1 to ${MAX_STATES} states` }
					: { code: "validation.wrong_type", expected: `a list of 1 to ${MAX_STATES} states` },
		},
		definition_of_done: { required: false, check: labels },
		extensions: { required: false, check: extensions },
	},
	reserved: RESERVED,
};

export interface WorkflowValidation extends FileValidation {
	/** The workflow the file defines; null when it has an error or a newer schema. */
	readonly definition: WorkflowDefinition | null;
}

/**
 * Checks every rule of ADR 0012's workflow files against a parsed `.shipfr/workflows/<name>.md`. The file is data:
 * a key that looks like a hook or a command is an unknown key like any other, kept and reported as a note, and
 * nothing it names is ever run, opened or fetched (SHIP-106).
 */
export function validateWorkflow(source: ReadSource): WorkflowValidation {
	const top = validateFrontmatter(source, WORKFLOW_RULES);
	const at = locate(source)("states");
	const found: Diagnostic[] = [];
	const add = (
		code: Diagnostic["code"],
		severity: Diagnostic["severity"],
		message: string,
	): void => {
		found.push({ code, severity, message, ...at });
	};

	const raw = source.data.states;
	const states: WorkflowState[] = [];
	if (Array.isArray(raw) && !top.brokenKeys.has("states")) {
		const slugs = raw.map((entry) =>
			isMapping(entry) && typeof entry.slug === "string" && STATE_SLUG.test(entry.slug)
				? entry.slug
				: null,
		);
		const known = new Set(slugs.filter((slug): slug is string => slug !== null && slug !== "any"));
		const seenSlugs = new Map<string, number>();
		const seenLabels = new Map<string, number>();
		raw.forEach((entry, index) => {
			const slug = slugs[index] ?? null;
			const name = `State ${index + 1}${slug === null ? "" : ` (\`${slug}\`)`}`;
			if (!isMapping(entry)) {
				add(
					"validation.wrong_type",
					"error",
					`${name} must be a mapping of slug, label, category and next.`,
				);
				return;
			}
			let ok = true;
			const problem = (code: Diagnostic["code"], message: string): void => {
				ok = false;
				add(code, "error", `${name}: ${message}`);
			};
			const missing = (key: string): boolean => {
				if (entry[key] !== undefined && entry[key] !== null) return false;
				problem("validation.missing_key", `\`${key}\` is required.`);
				return true;
			};

			if (!missing("slug")) {
				if (typeof entry.slug !== "string") {
					problem(
						"validation.wrong_type",
						`\`slug\` must be a string; found ${shown(entry.slug)}.`,
					);
				} else if (!STATE_SLUG.test(entry.slug) || entry.slug === "any") {
					problem(
						"validation.bad_value",
						`\`slug\` must be 1 to 32 characters: a lowercase letter, then lowercase letters, digits and _ (and not \`any\`); found ${shown(entry.slug)}.`,
					);
				} else {
					const first = seenSlugs.get(entry.slug);
					if (first !== undefined) {
						problem(
							"validation.bad_value",
							`the slug \`${entry.slug}\` is already used by state ${first}.`,
						);
					} else seenSlugs.set(entry.slug, index + 1);
				}
			}
			if (!missing("label")) {
				if (typeof entry.label !== "string") {
					problem(
						"validation.wrong_type",
						`\`label\` must be a string; found ${shown(entry.label)}.`,
					);
				} else if (!isSingleLine(entry.label)) {
					problem(
						"validation.bad_value",
						"`label` must be a non-empty string without line breaks.",
					);
				} else {
					const folded = entry.label.toLowerCase();
					const first = seenLabels.get(folded);
					if (first !== undefined) {
						problem(
							"validation.bad_value",
							`the label ${shown(entry.label)} is already used by state ${first} (labels are compared ignoring case).`,
						);
					} else seenLabels.set(folded, index + 1);
				}
			}
			if (!missing("category")) {
				if (typeof entry.category !== "string") {
					problem(
						"validation.wrong_type",
						`\`category\` must be one of ${WORKFLOW_CATEGORIES.join(", ")}; found ${shown(entry.category)}.`,
					);
				} else if (!(WORKFLOW_CATEGORIES as readonly string[]).includes(entry.category)) {
					problem(
						"validation.bad_value",
						`\`category\` must be one of ${WORKFLOW_CATEGORIES.join(", ")}; found ${shown(entry.category)}.`,
					);
				}
			}
			let next: "any" | string[] = [];
			if (!missing("next")) {
				const value = entry.next;
				if (value === "any") next = "any";
				else if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
					problem(
						"validation.wrong_type",
						`\`next\` must be \`any\` or a list of state slugs; found ${shown(value)}.`,
					);
				} else {
					next = value as string[];
					for (const target of next) {
						if (!known.has(target)) {
							problem(
								"validation.bad_value",
								`\`next\` names \`${target}\`, which is not a state of this workflow.`,
							);
						}
					}
				}
			}
			const requires: WorkflowGate[] = [];
			const gates = entry.requires;
			if (gates !== undefined && gates !== null) {
				if (!Array.isArray(gates) || !gates.every((gate) => typeof gate === "string")) {
					problem(
						"validation.wrong_type",
						`\`requires\` must be a list of gates (${WORKFLOW_GATES.join(", ")}); found ${shown(gates)}.`,
					);
				} else {
					for (const gate of gates as string[]) {
						if (!(WORKFLOW_GATES as readonly string[]).includes(gate)) {
							problem(
								"validation.bad_value",
								`\`requires\` names \`${gate}\`, which is not a gate: use ${WORKFLOW_GATES.join(", ")}.`,
							);
						} else if (requires.includes(gate as WorkflowGate)) {
							problem("validation.bad_value", `\`requires\` lists \`${gate}\` twice.`);
						} else requires.push(gate as WorkflowGate);
					}
				}
			}
			for (const key of Object.keys(entry)) {
				if (STATE_KEYS.has(key) || RESERVED.has(key)) continue;
				add(
					"metadata.unknown_key",
					"note",
					`${name}: \`${key}\` is not a ShipFR key; it is kept as written and nothing it names is ever run.`,
				);
			}
			if (ok) {
				states.push({
					slug: entry.slug as string,
					label: entry.label as string,
					category: entry.category as WorkflowCategory,
					order: index + 1,
					next,
					requires,
				});
			}
		});
		if (!raw.some((entry) => isMapping(entry) && entry.category === "done")) {
			add(
				"validation.bad_value",
				"error",
				"`states` must have at least one state in the `done` category, so ShipFR can tell when a prerequisite is finished.",
			);
		}
	}

	const diagnostics = sortDiagnostics([...top.diagnostics, ...found]);
	const valid = !hasError(diagnostics);
	const definition =
		valid && !top.newerSchema
			? {
					name: source.data.name as string,
					description: typeof source.data.description === "string" ? source.data.description : null,
					states,
					definition_of_done: (source.data.definition_of_done as string[] | undefined | null) ?? [],
				}
			: null;
	return { ...top, diagnostics, valid, definition };
}

function isMapping(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function shown(value: unknown): string {
	if (Array.isArray(value)) return "a list";
	if (typeof value === "object" && value !== null) return "a mapping";
	const text = JSON.stringify(value) ?? String(value);
	return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}
