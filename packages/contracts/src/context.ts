import type { Scope } from "./api.ts";
import type { ClaimHolder } from "./claim.ts";
import type { EpicLink } from "./epic.ts";
import type {
	EvidenceCommitCheck,
	EvidenceOutcome,
	EvidenceProvenance,
	EvidenceStaleReason,
} from "./evidence.ts";
import type { ExecutionOverlap, ExecutionRunner, ExecutionWorkspace } from "./execution.ts";
import type { GitLinkKind } from "./git-link.ts";
import type { Estimate, LinkDisclosure, MoveReason, Priority } from "./issue.ts";

/** The context pack's byte budget when the call gives none (ADR 0015, call 3): 48 KiB, about 12,000 tokens. */
export const CONTEXT_BUDGET_DEFAULT = 49_152;
export const CONTEXT_BUDGET_MIN = 1_024;
export const CONTEXT_BUDGET_MAX = 1_048_576;
/** At most this many prerequisites, documents and Git links each; the rest are one left-out entry (`limit`). */
export const CONTEXT_ROW_LIMIT = 50;
/** At most this many of an issue's comments, the latest; the earlier ones are one left-out entry (`limit`). */
export const CONTEXT_COMMENT_LIMIT = 20;

/** At most this many of an issue's requests to people in a pack (ADR 0029), newest first. */
export const CONTEXT_REQUEST_LIMIT = 10;
/** A prerequisite's handoff summary keeps at most this many bytes, cut at a line. */
export const CONTEXT_PREREQUISITE_HANDOFF_BYTES = 1_000;
/** A cut text keeps at least this many bytes, or the part is left out. */
export const CONTEXT_CUT_MIN_BYTES = 512;
/** The project's instructions file, read from the project root (SHIP-314.2). */
export const CONTEXT_INSTRUCTIONS_FILE = "AGENTS.md";

export type ContextFormat = "markdown" | "json";

export const CONTEXT_FORMATS: readonly ContextFormat[] = ["markdown", "json"];

/** `shipfr issue context` and MCP `issue_context` (ADR 0015). */
export interface IssueContextInput {
	readonly scope: Scope;
	/** The issue's readable ID or UID. */
	readonly ref: string;
	/** 1,024 to 1,048,576; `CONTEXT_BUDGET_DEFAULT` when left out. */
	readonly budget_bytes?: number;
	/** `markdown` (the default) adds the whole pack as `markdown`; `json` adds `sections` instead. */
	readonly format?: ContextFormat;
	/** The caller, to say whether the live claim is theirs; never stored or shown. Left out, the claim is no one's. */
	readonly holder?: ClaimHolder;
	/**
	 * A pack that may leave this machine, in a prompt for another tool (SHIP-419): every secret ShipFR recognizes is
	 * masked, before the budget cuts anything, ShipFR adds no path of this machine to its text, a bound repository's
	 * included, and the answer has `shared`. The answer's `project.path` is still the project's folder, which the service
	 * tells only a page on this machine. `network` is for a page on another machine: the project's instructions file,
	 * which such a page can't read otherwise, is left out and named (`not_shared`). The service sets it for every page's
	 * call, which can't ask for less; it isn't part of the HTTP input.
	 */
	readonly share?: "here" | "network";
}

export type ContextSourceKind =
	| "issue"
	/** The project's instructions file, `AGENTS.md` in the project root: project configuration (SHIP-314.2). */
	| "instructions"
	| "workflow"
	| "preset"
	| "execution"
	/** A comment file (ADR 0021). */
	| "comment"
	/** A request file (ADR 0029), with its resolution when one counts. */
	| "request"
	| "document"
	/** The project's descriptor, read for its repositories (ADR 0016). */
	| "descriptor"
	/** A Git link record (ADR 0028): the newest record of a current link. */
	| "git_link";

/** One file the pack read (or the preset it used), in the order of the parts. */
export interface ContextSource {
	readonly kind: ContextSourceKind;
	/** Relative to the project root; for a preset, its name. */
	readonly path: string;
	readonly uid: string | null;
	/** The SHA-256 of the file's bytes; null for a preset. */
	readonly revision: string | null;
	readonly included: "whole" | "cut" | "omitted";
}

export type ContextOmittedSection =
	| "issue"
	| "instructions"
	| "handoff"
	| "requests"
	| "comments"
	| "prerequisites"
	| "documents"
	| "repositories"
	| "git_links";

export type ContextOmittedReason =
	| "budget"
	| "limit"
	| "unresolved"
	| "unreadable"
	| "too_large"
	/** Only in a pack to share with a page on another machine: the project's instructions file. */
	| "not_shared";

/** How much of a cut text was kept. */
export interface ContextCut {
	readonly kept_lines: number;
	readonly total_lines: number;
	readonly kept_bytes: number;
}

/** A part not in the pack, or cut (ADR 0015, What is left out). */
export interface ContextOmission {
	readonly section: ContextOmittedSection;
	/** The issue ID, `<execution ID> Handoff <n>`, a prerequisite's ID (or UID), a document's path or a Git link's ID. */
	readonly ref: string;
	readonly reason: ContextOmittedReason;
	/** ADR 0010's refusal, a diagnostic code, `cross_project`, or for `limit` how many more; else null. */
	readonly detail: string | null;
	/** What the part would have added; for a cut part, what was left; null when unknown. */
	readonly bytes: number | null;
	readonly cut: ContextCut | null;
	/** The tool call that reads it whole (`issue_show ATL-51`); null for an unresolved link. */
	readonly read_with: string | null;
}

/** The live claim as the pack shows it, and whether it is the caller's. */
export interface ContextClaim {
	readonly yours: boolean;
	readonly agent: string | null;
	readonly actor: string;
	readonly via: string;
	readonly generation: number;
	readonly expires_at: string;
}

export interface ContextIssueSection {
	readonly source: ContextSource;
	readonly id: string | null;
	readonly uid: string | null;
	readonly title: string | null;
	readonly status: string | null;
	readonly status_label: string | null;
	readonly category: string | null;
	readonly priority: Priority | null;
	readonly assignee: string | null;
	/** The agent profile the work is delegated to (ADR 0029); null when none. */
	readonly delegate: string | null;
	/**
	 * The epic the issue is in (ADR 0031), as `issue show` links it: `resolved` false when its `epic_uid` names no epic.
	 * Absent when the issue is in none.
	 */
	readonly epic?: EpicLink;
	readonly labels: readonly string[];
	readonly estimate: Estimate | null;
	readonly due: string | null;
	readonly blocked: boolean;
	readonly block: {
		readonly type: string | null;
		readonly reason: string | null;
		readonly owner: string | null;
		readonly next_action: string | null;
	} | null;
	/** The live claim; null when no one holds it, or when claims can't be read (`claims_known` false). */
	readonly claim: ContextClaim | null;
	readonly claims_known: boolean;
	/**
	 * The plan's revision (ADR 0026), as `IssuePlan.revision`; null when the issue has no plan. Absent only from a
	 * service older than v0.12.
	 */
	readonly plan_revision?: string | null;
	/** The body as the Markdown form holds it inside its fence; absent from `sections` when left out. */
	readonly body?: string;
	readonly cut?: ContextCut | null;
}

export interface ContextCriterion {
	readonly id: string | null;
	readonly text: string;
	readonly checked: boolean;
	readonly removed: boolean;
	/**
	 * An acceptance criterion's evidence (ADR 0026): the record that stands for it, and the stale ones with why. Absent
	 * from a Definition of Done item, an item without an ID, a service older than v0.12, and when the evidence can't be
	 * read.
	 */
	readonly evidence?: ContextCriterionEvidence;
}

/** What the context pack says of one criterion's evidence (ADR 0026). */
export interface ContextCriterionEvidence {
	readonly current: {
		readonly id: string;
		readonly outcome: EvidenceOutcome | null;
		readonly provenance: EvidenceProvenance | null;
		readonly source: string | null;
		readonly actor: string | null;
		/** Only when the record's commit differs from the issue's newest Git link commit (ADR 0028): informational. */
		readonly commit_check?: EvidenceCommitCheck;
	} | null;
	readonly stale: readonly {
		readonly id: string;
		readonly reasons: readonly EvidenceStaleReason[];
	}[];
}

export interface ContextCriteriaList {
	readonly checked: number;
	readonly total: number;
	readonly items: readonly ContextCriterion[];
}

export interface ContextCriteriaSection {
	readonly source: ContextSource;
	readonly acceptance_criteria: ContextCriteriaList;
	readonly definition_of_done: ContextCriteriaList;
	readonly checked_is_self_reported: true;
}

/** A state the issue may move to now, and whether the move would be allowed (ADR 0012's `check`). */
export interface ContextMove {
	readonly to: string;
	readonly label: string;
	readonly category: string;
	readonly requires: readonly string[];
	readonly allowed: boolean;
	readonly reasons: readonly MoveReason[];
	/**
	 * The gates of ADR 0026 (`plan_approval`, `evidence`, `observed_evidence`) that couldn't be judged, because the
	 * issue's review or evidence files couldn't be read: their reasons are left out, and `allowed` is false. Absent when
	 * every gate was judged.
	 */
	readonly unjudged?: readonly string[];
}

export interface ContextCompletionSection {
	readonly source: ContextSource;
	/** The workflow's name; null while it is invalid. */
	readonly workflow: string | null;
	readonly valid: boolean;
	readonly state: string | null;
	readonly state_label: string | null;
	readonly category: string | null;
	/** Where `issue submit` would move it (ADR 0014) and whether it would be allowed; `to` null with no review state. */
	readonly submit: {
		readonly to: string | null;
		readonly label: string | null;
		readonly allowed: boolean;
		readonly reasons: readonly (
			| MoveReason
			| { readonly code: "review_state"; readonly message: string }
		)[];
		/** As on a move: the gates that couldn't be judged; absent when every gate was. */
		readonly unjudged?: readonly string[];
	} | null;
	readonly moves: readonly ContextMove[];
	/**
	 * What the `done` state at the end of `route_to_done` still needs (ADR 0026): its gates judged now, the transition
	 * aside; null when the issue is done or no done state can be reached.
	 */
	readonly done: {
		readonly to: string;
		readonly label: string;
		readonly requires: readonly string[];
		readonly allowed: boolean;
		readonly reasons: readonly MoveReason[];
		/** As on a move: the gates that couldn't be judged; absent when every gate was. */
		readonly unjudged?: readonly string[];
	} | null;
	/** The shortest route along `next` to a state of the `done` category; empty when done; null when there is none. */
	readonly route_to_done:
		| readonly {
				readonly state: string;
				readonly label: string;
				readonly requires: readonly string[];
		  }[]
		| null;
}

export interface ContextHandoffSection {
	readonly source: ContextSource;
	readonly execution: string;
	/** `Handoff <n>`. */
	readonly entry: string;
	readonly state: string;
	readonly agent: string | null;
	readonly actor: string | null;
	readonly via: string | null;
	/** What ran the execution, from its frontmatter (ADR 0030); null when none is recorded. */
	readonly runner: ExecutionRunner | null;
	/** Where it worked: its latest Workspace entry (ADR 0030); null before the first. */
	readonly workspace: ExecutionWorkspace | null;
	/** The other live attempts it overlaps when it is live (ADR 0030); empty otherwise. */
	readonly overlaps: readonly ExecutionOverlap[];
	readonly text: string;
	readonly cut: ContextCut | null;
}

export interface ContextPrerequisite {
	readonly source: ContextSource;
	/** For an issue in another project (ADR 0013): its project, and why it can't be judged by its state. */
	readonly project_uid?: string;
	readonly project_key?: string | null;
	readonly disclosure?: LinkDisclosure | null;
	readonly id: string | null;
	readonly uid: string;
	readonly title: string | null;
	readonly status: string | null;
	readonly status_label: string | null;
	readonly category: string | null;
	/** In a `done` or `canceled` state (ADR 0013). */
	readonly done: boolean;
	/** The summary of its last handoff, at most 1,000 bytes cut at a line; null when it has none. */
	readonly last_handoff: {
		readonly source: ContextSource;
		readonly execution: string;
		readonly entry: string;
		readonly summary: string;
		readonly cut: boolean;
	} | null;
}

/** One of the issue's comments (ADR 0021), whole: a comment is never cut. */
export interface ContextComment {
	readonly source: ContextSource;
	readonly id: string;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly created_at: string | null;
	readonly text: string;
}

/** One of the issue's requests to people (ADR 0029), with its answer when it has one. */
export interface ContextRequest {
	readonly source: ContextSource;
	readonly id: string;
	readonly kind: "question" | "decision" | null;
	readonly title: string | null;
	readonly state: "pending" | "answered" | "withdrawn";
	readonly answer_by: "person" | "anyone";
	readonly to: string | null;
	readonly execution: string | null;
	readonly options: readonly { readonly key: string; readonly label: string }[];
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly created_at: string | null;
	/** The request's context, as written; empty when it has none. */
	readonly text: string;
	/** The resolution that counts; null while pending. */
	readonly resolution: {
		readonly outcome: "answered" | "withdrawn";
		readonly option: string | null;
		/** Null when the request changed since: today's label isn't what was chosen. */
		readonly option_label: string | null;
		/**
		 * The request's file changed since it was answered or withdrawn, so `title`, `options` and `text` above are not
		 * what the answer was given to. The pack then has the warning `request.changed_since_answer` too.
		 */
		readonly request_changed: boolean;
		readonly actor: string | null;
		readonly via: string | null;
		readonly created_at: string | null;
		/** The answer's text, or why it was withdrawn; empty when there is none. */
		readonly text: string;
	} | null;
}

export interface ContextDocument {
	readonly source: ContextSource;
	readonly path: string;
	readonly mount: string;
	readonly title: string;
	/** The text the Markdown form holds inside its fence; null when the row is in and the text was left out. */
	readonly text: string | null;
	readonly cut: ContextCut | null;
}

/** One repository the project binds (ADR 0016), and where it is on this machine. */
export interface ContextRepository {
	readonly key: string;
	readonly remote: string | null;
	/** Null for the whole repository. */
	readonly path_base: string | null;
	/** The bound checkout on this machine; null when it is not bound here, `""` in a pack to share when it is. */
	readonly local_path: string | null;
}

/** One of the issue's current Git links (ADR 0028), as the pack shows it: what it names and what proves it. */
export interface ContextGitLink {
	readonly source: ContextSource;
	/** `ATL-44-g2`. */
	readonly id: string;
	readonly kind: GitLinkKind;
	/** As a line names it: `branch atl-44`, `commit 3310adc9e1f0`, `PR #812`. */
	readonly target: string;
	readonly repository: string | null;
	readonly remote: string | null;
	/** A pull request's URL. */
	readonly url: string | null;
	/** What is known of it, as `issue show` words it: `merged (told by dana); merge commit 3310adc9e1f0 is in local main`. */
	readonly proof: string;
}

/**
 * What became of the project's instructions file: none in the project root (`absent`), in whole, cut or left out to
 * fit the budget, over `MAX_DOCUMENT_BYTES` and never read (`too_large`), not a readable UTF-8 file (`unreadable`), or
 * kept from a page on another machine (`not_shared`).
 */
export type ContextInstructionsState =
	| "absent"
	| "whole"
	| "cut"
	| "omitted"
	| "too_large"
	| "unreadable"
	| "not_shared";

/** The project's instructions file as the pack reports it, in both forms (SHIP-314.2). */
export interface ContextInstructionsReport {
	/** Relative to the project root: always `AGENTS.md`. */
	readonly path: string;
	readonly state: ContextInstructionsState;
}

/** The project's instructions file in the JSON form: project configuration, unlike every other text (SHIP-314.2). */
export interface ContextInstructions {
	readonly source: ContextSource;
	readonly label: "project_configuration";
	/** The text the Markdown form holds inside its fence. */
	readonly text: string;
	readonly cut: ContextCut | null;
}

/** `format: "json"`: the same content as structured sections; a part left out is absent. */
export interface ContextSections {
	readonly issue: ContextIssueSection;
	/** The project's instructions file; present only when it is in the pack, whole or cut (SHIP-314.2). */
	readonly instructions?: ContextInstructions;
	readonly criteria: ContextCriteriaSection;
	readonly completion: ContextCompletionSection;
	readonly handoff: ContextHandoffSection | null;
	/** The issue's requests to people that fit, newest first (ADR 0029). Absent from a service older than v0.12. */
	readonly requests?: readonly ContextRequest[];
	/** The latest comments that fit, oldest first (ADR 0021). Absent only from a service older than v0.11. */
	readonly comments?: readonly ContextComment[];
	readonly prerequisites: readonly ContextPrerequisite[];
	readonly documents: readonly ContextDocument[];
	/** The project's repositories (ADR 0016); present only when the descriptor lists one and the section is in. */
	readonly repositories?: readonly ContextRepository[];
	/** The issue's current Git links that fit, newest first (ADR 0028); present only when one is in. */
	readonly git_links?: readonly ContextGitLink[];
}

/** The context pack (ADR 0015): one issue, bounded, every part named by its source. */
export interface IssueContext {
	readonly project: {
		readonly uid: string;
		readonly key: string | null;
		readonly name: string | null;
		readonly path: string;
	};
	readonly issue: { readonly id: string | null; readonly uid: string | null };
	readonly format: ContextFormat;
	readonly budget_bytes: number;
	/** The content's UTF-8 bytes in the Markdown form, from the first section heading to the end. */
	readonly bytes: number;
	/** `ceil(bytes / 4)`: an estimate, not a tokenizer's count. */
	readonly estimated_tokens: number;
	readonly token_estimate: "bytes/4";
	/** The SHA-256 of the content's bytes, the same in both forms. */
	readonly pack_revision: string;
	readonly sources: readonly ContextSource[];
	readonly omitted: readonly ContextOmission[];
	/** The project's instructions file and what became of it (SHIP-314.2). Absent only from a service older than v0.11. */
	readonly instructions?: ContextInstructionsReport;
	/** `format: "markdown"`: the whole Markdown form, header included. */
	readonly markdown?: string;
	/** `format: "json"`. */
	readonly sections?: ContextSections;
	/** Only on a pack asked for with `share`: its secrets are masked, the issue's title here among the rest. */
	readonly shared?: { readonly title: string | null };
}

/** A pack that may leave this machine (`share`), in its Markdown form. */
export type SharedIssueContext = IssueContext & Required<Pick<IssueContext, "shared" | "markdown">>;
