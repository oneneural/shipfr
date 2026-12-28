import {
	type ClaimView,
	COMMENTS_FOLDER,
	type Diagnostic,
	type Outcome,
	type ProjectDetail,
	type ProjectRef,
	SEARCH_KINDS,
	SEARCH_LIMIT_DEFAULT,
	SEARCH_LIMIT_MAX,
	SEARCH_QUERY_MAX,
	type SearchFacets,
	type SearchFilters,
	type SearchHit,
	type SearchInput,
	type SearchKind,
	type SearchResult,
	WORKFLOW_CATEGORIES,
	type WorkflowCategory,
	type WorkflowState,
} from "@shipfr/contracts";
import { liveClaims } from "./claims.ts";
import { currentFiles, type IndexPorts, idKeyOf, updateOf } from "./index-files.ts";
import { ISSUES_FOLDER } from "./issue-view.ts";
import { refOf } from "./issues.ts";
import { linkOutWarning } from "./link-out.ts";
import { failure, success } from "./outcome.ts";
import type {
	ClaimReader,
	Clock,
	IndexAnswer,
	IndexFilter,
	IndexNote,
	IndexRow,
	IndexSession,
	IndexUpdate,
} from "./ports.ts";
import { PortFailure } from "./ports.ts";
import { exactOf, parseTerms } from "./search-query.ts";
import { type Snippet, snippetAround, snippetHead } from "./snippet.ts";
import { UnreadFiles } from "./unread.ts";
import { isIssueType, isStateSlug } from "./values.ts";
import { findState, readWorkflow } from "./workflow.ts";

/** What a search runs over: the projects in scope, and whether that is the whole workspace. */
export interface SearchScope {
	readonly kind: "project" | "workspace";
	readonly projects: readonly ProjectDetail[];
	/** For a workspace search: every registered project's UID, so the index can forget the others. */
	readonly registered?: readonly string[];
	/** For a workspace search: how many archived projects it leaves out (ADR 0013). */
	readonly archivedLeftOut?: number;
}

/** Checks a search's input before anything is read. */
export function checkSearchInput(input: SearchInput): Outcome<null> {
	const bad = (field: string, message: string, hint: string): Outcome<null> =>
		failure("invalid_input", message, { hint, details: { field } });
	if (typeof input.query !== "string") {
		return bad("query", "The search query must be a text.", "Give a word to search for.");
	}
	const filters = checkFilters(input);
	if (!filters.ok) return filters;
	if (input.query.trim() === "" && !hasFilter(input)) {
		return bad(
			"query",
			"The search query is empty.",
			"Give a word to search for, an ID or a path, or a filter such as --status or --kind.",
		);
	}
	if (input.query.length > SEARCH_QUERY_MAX) {
		return bad(
			"query",
			`The search query has ${input.query.length} characters; the most is ${SEARCH_QUERY_MAX}.`,
			"Search for fewer words.",
		);
	}
	if (input.query.includes("\0")) {
		return bad("query", "The search query holds a NUL character.", "Remove it.");
	}
	if (
		input.limit !== undefined &&
		(!Number.isInteger(input.limit) || input.limit < 1 || input.limit > SEARCH_LIMIT_MAX)
	) {
		return bad(
			"limit",
			`The limit must be a whole number from 1 to ${SEARCH_LIMIT_MAX}.`,
			`Leave it out for ${SEARCH_LIMIT_DEFAULT}.`,
		);
	}
	if (input.offset !== undefined && (!Number.isInteger(input.offset) || input.offset < 0)) {
		return bad(
			"offset",
			"The offset must be a whole number, 0 or more.",
			"Leave it out to start at the top.",
		);
	}
	if (input.all === true && input.scope.project !== undefined) {
		return bad(
			"all",
			"Search either every project (--all) or one (--project), not both.",
			"Leave out one of them.",
		);
	}
	if (input.archived !== undefined && typeof input.archived !== "boolean") {
		return bad(
			"archived",
			"archived must be true or false.",
			"Leave it out to skip archived projects.",
		);
	}
	if (input.archived === true && input.scope.project !== undefined) {
		return bad(
			"archived",
			"--archived goes with a search of every project; a search of one project searches it, archived or not.",
			"Leave out --archived.",
		);
	}
	return success(null);
}

/** The filters an input names, any of them (SHIP-311.2). */
function hasFilter(input: SearchInput): boolean {
	return (
		(input.kind?.length ?? 0) > 0 ||
		input.type !== undefined ||
		input.status !== undefined ||
		(input.label?.length ?? 0) > 0 ||
		input.assignee !== undefined ||
		input.claimed_by !== undefined
	);
}

/** Whether an issue filter is on: documents and comments have none of these fields. */
function hasIssueFilter(input: SearchInput): boolean {
	return (
		input.type !== undefined ||
		input.status !== undefined ||
		(input.label?.length ?? 0) > 0 ||
		input.assignee !== undefined ||
		input.claimed_by !== undefined
	);
}

/** The filters' forms; whether a status or a type is known is checked once the projects are read. */
function checkFilters(input: SearchInput): Outcome<null> {
	const bad = (field: string, message: string, hint: string): Outcome<null> =>
		failure("invalid_input", message, { hint, details: { field } });
	if (input.kind !== undefined) {
		if (!Array.isArray(input.kind) || input.kind.length === 0) {
			return bad("kind", "kind must list at least one kind.", `Use ${SEARCH_KINDS.join(", ")}.`);
		}
		const unknown = input.kind.find((kind) => !SEARCH_KINDS.includes(kind));
		if (unknown !== undefined) {
			return bad(
				"kind",
				`${JSON.stringify(unknown)} is not a kind. Use one of ${SEARCH_KINDS.join(", ")}.`,
				"Leave it out to search every kind.",
			);
		}
	}
	for (const field of ["type", "status", "assignee", "claimed_by"] as const) {
		const given = input[field];
		if (given === undefined) continue;
		if (typeof given !== "string" || given.trim() === "" || given.includes("\0")) {
			return bad(field, `The ${field} filter must be a non-empty text.`, "Leave it out for any.");
		}
		if (given.length > SEARCH_QUERY_MAX) {
			return bad(
				field,
				`The ${field} filter is too long.`,
				`Use at most ${SEARCH_QUERY_MAX} characters.`,
			);
		}
	}
	if (input.type !== undefined && !isIssueType(input.type.trim().toLowerCase())) {
		return bad(
			"type",
			`${JSON.stringify(input.type)} is not a type: a letter, then letters, digits and hyphens, such as feature or bug.`,
			"Leave it out for any type.",
		);
	}
	const labels = labelsOf(input.label);
	if (!labels.ok) return labels;
	if (input.facets !== undefined && typeof input.facets !== "boolean") {
		return bad("facets", "facets must be true or false.", "Leave it out not to count them.");
	}
	return success(null);
}

/** The labels asked for: each value may hold several, comma-separated; trimmed, each once (ignoring case), in order. */
function labelsOf(given: readonly string[] | undefined): Outcome<readonly string[]> {
	if (given === undefined) return success([]);
	if (!Array.isArray(given) || given.some((value) => typeof value !== "string")) {
		return failure("invalid_input", "The label filter must be a list of texts.", {
			details: { field: "label" },
		});
	}
	const labels: string[] = [];
	for (const entry of given as readonly string[]) {
		const parts = entry.split(",").map((part: string) => part.trim());
		if (parts.some((part) => part === "")) {
			return failure(
				"invalid_input",
				`${JSON.stringify(entry)} is not a label filter: give one or more labels, separated with commas.`,
				{ details: { field: "label", value: entry } },
			);
		}
		for (const part of parts) {
			if (!labels.some((label) => label.toLowerCase() === part.toLowerCase())) labels.push(part);
		}
	}
	return success(labels);
}

/**
 * Finds issues and documents (SHIP-31, SHIP-32, ADR 0011). First it brings the index up to date with the files of
 * every project in scope, reading only the files whose stamps differ, then it answers in the same transaction: the
 * exact ID, UID or path first, then text matches, best first. It writes only the index, never a project file or the
 * runtime store (SHIP-45). When the index file is busy, the search runs again on an index in memory.
 */
export async function search(
	ports: IndexPorts & { readonly clock: Clock; readonly claims?: ClaimReader },
	scope: SearchScope,
	input: SearchInput,
): Promise<Outcome<SearchResult>> {
	const limit = input.limit ?? SEARCH_LIMIT_DEFAULT;
	const offset = input.offset ?? 0;
	const searched = scope.projects.filter((project) => project.state !== "missing");
	// A workspace search lists the projects it couldn't read rather than leaving them out (ADR 0013).
	const unavailable =
		scope.kind === "workspace"
			? scope.projects
					.filter((project) => project.state === "missing")
					.map(({ uid, path }) => ({ uid, path }))
			: [];
	const unread = unavailable.map(
		(project): Diagnostic => ({
			code: "project.unavailable",
			severity: "warning",
			message: `${project.path} was not searched: the project is unavailable (its folder can't be read).`,
		}),
	);
	const kinds = input.kind === undefined ? null : [...new Set(input.kind)];
	const issueFilter = hasIssueFilter(input);
	const kindsLeftOut: SearchKind[] = issueFilter
		? (kinds ?? SEARCH_KINDS).filter((kind) => kind !== "issue")
		: [];
	const labels = labelsOf(input.label);
	if (!labels.ok) return labels;
	const type = input.type?.trim().toLowerCase() ?? null;
	const assignee = input.assignee?.trim() ?? null;
	const claimedBy = input.claimed_by?.trim() ?? null;
	const filters: SearchFilters = {
		...(kinds === null ? {} : { kind: kinds }),
		...(type === null ? {} : { type }),
		...(labels.value.length === 0 ? {} : { label: labels.value }),
		...(assignee === null ? {} : { assignee }),
		...(claimedBy === null ? {} : { claimed_by: claimedBy }),
	};
	const empty: SearchResult = {
		query: input.query,
		filters,
		kinds: { issue: 0, document: 0, comment: 0 },
		kinds_left_out: kindsLeftOut,
		scope: scope.kind,
		projects: searched.map(refOf),
		hits: [],
		total: 0,
		offset,
		index: "file",
		unavailable,
		archived_left_out: scope.archivedLeftOut ?? 0,
	};
	// A project whose own `.shipfr` is a link out of it isn't searched, and what the index has of it goes (SHIP-709).
	const linked: ProjectDetail[] = [];
	for (const project of scope.projects) {
		if (project.state !== "missing") continue;
		if ((await currentFiles(ports.content, project)).kind === "listed") linked.push(project);
	}
	if (searched.length === 0 && linked.length === 0) return success(empty, unread);

	// Each project's states as its workflow names them, read once; null while the workflow is invalid.
	const workflows = new Map<string, readonly WorkflowState[] | null>();
	const statesIn = async (project: ProjectDetail): Promise<readonly WorkflowState[] | null> => {
		let states = workflows.get(project.uid);
		if (states === undefined) {
			states = (await readWorkflow(ports.content, project)).definition?.states ?? null;
			workflows.set(project.uid, states);
		}
		return states;
	};

	// A status names a state in each project's own workflow, else a category (SHIP-311.2).
	let statuses: { project: ProjectDetail; slugs: string[] }[] | null = null;
	if (input.status !== undefined) {
		const word = input.status.trim();
		const category = WORKFLOW_CATEGORIES.find((each) => each === word.toLowerCase());
		statuses = [];
		const known = new Map<string, string>();
		let named = category !== undefined;
		for (const project of searched) {
			const states = await statesIn(project);
			if (states === null) {
				// An invalid workflow: its statuses are checked for their form only (ADR 0012).
				statuses.push({ project, slugs: [word] });
				named = true;
				continue;
			}
			for (const state of states) if (!known.has(state.slug)) known.set(state.slug, state.label);
			const state = findState(word, states);
			if (state !== undefined) named = true;
			statuses.push({
				project,
				slugs:
					state !== undefined
						? [state.slug]
						: states.filter((each) => each.category === category).map((each) => each.slug),
			});
		}
		if (!named) {
			return failure(
				"invalid_input",
				`${JSON.stringify(word)} is not a status. Use one of ${[...known.keys()].join(", ")} (or ${[...known.values()].join(", ")}), or a category: ${WORKFLOW_CATEGORIES.join(", ")}.`,
				{
					hint: "Leave it out for any status.",
					details: {
						field: "status",
						value: word,
						allowed: [...known.keys()],
						categories: WORKFLOW_CATEGORIES,
					},
				},
			);
		}
	}

	// Live claims, read-only and only when a filter or the facets need them: claimed_by keeps the issues held.
	const held: { issueUid: string; view: ClaimView }[] = [];
	const claimWarnings: Diagnostic[] = [];
	if ((claimedBy !== null || input.facets === true) && ports.claims !== undefined) {
		for (const project of searched) {
			const live = await liveClaims(ports.claims, ports.clock, project.uid);
			claimWarnings.push(...live.warnings);
			for (const [issueUid, view] of live.claims) held.push({ issueUid, view });
		}
	}
	const holders: { name: string; uids: string[] }[] = [];
	for (const { issueUid, view } of held) {
		const found = holders.find((each) => each.name.toLowerCase() === view.actor.toLowerCase());
		if (found === undefined) holders.push({ name: view.actor, uids: [issueUid] });
		else found.uids.push(issueUid);
	}

	const filter: IndexFilter = {
		kinds,
		statuses:
			statuses === null
				? null
				: statuses.map(({ project, slugs }) => ({ projectUid: project.uid, slugs })),
		type,
		labels: labels.value.map((label) => label.toLowerCase()),
		assignee: assignee?.toLowerCase() ?? null,
		uids:
			claimedBy === null
				? null
				: (holders.find((each) => each.name.toLowerCase() === claimedBy.toLowerCase())?.uids ?? []),
		facets: input.facets === true ? { holders } : null,
	};
	const listing = input.query.trim() === "";
	const query = {
		projectUids: searched.map((project) => project.uid),
		terms: listing ? [] : parseTerms(input.query),
		exact: listing ? { idKey: null, uid: null, pathFold: "" } : exactOf(input.query, idKeyOf),
		// The store pages the whole answer, so it marks the matches of the rows shown only.
		limit,
		offset,
		filter,
		list: listing,
	};
	/** By their words: `.shipfr/issues` and `.shipfr/comments` can lie behind one link. */
	const linkWarnings = new Map<string, Diagnostic>();
	const unreadWarnings: Diagnostic[] = [];
	const run = async (session: IndexSession): Promise<IndexAnswer> => {
		const updates: IndexUpdate[] = [];
		const indexedAt = ports.clock.now().toISOString();
		linkWarnings.clear();
		unreadWarnings.length = 0;
		for (const project of [...searched, ...linked]) {
			const files = await currentFiles(ports.content, project);
			if (files.kind !== "listed") continue;
			for (const link of files.links) {
				const warning = linkOutWarning(project.key ?? project.path, link);
				linkWarnings.set(warning.message, warning);
			}
			const unreadFiles = new UnreadFiles();
			const stored = await session.stamps(project.uid);
			updates.push(
				await updateOf(project.uid, files, stored, indexedAt, ports.index.version, unreadFiles),
			);
			unreadWarnings.push(...unreadFiles.warnings(project));
		}
		const answer = await session.commit({
			updates,
			query,
			...(scope.registered === undefined ? {} : { keepOnly: scope.registered }),
		});
		return answer ?? { exact: [], rows: [], total: 0 };
	};

	let session = await ports.index.open();
	const notes: IndexNote[] = [...session.notes];
	let answer: IndexAnswer;
	try {
		answer = await run(session);
	} catch (error) {
		if (
			!(error instanceof PortFailure && error.error.code === "store.locked") ||
			session.mode !== "file"
		) {
			throw error;
		}
		session = await ports.index.open({ memory: true });
		notes.push({
			kind: "bypassed",
			reason: "busy",
			message: `${error.error.message} This search used an index built in memory.`,
		});
		answer = await run(session);
	}

	// A type is known when an issue of the projects searched has it: types are free-form slugs (ADR 0017).
	if (type !== null && answer.types !== undefined && !answer.types.includes(type)) {
		const names = searched.map((project) => project.key ?? project.uid).join(", ");
		return failure(
			"invalid_input",
			answer.types.length === 0
				? `${JSON.stringify(type)} is not a type: no issue in ${names} has a type.`
				: `${JSON.stringify(type)} is not a type of any issue in ${names}. Use one of ${answer.types.join(", ")}.`,
			{
				hint: "Leave it out for any type.",
				details: { field: "type", value: type, allowed: answer.types },
			},
		);
	}

	const byUid = new Map(searched.map((project) => [project.uid, project]));
	const page = [
		...answer.exact.slice(offset, offset + limit).map((row) => ({ row, exact: true })),
		...answer.rows.map((row) => ({ row, exact: false })),
	];
	// Each issue hit's status as its project's workflow labels it; read only for the projects with issue hits shown.
	const states = new Map<string, readonly WorkflowState[]>();
	for (const uid of new Set(
		page.filter(({ row }) => row.kind === "issue").map(({ row }) => row.projectUid),
	)) {
		const project = byUid.get(uid);
		if (project === undefined) continue;
		states.set(uid, (await statesIn(project)) ?? []);
	}
	let facets: SearchFacets | undefined;
	if (answer.facets !== undefined) {
		const stateOf = async (
			slug: string,
		): Promise<{ label: string | null; category: WorkflowCategory | null }> => {
			for (const project of searched) {
				const found = (await statesIn(project))?.find((state) => state.slug === slug);
				if (found !== undefined) return { label: found.label, category: found.category };
			}
			return { label: null, category: null };
		};
		const status = [];
		for (const each of answer.facets.status)
			status.push({ ...each, ...(await stateOf(each.value)) });
		facets = {
			status,
			type: answer.facets.type,
			label: answer.facets.label,
			assignee: answer.facets.assignee,
			claimed_by: answer.facets.holder,
		};
	}
	const hits = page.flatMap(({ row, exact }) => {
		const project = byUid.get(row.projectUid);
		return project === undefined
			? []
			: [hitOf(row, project, exact, states.get(row.projectUid) ?? [])];
	});
	return success(
		{
			...empty,
			filters: {
				...filters,
				...(statuses === null || input.status === undefined
					? {}
					: {
							status: input.status.trim(),
							statuses: statuses.map(({ project, slugs }) => ({
								project: project.key ?? project.uid,
								slugs,
							})),
						}),
			},
			kinds: answer.kinds ?? empty.kinds,
			...(facets === undefined ? {} : { facets }),
			hits,
			total: answer.exact.length + answer.total,
			index: session.mode,
		},
		[
			...unread,
			...linkWarnings.values(),
			...unreadWarnings,
			...claimWarnings,
			...notes.map(noteWarning),
		],
	);
}

/** An index note as the warning a client shows. */
export function noteWarning(note: IndexNote): Diagnostic {
	return {
		code: note.kind === "rebuilt" ? "index.rebuilt" : "index.bypassed",
		severity: "warning",
		message: note.message,
	};
}

function hitOf(
	row: IndexRow,
	detail: ProjectDetail,
	exact: boolean,
	states: readonly WorkflowState[],
): SearchHit {
	const project: ProjectRef = refOf(detail);
	// A comment's title is its issue's, as indexed now.
	const title = row.kind === "comment" ? (row.comment?.issueTitle ?? null) : row.title;
	const { text, highlights, heading } = snippetOf(row, exact, title);
	const common = {
		project,
		title,
		snippet: text,
		highlights,
		heading,
		archived: detail.archived_at !== null,
	};
	if (row.kind === "issue") {
		const state = states.find((s) => s.slug === row.status);
		return {
			kind: "issue",
			...common,
			match: exact ? "id" : "text",
			id: row.id,
			uid: row.uid,
			// The index holds the slug as the file has it, checked for its form only (ADR 0012).
			status: isStateSlug(row.status) ? row.status : null,
			status_label: state?.label ?? null,
			status_category: state?.category ?? null,
			file: `${ISSUES_FOLDER}/${row.path}`,
		};
	}
	if (row.kind === "comment") {
		return {
			kind: "comment",
			...common,
			match: "text",
			id: row.id ?? row.path.replace(/\.md$/, ""),
			uid: row.uid,
			issue: { uid: row.comment?.issueUid ?? null, id: row.comment?.issueId ?? null },
			actor: row.comment?.actor ?? null,
			created_at: row.comment?.createdAt ?? null,
			file: `${COMMENTS_FOLDER}/${row.path}`,
		};
	}
	return {
		kind: "document",
		...common,
		match: exact ? "path" : "text",
		path: row.path,
		mount: row.mount ?? "",
		archived_at: row.archivedAt,
	};
}

/**
 * A hit's snippet (SHIP-311.1): around the matches in the body, under its heading; the title when only the title
 * matched; else, and for an exact hit, the start of the body.
 */
function snippetOf(row: IndexRow, exact: boolean, title: string | null): Snippet {
	const matches = exact ? null : row.matches;
	if (matches !== null) {
		const around = snippetAround(matches.body, row.headings, title);
		if (around !== null) return around;
		if (matches.title.highlights.length > 0) return { ...matches.title, heading: null };
	}
	return snippetHead(row.head, row.headings, title);
}
