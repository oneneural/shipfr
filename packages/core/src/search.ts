import {
	COMMENTS_FOLDER,
	type Diagnostic,
	type Outcome,
	type ProjectDetail,
	type ProjectRef,
	SEARCH_LIMIT_DEFAULT,
	SEARCH_LIMIT_MAX,
	SEARCH_QUERY_MAX,
	type SearchHit,
	type SearchInput,
	type SearchResult,
	type WorkflowState,
} from "@shipfr/contracts";
import { currentFiles, type IndexPorts, idKeyOf, updateOf } from "./index-files.ts";
import { ISSUES_FOLDER } from "./issue-view.ts";
import { refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import type {
	Clock,
	IndexAnswer,
	IndexNote,
	IndexRow,
	IndexSession,
	IndexUpdate,
} from "./ports.ts";
import { PortFailure } from "./ports.ts";
import { exactOf, parseTerms } from "./search-query.ts";
import { type Snippet, snippetAround, snippetHead } from "./snippet.ts";
import { isStateSlug } from "./values.ts";
import { readWorkflow } from "./workflow.ts";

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
	if (typeof input.query !== "string" || input.query.trim() === "") {
		return bad(
			"query",
			"The search query is empty.",
			"Give a word to search for, an ID or a path.",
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

/**
 * Finds issues and documents (SHIP-31, SHIP-32, ADR 0011). First it brings the index up to date with the files of
 * every project in scope, reading only the files whose stamps differ, then it answers in the same transaction: the
 * exact ID, UID or path first, then text matches, best first. It writes only the index, never a project file or the
 * runtime store (SHIP-45). When the index file is busy, the search runs again on an index in memory.
 */
export async function search(
	ports: IndexPorts & { readonly clock: Clock },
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
	const empty: SearchResult = {
		query: input.query,
		scope: scope.kind,
		projects: searched.map(refOf),
		hits: [],
		total: 0,
		offset,
		index: "file",
		unavailable,
		archived_left_out: scope.archivedLeftOut ?? 0,
	};
	if (searched.length === 0) return success(empty, unread);

	const query = {
		projectUids: searched.map((project) => project.uid),
		terms: parseTerms(input.query),
		exact: exactOf(input.query, idKeyOf),
		// The store pages the whole answer, so it marks the matches of the rows shown only.
		limit,
		offset,
	};
	const run = async (session: IndexSession): Promise<IndexAnswer> => {
		const updates: IndexUpdate[] = [];
		const indexedAt = ports.clock.now().toISOString();
		for (const project of searched) {
			const files = await currentFiles(ports.content, project);
			if (files.kind !== "listed") continue;
			updates.push(
				await updateOf(project.uid, files.files, await session.stamps(project.uid), indexedAt),
			);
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
		states.set(uid, (await readWorkflow(ports.content, project)).definition?.states ?? []);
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
			hits,
			total: answer.exact.length + answer.total,
			index: session.mode,
		},
		[...unread, ...notes.map(noteWarning)],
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
