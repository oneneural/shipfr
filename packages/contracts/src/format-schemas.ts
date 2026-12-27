import { CONTROL_KINDS, CONTROL_OUTCOMES, CONTROL_RUNNER_MAX } from "./control.ts";
import { DECISION_STATUSES } from "./docs.ts";
import { EPIC_STATUSES } from "./epic.ts";
import {
	EVIDENCE_CRITERIA_MAX,
	type EvidenceOutcome,
	type EvidenceProvenance,
} from "./evidence.ts";
import { EXECUTION_OUTCOMES } from "./execution.ts";
import { GIT_LINK_KINDS, GIT_LINK_PATHS_MAX, PULL_REQUEST_STATES } from "./git-link.ts";
import { BLOCKED_TYPES, ESTIMATE_UNITS, ISSUE_SORT_KEYS, PRIORITIES } from "./issue.ts";
import { SCHEMA_DRAFT, type SchemaNode } from "./json-schema.ts";
import { MILESTONE_STATUSES } from "./milestone.ts";
import { PROJECT_FILE_KINDS, type ProjectFileKind } from "./project-check.ts";
import { RELEASE_STATUSES } from "./release.ts";
import {
	REQUEST_OPTION_DESCRIPTION_MAX,
	REQUEST_OPTION_KEY_MAX,
	REQUEST_OPTION_LABEL_MAX,
	REQUEST_OPTIONS_MAX,
	REQUEST_OPTIONS_MIN,
	REQUEST_TITLE_MAX,
	REQUEST_TO_MAX,
	type RequestAnswerBy,
	type RequestKind,
	type ResolutionOutcome,
} from "./request.ts";
import type { ReviewDecision } from "./review.ts";
import { ISSUE_QUERY_FIELDS, VIEW_LAYOUTS } from "./view.ts";
import { WORKFLOW_CATEGORIES, WORKFLOW_GATES } from "./workflow.ts";

/**
 * The JSON Schemas of ShipFR project format 1 (ADR 0037, SHIP-365.4): one per file kind, for a file's frontmatter read
 * as JSON data (YAML's core schema maps onto JSON's types; a timestamp or a date is a string). Each is Draft 2020-12
 * with `$id` `urn:shipfr:format:1:<kind>`, a name never fetched, and is written to `docs/format/schemas/` by
 * `pnpm docs:schemas`; a test keeps the files equal to these constants.
 *
 * A schema is a necessary check: a file that fails it is invalid, and one that passes may still break a rule that
 * compares files, a status against its workflow, or a body rule, which the spec's prose gives. So the rules are:
 * - every key a ShipFR read reports an error for is constrained as the read judges it, a null optional key being the
 *   same as an omitted one;
 * - a key whose every problem is only a warning (a descriptor's `documentation` and `repositories`, a `rank`,
 *   an execution's runner keys, a document's record keys) has a description of the shape a writer gives it, and no
 *   constraint, so a file ShipFR accepts never fails its schema;
 * - an object is open to unknown keys, which format 1 keeps, but the import config's, which ShipFR refuses.
 */

/** The format the schemas are of: `schema_version: 1`. A later format gets its own schemas beside these. */
const FORMAT = 1;

/** The `$id` of a kind's schema. */
export function formatSchemaId(kind: ProjectFileKind): string {
	return `urn:shipfr:format:${FORMAT}:${kind}`;
}

/** Every member of a union of strings, checked complete by the compiler. */
function all<T extends string>(members: Readonly<Record<T, true>>): readonly T[] {
	return Object.keys(members) as T[];
}

const REVIEW_DECISIONS = all<ReviewDecision>({
	approved: true,
	changes_requested: true,
	override: true,
	reopened: true,
});
const EVIDENCE_OUTCOMES = all<EvidenceOutcome>({ passed: true, failed: true });
const PROVENANCES = all<EvidenceProvenance>({ self_reported: true, observed: true });
const REQUEST_KINDS = all<RequestKind>({ question: true, decision: true });
const ANSWER_BY = all<RequestAnswerBy>({ person: true, anyone: true });
const RESOLUTION_OUTCOMES = all<ResolutionOutcome>({ answered: true, withdrawn: true });

// Pattern parts. JSON Schema patterns are ECMA-262 regular expressions with Unicode, and match anywhere: each is anchored.

/** A real calendar date, `YYYY-MM-DD`: each month's days, and 29 February in a leap year only. */
const DAY =
	"(?:[0-9]{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12][0-9]|3[01])|(?:0[469]|11)-(?:0[1-9]|[12][0-9]|30)|02-(?:0[1-9]|1[0-9]|2[0-8]))|(?:[0-9]{2}(?:0[48]|[2468][048]|[13579][26])|(?:[02468][048]|[13579][26])00)-02-29)";
/** An issue's readable ID: the project key, `-` and a number, then `.` and a number for each child level. */
const ISSUE_ID = "[A-Z][A-Z0-9]{1,9}-[1-9][0-9]*(?:\\.[1-9][0-9]*)*";
/** What a line break is to a single-line value. */
const BREAKS = "\\n\\r\\u0085\\u2028\\u2029";
/** One line with something on it but white space. */
const LINE = `^[^${BREAKS}]*[^\\s\\u0085][^${BREAKS}]*$`;
const NUMBER = "[1-9][0-9]*";

const SAFE_INTEGER_MAX = 9007199254740991;

/** The definitions the schemas share; each schema carries the ones it uses. */
const DEFS = {
	schema_version: {
		description:
			"the format's version, the integer 1; a file with a later one is read as far as format 1 reads it",
		type: "integer",
		minimum: 1,
	},
	uid: {
		description: "a UUID in lowercase canonical form (8-4-4-4-12 hexadecimal digits)",
		type: "string",
		pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
	},
	timestamp: {
		description:
			"an RFC 3339 timestamp in UTC ending in Z, with a real date and time, such as 2026-11-29T10:05:00Z",
		type: "string",
		pattern: `^${DAY}T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\\.[0-9]+)?Z$`,
	},
	date: {
		description: "a real calendar date, such as 2026-12-15",
		type: "string",
		pattern: `^${DAY}$`,
	},
	line: {
		description: "a non-empty string without line breaks",
		type: "string",
		pattern: LINE,
	},
	text: { description: "a string", type: "string" },
	extensions: {
		description:
			"third-party data, by namespace: lowercase letters, digits, hyphens and dots, starting with a letter; shipfr is reserved",
		type: "object",
		propertyNames: { type: "string", pattern: "^(?!shipfr$)[a-z][a-z0-9.-]*$" },
	},
	agent: {
		description:
			"an agent profile name: a lowercase letter, then up to 31 lowercase letters, digits and hyphens",
		type: "string",
		pattern: "^[a-z][a-z0-9-]{0,31}$",
	},
	sha256: {
		description: "sha256: and 64 lowercase hexadecimal digits",
		type: "string",
		pattern: "^sha256:[0-9a-f]{64}$",
	},
	seal: {
		description: "hmac-sha256: and 64 lowercase hexadecimal digits",
		type: "string",
		pattern: "^hmac-sha256:[0-9a-f]{64}$",
	},
	commit: {
		description: "a commit ID: 7 to 64 lowercase hexadecimal digits",
		type: "string",
		pattern: "^[0-9a-f]{7,64}$",
	},
	repository: {
		description:
			"a repository key: 2 to 32 characters, a lowercase letter, then lowercase letters, digits and hyphens",
		type: "string",
		pattern: "^[a-z][a-z0-9-]{1,31}$",
	},
	execution_id: {
		description: "an execution's ID: an issue's ID, -e and a number, such as ATL-44-e1",
		type: "string",
		pattern: `^${ISSUE_ID}-e${NUMBER}$`,
	},
	link_entry: {
		description:
			"an issue's UID in this project, or a mapping of project_uid and issue_uid for another project's issue",
		anyOf: [
			{ $ref: "#/$defs/uid" },
			{
				type: "object",
				required: ["project_uid", "issue_uid"],
				properties: { project_uid: { $ref: "#/$defs/uid" }, issue_uid: { $ref: "#/$defs/uid" } },
				additionalProperties: false,
			},
		],
	},
	branch: {
		description:
			"a branch's short name as Git takes it: at most 255 characters, no space, control character or ~ ^ : ? * [ \\, no .., @{ or //, not @, not starting with - or /, not ending with / or ., no part starting with . or ending with .lock, and not starting with refs/",
		type: "string",
		maxLength: 255,
		pattern:
			"^(?!refs/)(?!-)(?!@$)(?!/)(?![\\s\\S]*(?:\\.\\.|@\\{|//))(?![\\s\\S]*[/.]$)(?!(?:[\\s\\S]*/)?\\.)(?![\\s\\S]*\\.lock(?:/|$))[^\\u0000-\\u0020\\u007f~^:?*\\[\\\\]+$",
	},
	path: {
		description:
			"a path relative to the repository's root with / separators: at most 1024 characters, no line break or NUL, no empty, . or .. part, not starting with / or a drive letter, no backslash",
		type: "string",
		maxLength: 1024,
		pattern:
			"^(?!/)(?![A-Za-z]:)(?![^\\n\\r]*\\\\)(?!(?:[^\\n\\r]*/)?\\.{0,2}(?:/|$))(?![^\\n\\r]*//)[^\\n\\r\\u0000]+$",
	},
	query_value: {
		description: "a value, or a list of values, each a string or a number",
		anyOf: [
			{ type: "string" },
			{ type: "number" },
			{ type: "array", items: { anyOf: [{ type: "string" }, { type: "number" }] } },
		],
	},
	state: {
		description: "a workflow state: slug, label, category and next, and optionally requires",
		type: "object",
		required: ["slug", "label", "category", "next"],
		properties: {
			slug: { $ref: "#/$defs/slug" },
			label: { $ref: "#/$defs/line" },
			category: { enum: [...WORKFLOW_CATEGORIES] },
			next: {
				description: "any, or a list of the slugs of this workflow's states",
				anyOf: [{ const: "any" }, { type: "array", items: { $ref: "#/$defs/slug" } }],
			},
			requires: {
				anyOf: [
					{ type: "null" },
					{ type: "array", items: { enum: [...WORKFLOW_GATES] }, uniqueItems: true },
				],
			},
		},
	},
	slug: {
		description:
			"a state's slug: 1 to 32 characters, a lowercase letter, then lowercase letters, digits and _, and not any",
		type: "string",
		pattern: "^(?!any$)[a-z][a-z0-9_]{0,31}$",
	},
	option: {
		description: `a decision's option: key, label, and an optional description`,
		type: "object",
		required: ["key", "label"],
		properties: {
			key: { $ref: "#/$defs/option_key" },
			label: lineOf(REQUEST_OPTION_LABEL_MAX),
			description: { anyOf: [{ type: "null" }, lineOf(REQUEST_OPTION_DESCRIPTION_MAX)] },
		},
		additionalProperties: false,
	},
	option_key: {
		description: `an option's key: 1 to ${REQUEST_OPTION_KEY_MAX} characters, a lowercase letter or digit, then lowercase letters, digits and hyphens`,
		type: "string",
		pattern: `^[a-z0-9][a-z0-9-]{0,${REQUEST_OPTION_KEY_MAX - 1}}$`,
	},
} as const satisfies Readonly<Record<string, SchemaNode>>;

type DefName = keyof typeof DEFS;

/** A key whose every problem is a warning: described, never constrained. */
const WARNED = (shape: string): SchemaNode => ({ description: shape });

/** A key kept and not interpreted in format 1. */
const RESERVED: SchemaNode = { description: "reserved: kept as written and not interpreted" };

function ref(name: DefName): SchemaNode {
	return { $ref: `#/$defs/${name}` };
}

/** An optional key: null is the same as leaving it out. */
function optional(node: SchemaNode): SchemaNode {
	return { anyOf: [{ type: "null" }, node] };
}

function lineOf(max: number): SchemaNode {
	return {
		description: `one line of 1 to ${max} characters`,
		type: "string",
		maxLength: max,
		pattern: LINE,
	};
}

function idOf(description: string, pattern: string): SchemaNode {
	return { description, type: "string", pattern: `^${pattern}$` };
}

function oneOfValues(values: readonly string[]): SchemaNode {
	return { enum: [...values] };
}

/** `then` when `key` is one of `values`. */
function when(key: string, values: readonly string[], then: SchemaNode): SchemaNode {
	return {
		if: {
			required: [key],
			properties: {
				[key]: values.length === 1 ? { const: values[0] ?? "" } : { enum: [...values] },
			},
		},
		then,
	};
}

/** `then` when `key` is given (neither omitted nor null). */
function whenGiven(key: string, then: SchemaNode): SchemaNode {
	return { if: { required: [key], properties: { [key]: { not: { type: "null" } } } }, then };
}

/** A key that must be given, not null. */
function given(key: string, node: SchemaNode): SchemaNode {
	return { required: [key], properties: { [key]: node } };
}

/** A key the import config takes only from some readers. */
function absent(why: string): SchemaNode {
	return { description: `absent: ${why}`, not: {} };
}

/** The keys every record of an issue shares: its identity, the issue, and who wrote it. */
function issueRecord(
	id: SchemaNode,
	keys: Readonly<Record<string, SchemaNode>>,
): Record<string, SchemaNode> {
	return {
		uid: ref("uid"),
		id,
		project_uid: ref("uid"),
		issue_uid: ref("uid"),
		...keys,
	};
}

/** Who made a record, as every record of an issue says it. */
const AUTHOR: Readonly<Record<string, SchemaNode>> = {
	actor: ref("line"),
	agent: optional(ref("agent")),
	via: ref("line"),
	session: optional(ref("uid")),
	created_at: ref("timestamp"),
};
const AUTHOR_REQUIRED = ["actor", "via", "created_at"] as const;

/** A planning record's shared keys (ADR 0031). */
function planning(prefix: string, statuses: readonly string[]): Record<string, SchemaNode> {
	return {
		uid: ref("uid"),
		id: idOf(
			`${prefix}- and a positive number without leading zeros, such as ${prefix}-1`,
			`${prefix}-${NUMBER}`,
		),
		project_uid: ref("uid"),
		title: ref("line"),
		status: oneOfValues(statuses),
		created_at: optional(ref("timestamp")),
		due: optional(ref("date")),
		extensions: optional(ref("extensions")),
	};
}

interface Kind {
	readonly description: string;
	readonly required: readonly string[];
	readonly properties: Readonly<Record<string, SchemaNode>>;
	readonly more?: SchemaNode;
	/** Documents have no `schema_version`. */
	readonly versioned?: false;
}

const ISSUE_FILES = (folder: string, kind: string): string =>
	`A ${kind} file, .shipfr/${folder}/<id>.md, named by its ID.`;

const KINDS: Readonly<Record<ProjectFileKind, Kind>> = {
	project: {
		description: "The project descriptor, .shipfr/project.md.",
		required: ["uid", "key", "name"],
		properties: {
			uid: ref("uid"),
			key: idOf(
				"2 to 10 characters: an uppercase letter, then uppercase letters or digits, such as ATL",
				"[A-Z][A-Z0-9]{1,9}",
			),
			name: ref("line"),
			description: optional(ref("text")),
			created_at: optional(ref("timestamp")),
			extensions: optional(ref("extensions")),
			documentation: WARNED(
				"the documentation mounts: a list of mappings, each a key (a lowercase letter, then lowercase letters, digits and hyphens), a path inside the project, and optionally editable, exclude and landing; a problem is a warning (documentation.invalid_mount) and the mount is skipped",
			),
			repositories: WARNED(
				"the repositories: a list of mappings, each a key (a repository key), and optionally a normalized remote such as github.com/acme/atlas and a path_base; a problem is a warning (repositories.invalid) and the item is skipped",
			),
			forked_from: optional({
				description:
					"the projects this one was forked from, newest first: each the uid it was forked from and when",
				type: "array",
				items: {
					type: "object",
					required: ["uid", "at"],
					properties: { uid: ref("uid"), at: ref("timestamp") },
				},
			}),
			workflow: RESERVED,
			path_base: RESERVED,
			aliases: RESERVED,
		},
	},
	issue: {
		description: "An issue file, .shipfr/issues/<id>-<slug>.md.",
		required: ["uid", "id", "project_uid", "title", "status", "created_at"],
		properties: {
			uid: ref("uid"),
			id: idOf(
				"a project key, a hyphen and a number, then . and a number for each child level, without leading zeros, such as ATL-42 or ATL-42.1",
				ISSUE_ID,
			),
			project_uid: ref("uid"),
			title: ref("line"),
			status: {
				description:
					"a state's slug of the project's workflow: a lowercase letter, then up to 31 lowercase letters, digits and _",
				type: "string",
				pattern: "^[a-z][a-z0-9_]{0,31}$",
			},
			created_at: ref("timestamp"),
			type: optional(
				idOf(
					"1 to 32 characters: a lowercase letter, then lowercase letters, digits and hyphens, such as feature",
					"[a-z][a-z0-9-]{0,31}",
				),
			),
			parent_uid: optional(ref("uid")),
			milestone_uid: optional(ref("uid")),
			epic_uid: optional(ref("uid")),
			cycle_uid: optional(ref("uid")),
			release_uid: optional(ref("uid")),
			blocked: optional({ type: "boolean" }),
			blocked_type: optional(oneOfValues(BLOCKED_TYPES)),
			blocked_reason: optional(ref("text")),
			blocked_owner: optional(ref("line")),
			blocked_next_action: optional(ref("line")),
			priority: optional(oneOfValues(PRIORITIES)),
			assignee: optional(ref("line")),
			delegate: optional(ref("agent")),
			labels: optional({ type: "array", items: ref("line") }),
			estimate: optional({
				description: `a positive value and its unit, one of ${ESTIMATE_UNITS.join(", ")}`,
				type: "object",
				required: ["value", "unit"],
				properties: {
					value: { type: "number", exclusiveMinimum: 0, maximum: Number.MAX_VALUE },
					unit: oneOfValues(ESTIMATE_UNITS),
				},
				additionalProperties: false,
			}),
			due: optional(ref("date")),
			blocked_by: optional({ type: "array", items: ref("link_entry") }),
			related: optional({ type: "array", items: ref("link_entry") }),
			duplicate_of: optional(ref("link_entry")),
			documents: optional({
				description: "document paths; one that names no document is a warning",
				type: "array",
				items: ref("text"),
			}),
			extensions: optional(ref("extensions")),
			rank: WARNED(
				"the issue's place in a manual order: a string of digits and letters a reader sorts by; a bad one is a warning (rank.invalid)",
			),
			updated_at: RESERVED,
			aliases: RESERVED,
		},
	},
	workflow: {
		description: "A workflow file, .shipfr/workflows/<name>.md.",
		required: ["name", "states"],
		properties: {
			name: ref("line"),
			description: optional(ref("text")),
			states: {
				description: "a list of 1 to 32 states, at least one of them in the done category",
				type: "array",
				minItems: 1,
				maxItems: 32,
				contains: {
					description: "a state in the done category",
					type: "object",
					required: ["category"],
					properties: { category: { const: "done" } },
				},
				items: ref("state"),
			},
			definition_of_done: optional({ type: "array", items: ref("line") }),
			extensions: optional(ref("extensions")),
			checks: RESERVED,
			approvals: RESERVED,
			evidence: RESERVED,
		},
	},
	milestone: {
		description: "A milestone file, .shipfr/milestones/m-<n>-<slug>.md.",
		required: ["uid", "id", "project_uid", "title", "status"],
		properties: {
			...planning("m", MILESTONE_STATUSES),
			id: idOf(
				"m- and a number without leading zeros, in lowercase, such as m-0 or m-6",
				"m-(?:0|[1-9][0-9]*)",
			),
			rank: WARNED(
				"the milestone's place in the project's order of milestones, as an issue's rank is among its issues; a bad one is a warning (rank.invalid)",
			),
		},
	},
	epic: {
		description: "An epic file, .shipfr/epics/epic-<n>-<slug>.md.",
		required: ["uid", "id", "project_uid", "title", "status"],
		properties: planning("epic", EPIC_STATUSES),
	},
	cycle: {
		description: "A cycle file, .shipfr/cycles/cycle-<n>[-<slug>].md.",
		required: ["uid", "id", "project_uid", "starts", "ends"],
		properties: (() => {
			const { status: _status, due: _due, ...keys } = planning("cycle", []);
			return {
				...keys,
				title: optional(ref("line")),
				starts: ref("date"),
				ends: ref("date"),
			};
		})(),
	},
	release: {
		description: "A release file, .shipfr/releases/release-<n>-<version>.md.",
		required: ["uid", "id", "project_uid", "status", "version"],
		properties: {
			...planning("release", RELEASE_STATUSES),
			title: optional(ref("line")),
			version: ref("line"),
			released_at: optional(ref("timestamp")),
			source: optional({
				description:
					"where it shipped from: repository (a key of the descriptor's repositories) and commit (a full commit hash), and nothing else",
				type: "object",
				required: ["repository", "commit"],
				properties: {
					repository: ref("repository"),
					commit: {
						type: "string",
						pattern: "^(?:[0-9a-f]{40}|[0-9a-f]{64})$",
					},
				},
				additionalProperties: false,
			}),
			tag: optional({
				description: "a Git tag name, without spaces",
				type: "string",
				pattern: "^[^\\s\\u0085]+$",
			}),
			url: optional({
				description: "a URL with its scheme, such as https://example.com/releases/1.0",
				type: "string",
				pattern: "^[A-Za-z][A-Za-z0-9+.-]*:[^\\s\\u0085]+$",
			}),
			shipped: optional({
				description: "the UIDs of the issues it shipped",
				type: "array",
				items: ref("uid"),
			}),
			rolled_back_at: optional(ref("timestamp")),
			rollback_reason: optional(ref("line")),
		},
	},
	view: {
		description: "A saved view file, .shipfr/views/view-<n>-<slug>.md.",
		required: ["uid", "id", "project_uid", "name"],
		properties: (() => {
			const { title: _title, status: _status, due: _due, ...keys } = planning("view", []);
			return {
				...keys,
				name: ref("line"),
				query: optional({
					description:
						"issue list filters; a key ShipFR doesn't know is a warning (view.unknown_query_key)",
					type: "object",
					properties: Object.fromEntries(
						ISSUE_QUERY_FIELDS.map((field) => [
							field,
							field === "blocked" || field === "claimed"
								? optional({ type: "boolean" })
								: optional(ref("query_value")),
						]),
					),
				}),
				sort: optional(oneOfValues(ISSUE_SORT_KEYS)),
				direction: optional(oneOfValues(["asc", "desc"])),
				layout: optional(oneOfValues(VIEW_LAYOUTS)),
			};
		})(),
	},
	comment: {
		description: ISSUE_FILES("comments", "comment"),
		required: ["uid", "id", "project_uid", "issue_uid", ...AUTHOR_REQUIRED],
		properties: {
			...issueRecord(
				idOf("an issue's ID, -c and a number, such as ATL-44-c1", `${ISSUE_ID}-c${NUMBER}`),
				{},
			),
			...AUTHOR,
			reply_to: optional(ref("uid")),
			extensions: optional(ref("extensions")),
		},
	},
	review: {
		description: ISSUE_FILES("reviews", "review"),
		required: [
			"uid",
			"id",
			"project_uid",
			"issue_uid",
			"decision",
			"plan_revision",
			...AUTHOR_REQUIRED,
		],
		properties: {
			...issueRecord(
				idOf("an issue's ID, -r and a number, such as ATL-44-r1", `${ISSUE_ID}-r${NUMBER}`),
				{
					decision: oneOfValues(REVIEW_DECISIONS),
					plan_revision: {
						description: "the plan's revision, or null when the issue had no plan",
						anyOf: [{ type: "null" }, ref("sha256")],
					},
					move: optional({
						description: "a mapping of from and to, each a state's slug",
						type: "object",
						required: ["from", "to"],
						properties: { from: ref("text"), to: ref("text") },
						additionalProperties: false,
					}),
					refused: optional({
						description: "what an override refused: a list of mappings of code and message",
						type: "array",
						items: {
							type: "object",
							required: ["code", "message"],
							properties: { code: ref("text"), message: ref("text") },
						},
					}),
					reason: optional({ description: "a non-empty string", type: "string", pattern: "\\S" }),
				},
			),
			...AUTHOR,
			seal: optional(ref("seal")),
			extensions: optional(ref("extensions")),
		},
		more: {
			allOf: [
				when("decision", ["approved", "changes_requested"], {
					description: "a review of the plan names its revision, and only a person makes it",
					properties: {
						plan_revision: ref("sha256"),
						via: { enum: ["web", "terminal"] },
					},
				}),
				when("decision", ["changes_requested", "override"], given("reason", ref("text"))),
				when("decision", ["override", "reopened"], given("move", { type: "object" })),
				when("decision", ["override"], given("refused", { type: "array", minItems: 1 })),
			],
		},
	},
	evidence: {
		description: ISSUE_FILES("evidence", "evidence"),
		required: [
			"uid",
			"id",
			"project_uid",
			"issue_uid",
			"criteria",
			"plan_revision",
			"outcome",
			"provenance",
			"source",
			...AUTHOR_REQUIRED,
		],
		properties: {
			...issueRecord(
				idOf("an issue's ID, -ev and a number, such as ATL-44-ev1", `${ISSUE_ID}-ev${NUMBER}`),
				{
					criteria: {
						description: `1 to ${EVIDENCE_CRITERIA_MAX} criteria, each an id (AC-<n>, each once) and text_sha256`,
						type: "array",
						minItems: 1,
						maxItems: EVIDENCE_CRITERIA_MAX,
						items: {
							type: "object",
							required: ["id", "text_sha256"],
							properties: {
								id: idOf("AC- and a number, such as AC-1", `AC-${NUMBER}`),
								text_sha256: ref("sha256"),
							},
							additionalProperties: false,
						},
					},
					plan_revision: {
						description: "the plan's revision, or null when the issue had no plan",
						anyOf: [{ type: "null" }, ref("sha256")],
					},
					outcome: oneOfValues(EVIDENCE_OUTCOMES),
					provenance: oneOfValues(PROVENANCES),
					source: {
						description: "what produced it: a non-empty string without line breaks",
						type: "string",
						pattern: "^[^\\r\\n]*\\S[^\\r\\n]*$",
					},
					artifact: optional({
						description:
							"a path relative to the project root (no leading /, no empty or .. part, no backslash) or an http or https URL, without surrounding white space",
						type: "string",
						pattern:
							"^(?!\\s)(?![\\s\\S]*\\s$)(?:[hH][tT][tT][pP][sS]?://[^\\r\\n]+|(?![A-Za-z][A-Za-z0-9+.-]*:)(?!/)(?![^\\r\\n]*\\\\)(?!(?:[^\\r\\n]*/)?(?:\\.\\.)?(?:/|$))(?![^\\r\\n]*//)[^\\r\\n]+)$",
					}),
					artifact_sha256: optional(ref("sha256")),
					execution: optional(ref("execution_id")),
					commit: optional(ref("commit")),
				},
			),
			...AUTHOR,
			extensions: optional(ref("extensions")),
		},
	},
	"git-link": {
		description: ISSUE_FILES("git-links", "Git link"),
		required: ["uid", "id", "project_uid", "issue_uid", "kind", "source", ...AUTHOR_REQUIRED],
		properties: {
			...issueRecord(
				idOf("an issue's ID, -g and a number, such as ATL-44-g1", `${ISSUE_ID}-g${NUMBER}`),
				{
					kind: oneOfValues(GIT_LINK_KINDS),
					repository: optional(ref("repository")),
					remote: optional({
						description: "a normalized remote: host and path, such as github.com/acme/atlas",
						type: "string",
						pattern:
							"^(?![\\s\\S]*\\.[gG][iI][tT]$)[a-z0-9][a-z0-9.-]*(?:/(?!\\.\\.?(?:/|$))[^/\\s\\\\]+)+$",
					}),
					branch: optional(ref("branch")),
					head: optional(ref("commit")),
					base: optional(ref("branch")),
					commit: optional(ref("commit")),
					subject: optional(ref("line")),
					url: optional({
						description:
							"a pull request's https URL as ShipFR writes it: a lowercase host and a path, no user, query, fragment or trailing /",
						type: "string",
						maxLength: 2048,
						pattern: "^https://[^/?#@\\s\\\\A-Z]+/[^?#\\s\\\\]*[^?#\\s\\\\/]$",
					}),
					number: optional({ type: "integer", minimum: 1, maximum: SAFE_INTEGER_MAX }),
					state: optional(oneOfValues(PULL_REQUEST_STATES)),
					merge_commit: optional(ref("commit")),
					paths: optional({
						description: `at most ${GIT_LINK_PATHS_MAX} changed paths`,
						type: "array",
						maxItems: GIT_LINK_PATHS_MAX,
						items: ref("path"),
					}),
					paths_truncated: optional({ type: "integer", minimum: 0, maximum: SAFE_INTEGER_MAX }),
					removed: optional({ type: "boolean" }),
					source: oneOfValues(["told", "checkout"]),
				},
			),
			...AUTHOR,
			extensions: optional(ref("extensions")),
		},
		more: {
			allOf: [
				when("kind", ["branch"], given("branch", ref("text"))),
				when("kind", ["commit"], given("commit", ref("text"))),
				when("kind", ["pull_request"], given("url", ref("text"))),
			],
		},
	},
	request: {
		description: ISSUE_FILES("requests", "request"),
		required: [
			"uid",
			"id",
			"project_uid",
			"issue_uid",
			"kind",
			"title",
			"answer_by",
			...AUTHOR_REQUIRED,
		],
		properties: {
			...issueRecord(
				idOf("an issue's ID, -q and a number, such as ATL-44-q1", `${ISSUE_ID}-q${NUMBER}`),
				{
					kind: oneOfValues(REQUEST_KINDS),
					title: lineOf(REQUEST_TITLE_MAX),
					options: optional({
						description: `a decision's ${REQUEST_OPTIONS_MIN} to ${REQUEST_OPTIONS_MAX} options, their keys unique; none for a question`,
						type: "array",
						anyOf: [
							{ type: "array", maxItems: 0 },
							{ type: "array", minItems: REQUEST_OPTIONS_MIN, maxItems: REQUEST_OPTIONS_MAX },
						],
						items: ref("option"),
					}),
					answer_by: oneOfValues(ANSWER_BY),
					to: optional(lineOf(REQUEST_TO_MAX)),
					execution: optional(ref("execution_id")),
				},
			),
			...AUTHOR,
			extensions: optional(ref("extensions")),
		},
		more: {
			allOf: [
				when("kind", ["decision"], given("options", { type: "array", minItems: 1 })),
				when("kind", ["question"], {
					description: "a question has no options: it is answered in text",
					properties: { options: { anyOf: [{ type: "null" }, { type: "array", maxItems: 0 }] } },
				}),
			],
		},
	},
	"request-resolution": {
		description: "A request's resolution, .shipfr/requests/<request id>-resolution.md.",
		required: [
			"uid",
			"id",
			"project_uid",
			"issue_uid",
			"request_uid",
			"request_revision",
			"outcome",
			...AUTHOR_REQUIRED,
		],
		properties: {
			...issueRecord(
				idOf(
					"a request's ID and -resolution, such as ATL-44-q1-resolution",
					`${ISSUE_ID}-q${NUMBER}-resolution`,
				),
				{
					request_uid: ref("uid"),
					request_revision: ref("sha256"),
					outcome: oneOfValues(RESOLUTION_OUTCOMES),
					option: optional(ref("option_key")),
				},
			),
			...AUTHOR,
			seal: optional(ref("seal")),
			extensions: optional(ref("extensions")),
		},
		more: when("outcome", ["withdrawn"], {
			description: "a withdrawal names no option",
			properties: { option: { type: "null" } },
		}),
	},
	control: {
		description: "A control on an execution, .shipfr/controls/<execution id>-c<n>.md.",
		required: [
			"uid",
			"id",
			"project_uid",
			"issue_uid",
			"execution_uid",
			"kind",
			...AUTHOR_REQUIRED,
		],
		properties: {
			...issueRecord(
				idOf(
					"an execution's ID, -c and a number, such as ATL-44-e1-c1",
					`${ISSUE_ID}-e${NUMBER}-c${NUMBER}`,
				),
				{ execution_uid: ref("uid"), kind: oneOfValues(CONTROL_KINDS) },
			),
			...AUTHOR,
			seal: optional(ref("seal")),
			extensions: optional(ref("extensions")),
		},
	},
	"control-ack": {
		description: "A control's acknowledgement, .shipfr/controls/<control id>-ack.md.",
		required: [
			"uid",
			"id",
			"project_uid",
			"issue_uid",
			"control_uid",
			"outcome",
			...AUTHOR_REQUIRED,
		],
		properties: {
			...issueRecord(
				idOf(
					"a control's ID and -ack, such as ATL-44-e1-c1-ack",
					`${ISSUE_ID}-e${NUMBER}-c${NUMBER}-ack`,
				),
				{
					control_uid: ref("uid"),
					outcome: oneOfValues(CONTROL_OUTCOMES),
					runner: optional(lineOf(CONTROL_RUNNER_MAX)),
				},
			),
			...AUTHOR,
			seal: optional(ref("seal")),
			extensions: optional(ref("extensions")),
		},
	},
	execution: {
		description: "An execution, one attempt at an issue, .shipfr/executions/<issue id>-e<n>.md.",
		required: ["uid", "id", "project_uid", "issue_uid", "actor", "via", "generation", "started_at"],
		properties: {
			...issueRecord(
				idOf("an issue's ID, -e and a number, such as ATL-44-e1", `${ISSUE_ID}-e${NUMBER}`),
				{
					agent: optional(ref("agent")),
					actor: ref("line"),
					via: ref("line"),
					session: optional(ref("uid")),
					generation: { description: "a positive integer", type: "integer", minimum: 1 },
					started_at: ref("timestamp"),
					ended_at: optional(ref("timestamp")),
					outcome: optional(oneOfValues(EXECUTION_OUTCOMES)),
					runner: WARNED(
						"what ran the attempt: a mapping of name (a lowercase letter, then up to 63 lowercase letters, digits and hyphens), and optionally instance, controls and the workspace; a problem is a warning and the attempt has no runner",
					),
					dispatch_key: WARNED(
						"the dispatch key: 1 to 200 characters of A-Z a-z 0-9 . _ : / -; a bad one is a warning and read as absent",
					),
					retry_of: WARNED(
						"the execution this one retries: an execution's ID, such as ATL-44-e1; a bad one is a warning and read as absent",
					),
				},
			),
			extensions: optional(ref("extensions")),
			requested_by: RESERVED,
			approvals: RESERVED,
			evidence: RESERVED,
		},
		more: {
			allOf: [
				whenGiven("ended_at", given("outcome", ref("text"))),
				whenGiven("outcome", given("ended_at", ref("text"))),
			],
		},
	},
	import: importKind(),
	document: {
		description:
			"A mounted document's frontmatter: its record and lifecycle keys. Every problem with one is a warning (document.bad_value) and the key is ignored, so each is described, not constrained; the document is always read.",
		versioned: false,
		required: [],
		properties: documentKeys(
			"any single line, the document's own state",
			"a record ID: a series (a lowercase letter, then lowercase letters and digits), - and a number, such as doc-4",
		),
	},
	decision: {
		description:
			"A mounted document whose id is decision-<n>: a document's keys, with a decision's statuses. Every problem with one is a warning (document.bad_value) and the key is ignored, so each is described, not constrained.",
		versioned: false,
		required: [],
		properties: documentKeys(
			`one of ${DECISION_STATUSES.join(", ")}`,
			"decision- and a number, such as decision-42",
		),
	},
};

/** A document's record and lifecycle keys (ADR 0017, ADR 0027), as a writer gives them: described only. */
function documentKeys(status: string, id: string): Record<string, SchemaNode> {
	const when = "a date (2026-12-03) or an RFC 3339 timestamp, of a real calendar day";
	return {
		id: WARNED(id),
		title: WARNED("the document's title: one line; another value is ignored"),
		date: WARNED(when),
		status: WARNED(status),
		superseded_by: WARNED(
			"what supersedes it: a record ID, or a document path from the project root ending .md or .markdown",
		),
		type: WARNED(
			"a lowercase slug of at most 40 characters, such as spec or runbook (letters and digits, parts joined by -)",
		),
		owner: WARNED("a single line"),
		reviewed_at: WARNED(when),
		reviewed_revision: WARNED("sha256: and the 64 lowercase hex digits of the body reviewed"),
		archived_at: WARNED(when),
	};
}

/** The import config (ADR 0019 section 4): closed to unknown keys, its branches by `source`, the reader it is for. */
function importKind(): Kind {
	const undecided = "?";
	const targets = [
		"id",
		"key",
		"title",
		"status",
		"priority",
		"type",
		"labels",
		"assignee",
		"created_at",
		"updated_at",
		"due",
		"estimate.points",
		"estimate.hours",
		"estimate.days",
		"parent",
		"milestone",
		"blocked_by",
		"body",
		"url",
		"field",
		"skip",
	];
	const mapping = (description: string, value: SchemaNode): SchemaNode =>
		optional({ description, type: "object", additionalProperties: value });
	const choice = (values: readonly string[]): SchemaNode =>
		optional(oneOfValues([...values, undecided]));
	const columns = (word: string, list: readonly string[]): SchemaNode =>
		mapping(`each ${word} to what it becomes, or ? while undecided`, {
			enum: [...list, undecided],
		});
	/** The keys a reader refuses, and the one it requires, if any. */
	const only = (keys: Readonly<Record<string, string>>, needs?: string): SchemaNode => ({
		...(needs === undefined ? {} : { required: [needs] }),
		properties: {
			...(needs === undefined ? {} : { [needs]: { type: "object" } }),
			...Object.fromEntries(Object.entries(keys).map(([key, why]) => [key, absent(why)])),
		},
	});
	return {
		description:
			"An import config, .shipfr/imports/<name>.md: how an import maps a source onto the project. Every key is checked, and an unknown one is refused.",
		required: ["schema_version", "source", "namespace", "statuses"],
		properties: {
			schema_version: { description: "the integer 1", const: 1 },
			source: oneOfValues(["bundle", "csv", "json", "markdown"]),
			namespace: {
				description:
					"the extensions namespace the import writes: lowercase letters and digits, starting with a letter, at most 64, and not shipfr",
				type: "string",
				pattern: "^(?!shipfr$)[a-z][a-z0-9]{0,63}$",
			},
			delimiter: optional({
				description: 'the cell delimiter: ",", ";", "\\t" (a tab) or "|"',
				enum: [",", ";", "\t", "|", "\\t"],
			}),
			list_separator: optional({
				description: "what separates a list's values in one cell or string: text on one line",
				type: "string",
				pattern: "^[^\\n\\r]+$",
			}),
			records: optional({
				description: "the dotted path to the array of records, such as issues",
				type: "string",
				pattern: "\\S",
			}),
			split: optional(oneOfValues(["file", "heading", "task"])),
			heading_level: optional({ type: "integer", minimum: 1, maximum: 6 }),
			columns: columns("column", targets),
			paths: columns("path", targets),
			keys: columns(
				"key",
				targets.filter((target) => target !== "body"),
			),
			statuses: {
				description:
					"each source status to the slug of a state of the project's workflow, or ? while undecided",
				type: "object",
				additionalProperties: { type: "string", pattern: "^(?:\\?|[a-z][a-z0-9_]*)$" },
			},
			priorities: mapping("each source priority to a priority, null for none, or ?", {
				enum: [...PRIORITIES, undecided, null],
			}),
			types: mapping("each source type to a ShipFR type, or ?", {
				type: "string",
				pattern: "^(?:\\?|[a-z][a-z0-9-]{0,31})$",
			}),
			ids: choice(["keep", "renumber"]),
			people: mapping("each person's id to the assignee written, one line", {
				type: "string",
				pattern: "^[^\\n\\r]*\\S[^\\n\\r]*$",
			}),
			labels: mapping("each label to its new name, or null to drop it", {
				anyOf: [{ type: "null" }, { type: "string", pattern: "\\S" }],
			}),
			fields: mapping("each field to extension or label, or ?", {
				enum: ["extension", "label", undecided],
			}),
			relations: mapping("each relation type to where it goes, or ?", {
				enum: ["blocked_by", "parent", "documents", "extension", undecided],
			}),
			milestones: choice(["milestone"]),
			comments: choice(["write", "skip"]),
			attachments: choice(["link", "skip"]),
			workflow: choice(["existing", "generate"]),
			origin: optional({
				description: "what ShipFR records of an import: source_revision, started_at, completed_at",
				type: "object",
				required: ["source_revision", "started_at"],
				properties: {
					source_revision: ref("sha256"),
					started_at: ref("text"),
					completed_at: ref("text"),
				},
			}),
			extensions: { description: "a mapping of namespaces", type: "object" },
		},
		more: {
			additionalProperties: false,
			allOf: [
				when(
					"source",
					["csv"],
					only(
						{
							records: "only a json import has records",
							paths: "a csv import maps columns",
							keys: "a csv import maps columns",
							split: "only a markdown import splits",
							heading_level: "only a markdown import splits at a heading",
							comments: "a row carries no comments",
							attachments: "a row carries no attachments",
							relations: "blocked_by is the one relation a row carries, mapped in columns",
						},
						"columns",
					),
				),
				when(
					"source",
					["json"],
					only(
						{
							delimiter: "only a csv import has a delimiter",
							columns: "a json import maps paths",
							keys: "a json import maps paths",
							split: "only a markdown import splits",
							heading_level: "only a markdown import splits at a heading",
							comments: "a record carries no comments",
							attachments: "a record carries no attachments",
							relations: "blocked_by is the one relation a record carries, mapped in paths",
						},
						"paths",
					),
				),
				when(
					"source",
					["markdown"],
					only({
						delimiter: "Markdown has no cells",
						list_separator: "a key's list is a YAML list, or a line's values separated by commas",
						records: "each file, heading or task item is a record, as split says",
						columns: "Markdown has keys, mapped in keys",
						paths: "Markdown has keys, mapped in keys",
						comments: "a Markdown record carries no comments",
						attachments: "a Markdown record carries no attachments",
						relations: "blocked_by and parent are the relations a Markdown record carries",
					}),
				),
				when(
					"source",
					["bundle"],
					only({
						delimiter: "only a csv import has a delimiter",
						list_separator: "a bundle's lists are JSON lists",
						records: "only a json import has records",
						columns: "only a csv import maps columns",
						paths: "only a json import maps paths",
						split: "only a markdown import splits",
						heading_level: "only a markdown import splits at a heading",
						keys: "only a markdown import maps keys",
					}),
				),
			],
		},
	};
}

/** The names of every `$defs` entry a node reaches, directly or through another definition. */
function defsUsed(node: SchemaNode): DefName[] {
	const found = new Set<DefName>();
	const visit = (value: unknown): void => {
		if (Array.isArray(value)) {
			for (const item of value) visit(item);
			return;
		}
		if (typeof value !== "object" || value === null) return;
		for (const [key, inner] of Object.entries(value)) {
			if (key === "$ref" && typeof inner === "string") {
				const name = inner.slice("#/$defs/".length) as DefName;
				if (!found.has(name)) {
					found.add(name);
					visit(DEFS[name]);
				}
			} else visit(inner);
		}
	};
	visit(node);
	return (Object.keys(DEFS) as DefName[]).filter((name) => found.has(name));
}

function schemaOf(kind: ProjectFileKind): SchemaNode {
	const { description, required, properties, more, versioned } = KINDS[kind];
	const own = versioned === false || Object.hasOwn(properties, "schema_version");
	const body: SchemaNode = {
		title: kind,
		description,
		type: "object",
		required: own || versioned === false ? [...required] : ["schema_version", ...required],
		properties: own ? properties : { schema_version: ref("schema_version"), ...properties },
		...more,
	};
	const defs = defsUsed(body);
	return {
		$schema: SCHEMA_DRAFT,
		$id: formatSchemaId(kind),
		...body,
		...(defs.length === 0
			? {}
			: { $defs: Object.fromEntries(defs.map((name) => [name, DEFS[name] as SchemaNode])) }),
	};
}

/** Every file kind's schema, by kind, in `PROJECT_FILE_KINDS`'s order. */
export const FORMAT_SCHEMAS: Readonly<Record<ProjectFileKind, SchemaNode>> = Object.fromEntries(
	PROJECT_FILE_KINDS.map((kind) => [kind, schemaOf(kind)]),
) as Record<ProjectFileKind, SchemaNode>;

/** A kind's schema as `docs/format/schemas/<kind>.schema.json` holds it: two-space JSON and a final newline. */
export function formatSchemaText(kind: ProjectFileKind): string {
	return `${JSON.stringify(FORMAT_SCHEMAS[kind], null, 2)}\n`;
}
