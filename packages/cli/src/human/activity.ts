import {
	ACTIVITY_KINDS,
	type ActivityEntry,
	type ActivityList,
	type ActivityRetention,
	type WorkflowState,
} from "@shipfr/contracts";
import {
	columns,
	type HumanContext,
	moreLines,
	projectLine,
	shown,
	statusLabel,
} from "./format.ts";

// Human output of the activity log (ADR 0024): one line per change, newest first.

/** `activity`: when, (the project,) who and what, newest first. */
export function activityList(list: ActivityList, ctx: HumanContext): string {
	const { style } = ctx;
	const heading =
		list.project !== null ? projectLine(list.project, ctx) : "Activity in every project";
	const kept = keptLine(list.retention);
	if (list.entries.length === 0) {
		return `${[style.bold(heading), "", "No activity matches.", style.dim(kept)].join("\n")}\n`;
	}
	const workspace = list.scope === "workspace";
	const rows = list.entries.map((entry) => [
		localTime(entry.at, ctx.timeZone),
		...(workspace ? [entry.project.key ?? entry.project.uid] : []),
		whoOf(entry),
		// Where it was made, when the write said (SHIP-427). A write that added a secret because it said so says that too (ADR 0033).
		`${whatOf(entry, list.workflow_states[entry.project.uid])}${entry.via === null ? "" : `  via ${entry.via}`}${entry.allow_secret ? "  (secret allowed)" : ""}`,
	]);
	return `${[
		style.bold(heading),
		"",
		...columns([["WHEN", ...(workspace ? ["PROJECT"] : []), "WHO", "WHAT"], ...rows]),
		...moreLines(list.next_cursor, list.entries.length, ctx),
		// Said with the entries too when recording is off or narrowed, so a gap isn't read as nothing happening.
		...(list.retention.recording && list.retention.kinds === null ? [] : ["", style.dim(kept)]),
	].join("\n")}\n`;
}

/** What this machine keeps and records (ADR 0033): off, or the days and entries, and the kinds left out. */
function keptLine(retention: ActivityRetention): string {
	if (!retention.recording) {
		return "Activity is off on this machine: nothing new is recorded (shipfr settings set retention.activity_days <days> turns it on).";
	}
	const kept = `Kept ${retention.days} days, at most ${retention.entries.toLocaleString("en-US")} entries, on this machine.`;
	if (retention.kinds === null) return kept;
	const left = ACTIVITY_KINDS.filter((kind) => !retention.kinds?.includes(kind));
	return `${kept} Not recorded: ${left.join(", ")}.`;
}

/** Who made a change: the actor, with the agent profile when it differs; outside ShipFR for a file changed there. */
function whoOf(entry: ActivityEntry): string {
	if (entry.actor === null) {
		if (entry.agent !== null) return entry.agent;
		return entry.origin === "external" ? "outside ShipFR" : "someone";
	}
	return entry.agent !== null && entry.agent !== entry.actor
		? `${entry.actor} (${entry.agent})`
		: entry.actor;
}

/** What a change did, in a few words, naming its item; a move names its statuses by the project's workflow. */
function whatOf(entry: ActivityEntry, states: readonly WorkflowState[] = []): string {
	const issue =
		entry.issue === null ? "an issue" : shown(entry.issue.id, entry.issue.uid ?? "an issue");
	const title = entry.issue?.title == null ? "" : `  ${entry.issue.title}`;
	switch (entry.kind) {
		case "issue.created":
			return `created ${issue}${title}`;
		case "issue.edited": {
			const fields = entry.fields === null ? "" : ` (${entry.fields.join(", ")})`;
			return `${entry.origin === "external" ? "changed" : "edited"} ${issue}${fields}${title}`;
		}
		case "issue.moved": {
			const label = (slug: string | null | undefined): string =>
				slug == null ? "no status" : statusLabel(slug, states);
			const others = (entry.fields ?? []).filter((field) => field !== "status");
			const also = others.length === 0 ? "" : ` (and ${others.join(", ")})`;
			// A move made by override says so, with its reason and the review that records it (ADR 0026).
			const override = entry.move?.override ?? null;
			const by =
				override === null
					? ""
					: ` by override: ${override.reason}${override.review === null ? "" : ` (${override.review})`}`;
			// A move out of Done reopened the issue (ADR 0026): it says so, with the review that records it.
			const reopened = entry.review?.decision === "reopened" ? entry.review.id : null;
			return reopened === null
				? `moved ${issue} from ${label(entry.move?.from)} to ${label(entry.move?.to)}${also}${by}${title}`
				: `reopened ${issue}, moving it from ${label(entry.move?.from)} to ${label(entry.move?.to)} (${reopened})${also}${by}${title}`;
		}
		case "issue.renamed":
			return `renamed ${issue}'s file${title}`;
		case "issue.deleted":
			return `deleted ${issue}`;
		case "issue.claimed":
			return `claimed ${issue}${title}`;
		case "issue.released":
			return `released ${issue}${title}`;
		case "issue.revoked":
			return `revoked the claim on ${issue}${title}`;
		case "comment.added":
			return `commented on ${issue}${title}`;
		case "comment.changed":
			return `changed ${entry.comment === null ? "a comment" : `comment ${entry.comment.id}`} on ${issue}`;
		case "git_link.added": {
			const target = entry.git_link?.target ?? "a Git link";
			const state = entry.git_link?.state == null ? "" : ` (${entry.git_link.state}, as told)`;
			if (entry.git_link?.change === "removed") return `removed ${target} from ${issue}${title}`;
			if (entry.git_link?.change === "changed")
				return `changed ${target}${state} on ${issue}${title}`;
			return `linked ${target}${state} to ${issue}${title}`;
		}
		case "review.added": {
			const verb =
				entry.review?.decision === "approved"
					? "approved the plan of"
					: entry.review?.decision === "changes_requested"
						? "requested changes to the plan of"
						: "reviewed";
			return `${verb} ${issue}${entry.review === null ? "" : ` (${entry.review.id})`}${title}`;
		}
		case "review.changed":
			return `changed ${entry.review === null ? "a review" : `review ${entry.review.id}`} on ${issue}`;
		case "evidence.added": {
			const evidence = entry.evidence;
			if (evidence === null) return `recorded evidence on ${issue}${title}`;
			const how = [
				evidence.outcome,
				evidence.provenance === "self_reported" ? "self-reported" : evidence.provenance,
			]
				.filter((part) => part !== null)
				.join(", ");
			const covered = evidence.criteria.length === 0 ? "" : ` ${evidence.criteria.join(", ")}`;
			return `recorded evidence on ${issue}${covered} (${evidence.id}${how === "" ? "" : `, ${how}`})${title}`;
		}
		case "evidence.changed":
			return `changed ${entry.evidence === null ? "evidence" : `evidence ${entry.evidence.id}`} on ${issue}`;
		case "evidence.removed":
			return `pruned ${entry.evidence === null ? "evidence" : `evidence ${entry.evidence.id}`} of ${issue}${title}`;
		case "git_link.changed":
			return `changed ${entry.git_link === null ? "a Git link" : `Git link ${entry.git_link.id}`} on ${issue}`;
		case "document.saved":
			return `saved ${entry.document?.path ?? "a document"}`;
		case "execution.started":
			return `started ${entry.execution?.id ?? "an execution"} on ${issue}${title}`;
		case "execution.removed":
			return `pruned ${entry.execution?.id ?? "an execution"} of ${issue}${title}`;
		case "execution.ended": {
			const outcome = entry.execution?.outcome == null ? "" : ` (${entry.execution.outcome})`;
			return `ended ${entry.execution?.id ?? "an execution"}${outcome} on ${issue}${title}`;
		}
		case "project.added":
			return "added the project";
		case "project.restored":
			return entry.fields === null || entry.fields.length < 2
				? "restored the project from a backup"
				: `restored the project from a backup of ${entry.fields[0]} (ShipFR ${entry.fields[1]})`;
		case "project.edited":
			return entry.fields === null
				? "changed the project"
				: `changed the project's ${entry.fields.join(", ")}`;
		case "project.archived":
			return "archived the project";
		case "project.unarchived":
			return "unarchived the project";
		case "project.claims_reset":
			return "reset the project's claims";
	}
}

/** `2026-12-06 10:48` in the zone `TZ` names, else the system's. */
function localTime(iso: string, timeZone: string | undefined): string {
	const at = new Date(iso);
	if (Number.isNaN(at.getTime())) return iso;
	const options: Intl.DateTimeFormatOptions = {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	};
	let format: Intl.DateTimeFormat;
	try {
		format = new Intl.DateTimeFormat("en-US", { ...options, timeZone });
	} catch {
		format = new Intl.DateTimeFormat("en-US", options);
	}
	const part = Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]));
	return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}`;
}
