import type { ClaimHolder, Diagnostic, Outcome, ProjectDetail } from "@shipfr/contracts";
import { faultOf, isControlName, loadRecord, namesAttemptControl } from "./controls.ts";
import type { ClaimReader, ContentReader } from "./ports.ts";

// How an agent session that is its own runner hears of a control (ADR 0030): a warning on its next call on the issue,
// `execution.control_pending`, for each control on its live attempt that no one has answered yet.

/**
 * The `execution.control_pending` warnings for a holder's call on an issue: one per control on the caller's live
 * attempt with no acknowledgement that counts. Costs one runtime read and one listing of `.shipfr/controls/`, then reads only
 * the files named for the attempt (any case); none for a caller that holds no live attempt there.
 */
export async function controlNotices(
	ports: { readonly content: ContentReader; readonly reader: ClaimReader },
	project: ProjectDetail,
	issueUid: string | null,
	holder: unknown,
): Promise<Diagnostic[]> {
	const token =
		typeof holder === "object" && holder !== null
			? (holder as Partial<ClaimHolder>).token
			: undefined;
	if (issueUid === null || typeof token !== "string") return [];
	const read = await ports.reader.readClaim({ projectUid: project.uid, issueUid }, token);
	if (read.kind !== "read" || read.holds !== true || read.record === null) return [];
	const generation = read.record.generation;
	const live = read.executions.find((row) => row.endedAt === null && row.generation === generation);
	if (live === undefined) return [];
	const folder = await ports.content.listControlFiles(project.path);
	if (folder.kind === "unreadable") return [];
	const names = new Set(folder.names);
	const mine = folder.names.filter(
		(name) => isControlName(name) && namesAttemptControl(live.id)(name),
	);
	const warnings: Diagnostic[] = [];
	for (const name of mine.sort()) {
		const record = await loadRecord(ports.content, project.path, project.uid, name, names);
		if (record === null) continue;
		const { control } = record;
		// Answered only by an acknowledgement that counts: one ignored (`control.ack_ignored`) leaves it unanswered.
		if (record.ack !== null && faultOf(control, record.ack) === null) continue;
		if (!control.valid || control.executionUid !== live.uid || control.kind === null) continue;
		const id = control.id ?? name.slice(0, -".md".length);
		const who = control.agent ?? control.actor ?? "someone";
		const reason = (control.body ?? "").trim();
		const then =
			control.kind === "cancel"
				? `stop, then release with control ${id}`
				: `end this attempt and have it started again with dispatch key ${id}`;
		warnings.push({
			code: "execution.control_pending",
			severity: "warning",
			message: `${who} asked to ${control.kind} ${live.id} (${id})${reason === "" ? "" : `: ${firstLine(reason)}`}. Acknowledge ${id}: accepted, then ${then}; or refused, with a reason.`,
			details: {
				id,
				kind: control.kind,
				execution: live.id,
				reason,
				actor: control.actor,
				agent: control.agent,
				via: control.via,
			},
		});
	}
	return warnings;
}

/** The warnings added to a successful outcome; a failure is left as it is. */
export function withNotices<T>(outcome: Outcome<T>, notices: readonly Diagnostic[]): Outcome<T> {
	if (!outcome.ok || notices.length === 0) return outcome;
	return { ...outcome, warnings: [...outcome.warnings, ...notices] };
}

function firstLine(text: string): string {
	const line = text.split("\n")[0] ?? "";
	return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}
