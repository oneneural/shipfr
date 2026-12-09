import type {
	ActivityEntry,
	ActivityKind,
	ActivityRetention,
	WorkflowState,
} from "@shipfr/contracts";
import { statusLabel } from "./statuses.ts";

/**
 * The Activity pages' helpers (SHIP-314.3, ADR 0024): the kind filter's groups, the URL's filters, who and what each
 * entry says, and the days the list is grouped by.
 */

/** The kind filter's choices: each a few kinds a person thinks of as one. */
export type ActivityGroup =
	| "created"
	| "edited"
	| "moved"
	| "claims"
	| "comments"
	| "git"
	| "reviews"
	| "evidence"
	| "documents"
	| "executions"
	| "projects";

export const ACTIVITY_GROUPS: readonly {
	readonly group: ActivityGroup;
	readonly label: string;
	readonly kinds: readonly ActivityKind[];
}[] = [
	{ group: "created", label: "Created", kinds: ["issue.created"] },
	{ group: "edited", label: "Edited", kinds: ["issue.edited", "issue.renamed", "issue.deleted"] },
	{ group: "moved", label: "Moved", kinds: ["issue.moved"] },
	{
		group: "claims",
		label: "Claims",
		kinds: ["issue.claimed", "issue.released", "issue.revoked", "project.claims_reset"],
	},
	{ group: "comments", label: "Comments", kinds: ["comment.added", "comment.changed"] },
	{ group: "git", label: "Git links", kinds: ["git_link.added", "git_link.changed"] },
	{ group: "reviews", label: "Plan reviews", kinds: ["review.added", "review.changed"] },
	{
		group: "evidence",
		label: "Evidence",
		kinds: ["evidence.added", "evidence.changed", "evidence.removed"],
	},
	{ group: "documents", label: "Documents", kinds: ["document.saved"] },
	{
		group: "executions",
		label: "Executions",
		kinds: ["execution.started", "execution.ended", "execution.removed"],
	},
	{
		group: "projects",
		label: "Projects",
		kinds: [
			"project.added",
			"project.restored",
			"project.edited",
			"project.archived",
			"project.unarchived",
		],
	},
];

/** The Activity pages' search values: who made the changes, and which group of kinds. */
export interface ActivityParams {
	readonly who?: string;
	readonly kind?: ActivityGroup;
}

/** The URL's filters: a group it doesn't know and an empty name are dropped. */
/**
 * What the Activity pages say this machine keeps (ADR 0033): off, or the days, and the groups of kinds it doesn't
 * record, so a gap isn't read as nothing happening.
 */
export function keptText(retention: ActivityRetention): string {
	if (!retention.recording) {
		return "Activity is off on this machine: nothing new is recorded. The changes kept from before are shown.";
	}
	const kept = `Changes made on this machine, kept ${retention.days} days.`;
	const chosen = retention.kinds;
	if (chosen === null) return kept;
	const left = ACTIVITY_GROUPS.filter((group) =>
		group.kinds.every((kind) => !chosen.includes(kind)),
	);
	const some = ACTIVITY_GROUPS.filter(
		(group) => !left.includes(group) && group.kinds.some((kind) => !chosen.includes(kind)),
	);
	// In a sentence: "comments", but "Git links" keeps its capital.
	const word = (label: string): string =>
		label.replace(/^(?!Git\b)./, (first) => first.toLowerCase());
	const parts = [
		...left.map((group) => word(group.label)),
		...some.map((group) => `some ${word(group.label)}`),
	];
	return parts.length === 0 ? kept : `${kept} Not recorded: ${parts.join(", ")}.`;
}

export function activityParams(raw: Record<string, unknown>): ActivityParams {
	const who = typeof raw.who === "string" && raw.who.trim() !== "" ? raw.who.trim() : undefined;
	const kind = ACTIVITY_GROUPS.find((each) => each.group === raw.kind)?.group;
	return { ...(who === undefined ? {} : { who }), ...(kind === undefined ? {} : { kind }) };
}

/** The kinds a group stands for; none for every kind. */
export function kindsOf(group: ActivityGroup | undefined): readonly ActivityKind[] | undefined {
	return ACTIVITY_GROUPS.find((each) => each.group === group)?.kinds;
}

/** Who an entry names, as the row shows them. */
export interface Who {
	readonly name: string;
	/** The agent profile, when there is one and it isn't the name. */
	readonly agent: string | null;
	/** A file changed outside ShipFR: no one is named. */
	readonly outside: boolean;
}

export function whoOf(entry: ActivityEntry): Who {
	if (entry.actor === null) {
		if (entry.agent !== null) return { name: entry.agent, agent: null, outside: false };
		return entry.origin === "external"
			? { name: "Outside ShipFR", agent: null, outside: true }
			: { name: "Someone", agent: null, outside: false };
	}
	return {
		name: entry.actor,
		agent: entry.agent !== null && entry.agent !== entry.actor ? entry.agent : null,
		outside: false,
	};
}

/** What the row says after who: the verb before the item, and what follows it ("from To Do to In Progress"). */
export interface What {
	readonly verb: string;
	readonly after: string | null;
}

export function whatOf(entry: ActivityEntry, states: readonly WorkflowState[] | undefined): What {
	const label = (slug: string | null): string =>
		slug === null ? "no status" : statusLabel(slug, states);
	switch (entry.kind) {
		case "issue.created":
			return { verb: "created", after: null };
		case "issue.edited":
			return {
				verb: entry.origin === "external" ? "changed" : "edited",
				after:
					entry.fields === null || entry.fields.length === 0
						? null
						: fieldList(entry.fields.map(fieldLabel)),
			};
		case "issue.moved": {
			const others = (entry.fields ?? []).filter((field) => field !== "status");
			// A move out of Done reopened the issue (ADR 0026): it says so, with the review that records it.
			const reopened = entry.review?.decision === "reopened" ? entry.review.id : null;
			return {
				verb: reopened === null ? "moved" : "reopened",
				after: `${reopened === null ? "" : "moving it "}from ${label(entry.move?.from ?? null)} to ${label(entry.move?.to ?? null)}${reopened === null ? "" : ` (${reopened})`}${overrideText(entry.move?.override ?? null)}${others.length === 0 ? "" : `, and edited ${fieldList(others.map(fieldLabel))}`}`,
			};
		}
		case "issue.renamed":
			return { verb: "renamed the file of", after: null };
		case "issue.deleted":
			return { verb: "deleted", after: null };
		case "issue.claimed":
			return { verb: "claimed", after: null };
		case "issue.released":
			return { verb: "released", after: null };
		case "issue.revoked":
			return { verb: "revoked the claim on", after: null };
		case "comment.added":
			return { verb: "commented on", after: null };
		case "comment.changed":
			return { verb: "changed a comment on", after: null };
		case "git_link.added": {
			const target = entry.git_link?.target ?? "a Git link";
			const state = entry.git_link?.state == null ? "" : ` (${entry.git_link.state}, as told)`;
			if (entry.git_link?.change === "removed")
				return { verb: `removed ${target} from`, after: null };
			if (entry.git_link?.change === "changed")
				return { verb: `changed ${target}${state} on`, after: null };
			return { verb: `linked ${target}${state} to`, after: null };
		}
		case "review.added":
			return {
				verb:
					entry.review?.decision === "approved"
						? "approved the plan of"
						: entry.review?.decision === "changes_requested"
							? "requested changes to the plan of"
							: "reviewed",
				after: entry.review?.id ?? null,
			};
		case "review.changed":
			return { verb: "changed a review on", after: entry.review?.id ?? null };
		case "evidence.added": {
			const evidence = entry.evidence;
			const how =
				evidence === null
					? []
					: [
							evidence.outcome,
							evidence.provenance === "self_reported" ? "self-reported" : evidence.provenance,
						].filter((part) => part !== null);
			return {
				verb: `recorded ${how.length === 0 ? "" : `${how.join(", ")} `}evidence${evidence !== null && evidence.criteria.length > 0 ? ` for ${evidence.criteria.join(", ")}` : ""} on`,
				after: evidence?.id ?? null,
			};
		}
		case "evidence.changed":
			return { verb: "changed evidence on", after: entry.evidence?.id ?? null };
		case "evidence.removed":
			return { verb: "pruned evidence of", after: entry.evidence?.id ?? null };
		case "git_link.changed":
			return { verb: "changed a Git link on", after: entry.git_link?.id ?? null };
		case "document.saved":
			return { verb: "saved", after: null };
		case "execution.started":
			return { verb: "started work on", after: entry.execution?.id ?? null };
		case "execution.removed":
			return { verb: "pruned an attempt of", after: entry.execution?.id ?? null };
		case "execution.ended":
			return {
				verb: "ended work on",
				after:
					entry.execution === null
						? null
						: `${entry.execution.id}${entry.execution.outcome === null ? "" : `, ${entry.execution.outcome}`}`,
			};
		case "project.added":
			return { verb: "added the project", after: null };
		case "project.restored":
			return {
				verb: "restored the project from a backup",
				after: entry.fields === null || entry.fields.length < 1 ? null : `of ${entry.fields[0]}`,
			};
		case "project.edited":
			return {
				verb: "changed the project",
				after: entry.fields === null ? null : fieldList(entry.fields.map(fieldLabel)),
			};
		case "project.archived":
			return { verb: "archived the project", after: null };
		case "project.unarchived":
			return { verb: "unarchived the project", after: null };
		case "project.claims_reset":
			return { verb: "reset the project's claims", after: null };
	}
}

const FIELD_LABELS: Readonly<Record<string, string>> = {
	parent_uid: "parent",
	milestone_uid: "milestone",
	epic_uid: "epic",
	cycle_uid: "cycle",
	release_uid: "release",
	blocked_by: "dependencies",
	blocked: "blocked",
	blocked_type: "blocked type",
	blocked_reason: "blocked note",
	blocked_owner: "blocked owner",
	blocked_next_action: "next action",
	acceptance_criteria: "acceptance criteria",
	definition_of_done: "definition of done",
	rank: "order",
	documentation: "documentation",
	repositories: "repositories",
};

function fieldLabel(field: string): string {
	// Only the table's own fields: a field named `constructor` is shown as written.
	return (
		(Object.hasOwn(FIELD_LABELS, field) ? FIELD_LABELS[field] : undefined) ??
		field.replaceAll("_", " ")
	);
}

/** "title", "title and labels", "title, labels and priority". */
function fieldList(fields: readonly string[]): string {
	if (fields.length <= 1) return fields.join("");
	return `${fields.slice(0, -1).join(", ")} and ${fields.at(-1)}`;
}

/** Entries grouped by the day they happened in this browser's time zone, newest first, each day once. */
export function byDay(
	entries: readonly ActivityEntry[],
	now: number,
): readonly {
	readonly day: string;
	readonly label: string;
	readonly entries: readonly ActivityEntry[];
}[] {
	const days: { day: string; label: string; entries: ActivityEntry[] }[] = [];
	for (const entry of entries) {
		const at = new Date(entry.at);
		const day = Number.isNaN(at.getTime()) ? "" : localDay(at);
		const last = days.at(-1);
		if (last !== undefined && last.day === day) last.entries.push(entry);
		else days.push({ day, label: dayLabel(at, now), entries: [entry] });
	}
	return days;
}

function localDay(at: Date): string {
	return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
}

/** "Today", "Yesterday", else the date ("Mon, 30 Nov"; with the year when it isn't this one). */
export function dayLabel(at: Date, now: number, locale?: string): string {
	if (Number.isNaN(at.getTime())) return "Unknown day";
	const today = new Date(now);
	if (localDay(at) === localDay(today)) return "Today";
	const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
	if (localDay(at) === localDay(yesterday)) return "Yesterday";
	return at.toLocaleDateString(locale, {
		weekday: "short",
		month: "short",
		day: "numeric",
		...(at.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
	});
}

/** The names a "Person or agent" filter suggests: everyone named in the entries read so far, each once, sorted. */
export function namesIn(entries: readonly ActivityEntry[]): readonly string[] {
	const names = new Set<string>();
	for (const entry of entries) {
		if (entry.actor !== null) names.add(entry.actor);
		if (entry.agent !== null) names.add(entry.agent);
	}
	return [...names].sort((a, b) => a.localeCompare(b));
}

/** A move a person overrode (ADR 0026): by override, its reason and the review that records it. */
function overrideText(override: NonNullable<ActivityEntry["move"]>["override"]): string {
	if (override === null) return "";
	return ` by override: ${override.reason}${override.review === null ? "" : ` (${override.review})`}`;
}
