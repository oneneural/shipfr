import type {
	ListRequestsInput,
	Outcome,
	ProjectDetail,
	RequestList,
	RequestShow,
	RequestState,
} from "@shipfr/contracts";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import type { ContentReader, ReviewSeals } from "./ports.ts";
import {
	findRequest,
	loadRequests,
	namesIssueRequest,
	parseRequestRef,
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
	const found = await findRequest(ports, project.path, project.uid, ref.value);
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
 * A project's requests, or one issue's, newest first, kept to the states asked for (ADR 0029). Reads the issue files
 * for readable IDs, then the request files (only the issue's, when one is named); writes nothing.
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
	const issues = await loadIssues(ports.content, project);
	if (!issues.ok) return issues;
	const ids = new Map<string, string | null>();
	for (const issue of issues.value) {
		if (issue.detail.uid !== null) ids.set(issue.detail.uid, issue.detail.id);
	}
	let keep: (name: string) => boolean = () => true;
	let issueUid: string | null = null;
	if (input.issue !== undefined) {
		const ref = parseIssueRef(input.issue);
		if (!ref.ok) return ref;
		const found = findIssue(issues.value, ref.value, project);
		if (!found.ok) return found;
		const { id, uid } = found.value.detail;
		if (id === null) return success({ project: refOf(project), requests: [] });
		keep = namesIssueRequest(id);
		issueUid = uid;
	}
	const loaded = await loadRequests(ports, project.path, project.uid, keep);
	if (!loaded.ok) return loaded;
	const requests = loaded.value
		.filter(
			(record) =>
				issueUid === null ||
				record.request.issueUid === null ||
				record.request.issueUid === issueUid,
		)
		.map((record) => requestViewOf(record, ids))
		.filter((view) => states.includes(view.state));
	return success({ project: refOf(project), requests });
}

async function issueIds(
	ports: ReadPorts,
	project: ProjectDetail,
): Promise<Map<string, string | null>> {
	const issues = await loadIssues(ports.content, project);
	const ids = new Map<string, string | null>();
	if (!issues.ok) return ids;
	for (const issue of issues.value) {
		if (issue.detail.uid !== null) ids.set(issue.detail.uid, issue.detail.id);
	}
	return ids;
}
