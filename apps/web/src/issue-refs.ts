import type { DocumentSummary, IssueList, ProjectSummary } from "@shipfr/contracts";
import { resolveWikiTarget, wikiIndex } from "@shipfr/markdown/wiki-links";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { docsQuery, issuesQuery, projectsQuery } from "./api.ts";
import type {
	IssueRefs,
	IssueRefTarget,
	RecordRefTarget,
	WikiTarget,
} from "./components/markdown.tsx";
import { mayNameRecords, referencedKeys } from "./components/markdown-extras.ts";
import { docHref } from "./docs.ts";
import { projectRef } from "./state.ts";

/** Each registered project by its key; a project without a key has no IDs to name. */
export function projectsByKey(
	projects: readonly Pick<ProjectSummary, "key" | "uid">[],
): ReadonlyMap<string, Pick<ProjectSummary, "key" | "uid">> {
	const byKey = new Map<string, Pick<ProjectSummary, "key" | "uid">>();
	for (const project of projects) if (project.key !== null) byKey.set(project.key, project);
	return byKey;
}

/** Every issue with a readable ID in these lists, as an ID in a body names it. */
export function issueTargets(
	lists: readonly (IssueList | undefined)[],
): ReadonlyMap<string, IssueRefTarget> {
	const targets = new Map<string, IssueRefTarget>();
	for (const list of lists) {
		if (list === undefined) continue;
		const project = `/projects/${encodeURIComponent(projectRef(list.project))}`;
		for (const issue of list.issues) {
			if (issue.id === null) continue;
			targets.set(issue.id, {
				id: issue.id,
				title: issue.title,
				status: issue.status,
				states: list.states,
				href: `${project}/issues/${encodeURIComponent(issue.id)}`,
			});
		}
	}
	return targets;
}

/**
 * The project's documents by record ID (ADR 0017), as an ID in a body names them: only an ID exactly one document has,
 * since a duplicate names no one document (`doc show` refuses it too).
 */
export function recordTargets(
	documents: readonly Pick<DocumentSummary, "id" | "path" | "title" | "status">[],
	projectRefInUrl: string,
): ReadonlyMap<string, RecordRefTarget> {
	const targets = new Map<string, RecordRefTarget>();
	const duplicates = new Set<string>();
	for (const document of documents) {
		if (document.id === null) continue;
		if (targets.has(document.id)) duplicates.add(document.id);
		targets.set(document.id, {
			id: document.id,
			title: document.title,
			status: document.status,
			href: docHref(projectRefInUrl, document.path),
		});
	}
	for (const id of duplicates) targets.delete(id);
	return targets;
}

/**
 * Where a wiki link's target leads among the project's documents (ADR 0027), by the rule the CLI and the index use
 * (`resolveWikiTarget`): a record ID, then a path from the project root, then a file name.
 */
export function wikiTargets(
	documents: readonly Pick<DocumentSummary, "id" | "path" | "title">[],
	projectRefInUrl: string,
): (target: string) => WikiTarget {
	const index = wikiIndex(documents);
	const titles = new Map(documents.map((document) => [document.path, document.title]));
	return (target) => {
		const found = resolveWikiTarget(target, index);
		if (found.kind !== "document") return found;
		const { path } = found;
		return {
			kind: "document",
			path,
			title: titles.get(path) ?? path,
			href: (slug) => docHref(projectRefInUrl, path, slug),
		};
	};
}

const NO_KEYS: ReadonlySet<string> = new Set();
const NO_RECORDS: ReadonlyMap<string, RecordRefTarget> = new Map();

/** The lists' data alone; one function for every render, so `useQueries` runs it only when a list changes. */
const listsOf = (results: readonly { data: IssueList | undefined }[]): (IssueList | undefined)[] =>
	results.map((result) => result.data);

/**
 * The issue IDs a body names, for `Markdown` (SHIP-273.5). The registered projects come from the sidebar's list, and
 * each issue from its project's list, `issuesQuery`, the same query the issues view reads: one request per project
 * the text names, none when it is in the cache already (the issue page's own project always is), and never one per ID.
 * Events refresh those lists, so a status shown here stays live. With `projectUid`, the record IDs of that project's
 * documents too (SHIP-282.11), from `docsQuery`, read only when the text has something of a record ID's form, and
 * where its wiki links lead (ADR 0027), from the same list, read when the text has `[[`.
 */
export function useIssueRefs(text: string, projectUid?: string): IssueRefs {
	const navigate = useNavigate();
	const projects = useQuery(projectsQuery).data?.projects;
	const wantsRecords = projectUid !== undefined && mayNameRecords(text);
	const wantsWiki = projectUid !== undefined && text.includes("[[");
	const docs = useQuery({
		...docsQuery(projectUid ?? ""),
		enabled: wantsRecords || wantsWiki,
	}).data;
	const allRecords = useMemo(
		() =>
			!wantsRecords || docs === undefined
				? NO_RECORDS
				: recordTargets(docs.documents, projectRef(docs.project)),
		[wantsRecords, docs],
	);
	// Only those the text names: an actor's name (`agent-1`) has a record ID's form too, and documents that turn out to
	// hold none of them must not have the text drawn again.
	const records = useMemo((): ReadonlyMap<string, RecordRefTarget> => {
		const named = [...allRecords].filter(([id]) => text.includes(id));
		return named.length === 0 ? NO_RECORDS : new Map(named);
	}, [allRecords, text]);
	const recordIds = useMemo((): ReadonlySet<string> => new Set(records.keys()), [records]);
	const wiki = useMemo(
		() =>
			!wantsWiki || docs === undefined
				? null
				: wikiTargets(docs.documents, projectRef(docs.project)),
		[wantsWiki, docs],
	);
	const byKey = useMemo(() => projectsByKey(projects ?? []), [projects]);
	// The same set while the keys are the same: the project list is read again on every change, and a new set would have
	// every text on the page parsed and drawn again.
	const keyText = [...byKey.keys()].join("\n");
	const keys = useMemo(
		(): ReadonlySet<string> => (keyText === "" ? NO_KEYS : new Set(keyText.split("\n"))),
		[keyText],
	);
	const named = useMemo(() => referencedKeys(text, keys), [text, keys]);
	const lists = useQueries({
		queries: named.flatMap((key) => {
			const project = byKey.get(key);
			return project === undefined ? [] : [issuesQuery(project.uid)];
		}),
		combine: listsOf,
	});
	const targets = useMemo(() => issueTargets(lists), [lists]);
	return useMemo(
		(): IssueRefs => ({
			keys,
			find: (id) => targets.get(id) ?? null,
			open: (href) => void navigate({ href }),
			records: recordIds,
			findRecord: (id) => records.get(id) ?? null,
			findWiki: (target) => wiki?.(target) ?? null,
		}),
		[keys, targets, navigate, records, recordIds, wiki],
	);
}
