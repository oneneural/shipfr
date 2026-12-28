import {
	type Diagnostic,
	EVIDENCE_FOLDER,
	EXECUTIONS_FOLDER,
	type IssueDetail,
	type Outcome,
	type ProjectDetail,
	type ProjectPrune,
	type PruneExpected,
	type PruneFile,
	type PruneKind,
	type PruneProjectInput,
	type PruneReason,
	type ShipfrError,
	type WorkflowState,
} from "@shipfr/contracts";
import { publish } from "./events.ts";
import { loadEvidenceOf } from "./evidence.ts";
import { derivedEnd, type ExecutionFile, livenessOf, loadExecutions } from "./executions.ts";
import { loadProjectIssues, refOf } from "./issues.ts";
import { isRemoval, journaledWrite, keptAsideWarning } from "./journal.ts";
import { folderFailure } from "./link-out.ts";
import { caught, failure, success } from "./outcome.ts";
import type { Ports, RecordRemove } from "./ports.ts";
import { retentionOf } from "./retention.ts";
import { statesOf } from "./workflow.ts";
import { decorate, withWriteLock } from "./worktree.ts";

// `shipfr prune` (ADR 0033, SHIP-201, call 9-A): evidence and finished executions are project files, so only a person
// removes them, each one only if its bytes are still the ones that person was shown. Reviews, comments, requests, Git
// links, controls, issues and documents are never pruned.

type PrunePorts = Pick<
	Ports,
	"content" | "runtime" | "clock" | "locks" | "registry" | "git" | "seals" | "events" | "retention"
>;

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DAYS = 36_500;
const SHA256 = /^sha256:[0-9a-f]{64}$/;

/** One file the rules name now, as read under the lock (apply) or without it (a dry run). */
interface Candidate {
	readonly file: Omit<PruneFile, "result" | "error">;
	/** The issue it is about, as the change event names it. */
	readonly issue: IssueDetail;
	/** For the change event: the record's UID and what it showed. */
	readonly evidence?: {
		readonly uid: string | null;
		readonly outcome: "passed" | "failed" | null;
		readonly provenance: "self_reported" | "observed" | null;
		readonly criteria: readonly string[];
	};
	readonly execution?: { readonly uid: string; readonly outcome: string | null };
}

/** The ages asked for, by kind; null: that kind isn't pruned. */
interface Ages {
	readonly evidence: number | null;
	readonly execution: number | null;
}

/**
 * `pruneProject` (ADR 0033): a dry run lists the files the rules name and writes nothing; otherwise, under the project
 * lock, each file of `expected` the rules still name is removed by its own journaled removal, only at its listed
 * digest, and each removal is one activity entry. One file kept never stops the others.
 */
export async function pruneProject(
	ports: PrunePorts,
	project: ProjectDetail,
	input: Omit<PruneProjectInput, "scope" | "actor">,
): Promise<Outcome<ProjectPrune>> {
	const checked = checkInput(ports, input);
	if (!checked.ok) return checked;
	const { ages, dryRun, expected } = checked.value;
	const answer = (files: readonly PruneFile[], warnings: readonly Diagnostic[] = []) =>
		success<ProjectPrune>(
			{
				project: refOf(project),
				dry_run: dryRun,
				evidence_days: ages.evidence,
				executions_days: ages.execution,
				files,
				removed: files.filter((file) => file.result === "removed").length,
				skipped: files.filter(
					(file) =>
						file.result === "changed" || file.result === "kept" || file.result === "blocked",
				).length,
			},
			warnings,
		);
	if (dryRun) {
		const listed = await candidatesOf(ports, project, ages);
		if (!listed.ok) return listed;
		return answer(
			listed.value.candidates.map(({ file }) => ({ ...file, result: "listed" as const })),
			listed.value.warnings,
		);
	}
	return withWriteLock(ports, project, async (gate) => {
		const listed = await candidatesOf(ports, project, ages);
		if (!listed.ok) return listed;
		const byPath = new Map(listed.value.candidates.map((one) => [one.file.path, one]));
		const warnings: Diagnostic[] = [...listed.value.warnings];
		const files: PruneFile[] = [];
		for (const asked of expected) {
			const candidate = byPath.get(asked.path);
			if (candidate === undefined) {
				files.push(await notNamed(ports, project, asked));
				continue;
			}
			const done = await removeOne(ports, project, candidate, asked);
			warnings.push(...done.warnings);
			files.push(done.file);
		}
		return decorate(answer(files, warnings), gate.value, undefined);
	});
}

/** The input's values, checked before anything is read. */
function checkInput(
	ports: PrunePorts,
	input: Omit<PruneProjectInput, "scope" | "actor">,
): Outcome<{ ages: Ages; dryRun: boolean; expected: readonly PruneExpected[] }> {
	const bad = (field: string, message: string, hint?: string) =>
		failure<never>("invalid_input", message, {
			...(hint === undefined ? {} : { hint }),
			details: { field },
		});
	for (const field of ["dry_run", "evidence", "executions"] as const) {
		if (input[field] !== undefined && typeof input[field] !== "boolean") {
			return bad(field, `${field} must be true or false.`);
		}
	}
	const days = input.older_than_days;
	if (
		days !== undefined &&
		(typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > MAX_DAYS)
	) {
		return bad(
			"older_than_days",
			`older_than_days takes a whole number of days from 1 to ${MAX_DAYS}.`,
		);
	}
	const retention = retentionOf(ports);
	const asked = {
		evidence: input.evidence === true || input.executions !== true,
		execution: input.executions === true || input.evidence !== true,
	};
	const named = input.evidence === true || input.executions === true;
	const ages: Ages = {
		evidence: asked.evidence ? (days ?? retention.evidence_days) : null,
		execution: asked.execution ? (days ?? retention.executions_days) : null,
	};
	const missing = (["evidence", "execution"] as const).filter(
		(kind) => asked[kind] && ages[kind] === null,
	);
	if ((named && missing.length > 0) || (ages.evidence === null && ages.execution === null)) {
		const setting = (missing[0] ?? "evidence") === "evidence" ? "evidence_days" : "executions_days";
		return bad(
			"older_than_days",
			`Nothing says how old a file must be to go: give --older-than <days>, or set retention.${setting}. Nothing was removed.`,
			`For example: shipfr prune --older-than 180 --dry-run, or shipfr settings set retention.${setting} 180.`,
		);
	}
	const dryRun = input.dry_run === true;
	if (dryRun) return success({ ages, dryRun, expected: [] });
	if (!Array.isArray(input.expected)) {
		return bad(
			"expected",
			"A prune removes only the files a dry run listed: send them as expected, each with its path and sha256.",
			"Run it with dry_run first, then send its files back.",
		);
	}
	const seen = new Set<string>();
	for (const [index, item] of input.expected.entries()) {
		const ok =
			typeof item === "object" &&
			item !== null &&
			typeof item.path === "string" &&
			typeof item.sha256 === "string" &&
			SHA256.test(item.sha256) &&
			(item.path.startsWith(`${EVIDENCE_FOLDER}/`) ||
				item.path.startsWith(`${EXECUTIONS_FOLDER}/`));
		if (!ok) {
			return bad(
				"expected",
				`expected item ${index + 1} must be a path in ${EVIDENCE_FOLDER}/ or ${EXECUTIONS_FOLDER}/ and its sha256, as the dry run listed it.`,
			);
		}
		if (seen.has(item.path)) return bad("expected", `${item.path} is listed twice in expected.`);
		seen.add(item.path);
	}
	return success({ ages, dryRun, expected: input.expected });
}

/** Done or canceled, by the workflow's state categories; any other or unknown state is neither. */
function finishedAs(
	status: string | null,
	states: readonly WorkflowState[],
): "done" | "canceled" | null {
	const category = states.find((state) => state.slug === status)?.category;
	return category === "done" || category === "canceled" ? category : null;
}

function ageOf(at: string, now: number): number | null {
	const time = Date.parse(at);
	return Number.isFinite(time) ? Math.floor((now - time) / DAY_MS) : null;
}

/** Older than `days` whole days: more than that many days ago, to the millisecond. */
function olderThan(at: string, days: number, now: number): boolean {
	const time = Date.parse(at);
	return Number.isFinite(time) && now - time > days * DAY_MS;
}

/** Every file the rules name now, with the warnings a reader left (the runtime store unreadable, say). */
async function candidatesOf(
	ports: PrunePorts,
	project: ProjectDetail,
	ages: Ages,
): Promise<Outcome<{ candidates: Candidate[]; warnings: Diagnostic[] }>> {
	const loaded = await loadProjectIssues(ports.content, project);
	if (!loaded.ok) return loaded;
	const states = statesOf(loaded.value.workflow);
	const issues = loaded.value.files.map((file) => file.detail);
	const byUid = new Map(
		issues.filter((issue) => issue.uid !== null).map((issue) => [issue.uid, issue]),
	);
	const now = ports.clock.now().getTime();
	const candidates: Candidate[] = [];
	const warnings: Diagnostic[] = [];
	if (ages.evidence !== null) {
		const found = await evidenceCandidates(ports, project, issues, states, ages.evidence, now);
		if (!found.ok) return found;
		candidates.push(...found.value);
	}
	if (ages.execution !== null) {
		const found = await executionCandidates(ports, project, byUid, states, ages.execution, now);
		if (!found.ok) return found;
		candidates.push(...found.value.candidates);
		warnings.push(...found.value.warnings);
	}
	candidates.sort((a, b) => (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0));
	return success({ candidates, warnings });
}

/**
 * Evidence records older than `days`, whose issue is done or canceled, or that are stale for every criterion they
 * cover from a plan or criterion change. Staleness from a reopen alone keeps a record until its issue is done again.
 */
async function evidenceCandidates(
	ports: PrunePorts,
	project: ProjectDetail,
	issues: readonly IssueDetail[],
	states: readonly WorkflowState[],
	days: number,
	now: number,
): Promise<Outcome<Candidate[]>> {
	const folder = await ports.content.listEvidenceFiles(project.path);
	if (folder.kind === "unreadable") {
		return folderFailure(EVIDENCE_FOLDER, project.path, folder);
	}
	if (folder.names.length === 0) return success([]);
	const candidates: Candidate[] = [];
	for (const issue of issues) {
		if (issue.id === null || issue.uid === null) continue;
		const lower = `${issue.id.toLowerCase()}-ev`;
		if (!folder.names.some((name) => name.toLowerCase().startsWith(lower))) continue;
		// By the files alone: what was given here and lost never makes a record prunable.
		const loaded = await loadEvidenceOf(
			{ content: ports.content, seals: ports.seals, runtime: null },
			project,
			issue,
			issue.plan?.revision ?? null,
		);
		if (!loaded.ok) return loaded;
		const finished = finishedAs(issue.status, states);
		for (const record of loaded.value.records) {
			if (!record.valid || record.created_at === null || record.revision === null) continue;
			if (!olderThan(record.created_at, days, now)) continue;
			const stale =
				record.criteria.length > 0 &&
				record.criteria.every((criterion) =>
					criterion.stale.some((reason) => reason !== "reopened"),
				);
			const reason: PruneReason | null = finished ?? (stale ? "stale" : null);
			if (reason === null) continue;
			candidates.push({
				file: {
					kind: "evidence",
					id: record.id,
					path: record.file,
					issue: { uid: issue.uid, id: issue.id },
					at: record.created_at,
					age_days: ageOf(record.created_at, now) ?? 0,
					reason,
					sha256: record.revision,
				},
				issue,
				evidence: {
					uid: record.uid,
					outcome: record.outcome,
					provenance: record.provenance,
					criteria: record.criteria.map((criterion) => criterion.id),
				},
			});
		}
	}
	return success(candidates);
}

/**
 * When an execution ended: its last entry's `At`, when that entry closes it (`Ended`, or `Submitted`, which ends an
 * attempt too, ADR 0014) and the frontmatter records the end; null for one still open or ended by hand otherwise.
 */
function endedAt(file: ExecutionFile): string | null {
	const last = file.body?.entries.at(-1);
	if ((last?.kind !== "Ended" && last?.kind !== "Submitted") || file.outcome === null) return null;
	return last.facts.find(([label]) => label === "At")?.[1] ?? null;
}

/**
 * Execution files that ended more than `days` ago, on a done or canceled issue, with no live claim on
 * the issue and no live attempt in the runtime store. A store that can't be read lists none, with a warning.
 */
async function executionCandidates(
	ports: PrunePorts,
	project: ProjectDetail,
	issues: ReadonlyMap<string | null, IssueDetail>,
	states: readonly WorkflowState[],
	days: number,
	now: number,
): Promise<Outcome<{ candidates: Candidate[]; warnings: Diagnostic[] }>> {
	const loaded = await loadExecutions(ports.content, project.path, project);
	if (!loaded.ok) return loaded;
	if (loaded.value.length === 0) return success({ candidates: [], warnings: [] });
	const liveness = livenessOf(await ports.runtime.readExecutions(project.uid), ports.clock.now());
	if (liveness.kind === "unavailable") {
		return success({
			candidates: [],
			warnings: [
				{
					code: "claims.unavailable",
					severity: "warning",
					message:
						"No execution was listed: the runtime store can't be read, so ShipFR can't tell which attempts are live.",
				},
			],
		});
	}
	const candidates: Candidate[] = [];
	for (const file of loaded.value) {
		if (file.uid === null || file.issueUid === null || file.revision === null) continue;
		const at = endedAt(file);
		if (at === null || !olderThan(at, days, now)) continue;
		const issue = issues.get(file.issueUid);
		if (issue === undefined) continue;
		const finished = finishedAs(issue.status, states);
		if (finished === null) continue;
		// A live claim on the issue, or this attempt still live in the runtime store, keeps it.
		const claim = liveness.claims.get(file.issueUid);
		const claimLive =
			claim !== undefined &&
			claim.state === "held" &&
			claim.epoch === liveness.epoch.epoch &&
			liveness.time.now < Date.parse(claim.expiresAt);
		const row = liveness.rows.get(file.uid);
		const attemptLive =
			row !== undefined &&
			row.endedAt === null &&
			derivedEnd(row, claim ?? null, liveness.time, liveness.epoch) === null;
		if (claimLive || attemptLive) continue;
		const id = file.id ?? file.name.replace(/\.md$/, "");
		candidates.push({
			file: {
				kind: "execution",
				id,
				path: file.file,
				issue: { uid: issue.uid, id: issue.id },
				at,
				age_days: ageOf(at, now) ?? 0,
				reason: finished,
				sha256: file.revision,
			},
			issue,
			execution: { uid: file.uid, outcome: file.outcome },
		});
	}
	return success({ candidates, warnings: [] });
}

/** A file asked for that the rules don't name now: gone, changed, or kept because the rules no longer name it. */
async function notNamed(
	ports: PrunePorts,
	project: ProjectDetail,
	asked: PruneExpected,
): Promise<PruneFile> {
	const kind: PruneKind = asked.path.startsWith(`${EVIDENCE_FOLDER}/`) ? "evidence" : "execution";
	const name = asked.path.slice(asked.path.lastIndexOf("/") + 1);
	const read =
		kind === "evidence"
			? await ports.content.readEvidenceFile(project.path, name)
			: await ports.content.readExecutionFile(project.path, name);
	const current = read.kind === "read" ? read.source.revision : null;
	const base = {
		kind,
		id: name.replace(/\.md$/, ""),
		path: asked.path,
		issue: { uid: null, id: null },
		at: "",
		age_days: 0,
		reason: "done" as const,
		sha256: asked.sha256,
	};
	if (read.kind === "missing") return { ...base, result: "gone" };
	if (current !== null && current !== asked.sha256) {
		return { ...base, result: "changed", error: staleError(asked, current) };
	}
	return { ...base, result: "kept" };
}

function staleError(asked: PruneExpected, current: string): ShipfrError {
	return {
		code: "conflict.stale_revision",
		message: `${asked.path} changed since it was listed (${short(asked.sha256)}): it is now ${short(current)}, so it was kept.`,
		hint: "Run `shipfr prune --dry-run` again to see it as it is now.",
		details: { file: asked.path, expected_revision: asked.sha256, current_revision: current },
	};
}

/** Removes one listed file by its own journaled removal, then records its activity entry. */
async function removeOne(
	ports: PrunePorts,
	project: ProjectDetail,
	candidate: Candidate,
	asked: PruneExpected,
): Promise<{ file: PruneFile; warnings: readonly Diagnostic[] }> {
	const { file } = candidate;
	const operation = file.kind === "evidence" ? "evidence.remove" : "execution.remove";
	if (file.sha256 !== asked.sha256) {
		return {
			file: {
				...file,
				sha256: asked.sha256,
				result: "changed",
				error: staleError(asked, file.sha256),
			},
			warnings: [],
		};
	}
	let outcome: Outcome<RecordRemove>;
	/** Temporary files of earlier removals of this file left aside: never deleted, since their bytes weren't listed. */
	const survived: Diagnostic[] = [];
	try {
		outcome = await journaledWrite<RecordRemove>(
			ports,
			project,
			operation,
			null,
			async (session) => {
				// An earlier removal of this file that stopped and couldn't be told is cleared: this list read the file as it
				// is now (ADR 0033). Its own temporary file goes too, only if it holds the bytes that were listed then.
				for (const block of session.blocked) {
					if (!isRemoval(block) || block.file !== file.path) continue;
					const left = await ports.content.dropRemovalTemp(project.path, block);
					if (left !== null) survived.push(keptAsideWarning(file.path, left));
					await ports.runtime.dropWrite(block.id);
				}
				const journal = session.attempt({
					issueUid: null,
					issueId: file.id,
					expectedRevision: asked.sha256,
				});
				const removed = await ports.content.removeRecordFile(
					project.path,
					file.path,
					asked.sha256,
					journal,
				);
				if (removed.kind === "removed") session.wrote();
				return success(removed);
			},
		);
	} catch (error) {
		outcome = caught(error);
	}
	if (!outcome.ok) {
		// One file that can't be removed never stops the others: it is kept, and says why.
		const result = outcome.error.code === "conflict.write_interrupted" ? "blocked" : "kept";
		return { file: { ...file, result, error: outcome.error }, warnings: survived };
	}
	const { value } = outcome;
	const told = [...survived, ...outcome.warnings];
	if (value.kind === "kept") {
		return {
			file: {
				...file,
				result: "kept",
				error: {
					code: "io.failure",
					message: `${file.path} couldn't be removed: ${value.message}`,
					hint: "Nothing was lost. Run shipfr prune --dry-run to see it as it is now.",
				},
			},
			warnings:
				value.keptAside === null ? told : [...told, keptAsideWarning(file.path, value.keptAside)],
		};
	}
	if (value.kind === "changed") {
		const now = value.keptAside === null ? await currentRevision(ports, project, file) : null;
		return {
			file: {
				...file,
				result: "changed",
				error: staleError(asked, now ?? value.currentRevision),
			},
			warnings:
				value.keptAside === null ? told : [...told, keptAsideWarning(file.path, value.keptAside)],
		};
	}
	if (value.kind === "gone") return { file: { ...file, result: "gone" }, warnings: told };
	// After the entry is gone (ADR 0033's step 5): the activity entry, through the change event.
	publish(ports.events, removedChange(project, candidate));
	return { file: { ...file, result: "removed" }, warnings: told };
}

async function currentRevision(
	ports: PrunePorts,
	project: ProjectDetail,
	file: Candidate["file"],
): Promise<string | null> {
	const name = file.path.slice(file.path.lastIndexOf("/") + 1);
	const read =
		file.kind === "evidence"
			? await ports.content.readEvidenceFile(project.path, name)
			: await ports.content.readExecutionFile(project.path, name);
	return read.kind === "read" ? read.source.revision : null;
}

/** The change a removal publishes: `evidence.removed` or `execution.removed`, naming the record, its file and issue. */
function removedChange(
	project: ProjectDetail,
	candidate: Candidate,
): Parameters<typeof publish>[1] {
	const { file, issue } = candidate;
	const base = {
		origin: "shipfr" as const,
		project: { uid: project.uid, key: project.key, path: project.path },
		issue: {
			uid: issue.uid,
			id: issue.id,
			file: issue.file.slice(issue.file.lastIndexOf("/") + 1),
			previous_file: null,
		},
		revision: null,
		fields: null,
	};
	if (file.kind === "evidence") {
		return {
			...base,
			kind: "evidence.removed",
			evidence: {
				uid: candidate.evidence?.uid ?? null,
				id: file.id,
				file: file.path,
				outcome: candidate.evidence?.outcome ?? null,
				provenance: candidate.evidence?.provenance ?? null,
				criteria: candidate.evidence?.criteria ?? [],
			},
		};
	}
	return {
		...base,
		kind: "execution.removed",
		execution: {
			uid: candidate.execution?.uid ?? "",
			id: file.id,
			file: file.path,
			...(candidate.execution?.outcome == null ? {} : { outcome: candidate.execution.outcome }),
		},
	};
}

/** A revision as results show it: `sha256:` and the first 12 hex digits. */
function short(revision: string): string {
	return revision.slice(0, "sha256:".length + 12);
}
