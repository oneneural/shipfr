import {
	type ClaimView,
	type ControlView,
	type Diagnostic,
	EXECUTION_ENTRIES_DEFAULT,
	EXECUTION_ENTRIES_MAX,
	EXECUTION_LIST_DEFAULT,
	EXECUTION_LIST_MAX,
	EXECUTIONS_FOLDER,
	type ExecutionAttempt,
	type ExecutionList,
	type ExecutionShow,
	type ExecutionSummary,
	type ExecutionView,
	type ListExecutionsInput,
	type Outcome,
	type ProjectDetail,
	type RequestView,
	type ShowExecutionInput,
} from "@shipfr/contracts";
import { AGENT_NAME } from "./agents.ts";
import { claimTime } from "./claims.ts";
import { attemptControls } from "./control-reads.ts";
import { overlapWarnings, projectSummaries, withOverlaps } from "./execution-overlap.ts";
import {
	attemptChain,
	byRecord,
	type ExecutionFile,
	endedMismatch,
	findAttempts,
	isListedAttempt,
	type Liveness,
	livenessOf,
	loadAttempts,
	loadExecutions,
	namesIssue,
	parseExecutionRef,
	shownEntries,
	splitExecutionId,
	summarize,
	viewExecution,
	viewOfLive,
} from "./executions.ts";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import { pageOf } from "./page.ts";
import { isInside } from "./paths.ts";
import type {
	ClaimRead,
	ClaimReader,
	Clock,
	ContentReader,
	GitReader,
	ReviewSeals,
} from "./ports.ts";
import {
	askingExecutions,
	currentRequests,
	issueRequestsOf,
	type RequestReadPorts,
	requestsSince,
} from "./requests.ts";

interface ReadPorts {
	readonly content: ContentReader;
	readonly claims: { readonly reader: ClaimReader; readonly clock: Clock };
	/** For the pending requests that make an execution `waiting` (ADR 0029). */
	readonly seals: ReviewSeals;
	/** False when the checkout is known to be off its home branch, so a missing file is no warning. */
	readonly atHome?: boolean;
}

/**
 * A project's executions, newest first (ADR 0014): each file's frontmatter and its state from one read-only pass
 * over the runtime store, which never creates or migrates it. Filtered by issue, profile and liveness; a page of
 * bounded rows without text.
 */
export async function listExecutions(
	{ content, claims, seals, git, atHome }: ReadPorts & { readonly git: Pick<GitReader, "inspect"> },
	project: ProjectDetail,
	ask: Omit<ListExecutionsInput, "scope">,
): Promise<Outcome<ExecutionList>> {
	const limit = checkLimit(ask.limit, EXECUTION_LIST_MAX);
	if (!limit.ok) return limit;
	if (ask.live !== undefined && typeof ask.live !== "boolean") {
		return failure("invalid_input", "live must be true or false.", { details: { field: "live" } });
	}
	if (ask.agent !== undefined && (typeof ask.agent !== "string" || !AGENT_NAME.test(ask.agent))) {
		return failure("invalid_input", `${JSON.stringify(ask.agent)} is not an agent profile name.`, {
			details: { field: "agent", value: ask.agent ?? null },
		});
	}
	let issue: { readonly uid: string; readonly id: string | null } | null = null;
	if (ask.issue !== undefined) {
		const wanted = parseIssueRef(ask.issue);
		if (!wanted.ok) return wanted;
		const loaded = await loadIssues(content, project);
		if (!loaded.ok) return loaded;
		const found = findIssue(loaded.value, wanted.value, project);
		if (!found.ok) return found;
		const { uid, id } = found.value.detail;
		if (uid === null) return success(emptyList(project));
		issue = { uid, id };
	}
	const keep = issue?.id == null ? undefined : namesIssue(issue.id);
	const files = await loadExecutions(content, project.path, project, keep);
	if (!files.ok) return files;
	const read = await claims.reader.readExecutions(project.uid);
	const liveness = livenessOf(
		read,
		claims.clock.now(),
		await askingExecutions({ content, seals }, project),
		atHome,
	);
	const attempts = await loadAttempts(content, project, liveness, {
		files: files.value,
		listed: true,
		...(keep === undefined ? {} : { keep }),
		...(issue === null ? {} : { issueUid: issue.uid }),
	});
	if (!attempts.ok) return attempts;
	const kept = attempts.value
		.filter((file) => issue === null || file.issueUid === issue.uid)
		.map((file) => summarize(file, liveness, issueIdOf(file)))
		.filter(isListedAttempt)
		.filter((row) => ask.agent === undefined || row.agent === ask.agent)
		.filter((row) => ask.live === undefined || isLive(row) === ask.live)
		.sort(newestFirst);
	// The overlaps of the live rows, against every live attempt of the project (ADR 0030).
	const rows = kept.some(isLive)
		? await withOverlaps(
				content,
				project,
				issue === null && ask.agent === undefined
					? attempts.value.map((file) => ({
							file,
							summary: summarize(file, liveness, issueIdOf(file)),
							commonDir: commonDirOf(liveness, file.uid),
						}))
					: await projectSummaries(content, project, liveness),
				kept,
			)
		: kept;
	const page = pageOf(
		rows,
		JSON.stringify([
			"executions",
			project.uid,
			issue?.uid ?? null,
			ask.agent ?? null,
			ask.live ?? null,
		]),
		{ limit: limit.value ?? EXECUTION_LIST_DEFAULT, cursor: ask.cursor },
	);
	if (!page.ok) return page;
	return success(
		{
			project: refOf(project),
			executions:
				issue === null
					? page.value.rows
					: await withWorkFolders({ content, git }, project, liveness, page.value.rows),
			total: rows.length,
			next_cursor: page.value.next_cursor,
		},
		unavailableWarning(read.kind === "unavailable" ? read.message : null),
	);
}

/**
 * The ended executions of these issues, newest first, as `listExecutions` gives them (SHIP-410.2). `skip` says a file
 * is named for an issue that isn't one of them, so it isn't read; one the runtime store ties to an asked issue by UID
 * is read whatever its name, so an issue that has a new ID keeps the executions named for its old one.
 */
export async function endedExecutions(
	{ content, claims }: Pick<ReadPorts, "content" | "claims">,
	project: ProjectDetail,
	issues: ReadonlySet<string>,
	skip: (name: string) => boolean,
): Promise<Outcome<readonly ExecutionSummary[]>> {
	const files = await loadExecutions(content, project.path, project, (name) => !skip(name));
	if (!files.ok) return files;
	// After the files, as `listExecutions` reads them: a row is there for every execution file read.
	const read = await claims.reader.readExecutions(project.uid);
	const have = new Set(files.value.map((file) => file.file));
	const others = new Set(
		(read.kind === "read" ? read.executions : [])
			.filter((row) => issues.has(row.issueUid) && !have.has(row.file))
			.map((row) => row.file.slice(row.file.lastIndexOf("/") + 1)),
	);
	const renamed =
		others.size === 0
			? null
			: await loadExecutions(content, project.path, project, (name) => others.has(name));
	if (renamed !== null && !renamed.ok) return renamed;
	const liveness = livenessOf(read, claims.clock.now());
	return success(
		[...files.value, ...(renamed?.value ?? [])]
			.filter((file) => file.issueUid !== null && issues.has(file.issueUid))
			.map((file) => summarize(file, liveness, issueIdOf(file)))
			.filter((row) => !isLive(row))
			.sort(newestFirst),
		unavailableWarning(read.kind === "unavailable" ? read.message : null),
	);
}

/**
 * One execution (ADR 0014): by its ID or UID, or by an issue, then its live execution, else its latest one. With its
 * state, the last handoff in full, and its entries newest first, a page at a time. Reads only.
 */
export async function showExecution(
	{ content, claims, seals, atHome }: ReadPorts,
	project: ProjectDetail,
	ask: Omit<ShowExecutionInput, "scope">,
): Promise<Outcome<ExecutionShow>> {
	const limit = checkLimit(ask.limit, EXECUTION_ENTRIES_MAX);
	if (!limit.ok) return limit;
	const loaded = await loadIssues(content, project);
	if (!loaded.ok) return loaded;
	const issues = loaded.value;
	const read = await claims.reader.readExecutions(project.uid);
	const liveness = livenessOf(
		read,
		claims.clock.now(),
		await askingExecutions({ content, seals }, project),
		atHome,
	);

	const ref = parseExecutionRef(ask.ref);
	let candidates: ExecutionFile[];
	let byIssue = false;
	if (ref.kind === "id") {
		// Its issue's executions, so a copy named for the issue shows as a duplicate (ADR 0037 C10).
		const issueId = splitExecutionId(ref.id)?.issue;
		const files = await findAttempts(
			content,
			project,
			ref,
			liveness,
			issueId === undefined ? undefined : namesIssue(issueId),
		);
		if (!files.ok) return files;
		candidates = files.value;
	} else {
		const all = await loadAttempts(content, project, liveness);
		if (!all.ok) return all;
		candidates = ref.kind === "uid" ? all.value.filter((file) => file.uid === ref.uid) : [];
		if (candidates.length === 0) {
			// Not an execution: an issue, whose live execution (else its latest) is shown.
			const wanted = parseIssueRef(ask.ref);
			if (!wanted.ok) {
				return failure(
					"invalid_input",
					`"${ask.ref}" is not an execution or issue reference: use an execution ID such as ATL-44-e1, an issue ID such as ATL-44, or a UID.`,
					{ details: { ref: ask.ref } },
				);
			}
			const found = findIssue(issues, wanted.value, project);
			if (!found.ok) {
				if (ref.kind === "uid" && found.error.code === "not_found.issue") {
					return notFound(project, ask.ref, "missing");
				}
				return found;
			}
			const uid = found.value.detail.uid;
			const summaries = all.value
				.filter((file) => uid !== null && file.issueUid === uid)
				.map((file) => ({ file, row: summarize(file, liveness, null) }))
				.filter(({ row }) => isListedAttempt(row));
			if (summaries.length === 0) return notFound(project, ask.ref, "none");
			const live = summaries.find(({ row }) => isLive(row));
			candidates = [
				live?.file ??
					(summaries.sort((a, b) => newestFirst(a.row, b.row))[0]?.file as ExecutionFile),
			];
			byIssue = true;
		}
	}
	if (candidates.length === 0) return notFound(project, ask.ref, "missing");
	if (candidates.length > 1 && !byIssue) {
		return failure(
			"not_found.execution",
			`${candidates.length} files in ${EXECUTIONS_FOLDER} are ${ask.ref}: ${candidates.map((file) => file.file).join(", ")}.`,
			{
				hint: "Show one by its UID, and give the copied file a new uid and id.",
				details: {
					ref: ask.ref,
					reason: "duplicate",
					candidates: candidates.map(({ uid, id, file }) => ({ uid, id, file })),
				},
			},
		);
	}
	const file = candidates[0] as ExecutionFile;
	const issue = issues.find((candidate) => candidate.detail.uid === file.issueUid);
	const summary = summarize(file, liveness, issue?.detail.id ?? issueIdOf(file));
	const mismatch = endedMismatch(file, summary, liveness);
	const own = mismatch === null ? summary.diagnostics : [...summary.diagnostics, mismatch];
	const diagnostics: Diagnostic[] =
		issue === undefined && file.issueUid !== null
			? [
					...own,
					{
						code: "link.unresolved",
						severity: "warning",
						message: `\`issue_uid\` ${file.issueUid} names no issue of the project.`,
						key: "issue_uid",
					},
				]
			: [...own];
	const requests = await executionRequestsOf({ content, seals }, project, summary);
	const attempts = await attemptsOf(content, project, file, liveness, summary.issue.id);
	const [overlapped = summary] = isLive(summary)
		? await withOverlaps(content, project, await projectSummaries(content, project, liveness), [
				summary,
			])
		: [summary];
	const shown = shownExecution(
		project,
		file,
		{ ...overlapped, diagnostics },
		{ limit: limit.value, cursor: ask.cursor },
		[
			...unavailableWarning(read.kind === "unavailable" ? read.message : null),
			...requests.warnings,
			...overlapWarnings(overlapped),
		],
		requests.requests,
		attempts,
		liveness,
	);
	return withControls(
		shown,
		await attemptControls(
			{ content, claims, seals, ...(atHome === undefined ? {} : { atHome }) },
			project,
			file.uid,
		),
	);
}

/** An execution's controls (ADR 0030) on its result, when it has any. */
export function withControls<T extends ExecutionShow>(
	shown: Outcome<T>,
	controls: readonly ControlView[] | null,
): Outcome<T> {
	if (!shown.ok || controls === null) return shown;
	return { ...shown, value: { ...shown.value, controls } };
}

/**
 * The attempts chain an execution belongs to (ADR 0030), from its issue's executions; just itself when they can't be
 * read, or it names no issue.
 */
export async function attemptsOf(
	content: ContentReader,
	project: ProjectDetail,
	file: ExecutionFile,
	liveness: Liveness,
	issueId: string | null,
): Promise<ExecutionAttempt[]> {
	const loaded =
		file.issueUid === null
			? null
			: await loadAttempts(content, project, liveness, {
					issueUid: file.issueUid,
					keep: issueId === null ? () => true : namesIssue(issueId),
				});
	const files =
		loaded?.ok === true ? loaded.value.filter((one) => one.issueUid === file.issueUid) : [];
	return attemptChain(file, files, liveness, issueId);
}

/**
 * The requests `execution show` and a resume carry (ADR 0029): its issue's pending ones, and those resolved since the
 * issue's execution before it started (`requestsSince`), so a resume sees an answer given while no session ran. Null
 * with a warning when the folder can't be read; null for an execution that names no issue.
 */
export async function executionRequestsOf(
	ports: RequestReadPorts,
	project: ProjectDetail,
	summary: Pick<ExecutionSummary, "issue" | "started_at">,
): Promise<{ readonly requests: RequestView[] | null; readonly warnings: Diagnostic[] }> {
	if (summary.issue.uid === null) return { requests: null, warnings: [] };
	const views = await issueRequestsOf(ports, project, {
		uid: summary.issue.uid,
		id: summary.issue.id,
	});
	if (!views.ok) {
		return {
			requests: null,
			warnings: [
				{ code: "requests.unreadable", severity: "warning", message: views.error.message },
			],
		};
	}
	// The issue's executions' starts; when they can't be read, those resolved since this one started, as before.
	const executions = await loadExecutions(
		ports.content,
		project.path,
		project,
		summary.issue.id === null ? undefined : namesIssue(summary.issue.id),
	);
	const since = executions.ok
		? requestsSince(
				summary.started_at,
				executions.value
					.filter((file) => file.issueUid === summary.issue.uid)
					.map((file) => file.startedAt),
			)
		: summary.started_at;
	return { requests: currentRequests(views.value, since), warnings: [] };
}

/**
 * `execution show`'s answer for one execution read already, with its summary: the last handoff in full and a page of
 * its entries, newest first, an end that only the file says marked. Also the answer of a resume (ADR 0014), from the file it just appended to.
 */
export function shownExecution(
	project: ProjectDetail,
	file: ExecutionFile,
	summary: ExecutionSummary,
	ask: { readonly limit?: number | undefined; readonly cursor?: string | undefined },
	warnings: readonly Diagnostic[],
	requests: readonly RequestView[] | null,
	attempts: readonly ExecutionAttempt[],
	liveness: Liveness,
): Outcome<ExecutionShow> {
	const entries = shownEntries(file, liveness).reverse();
	const lastHandoff = entries.find((entry) => entry.kind === "handoff") ?? null;
	const page = pageOf(entries, JSON.stringify(["execution", file.uid, file.id]), {
		limit: ask.limit ?? EXECUTION_ENTRIES_DEFAULT,
		cursor: ask.cursor,
	});
	if (!page.ok) return page;
	return success(
		{
			project: refOf(project),
			execution: summary,
			preamble: file.body?.preamble ?? "",
			last_handoff: lastHandoff,
			entries: page.value.rows,
			next_cursor: page.value.next_cursor,
			attempts,
			...(requests === null ? {} : { requests }),
		},
		warnings,
	);
}

/**
 * The live execution under an issue's live claim, as `issue show` gives it (ADR 0014): from the claim read it already
 * made, and that one execution's file; without the file, from the record of its start. Null when there is none of them.
 * With the warning that its file is gone, names someone else than runs it, or says that it ended, since the view has no
 * diagnostics.
 */
export async function liveExecutionOf(
	content: ContentReader,
	project: ProjectDetail,
	issueId: string | null,
	read: ClaimRead,
	claim: ClaimView | null,
	clock: Date,
	asking: ReadonlyMap<string, string>,
	atHome = true,
): Promise<{ readonly execution: ExecutionView; readonly warnings: readonly Diagnostic[] } | null> {
	if (read.kind !== "read" || claim === null || read.record === null) return null;
	const row = read.executions.find(
		(candidate) => candidate.endedAt === null && candidate.generation === claim.generation,
	);
	if (row === undefined) return null;
	const liveness: Liveness = {
		kind: "read",
		rows: new Map([[row.uid, row]]),
		claims: new Map([[row.issueUid, read.record]]),
		time: claimTime(clock, read.highWater),
		epoch: { epoch: read.epoch, rotatedAt: null, reason: null, by: null },
		asking,
		appending: read.appending,
		atHome,
	};
	const name = row.file.slice(EXECUTIONS_FOLDER.length + 1);
	const source = await content.readExecutionFile(project.path, name);
	const own = source.kind === "missing" ? null : viewExecution(name, source, project);
	let file = own?.uid === row.uid ? byRecord(own, row) : undefined;
	if (file === undefined && row.started !== undefined) {
		// Not under its own name: looked for under every other before it is told from the record.
		const all = await loadAttempts(content, project, liveness);
		if (all.ok) file = all.value.find((one) => one.uid === row.uid);
	}
	if (file === undefined) return null;
	const summary = summarize(file, liveness, issueId);
	const execution = viewOfLive(summary);
	if (execution === null) return null;
	const warnings = summary.diagnostics.filter(
		({ code }) =>
			code === "execution.holder_mismatch" ||
			code === "execution.state_mismatch" ||
			code === "execution.missing",
	);
	return { execution, warnings };
}

/** One issue's rows, each live one with the folder of its work tree to start in, when it is on the disk now (SHIP-418). */
function withWorkFolders(
	{ content, git }: { readonly content: ContentReader; readonly git: Pick<GitReader, "inspect"> },
	project: ProjectDetail,
	liveness: Liveness,
	rows: readonly ExecutionSummary[],
): Promise<ExecutionSummary[]> {
	return Promise.all(
		rows.map(async (row) => {
			if (!isLive(row)) return row;
			const base = row.worktree_path === null ? null : await baseIn(git, project, row, liveness);
			if (row.worktree_path === null || base === null) return { ...row, work_folder: null };
			const now = await content.folderNow(row.worktree_path, base);
			return { ...row, work_folder: now.state === "there" ? now.path : null };
		}),
	);
}

/**
 * Where the project's work is inside an execution's work tree, relative to its root: a bound repository's `path_base`,
 * or the project's own folder in its repository. Null for a work tree of a repository the project doesn't have, and
 * when Git can't say where the project's own folder is.
 */
async function baseIn(
	git: Pick<GitReader, "inspect">,
	project: ProjectDetail,
	row: ExecutionSummary,
	liveness: Liveness,
): Promise<string | null> {
	const commonDir = commonDirOf(liveness, row.uid);
	const repositories = project.repositories ?? [];
	const bound =
		repositories.find(({ local }) => commonDir !== null && local?.common_dir === commonDir) ??
		// A clone known by its remote, which isn't the bound one.
		repositories.find(({ key }) => key === row.workspace?.repository);
	if (bound !== undefined) return bound.path_base ?? ".";
	if (commonDir === null || project.git?.common_dir !== commonDir) return null;
	// As far below the attempt's work tree as the project is below its own, which may be a linked one too (ADR 0008).
	const registered = await git.inspect(project.path);
	if (registered.kind !== "worktree" || registered.commonDir !== commonDir) return null;
	if (!isInside(registered.root, project.path)) return null;
	return project.path.slice(registered.root.length + 1) || ".";
}

/** The common Git directory this machine recorded for an execution (ADR 0030); null when none. */
function commonDirOf(liveness: Liveness, uid: string | null): string | null {
	return liveness.kind === "read" && uid !== null
		? (liveness.rows.get(uid)?.commonDir ?? null)
		: null;
}

function isLive(row: ExecutionSummary): boolean {
	return row.state === "running" || row.state === "waiting";
}

/** Newest first: by start time, then by number, then by ID. */
function newestFirst(a: ExecutionSummary, b: ExecutionSummary): number {
	const at = (b.started_at ?? "").localeCompare(a.started_at ?? "");
	if (at !== 0) return at;
	const na = splitExecutionId(a.id)?.n ?? 0;
	const nb = splitExecutionId(b.id)?.n ?? 0;
	return nb - na || b.id.localeCompare(a.id);
}

/** The issue ID an execution names in its ID (`ATL-44` for `ATL-44-e1`). */
function issueIdOf(file: ExecutionFile): string | null {
	const id = file.id ?? file.name.replace(/\.md$/, "");
	return splitExecutionId(id)?.issue ?? null;
}

function checkLimit(limit: unknown, max: number): Outcome<number | undefined> {
	if (limit === undefined) return success(undefined);
	if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > max) {
		return failure("invalid_input", `The limit must be a whole number from 1 to ${max}.`, {
			details: { field: "limit", value: limit },
		});
	}
	return success(limit);
}

function emptyList(project: ProjectDetail): ExecutionList {
	return { project: refOf(project), executions: [], total: 0, next_cursor: null };
}

function notFound<T>(project: ProjectDetail, ref: string, reason: "missing" | "none"): Outcome<T> {
	return failure(
		"not_found.execution",
		reason === "none"
			? `${ref} has no execution in ${project.key ?? project.path}.`
			: `No execution in ${project.key ?? project.path} is ${ref}.`,
		{
			hint:
				reason === "none"
					? `Start one with \`shipfr execution start ${ref}\` (MCP: issue_claim with start).`
					: "Run `shipfr execution list` (MCP: execution_list) to see the project's executions.",
			details: { ref, reason },
		},
	);
}

function unavailableWarning(message: string | null): Diagnostic[] {
	return message === null
		? []
		: [
				{
					code: "claims.unavailable",
					severity: "warning",
					message: `Claims can't be read, so every execution without an end is shown as orphaned: ${message}`,
				},
			];
}
