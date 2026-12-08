import type { Scope } from "./api.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { IssuePlan, ProjectRef } from "./issue.ts";
import type { SecretAllowance } from "./secrets.ts";

/** The folder of evidence files, relative to the project root (ADR 0001 reserved it; ADR 0026). */
export const EVIDENCE_FOLDER = ".shipfr/evidence";

/** The most bytes an evidence record's body may have, in UTF-8 (ADR 0026). */
export const EVIDENCE_BODY_MAX = 64 * 1024;

/** The most bytes an evidence record's `source` may have, in UTF-8. */
export const EVIDENCE_SOURCE_MAX = 1024;

/** The most acceptance criteria one evidence record may cover (ADR 0026). */
export const EVIDENCE_CRITERIA_MAX = 64;

/** What the evidence showed (ADR 0026). */
export type EvidenceOutcome = "passed" | "failed";

/**
 * Who produced it, as ShipFR derives it when it records (ADR 0026), never as given:
 * - `self_reported`: the issue's own worker, the holder of its live claim or the actor or agent profile of its live
 *   execution.
 * - `observed`: anyone else (CI, a reviewer agent, a person in the web app), naming a source. In local mode this is a
 *   label cooperating clients keep, not proof: anything that runs the CLI can record as another actor.
 */
export type EvidenceProvenance = "self_reported" | "observed";

/**
 * Why a record no longer stands for a criterion it covers (ADR 0026), computed on every read:
 * - `plan_changed`: its `plan_revision` isn't the plan's now (no plan then and now are equal).
 * - `criterion_changed`: the criterion's text changed, or it was removed (struck through) or is gone.
 * - `reopened`: it was recorded before the issue's newest verified `reopened` review.
 */
export type EvidenceStaleReason = "plan_changed" | "criterion_changed" | "reopened";

/** One criterion an evidence record covers: its ID, the digest of its text then, and why the record is stale for it. */
export interface EvidenceCriterion {
	/** `AC-<n>`. */
	readonly id: string;
	/** `sha256:` and the hex SHA-256 of the criterion's text when the evidence was recorded. */
	readonly text_sha256: string;
	/** Empty while the record stands for this criterion. */
	readonly stale: readonly EvidenceStaleReason[];
}

/** One evidence record as read from its file (ADR 0026). */
export interface EvidenceView {
	/** `<issue ID>-ev<n>`, from the file name when the frontmatter has no valid one. */
	readonly id: string;
	readonly uid: string | null;
	/** Relative to the project root. */
	readonly file: string;
	/** The criteria it covers; empty when its `criteria` can't be read. */
	readonly criteria: readonly EvidenceCriterion[];
	/** The plan's revision when it was recorded; null when the issue had no plan, or the value is broken. */
	readonly plan_revision: string | null;
	readonly outcome: EvidenceOutcome | null;
	readonly provenance: EvidenceProvenance | null;
	/** What produced it: a command, a check, a CI run, or what a person looked at. */
	readonly source: string | null;
	/** A path relative to the project root, or an http or https URL, of what it rests on. */
	readonly artifact: string | null;
	readonly artifact_sha256: string | null;
	/** The recorder's live execution on the issue, by ID. */
	readonly execution: string | null;
	/** A Git commit it was produced on, as recorded. */
	readonly commit: string | null;
	/** That commit beside the newest Git link commit the issue recorded; informational, never makes it stale. */
	readonly commit_check: EvidenceCommitCheck | null;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly session: string | null;
	readonly created_at: string | null;
	/** What was run or looked at and what it showed, as written; null when the file can't be parsed. */
	readonly body: string | null;
	readonly revision: string | null;
	/** Its problems; a record with an error is `valid: false` and never counts. */
	readonly diagnostics: readonly Diagnostic[];
	readonly valid: boolean;
}

/**
 * An evidence record's commit beside the newest Git link commit the issue recorded (ADR 0028), compared on every read
 * from the link records, without Git: the newest current link that is a merged pull request with its merge commit, or
 * a branch with the head it was linked at. A recorded head is never refreshed, so it says nothing of which commit came
 * first or where the branch is now. Informational only: it never makes the record stale and no gate reads it.
 */
export interface EvidenceCommitCheck {
	/** The Git link whose commit it is compared with, `<issue ID>-g<n>`. */
	readonly link: string;
	/** `linked_head`: the head a branch link recorded; `merge_commit`: the commit a pull request was merged as. */
	readonly against: "linked_head" | "merge_commit";
	/** That link's commit, as recorded. */
	readonly commit: string;
	/** True when one commit ID is a prefix of the other, case ignored. */
	readonly same: boolean;
	/**
	 * For a person: `made at 4f1e2ab; branch atl-44 was linked at 9d81b07`, `made at 4f1e2ab; PR #812 was merged as
	 * 3310adc`, or when the same, `made at 9d81b07, where branch atl-44 was linked`.
	 */
	readonly text: string;
}

/** A record as a criterion's line names it: enough to say what it showed and who produced it. */
export interface EvidenceSummary {
	readonly id: string;
	readonly outcome: EvidenceOutcome | null;
	readonly provenance: EvidenceProvenance | null;
	readonly source: string | null;
	readonly actor: string | null;
	readonly created_at: string | null;
	/** Only when the commits differ: the record's commit beside the issue's newest one. */
	readonly commit_check?: EvidenceCommitCheck;
}

/**
 * One acceptance criterion and its evidence (ADR 0026): the newest record covering it that isn't stale for it, the
 * stale ones with why, and the older ones as superseded history. The box stays a separate, self-reported fact.
 */
export interface CriterionEvidence {
	/** `AC-<n>`. */
	readonly id: string;
	/** The criterion's text now; null when the issue no longer has it (only records name it). */
	readonly text: string | null;
	/** Struck through now: evidence for it is stale. */
	readonly removed: boolean;
	/** The box as it is: self-reported, never evidence. */
	readonly checked: boolean;
	/** The record that stands for it; null when none does. */
	readonly current: EvidenceSummary | null;
	/** Records covering it that are stale for it, newest first, each with why. */
	readonly stale: readonly (EvidenceSummary & {
		readonly reasons: readonly EvidenceStaleReason[];
	})[];
	/** Older records that stand for it but were superseded by `current`, newest first. */
	readonly history: readonly EvidenceSummary[];
}

/** An issue's evidence (ADR 0026): each acceptance criterion's, then every record, oldest first. */
export interface IssueEvidence {
	/** Each acceptance criterion the issue has (removed ones only when a record names them), and any a record names that is gone, in ID order. */
	readonly criteria: readonly CriterionEvidence[];
	readonly records: readonly EvidenceView[];
}

/**
 * Records evidence on one or more acceptance criteria (ADR 0026): one new file in `.shipfr/evidence/`, numbered
 * `<issue ID>-ev<n>` under the project lock. Provenance is derived, never taken: the issue's own worker records
 * `self_reported`, anyone else `observed`. The issue file doesn't change, and ShipFR never runs what `source` names.
 */
export interface AddEvidenceInput extends SecretAllowance {
	readonly scope: Scope;
	/** The issue: a readable ID (any case) or a UID. */
	readonly ref: string;
	/**
	 * The acceptance criteria it covers, 1 to `EVIDENCE_CRITERIA_MAX`, as `AC-1` or `1`. One the issue lacks, has
	 * removed or has twice is `not_found.criterion`, and nothing is written.
	 */
	readonly criteria: readonly string[];
	readonly outcome: EvidenceOutcome;
	/** What produced it: a single line of at most `EVIDENCE_SOURCE_MAX` bytes. */
	readonly source: string;
	/**
	 * Asks for `observed`. The issue's own worker asking for it is refused (`invalid_input`, `details.reason`
	 * `self_reported`); anyone else's evidence is observed whether or not it asks.
	 */
	readonly observed?: boolean;
	/** A path relative to the project root, or an http or https URL. */
	readonly artifact?: string;
	/** A Git commit, 7 to 64 hex digits. */
	readonly commit?: string;
	/** What was run or looked at and what it showed: Markdown, at most `EVIDENCE_BODY_MAX` bytes. */
	readonly body?: string;
	/**
	 * Who records it: the CLI's actor, or an MCP session's actor, agent profile and session. A page leaves it out: the
	 * service makes it the user it runs as, with `web`. Not part of the idempotency comparison.
	 */
	readonly author?: {
		readonly actor: string;
		readonly via: string;
		readonly agent?: string;
		readonly session?: string;
	};
	/** Makes the write safe to send again (SHIP-36). */
	readonly idempotency_key?: string;
}

export interface EvidenceAdd {
	readonly project: ProjectRef;
	readonly issue: { readonly uid: string; readonly id: string | null };
	readonly evidence: EvidenceView;
	/** The criteria it covers, as they stand after it. */
	readonly criteria: readonly CriterionEvidence[];
}

/** An issue's evidence by criterion, and every record; reads only. */
export interface ListEvidenceInput {
	readonly scope: Scope;
	/** The issue: a readable ID (any case) or a UID. */
	readonly ref: string;
}

export interface EvidenceList extends IssueEvidence {
	readonly project: ProjectRef;
	readonly issue: { readonly uid: string | null; readonly id: string | null };
	readonly plan: IssuePlan | null;
}
