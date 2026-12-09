import { ACTIVITY_MAX_ENTRIES, ACTIVITY_RETENTION_DAYS, type ActivityKind } from "./activity.ts";

// Retention (ADR 0033, SHIP-201): machine-wide settings, `retention` in the data folder's `config.json`. How long
// activity is kept and what it records, the default ages `shipfr prune` removes evidence and finished executions at,
// and whether a write may put a transcript reference in a project file.

/** The six retention settings, in the order `shipfr settings show` lists them. */
export const RETENTION_NAMES = [
	"activity_days",
	"activity_entries",
	"activity_kinds",
	"evidence_days",
	"executions_days",
	"transcripts",
] as const;
export type RetentionName = (typeof RETENTION_NAMES)[number];

/** `transcripts`: whether a write may put a transcript reference in a project file. */
export type TranscriptsSetting = "keep" | "refuse";

/** Every retention setting's value: the setting when `config.json` has one, its default otherwise. */
export interface Retention {
	/** How long activity is kept, in days; 0 records nothing. */
	readonly activity_days: number;
	/** The most activity entries kept. */
	readonly activity_entries: number;
	/** The kinds recorded; null for every kind. */
	readonly activity_kinds: readonly ActivityKind[] | null;
	/** The default age, in days, for `shipfr prune --evidence`; null: evidence is kept for ever. */
	readonly evidence_days: number | null;
	/** The default age, in days, for `shipfr prune --executions`; null: executions are kept for ever. */
	readonly executions_days: number | null;
	readonly transcripts: TranscriptsSetting;
}

/** The retention settings `config.json` sets; the others are at their defaults. */
export type RetentionSet = Partial<Retention>;

/** A number of days or entries: a whole number from `min` to `max`. */
export interface RetentionNumberSpec {
	readonly kind: "number";
	readonly unit: "days" | "entries";
	/** Null: absent means none (kept for ever). */
	readonly default: number | null;
	readonly min: number;
	readonly max: number;
}

/** A list of activity kinds. */
export interface RetentionKindsSpec {
	readonly kind: "kinds";
	readonly default: null;
}

/** One of a few words. */
export interface RetentionChoiceSpec {
	readonly kind: "choice";
	readonly default: TranscriptsSetting;
	readonly choices: readonly TranscriptsSetting[];
}

export type RetentionSpec = RetentionNumberSpec | RetentionKindsSpec | RetentionChoiceSpec;

/** Each retention setting's default and values (ADR 0033's table). */
export const RETENTION_SPECS: {
	readonly activity_days: RetentionNumberSpec;
	readonly activity_entries: RetentionNumberSpec;
	readonly activity_kinds: RetentionKindsSpec;
	readonly evidence_days: RetentionNumberSpec;
	readonly executions_days: RetentionNumberSpec;
	readonly transcripts: RetentionChoiceSpec;
} = {
	activity_days: {
		kind: "number",
		unit: "days",
		default: ACTIVITY_RETENTION_DAYS,
		min: 0,
		max: 3650,
	},
	activity_entries: {
		kind: "number",
		unit: "entries",
		default: ACTIVITY_MAX_ENTRIES,
		min: 1000,
		max: 1_000_000,
	},
	activity_kinds: { kind: "kinds", default: null },
	evidence_days: { kind: "number", unit: "days", default: null, min: 1, max: 36_500 },
	executions_days: { kind: "number", unit: "days", default: null, min: 1, max: 36_500 },
	transcripts: { kind: "choice", default: "keep", choices: ["keep", "refuse"] },
};

/** Every retention setting at its default: a registry with no `retention`. */
export const DEFAULT_RETENTION: Retention = {
	activity_days: ACTIVITY_RETENTION_DAYS,
	activity_entries: ACTIVITY_MAX_ENTRIES,
	activity_kinds: null,
	evidence_days: null,
	executions_days: null,
	transcripts: "keep",
};

/**
 * `retention.transcript_refused`'s details: the field that named a place outside the project (`links` of an execution
 * entry, `artifact` of an evidence record) and the item's place in a list (0 for a single value). Never the value.
 */
export interface TranscriptRefusedDetails {
	readonly field: string;
	readonly index: number;
}
