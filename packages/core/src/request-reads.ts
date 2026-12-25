import type {
	ListRequestsInput,
	Outcome,
	ProjectDetail,
	RequestList,
	RequestShow,
	RequestState,
} from "@shipfr/contracts";
import { fileNameId } from "./issue-ids.ts";
import { type IssueFile, viewIssue } from "./issue-view.ts";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import type { ContentReader, ReviewSeals } from "./ports.ts";
import {
	findRequest,
	loadRequests,
	namesIssueRequest,
	parseRequestRef,
	type RequestRecord,
	requestViewOf,
} from "./requests.ts";

type ReadPorts = { readonly content: ContentReader; readonly seals: ReviewSeals };

const STATES: readonly RequestState[] = ["pending", "answered", "withdrawn"];

/** One request with its resolution and state (ADR 0029); writes nothing. */
export async function showRequest(
	ports: ReadPorts,
	project: ProjectDetail,
	input: { readonly id: string },
): Promise<Outcome<RequestShow>> {
	const ref = parseRequestRef(input.id);
	if (!ref.ok) return ref;
	const found = await findRequest(ports, project.path, project, ref.value);
	if (!found.ok) return found;
	if (found.value === null) {
		const shown = ref.value.kind === "id" ? ref.value.id : ref.value.uid;
		return failure("not_found.request", `No request ${shown} in ${project.key}.`, {
			hint: "`shipfr request list` lists the project's requests.",
			details: { id: shown },
		});
	}
	return success({
		project: refOf(project),
		request: requestViewOf(found.value, await issueIds(ports, project)),
	});
}

/**
 * A project's requests, or one issue's, newest first, kept to the states asked for (ADR 0029). Reads the request files
 * (only the issue's, when one is named) and the issues' readable IDs (`issueIdsOf`); writes nothing.
 */
export async function listRequests(
	ports: ReadPorts,
	project: ProjectDetail,
	input: Omit<ListRequestsInput, "scope">,
): Promise<Outcome<RequestList>> {
	const states = input.state ?? STATES;
	if (!Array.isArray(states) || states.some((state) => !STATES.includes(state))) {
		return failure("invalid_input", "A request's state is pending, answered or withdrawn.", {
			details: { field: "state", allowed: STATES },
		});
	}
	if (input.issue === undefined) {
		const folder = await ports.content.listIssueFiles(project.path);
		// A project whose issues can't be read is refused, with requests or without.
		if (project.state === "missing" || folder.kind === "unreadable") {
			const refused = await loadIssues(ports.content, project);
			if (!refused.ok) return refused;
		}
		const loaded = await loadRequests(ports, project.path, project);
		if (!loaded.ok) return loaded;
		const names = folder.kind === "read" ? folder.names : [];
		const ids = await issueIdsOf(ports, project, loaded.value, names);
		if (!ids.ok) return ids;
		return success(listOf(project, loaded.value, ids.value, states));
	}
	const issues = await loadIssues(ports.content, project);
	if (!issues.ok) return issues;
	const ref = parseIssueRef(input.issue);
	if (!ref.ok) return ref;
	const found = findIssue(issues.value, ref.value, project);
	if (!found.ok) return found;
	const { id, uid } = found.value.detail;
	if (id === null) return success({ project: refOf(project), requests: [] });
	const loaded = await loadRequests(ports, project.path, project, namesIssueRequest(id));
	if (!loaded.ok) return loaded;
	const mine = loaded.value.filter(
		({ request }) => uid === null || request.issueUid === null || request.issueUid === uid,
	);
	return success(listOf(project, mine, idsIn(issues.value), states));
}

function listOf(
	project: ProjectDetail,
	records: readonly RequestRecord[],
	ids: ReadonlyMap<string, string | null>,
	states: readonly RequestState[],
): RequestList {
	const requests = records
		.map((record) => requestViewOf(record, ids))
		.filter((view) => states.includes(view.state));
	return { project: refOf(project), requests };
}

/**
 * The readable IDs of the issues these requests name, by UID. A request's file is named for its issue, so only the
 * files with that ID are read: the web app asks for every project's requests on every page, for the inbox's count, and
 * a project has a few requests and hundreds of issues (SHIP-410.2). Every issue is read only when a request's isn't
 * there, for one that has a new ID since it was asked.
 */
async function issueIdsOf(
	{ content }: ReadPorts,
	project: ProjectDetail,
	records: readonly RequestRecord[],
	names: readonly string[],
): Promise<Outcome<ReadonlyMap<string, string | null>>> {
	const wanted = new Set<string>();
	const named = new Set<string>();
	for (const { request } of records) {
		if (request.issueUid === null) continue;
		wanted.add(request.issueUid);
		named.add(request.name.toLowerCase().replace(/-q[0-9]+\.md$/, ""));
	}
	const ids = new Map<string, string | null>();
	for (const name of names) {
		const id = fileNameId(name);
		if (id === null || !named.has(id.toLowerCase())) continue;
		const read = await content.readIssueFile(project.path, name);
		if (read.kind === "missing") continue;
		const { detail } = viewIssue(name, read, project.uid);
		if (detail.uid !== null) ids.set(detail.uid, detail.id);
	}
	if ([...wanted].every((uid) => ids.has(uid))) return success(ids);
	const issues = await loadIssues(content, project);
	return issues.ok ? success(idsIn(issues.value)) : issues;
}

function idsIn(issues: readonly IssueFile[]): Map<string, string | null> {
	const ids = new Map<string, string | null>();
	for (const { detail } of issues) if (detail.uid !== null) ids.set(detail.uid, detail.id);
	return ids;
}

async function issueIds(
	ports: ReadPorts,
	project: ProjectDetail,
): Promise<Map<string, string | null>> {
	const issues = await loadIssues(ports.content, project);
	return issues.ok ? idsIn(issues.value) : new Map();
}
