import type {
	Blocker,
	Diagnostic,
	ExecutionView,
	IssueDetail,
	IssueList,
	IssueShow,
	IssueStatus,
	LinkEntry,
	ListIssuesInput,
	Outcome,
	ProjectDetail,
	ProjectRef,
	RefFilter,
	WorkflowState,
} from "@shipfr/contracts";
import { type LiveClaims, liveClaims, shownClaim } from "./claims.ts";
import { issueCommentsOf } from "./comments.ts";
import {
	type CrossLinks,
	crossBlocker,
	crossBlocks,
	crossReader,
	type LinkedSet,
	loadNamed,
	resolveCrossPrerequisite,
} from "./cross-projects.ts";
import {
	type CycleAsk,
	cycleLinkOf,
	localToday,
	parseCycleAsk,
	readCyclesForLinks,
	resolveCycleFilter,
	withCycleLinks,
} from "./cycles.ts";
import { blockerOf, blocksOf, same, targetOf } from "./dependencies.ts";
import { EPIC, epicLinkOf, parseEpicRef, readEpicsForLinks, withEpicLinks } from "./epics.ts";
import { loadEvidenceOf } from "./evidence.ts";
import { liveWithOverlaps, overlapWarnings } from "./execution-overlap.ts";
import { liveExecutionOf } from "./execution-reads.ts";
import { type GitLinkCheck, issueGitLinksOf } from "./git-link-checks.ts";
import {
	compareIssueIds,
	compareNumbers,
	fileNameId,
	normalizeIssueId,
	numbersOfId,
} from "./issue-ids.ts";
import { type IssueLookup, type LookupPorts, lookupIssues } from "./issue-lookup.ts";
import {
	isNone,
	keepsPriority,
	keepsRef,
	oneNamed,
	oneRef,
	parseOrder,
	parsePriorityFilter,
	parseRefValues,
	refCursor,
	sortBy,
} from "./issue-query.ts";
import { checkIssueSet } from "./issue-set.ts";
import {
	ISSUES_FOLDER,
	type IssueFile,
	summarizeIssue,
	viewIssue,
	withDiagnostics,
} from "./issue-view.ts";
import { bodyLinkWarnings } from "./link-problems.ts";
import { resolveLinks } from "./links.ts";
import {
	loadMilestones,
	type MilestoneRef,
	milestoneLinkOf,
	parseMilestoneRef,
	resolveMilestone,
	withMilestoneLinks,
} from "./milestones.ts";
import { failure, success } from "./outcome.ts";
import { checkPage, pageOf } from "./page.ts";
import { childrenOf, childrenProgress, parentOf, resolveParent } from "./parents.ts";
import { type RecordRef, resolveRecord } from "./planning-records.ts";
import type {
	ClaimRead,
	ClaimReader,
	Clock,
	ContentReader,
	RegistryReader,
	ReviewSeals,
	SourceRead,
} from "./ports.ts";
import { numberKey } from "./rank.ts";
import {
	crossEntriesOf,
	duplicateLoop,
	type FileAt,
	linkBlocker,
	linkWarnings,
} from "./related-links.ts";
import {
	asRecordRef,
	parseReleaseRef,
	RELEASE,
	type ReleaseRef,
	readReleasesForLinks,
	releaseLinkOf,
	shippedInOf,
	withReleaseLinks,
} from "./releases.ts";
import { askingOf, currentRequests, issueRequestsOf, requestsSince } from "./requests.ts";
import { issueReviewsOf, loadIssueReviews } from "./reviews.ts";
import { type ProjectWorkflow, parseState, readWorkflow, statesOf } from "./workflow.ts";
import { unavailableError } from "./writable.ts";

/**
 * A project's issues in its manual order (ADR 0018: by rank, an issue without one at its readable number), optionally kept to some statuses (SHIP-26) and to blocked issues or
 * the others (SHIP-83), one page at a time when asked (SHIP-273.2), each with its live claim (SHIP-260): the page's
 * claims come from one read-only pass over the runtime store, never creating or migrating it.
 */
export async function listIssues(
	content: ContentReader,
	claims: { readonly reader: ClaimReader; readonly clock: Clock },
	project: ProjectDetail,
	ask: Omit<ListIssuesInput, "scope">,
): Promise<Outcome<IssueList>> {
	const { status, blocked, claimed } = ask;
	if (blocked !== undefined && typeof blocked !== "boolean") {
		return failure("invalid_input", "The blocked filter must be true or false.", {
			details: { field: "blocked", value: blocked },
		});
	}
	if (claimed !== undefined && typeof claimed !== "boolean") {
		return failure("invalid_input", "The claimed filter must be true or false.", {
			details: { field: "claimed", value: claimed },
		});
	}
	const checked = checkPage(ask);
	if (!checked.ok) return checked;
	const order = parseOrder(ask.sort, ask.direction);
	if (!order.ok) return order;
	// Reference filters (ADR 0031): each a list of references, `none` for the issues without the key. Every value's
	// form is checked before any file is read.
	const parentValues = parseRefValues("parent", ask.parent);
	if (!parentValues.ok) return parentValues;
	const parentRefs: (IssueRef | "none")[] = [];
	for (const value of parentValues.value ?? []) {
		if (isNone(value)) parentRefs.push("none");
		else {
			const parsed = parseIssueRef(value);
			if (!parsed.ok) return parsed;
			parentRefs.push(parsed.value);
		}
	}
	const milestoneValues = parseRefValues("milestone", ask.milestone);
	if (!milestoneValues.ok) return milestoneValues;
	const milestoneRefs: (MilestoneRef | "none")[] = [];
	for (const value of milestoneValues.value ?? []) {
		if (isNone(value)) milestoneRefs.push("none");
		else {
			const parsed = parseMilestoneRef(value, "milestone");
			if (!parsed.ok) return parsed;
			milestoneRefs.push(parsed.value);
		}
	}
	const epicValues = parseRefValues("epic", ask.epic);
	if (!epicValues.ok) return epicValues;
	const epicRefs: (RecordRef | "none")[] = [];
	for (const value of epicValues.value ?? []) {
		if (isNone(value)) epicRefs.push("none");
		else {
			const parsed = parseEpicRef(value, "epic");
			if (!parsed.ok) return parsed;
			epicRefs.push(parsed.value);
		}
	}
	// Likewise for cycles; `current` and `next` name one by today's local date.
	const cycleValues = parseRefValues("cycle", ask.cycle);
	if (!cycleValues.ok) return cycleValues;
	const cycleAsks: (CycleAsk | "none")[] = [];
	for (const value of cycleValues.value ?? []) {
		if (isNone(value)) cycleAsks.push("none");
		else {
			const parsed = parseCycleAsk(value);
			if (!parsed.ok) return parsed;
			if (parsed.value !== null) cycleAsks.push(parsed.value);
		}
	}
	const releaseValues = parseRefValues("release", ask.release);
	if (!releaseValues.ok) return releaseValues;
	const releaseRefs: (ReleaseRef | "none")[] = [];
	for (const value of releaseValues.value ?? []) {
		if (isNone(value)) releaseRefs.push("none");
		else {
			const parsed = parseReleaseRef(value, "release");
			if (!parsed.ok) return parsed;
			releaseRefs.push(parsed.value);
		}
	}
	const labels = parseValueFilter("label", ask.label);
	if (!labels.ok) return labels;
	const assignees = parseValueFilter("assignee", ask.assignee);
	if (!assignees.ok) return assignees;
	const delegates = parseValueFilter("delegate", ask.delegate);
	if (!delegates.ok) return delegates;
	const types = parseValueFilter("type", ask.type);
	if (!types.ok) return types;
	const priorities = parsePriorityFilter(ask.priority);
	if (!priorities.ok) return priorities;
	const read = await loadProjectIssues(content, project);
	if (!read.ok) return read;
	const milestones = await loadMilestones(content, project);
	if (!milestones.ok) return milestones;
	const names = (refs: readonly unknown[]): boolean => refs.some((ref) => ref !== "none");
	// A folder of epics that can't be read is a warning (ADR 0031); only a filter naming an epic needs it.
	const epics = await readEpicsForLinks(content, project);
	if (names(epicRefs) && !epics.epics.ok) return epics.epics;
	// And of cycles; only a filter naming a cycle needs it.
	const cycles = await readCyclesForLinks(content, project);
	if (names(cycleAsks) && !cycles.cycles.ok) return cycles.cycles;
	// Releases likewise: only a filter naming a release needs their folder.
	const releases = await readReleasesForLinks(content, project);
	if (names(releaseRefs) && !releases.releases.ok) return releases.releases;
	const { workflow } = read.value;
	const files = withReleaseLinks(
		withCycleLinks(
			withEpicLinks(withMilestoneLinks(read.value.files, milestones.value), epics.files),
			cycles.files,
		),
		releases.files,
	);
	const states = statesOf(workflow);
	const filter = parseStatusFilter(status, workflow);
	if (!filter.ok) return filter;
	const wanted = filter.value;
	/** Resolves each reference of a filter; null when it wasn't asked. */
	const resolveAll = <R>(
		refs: readonly (R | "none")[],
		resolve: (ref: R) => Outcome<{ readonly uid: string; readonly id: string }>,
	): Outcome<RefFilter[] | null> => {
		if (refs.length === 0) return success(null);
		const resolved: RefFilter[] = [];
		for (const ref of refs) {
			if (ref === "none") {
				resolved.push("none");
				continue;
			}
			const found = resolve(ref);
			if (!found.ok) return found;
			resolved.push({ uid: found.value.uid, id: found.value.id });
		}
		return success(resolved);
	};
	// The children of these issues (ADR 0017): the issues whose `parent_uid` is one of their UIDs; `none`, top level.
	const parent = resolveAll(parentRefs, (ref) => resolveParent(files, ref, project));
	if (!parent.ok) return parent;
	// The issues filed under these milestones (ADR 0017).
	const milestone = resolveAll(milestoneRefs, (ref) =>
		resolveMilestone(milestones.value, ref, project),
	);
	if (!milestone.ok) return milestone;
	// The issues in these epics (ADR 0031).
	const epic = resolveAll(epicRefs, (ref) => resolveRecord(EPIC, epics.files, ref, project));
	if (!epic.ok) return epic;
	// The issues in these cycles (ADR 0031). A cycle with problems still filters (reads report them as warnings; only
	// writes refuse).
	const cycleWarnings: Diagnostic[] = [];
	const cycle = resolveAll(cycleAsks, (ref) => {
		const found = resolveCycleFilter(cycles.files, ref, localToday(claims.clock), project);
		if (found.ok) cycleWarnings.push(...found.value.warnings);
		return found;
	});
	if (!cycle.ok) return cycle;
	// The issues planned for these releases (ADR 0031), in any status.
	const release = resolveAll(releaseRefs, (ref) => {
		const named = asRecordRef(releases.files, ref, project);
		if (!named.ok) return named;
		return resolveRecord(RELEASE, releases.files, named.value, project);
	});
	if (!release.ok) return release;
	// Claims are read once for the filter and the rows, never creating or migrating the runtime store; not at all when
	// neither needs them.
	let live: LiveClaims | null =
		claimed === undefined ? null : await liveClaims(claims.reader, claims.clock, project.uid);
	const parents = parent.value;
	// A file whose status can't be read is kept by every filter, so a problem never hides behind one. The order is the
	// project's manual order (ADR 0018), the same in every view, unless a sort is asked.
	const filtered = [...files]
		.sort(byPlace)
		.filter(
			({ detail }) =>
				(wanted === null || detail.status === null || wanted.includes(detail.status)) &&
				(blocked === undefined || detail.blocked === blocked || blockedUnknown(detail)) &&
				(parents === null ||
					(keepsRef(parents, detail.parent_uid) &&
						!parents.some((each) => each !== "none" && each.uid === detail.uid))) &&
				keepsRef(milestone.value, detail.milestone_uid) &&
				keepsRef(epic.value, detail.epic_uid) &&
				keepsRef(cycle.value, detail.cycle_uid) &&
				keepsRef(release.value, detail.release_uid) &&
				(claimed === undefined ||
					(detail.uid !== null && live?.claims.has(detail.uid) === true) === claimed) &&
				keepsPriority(priorities.value, detail) &&
				matches(labels.value, detail.labels, unreadable(detail, "labels")) &&
				matches(
					assignees.value,
					detail.assignee === null ? [] : [detail.assignee],
					unreadable(detail, "assignee"),
				) &&
				matches(
					delegates.value,
					detail.delegate === null ? [] : [detail.delegate],
					unreadable(detail, "delegate"),
				) &&
				matches(types.value, detail.type == null ? [] : [detail.type], unreadable(detail, "type")),
		);
	const kept = sortBy(filtered, order.value, ({ detail }) => detail);
	// The cursor is bound to the project, the filters as resolved and the order.
	const page = pageOf(
		kept,
		JSON.stringify([
			"issues",
			project.uid,
			wanted,
			blocked ?? null,
			...refCursor("parent", parent.value),
			...refCursor("milestone", milestone.value),
			...refCursor("epic", epic.value),
			...refCursor("cycle", cycle.value),
			...refCursor("release", release.value),
			...(labels.value === null && assignees.value === null && types.value === null
				? []
				: [{ label: labels.value, assignee: assignees.value, type: types.value }]),
			...(delegates.value === null ? [] : [{ delegate: delegates.value }]),
			...(priorities.value === null ? [] : [{ priority: priorities.value }]),
			...(claimed === undefined ? [] : [{ claimed }]),
			...(order.value.key === "manual" ? [] : [{ sort: order.value }]),
		]),
		ask,
	);
	if (!page.ok) return page;
	const { rows } = page.value;
	// No row a claim could be on: the runtime store isn't read.
	if (live === null) {
		live = rows.some(({ detail }) => detail.uid !== null)
			? await liveClaims(claims.reader, claims.clock, project.uid)
			: { claims: new Map(), warnings: [] };
	}
	const { key: sortKey, direction } = order.value;
	return success(
		{
			project: refOf(project),
			status_filter: wanted,
			blocked_filter: blocked ?? null,
			// The singular filter as before for one value; the list whenever the filter is used (ADR 0031).
			...optional("parent_filter", oneNamed(parent.value)),
			...optional("parent_filters", parent.value),
			...optional("milestone_filter", oneNamed(milestone.value)),
			...optional("milestone_filters", milestone.value),
			...optional("epic_filter", oneRef(epic.value)),
			...optional("epic_filters", epic.value),
			...optional("cycle_filter", oneRef(cycle.value)),
			...optional("cycle_filters", cycle.value),
			...optional("release_filter", oneRef(release.value)),
			...optional("release_filters", release.value),
			...(labels.value === null ? {} : { label_filter: labels.value }),
			...(assignees.value === null ? {} : { assignee_filter: assignees.value }),
			...(delegates.value === null ? {} : { delegate_filter: delegates.value }),
			...(types.value === null
				? {}
				: { type_filter: types.value.map((type) => type.toLowerCase()) }),
			...(priorities.value === null ? {} : { priority_filter: priorities.value }),
			...(claimed === undefined ? {} : { claimed_filter: claimed }),
			...(sortKey === "manual" ? {} : { sort: { key: sortKey, direction } }),
			issues: rows.map(({ detail }) => ({
				...summarizeIssue(detail),
				type: detail.type ?? null,
				milestone_uid: detail.milestone_uid ?? null,
				...(detail.epic_uid == null ? {} : { epic_uid: detail.epic_uid }),
				...(detail.cycle_uid == null ? {} : { cycle_uid: detail.cycle_uid }),
				...(detail.release_uid == null ? {} : { release_uid: detail.release_uid }),
				created_at: detail.created_at,
				claim: (detail.uid === null ? undefined : live?.claims.get(detail.uid)) ?? null,
			})),
			total: files.length,
			next_cursor: page.value.next_cursor,
			states,
		},
		[
			...epics.warnings,
			...cycles.warnings,
			...cycleWarnings,
			...releases.warnings,
			...live.warnings,
		],
	);
}

/** `{ [key]: value }`, or nothing when the value is undefined or null. */
function optional<K extends string, V>(key: K, value: V | undefined | null): { [P in K]?: V } {
	return value === undefined || value === null ? {} : ({ [key]: value } as { [P in K]?: V });
}

/**
 * The values a list filter asks for (SHIP-282.8): each entry may hold several, comma-separated; trimmed, each once,
 * in the order given. Null when not asked; an entry with no value is `invalid_input`.
 */
function parseValueFilter(
	field: "label" | "assignee" | "delegate" | "type",
	given: readonly string[] | undefined,
): Outcome<readonly string[] | null> {
	if (given === undefined) return success(null);
	if (!Array.isArray(given) || given.some((value) => typeof value !== "string")) {
		return failure("invalid_input", `The ${field} filter must be a list of texts.`, {
			details: { field },
		});
	}
	const values: string[] = [];
	for (const entry of given as readonly string[]) {
		const parts = entry.split(",").map((part: string) => part.trim());
		if (parts.some((part) => part === "")) {
			return failure(
				"invalid_input",
				`${JSON.stringify(entry)} is not a ${field} filter: give one or more values, separated with commas.`,
				{ details: { field, value: entry } },
			);
		}
		for (const part of parts) {
			if (!values.some((value) => value.toLowerCase() === part.toLowerCase())) values.push(part);
		}
	}
	return values.length === 0 ? success(null) : success(values);
}

/** Whether an issue's values hold any of the wanted ones, ignoring case; a value that can't be read is kept. */
function matches(
	wanted: readonly string[] | null,
	values: readonly string[],
	unknown: boolean,
): boolean {
	if (wanted === null || unknown) return true;
	const held = new Set(values.map((value) => value.toLowerCase()));
	return wanted.some((value) => held.has(value.toLowerCase()));
}

/** The file can't be parsed, or the key breaks its rule: a filter on it keeps the file, so a problem never hides. */
function unreadable(detail: IssueDetail, key: string): boolean {
	return detail.body === null || detail.diagnostics.some((d) => d.key === key);
}

/** The file can't be parsed, or its `blocked` breaks its rule: either filter keeps it. */
function blockedUnknown(detail: IssueDetail): boolean {
	return detail.body === null || detail.diagnostics.some((d) => d.key === "blocked");
}

/**
 * One issue by readable ID or UID, with its blockers and the issues it blocks (SHIP-24, SHIP-27, SHIP-76; derived
 * from every issue file, current without the index), its linked documents (ADR 0010; one that
 * doesn't resolve is a warning on the issue) and its live claim (SHIP-37). Invalid files are shown, not refused.
 * The other issues come through the lookup (SHIP-300.3): a file whose stamp the search index still holds is stood in
 * for by its row, so only the shown issue and the files that changed are read; the answer is the one reading every
 * file gives. The index's rows for files read here are then brought up to date.
 */
export async function showIssue(
	ports: LookupPorts & {
		readonly seals: ReviewSeals;
		readonly check: GitLinkCheck;
		/** Where other projects are (ADR 0013): for cross-project prerequisites and what the issue blocks there. */
		readonly registry?: RegistryReader;
	},
	claims: { readonly reader: ClaimReader; readonly clock: Clock },
	project: ProjectDetail,
	ref: string,
): Promise<Outcome<IssueShow>> {
	const { content } = ports;
	const wanted = parseIssueRef(ref);
	if (!wanted.ok) return wanted;
	if (project.state === "missing") {
		const refused = await loadProjectIssues(content, project);
		if (!refused.ok) return refused;
	}
	const workflow = await readWorkflow(content, project);
	const lookup = await lookupIssues(ports, project, workflow);
	if (!lookup.ok) return lookup;
	try {
		return await showFound(ports, claims, project, wanted.value, workflow, lookup.value);
	} finally {
		await lookup.value.repair();
	}
}

async function showFound(
	{
		content,
		index,
		seals,
		check,
		registry,
	}: LookupPorts & {
		readonly seals: ReviewSeals;
		readonly check: GitLinkCheck;
		readonly registry?: RegistryReader;
	},
	claims: { readonly reader: ClaimReader; readonly clock: Clock },
	project: ProjectDetail,
	wanted: IssueRef,
	workflow: ProjectWorkflow,
	lookup: IssueLookup,
): Promise<Outcome<IssueShow>> {
	const named = findIssue(lookup.files, wanted, project);
	if (!named.ok) return named;
	const naming =
		named.value.detail.uid === null || project.state === "missing"
			? []
			: await linkingFiles(content, project.path, named.value.detail.uid, named.value.name);
	const completed = await lookup.complete([named.value.name, ...naming]);
	if (!completed.ok) return completed;
	const milestones = await loadMilestones(content, project);
	if (!milestones.ok) return milestones;
	const epics = await readEpicsForLinks(content, project);
	const cycles = await readCyclesForLinks(content, project);
	const releases = await readReleasesForLinks(content, project);
	const files = withReleaseLinks(
		withCycleLinks(
			withEpicLinks(withMilestoneLinks(completed.value, milestones.value), epics.files),
			cycles.files,
		),
		releases.files,
	);
	const found = findIssue(files, wanted, project);
	if (!found.ok) return found;
	const links = await resolveLinks(
		content,
		project,
		found.value.detail.documents,
		found.value.keyLines.get("documents"),
	);
	const detail = found.value.detail;
	// Each body link that names no document, or several (ADR 0027), resolved against the project root.
	const bodyLinks = await bodyLinkWarnings(
		{ content, index },
		project,
		detail.body ?? "",
		"",
		(detail.body_line ?? 1) - 1,
	);
	const match = withDiagnostics(found.value, [...links.warnings, ...bodyLinks]);

	// Other projects (ADR 0013): every registered one is scanned once for what this issue blocks there.
	const cross = crossReader({ content, registry }, project);
	const elsewhere = await crossBlocks(cross, project, match.detail.uid);
	// Its prerequisites, related issues and the issue it duplicates there: only the issue files they name are read
	// (ADR 0013, ADR 0031).
	const ownRelated = found.value.related ?? [];
	const ownDuplicate = found.value.duplicate ?? null;
	const linked = await loadNamed({ content, registry }, project, [
		...(match.detail.cross_project_blocked_by ?? []),
		...crossEntriesOf(
			[...ownRelated, ...(ownDuplicate === null ? [] : [ownDuplicate])],
			project.uid,
		),
	]);
	const blockers = blockersOf(found.value.links, match.detail, project.uid, files, linked);
	const relatedLinks = relatedOf(files, found.value, project.uid, linked, elsewhere);
	// A hand-made loop of duplicates (ADR 0031): followed hop by hop through the projects it passes, each hop's issue
	// read on its own when the read above didn't load it.
	const loop =
		match.detail.uid === null
			? null
			: await duplicateLoop(
					{ project: project.uid, issue: match.detail.uid },
					namedFileAt({ content, registry }, project, files, linked, workflow),
				);
	const children = childrenOf(files, match.detail.uid);
	const read =
		match.detail.uid === null
			? null
			: await claims.reader.readClaim({ projectUid: project.uid, issueUid: match.detail.uid });
	const now = claims.clock.now();
	const shown = read === null ? { claim: null, warnings: [] } : shownClaim(read, now);
	// Only the issue's request files (ADR 0029), each resolution's seal checked; unreadable is a warning.
	const requests =
		match.detail.uid === null
			? success([])
			: await issueRequestsOf({ content, seals }, project, {
					uid: match.detail.uid,
					id: match.detail.id,
				});
	const requestWarnings = requests.ok
		? []
		: [
				{
					code: "requests.unreadable" as const,
					severity: "warning" as const,
					message: requests.error.message,
				},
			];
	// One execution file at most: the live one under the live claim (ADR 0014), waiting while a request it asked is.
	const bare =
		read === null
			? null
			: await liveExecutionOf(
					content,
					project,
					match.detail.id,
					read,
					shown.claim,
					now,
					askingOf(requests.ok ? requests.value : []),
				);
	// The other live attempts it overlaps (ADR 0030), read only when it has a live execution.
	const execution = bare === null ? null : await liveWithOverlaps(content, claims, project, bare);
	// Only the issue's comment files (ADR 0021); a folder that can't be read is a warning, not a failed show.
	const comments = await issueCommentsOf(content, project, match.detail);
	const commentWarnings = comments.ok
		? []
		: [
				{
					code: "comments.unreadable" as const,
					severity: "warning" as const,
					message: comments.error.message,
				},
			];
	// Only the issue's Git link files (ADR 0028): unreadable is a warning, and so is each record with errors.
	// Local Git is asked only here, for one issue's read (ADR 0028, call C): never for lists, the board or search.
	const gitLinks = await issueGitLinksOf(content, check, project, match.detail);
	const gitLinkWarnings = gitLinks.ok
		? gitLinks.value.invalid.map((link) => ({
				code: "git_links.invalid" as const,
				severity: "warning" as const,
				message: `${link.file} has errors, so it is not one of the issue's Git links: ${link.diagnostics[0]?.message ?? "it can't be read"}`,
			}))
		: [
				{
					code: "git_links.unreadable" as const,
					severity: "warning" as const,
					message: gitLinks.error.message,
				},
			];
	// Only the issue's review files (ADR 0026), each seal checked; a folder that can't be read is a warning too.
	const planRevision = match.detail.plan?.revision ?? null;
	const reviewFiles = await loadIssueReviews(
		{ content, seals },
		project.path,
		project.uid,
		match.detail,
	);
	const reviews = reviewFiles.ok
		? success(issueReviewsOf(reviewFiles.value, planRevision))
		: reviewFiles;
	const reviewWarnings = reviews.ok
		? []
		: [
				{
					code: "reviews.unreadable" as const,
					severity: "warning" as const,
					message: reviews.error.message,
				},
			];
	// Only the issue's evidence files, judged against its criteria, plan and verified reopens now (ADR 0026).
	const evidence = await loadEvidenceOf(
		{ content, seals },
		project,
		match.detail,
		planRevision,
		reviewFiles.ok ? reviewFiles.value : [],
		gitLinks.ok ? gitLinks.value.current : [],
	);
	const evidenceWarnings = evidence.ok
		? []
		: [
				{
					code: "evidence.unreadable" as const,
					severity: "warning" as const,
					message: evidence.error.message,
				},
			];
	const epic = epicLinkOf(epics.files, match.detail.epic_uid ?? null);
	const cycle = cycleLinkOf(cycles.files, match.detail.cycle_uid ?? null, localToday(claims.clock));
	// The release it is planned for, and each release that shipped it: a reopened issue shows both (ADR 0031).
	const release = releaseLinkOf(releases.files, match.detail.release_uid ?? null);
	const shippedIn = shippedInOf(releases.files, match.detail.uid);
	return success(
		{
			project: refOf(project),
			issue: match.detail,
			blockers,
			blocks: [...blocksOf(files, match.detail.uid), ...elsewhere.blocks],
			...(relatedLinks.related.length === 0 ? {} : { related: relatedLinks.related }),
			...(relatedLinks.duplicateOf === null ? {} : { duplicate_of: relatedLinks.duplicateOf }),
			...(relatedLinks.duplicates.length === 0 ? {} : { duplicates: relatedLinks.duplicates }),
			...(elsewhere.unread.length === 0 ? {} : { unread: elsewhere.unread }),
			documents: links.documents,
			parent: parentOf(files, match.detail.parent_uid ?? null),
			children,
			children_progress: childrenProgress(children, statesOf(workflow)),
			milestone: milestoneLinkOf(milestones.value, match.detail.milestone_uid ?? null),
			...(epic === null ? {} : { epic }),
			...(cycle === null ? {} : { cycle }),
			...(release === null ? {} : { release }),
			...(shippedIn.length === 0 ? {} : { shipped_in: shippedIn }),
			claim: shown.claim,
			execution,
			comments: comments.ok ? comments.value : { total: 0, latest: [] },
			git_links: gitLinks.ok
				? gitLinks.value
				: { current: [], records: 0, invalid: [], derived: [] },
			...(reviews.ok ? { reviews: reviews.value } : {}),
			...(evidence.ok ? { evidence: evidence.value } : {}),
			// Pending, and resolved since the execution before the live one started (an answer the live session may not
			// have read); all of them when none runs or none came before it.
			...(requests.ok
				? {
						requests: currentRequests(
							requests.value,
							requestsSince(
								liveStart(read, execution),
								read !== null && read.kind === "read"
									? read.executions.map((row) => row.startedAt)
									: [],
							),
						),
					}
				: {}),
			states: statesOf(workflow),
		},
		[
			...epics.warnings,
			...cycles.warnings,
			...releases.warnings,
			...linkWarnings(
				relatedLinks.own,
				ownRelated,
				relatedLinks.duplicateOf,
				ownDuplicate,
				loop,
				match.detail.id ?? match.detail.file,
			),
			...shown.warnings,
			...(execution === null ? [] : overlapWarnings(execution)),
			...commentWarnings,
			...gitLinkWarnings,
			...reviewWarnings,
			...evidenceWarnings,
			...requestWarnings,
		],
	);
}

/**
 * An issue's related issues and duplicates (ADR 0031): its own entries resolved in file order, then the issues whose
 * own entries name it, in this project by readable number and then in other projects; each issue once.
 */
/**
 * The files of a project, other than the issue's own, that may link to it as related or as its duplicate (ADR 0031): the
 * index's rows carry neither key, so these are read whole. Found by passes over the project's bytes, as other projects'
 * are for "blocks": files that hold the issue's UID and the word `related` or `duplicate_of`. A file that names it only
 * as a prerequisite or a parent is left to its row, and a project where nothing else names it costs one pass.
 */
async function linkingFiles(
	content: ContentReader,
	root: string,
	uid: string,
	own: string,
): Promise<string[]> {
	const naming = await content.findIssueFiles(root, uid);
	if (naming.kind !== "read") return [];
	const others = naming.names.filter((name) => name !== own);
	if (others.length === 0) return [];
	const keyed = new Set<string>();
	for (const key of ["related", "duplicate_of"]) {
		const found = await content.findIssueFiles(root, key);
		if (found.kind === "read") for (const name of found.names) keyed.add(name);
	}
	return others.filter((name) => keyed.has(name));
}

/**
 * An issue's file by its target, read whole: the home project's (its file read when the index's row stood in for it),
 * a project the read loaded, else the one issue read in its project.
 */
function namedFileAt(
	ports: { readonly content: ContentReader; readonly registry?: RegistryReader | undefined },
	home: Pick<ProjectDetail, "uid" | "path">,
	files: readonly IssueFile[],
	linked: LinkedSet,
	workflow: ProjectWorkflow,
): FileAt {
	const inFiles = (list: readonly IssueFile[], uid: string): IssueFile | undefined =>
		list.find(({ detail }) => detail.uid === uid);
	const slugs = workflow.definition === null ? null : statesOf(workflow).map((state) => state.slug);
	return async ({ project, issue }) => {
		if (project === home.uid) {
			const file = inFiles(files, issue);
			// A stand-in has no `links`; a file read has them, empty or not.
			if (file === undefined || file.links !== undefined) return file;
			const read = await ports.content.readIssueFile(home.path, file.name);
			return read.kind === "missing" ? undefined : viewIssue(file.name, read, slugs);
		}
		const loaded = linked.get(project);
		const known = loaded?.kind === "read" ? inFiles(loaded.files, issue) : undefined;
		if (known !== undefined || (loaded !== undefined && loaded.kind !== "read")) return known;
		const one = (await loadNamed(ports, home, [{ project_uid: project, issue_uid: issue }])).get(
			project,
		);
		return one?.kind === "read" ? inFiles(one.files, issue) : undefined;
	};
}

function relatedOf(
	files: readonly IssueFile[],
	issue: IssueFile,
	home: string,
	linked: LinkedSet,
	elsewhere: CrossLinks,
): {
	readonly own: Blocker[];
	readonly related: Blocker[];
	readonly duplicateOf: Blocker | null;
	readonly duplicates: Blocker[];
} {
	const uid = issue.detail.uid;
	const own = (issue.related ?? []).map((entry) =>
		linkBlocker(targetOf(entry, home), home, files, linked),
	);
	const duplicateOf =
		issue.duplicate == null
			? null
			: linkBlocker(targetOf(issue.duplicate, home), home, files, linked);
	const naming = (file: IssueFile, entries: readonly LinkEntry[]): boolean =>
		uid !== null &&
		file.detail.uid !== uid &&
		entries.some((entry) => same(targetOf(entry, home), { project: home, issue: uid }));
	const here = (list: (file: IssueFile) => readonly LinkEntry[]): Blocker[] =>
		files
			.filter((file) => naming(file, list(file)))
			.map((file) => blockerOf(files, file.detail.uid ?? ""));
	const key = (blocker: Blocker): string => `${blocker.project_uid ?? home}/${blocker.uid}`;
	const related: Blocker[] = [];
	for (const blocker of [...own, ...here((file) => file.related ?? []), ...elsewhere.related]) {
		if (!related.some((other) => key(other) === key(blocker))) related.push(blocker);
	}
	return {
		own,
		related,
		duplicateOf,
		duplicates: [
			...here((file) => (file.duplicate == null ? [] : [file.duplicate])),
			...elsewhere.duplicates,
		],
	};
}

/** When the live execution started, from the runtime store's row for it; null when there is none. */
function liveStart(read: ClaimRead | null, execution: ExecutionView | null): string | null {
	if (read === null || read.kind !== "read" || execution === null) return null;
	return read.executions.find((row) => row.uid === execution.uid)?.startedAt ?? null;
}

/** The one file a reference names: two matches are `identity.ambiguous_id`, none `not_found.issue`. */
export function findIssue(
	files: readonly IssueFile[],
	wanted: IssueRef,
	project: ProjectDetail,
	/** What the caller does with the issue, for the hint: `Show` or `Edit`. */
	verb = "Show",
): Outcome<IssueFile> {
	let matches: IssueFile[];
	if (wanted.kind === "uid") {
		matches = files.filter(({ detail }) => detail.uid === wanted.uid);
	} else {
		matches = files.filter(({ detail }) => detail.id === wanted.id);
		// A file whose frontmatter has no readable id is still found by the ID its name starts with.
		if (matches.length === 0) {
			matches = files.filter(
				({ name, detail }) => detail.id === null && fileNameId(name) === wanted.id,
			);
		}
	}

	const shown = wanted.kind === "uid" ? wanted.uid : wanted.id;
	const [match] = matches;
	if (match === undefined) {
		return failure(
			"not_found.issue",
			`No issue in ${project.key ?? project.path} has the ${wanted.kind} ${shown}.`,
			{
				hint: "Run `shipfr issue list` to see the project's issues.",
				details: { ref: wanted.ref },
			},
		);
	}
	if (matches.length > 1) {
		return failure(
			"identity.ambiguous_id",
			`${matches.length} files have the ${wanted.kind} ${shown}: ${matches.map((m) => m.detail.file).join(", ")}.`,
			{
				hint:
					wanted.kind === "id"
						? `${verb} one by its UID. To resolve it, give one of them a new id.`
						: "To resolve it, give the copied file a new uid.",
				details: {
					ref: wanted.ref,
					candidates: matches.map(({ detail: { uid, id, title, file } }) => ({
						uid,
						id,
						title,
						file,
					})),
				},
			},
		);
	}
	return success(match);
}

/** Every issue file of the project, each checked on its own and against the others, in readable-number order. */
export async function loadIssues(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Outcome<IssueFile[]>> {
	const loaded = await loadProjectIssues(content, project);
	return loaded.ok ? { ...loaded, value: loaded.value.files } : loaded;
}

/**
 * The project's issue files as `loadIssues` reads them, and the workflow their statuses were checked against (ADR
 * 0012): each status must be one of its states, or, while the workflow is invalid, only have a slug's form.
 */
export async function loadProjectIssues(
	content: ContentReader,
	project: ProjectDetail,
	known?: ProjectWorkflow,
): Promise<Outcome<{ files: IssueFile[]; workflow: ProjectWorkflow }>> {
	if (project.state === "missing") return { ok: false, error: unavailableError(project) };
	const folder = await content.listIssueFiles(project.path);
	if (folder.kind === "unreadable") {
		return failure(
			"io.failure",
			`${ISSUES_FOLDER} at ${project.path} can't be read: ${folder.message}.`,
			{
				details: { path: project.path },
			},
		);
	}
	const workflow = known ?? (await readWorkflow(content, project));
	const slugs = workflow.definition === null ? null : statesOf(workflow).map((state) => state.slug);
	const reads = await Promise.all(
		folder.names.map(
			async (name): Promise<[string, SourceRead]> => [
				name,
				await content.readIssueFile(project.path, name),
			],
		),
	);
	const files: IssueFile[] = [];
	// A file removed between listing and reading is gone, not a problem.
	for (const [name, read] of reads) {
		if (read.kind !== "missing") files.push(viewIssue(name, read, slugs));
	}
	return success({ files: sortByNumber(checkIssueSet(project, files)), workflow });
}

/**
 * Where an issue sorts in its project's manual order (ADR 0018): its rank, else the number key of its readable ID (from
 * `id`, else from the file name); null when it has neither, so it sorts last.
 */
export function placeOf(file: IssueFile): string | null {
	if (file.detail.rank != null) return file.detail.rank;
	const id = numberOf(file);
	return id === null ? null : numberKey(id);
}

/** The project's manual order (ADR 0018): by place (none last), then as `byNumber`. */
export function byPlace(a: IssueFile, b: IssueFile): number {
	return compare(placeOf(a), placeOf(b)) || byNumber(a, b);
}

/** By readable number (from `id`, else from the file name; neither last), then ID, UID and file. */
function byNumber(a: IssueFile, b: IssueFile): number {
	const na = numberOf(a);
	const nb = numberOf(b);
	if (na !== nb) {
		if (na === null) return 1;
		if (nb === null) return -1;
		// By the numbers left to right (ADR 0017): ATL-42, ATL-42.1, ATL-42.2, ATL-42.10, ATL-43.
		const order = compareIssueIds(na, nb);
		if (order !== 0) return order;
	}
	return (
		compare(a.detail.id, b.detail.id) ||
		compare(a.detail.uid, b.detail.uid) ||
		compare(a.detail.file, b.detail.file)
	);
}

/**
 * The files sorted as `byNumber` sorts them, each ID's numbers taken apart once rather than at every comparison: on
 * 2,500 issues that is most of the sort's time (SHIP-300.3).
 */
export function sortByNumber(files: readonly IssueFile[]): IssueFile[] {
	const keyed = files.map((file) => {
		const id = numberOf(file);
		return { file, id, numbers: id === null ? [] : numbersOfId(id) };
	});
	keyed.sort((a, b) => {
		if (a.id !== b.id) {
			if (a.id === null) return 1;
			if (b.id === null) return -1;
			const order = compareNumbers(a.numbers, b.numbers);
			if (order !== 0) return order;
		}
		return (
			compare(a.file.detail.id, b.file.detail.id) ||
			compare(a.file.detail.uid, b.file.detail.uid) ||
			compare(a.file.detail.file, b.file.detail.file)
		);
	});
	return keyed.map(({ file }) => file);
}

/** The ID the file sorts by: its `id`, else its name's ID prefix. */
function numberOf({ name, detail }: IssueFile): string | null {
	return detail.id ?? fileNameId(name);
}

function compare(a: string | null, b: string | null): number {
	if (a === b) return 0;
	if (a === null) return 1;
	if (b === null) return -1;
	return a < b ? -1 : 1;
}

const UID_ANY_CASE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type IssueRef =
	| { readonly kind: "uid"; readonly uid: string; readonly ref: string }
	| { readonly kind: "id"; readonly id: string; readonly ref: string };

/**
 * A UID in any case, or a readable ID in any case, dotted or not (`atl-42`, `ATL-042` for `ATL-42`, `ship-271.4` for
 * `SHIP-271.4`).
 */
export function parseIssueRef(ref: string): Outcome<IssueRef> {
	const text = typeof ref === "string" ? ref.trim() : "";
	if (UID_ANY_CASE.test(text)) return success({ kind: "uid", uid: text.toLowerCase(), ref });
	const id = normalizeIssueId(text);
	if (id === null) {
		return failure(
			"invalid_input",
			`"${ref}" is not an issue reference: use a readable ID such as ATL-42 or ATL-42.1, or a UID.`,
			{ details: { ref } },
		);
	}
	return success({ kind: "id", id, ref });
}

/**
 * The statuses asked for, in workflow order, or null for all. Each value may hold several, comma-separated. While the
 * workflow is invalid, a filter keeps the slugs asked for as written, in that order.
 */
function parseStatusFilter(
	values: readonly string[] | undefined,
	workflow: ProjectWorkflow,
): Outcome<IssueStatus[] | null> {
	if (values === undefined || values.length === 0) return success(null);
	const states: readonly WorkflowState[] = statesOf(workflow);
	const words = values.flatMap((value) => value.split(","));
	if (workflow.definition === null) return success([...new Set(words.map((word) => word.trim()))]);
	const wanted = new Set<IssueStatus>();
	for (const word of words) {
		const status = parseState(word, states);
		if (!status.ok) return status;
		wanted.add(status.value);
	}
	return success(states.map((state) => state.slug).filter((status) => wanted.has(status)));
}

export function refOf({ uid, key, name, path, state }: ProjectDetail): ProjectRef {
	return { uid, key, name, path, state };
}

/**
 * One blocker per `blocked_by` entry, in file order (ADR 0013): a UID by the issue it names here, another project's
 * entry by its issue there, with its project and disclosure. A mapping naming this project reads as its UID, and an
 * entry naming an issue already listed by a mapping counts once.
 */
function blockersOf(
	links: readonly LinkEntry[] | undefined,
	detail: IssueDetail,
	home: string,
	files: readonly IssueFile[],
	linked: LinkedSet,
): Blocker[] {
	if (links === undefined) return detail.blocked_by.map((uid) => blockerOf(files, uid));
	const blockers: Blocker[] = [];
	const here = new Set<string>();
	const there = new Set<string>();
	for (const entry of links) {
		if (typeof entry === "string") {
			here.add(entry);
			blockers.push(blockerOf(files, entry));
		} else if (entry.project_uid === home) {
			if (here.has(entry.issue_uid)) continue;
			here.add(entry.issue_uid);
			blockers.push(blockerOf(files, entry.issue_uid));
		} else {
			const key = `${entry.project_uid}/${entry.issue_uid}`;
			if (there.has(key)) continue;
			there.add(key);
			blockers.push(crossBlocker(resolveCrossPrerequisite(entry, linked)));
		}
	}
	return blockers;
}
