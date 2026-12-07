import {
	CONTROL_STATES,
	type ControlList,
	type ControlShow,
	type ControlState,
	type ListControlsInput,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import {
	controlContext,
	controlViewOf,
	findControl,
	loadControls,
	namesAttemptControl,
	parseControlRef,
} from "./controls.ts";
import { parseExecutionRef } from "./executions.ts";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import type { ClaimReader, Clock, ContentReader } from "./ports.ts";

type ReadPorts = {
	readonly content: ContentReader;
	readonly claims: { readonly reader: ClaimReader; readonly clock: Clock };
};

/** One control with its acknowledgement and state (ADR 0030); writes nothing. */
export async function showControl(
	ports: ReadPorts,
	project: ProjectDetail,
	input: { readonly id: string },
): Promise<Outcome<ControlShow>> {
	const ref = parseControlRef(input.id);
	if (!ref.ok) return ref;
	const found = await findControl(ports.content, project.path, project.uid, ref.value);
	if (!found.ok) return found;
	if (found.value === null) {
		const shown = ref.value.kind === "id" ? ref.value.id : ref.value.uid;
		return failure("not_found.control", `No control ${shown} in ${project.key}.`, {
			hint: "`shipfr control list` lists the project's controls.",
			details: { id: shown },
		});
	}
	const context = await contextOf(ports, project);
	if (!context.ok) return context;
	return success({ project: refOf(project), control: controlViewOf(found.value, context.value) });
}

/**
 * A project's controls, or one issue's or attempt's, newest first, kept to the states asked for (ADR 0030). Reads the
 * issue files for readable IDs, the execution files and the runtime store for each attempt's state, then the control
 * files; writes nothing.
 */
export async function listControls(
	ports: ReadPorts,
	project: ProjectDetail,
	input: Omit<ListControlsInput, "scope">,
): Promise<Outcome<ControlList>> {
	const states = input.state ?? CONTROL_STATES;
	if (
		!Array.isArray(states) ||
		states.some((state) => !CONTROL_STATES.includes(state as ControlState))
	) {
		return failure("invalid_input", `A control's state is one of ${CONTROL_STATES.join(", ")}.`, {
			details: { field: "state", allowed: CONTROL_STATES },
		});
	}
	const issues = await loadIssues(ports.content, project);
	if (!issues.ok) return issues;
	const ids = new Map<string, string | null>();
	for (const issue of issues.value) {
		if (issue.detail.uid !== null) ids.set(issue.detail.uid, issue.detail.id);
	}
	const context = await controlContext(
		{ content: ports.content, reader: ports.claims.reader, now: ports.claims.clock.now() },
		project,
		ids,
	);
	if (!context.ok) return context;
	let issueUid: string | null = null;
	if (input.issue !== undefined) {
		const ref = parseIssueRef(input.issue);
		if (!ref.ok) return ref;
		const found = findIssue(issues.value, ref.value, project);
		if (!found.ok) return found;
		issueUid = found.value.detail.uid;
		if (issueUid === null) return success({ project: refOf(project), controls: [] });
	}
	let executionUid: string | null = null;
	let keep: (name: string) => boolean = () => true;
	if (input.execution !== undefined) {
		const ref = parseExecutionRef(input.execution);
		const attempts = [...context.value.attempts.values()];
		const hit =
			ref.kind === "uid"
				? context.value.attempts.get(ref.uid)
				: ref.kind === "id"
					? attempts.find((one) => one.id === ref.id)
					: undefined;
		if (ref.kind === "other") {
			return failure(
				"invalid_input",
				`"${input.execution}" is not an execution: use its ID, such as ATL-44-e1, or its UID.`,
				{ details: { field: "execution" } },
			);
		}
		if (hit === undefined) {
			return failure("not_found.execution", `No execution ${input.execution} in ${project.key}.`, {
				hint: "`shipfr execution list` lists the project's executions.",
				details: { ref: input.execution, reason: "missing" },
			});
		}
		executionUid = hit.uid;
		keep = namesAttemptControl(hit.id);
	}
	const loaded = await loadControls(ports.content, project.path, project.uid, keep);
	if (!loaded.ok) return loaded;
	const controls = loaded.value
		.filter(
			(record) =>
				(issueUid === null || record.control.issueUid === issueUid) &&
				(executionUid === null || record.control.executionUid === executionUid),
		)
		.map((record) => controlViewOf(record, context.value))
		.filter((view) => states.includes(view.state));
	return success({ project: refOf(project), controls });
}

async function contextOf(ports: ReadPorts, project: ProjectDetail) {
	const issues = await loadIssues(ports.content, project);
	const ids = new Map<string, string | null>();
	if (issues.ok) {
		for (const issue of issues.value) {
			if (issue.detail.uid !== null) ids.set(issue.detail.uid, issue.detail.id);
		}
	}
	return controlContext(
		{ content: ports.content, reader: ports.claims.reader, now: ports.claims.clock.now() },
		project,
		ids,
	);
}
