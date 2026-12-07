import {
	CONTROL_STATES,
	type ControlList,
	type ControlShow,
	type ControlState,
	type ControlView,
	EXECUTION_RUNNER_INSTANCE_MAX,
	EXECUTION_RUNNER_NAME,
	type ListControlsInput,
	type Outcome,
	type ProjectDetail,
	type RunnerControls,
	type RunnerStop,
} from "@shipfr/contracts";
import {
	type AttemptFacts,
	type ControlContext,
	controlContext,
	controlViewOf,
	findControl,
	loadControls,
	parseControlRef,
} from "./controls.ts";
import { parseExecutionRef } from "./executions.ts";
import type { IssueFile } from "./issue-view.ts";
import { findIssue, loadProjectIssues, parseIssueRef, refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import type { ClaimReader, Clock, ContentReader } from "./ports.ts";
import { isSingleLine } from "./values.ts";
import { statesOf } from "./workflow.ts";

type ReadPorts = {
	readonly content: ContentReader;
	readonly claims: { readonly reader: ClaimReader; readonly clock: Clock };
};

/** Records a runner's check-in on this machine and returns the one before it (ADR 0030); the only write a list makes. */
export type CheckIn = (runner: string, instance: string, at: string) => Promise<string | null>;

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
	ports: ReadPorts & { readonly checkIn?: CheckIn },
	project: ProjectDetail,
	input: Omit<ListControlsInput, "scope">,
): Promise<Outcome<ControlList>> {
	const runner = parseRunnerAsk(input);
	if (!runner.ok) return runner;
	const states = input.state ?? CONTROL_STATES;
	if (
		!Array.isArray(states) ||
		states.some((state) => !CONTROL_STATES.includes(state as ControlState))
	) {
		return failure("invalid_input", `A control's state is one of ${CONTROL_STATES.join(", ")}.`, {
			details: { field: "state", allowed: CONTROL_STATES },
		});
	}
	const loadedIssues = await loadProjectIssues(ports.content, project);
	if (!loadedIssues.ok) return loadedIssues;
	const issues = { ok: true as const, value: loadedIssues.value.files };
	// The check-in comes first, so the runner counts as seen by the controls it is shown now.
	let checkedIn: { readonly at: string; readonly previous: string | null } | null = null;
	if (runner.value !== null) {
		if (ports.checkIn === undefined) throw new Error("a runner's check-in needs the runtime store");
		const at = ports.claims.clock.now().toISOString();
		checkedIn = {
			at,
			previous: await ports.checkIn(runner.value.name, runner.value.instance ?? "", at),
		};
	}
	const context = await contextFor(
		ports,
		project,
		issues.value,
		statesOf(loadedIssues.value.workflow),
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
	}
	const loaded = await loadControls(ports.content, project.path, project.uid);
	if (!loaded.ok) return loaded;
	const ran = runner.value === null ? null : runnersAttempts(context.value, runner.value);
	const views = loaded.value
		.filter(
			(record) =>
				(issueUid === null || record.control.issueUid === issueUid) &&
				(executionUid === null || record.control.executionUid === executionUid) &&
				(ran === null ||
					(record.control.executionUid !== null && ran.has(record.control.executionUid))),
		)
		.map((record) => controlViewOf(record, context.value));
	const controls = views.filter((view) => states.includes(view.state));
	if (runner.value === null || checkedIn === null || ran === null) {
		return success({ project: refOf(project), controls });
	}
	return success({
		project: refOf(project),
		controls,
		runner: runnerGroups(runner.value, checkedIn, views, ran, context.value, {
			issueUid,
			executionUid,
		}),
	});
}

/** The runner a list names, checked as a start checks it; null when it names none. */
function parseRunnerAsk(
	input: Omit<ListControlsInput, "scope">,
): Outcome<{ readonly name: string; readonly instance: string | null } | null> {
	if (input.runner === undefined) {
		if (input.instance === undefined) return success(null);
		return failure("invalid_input", "An instance needs its runner: give runner too.", {
			details: { field: "instance" },
		});
	}
	const name = typeof input.runner === "string" ? input.runner.trim() : "";
	if (!EXECUTION_RUNNER_NAME.test(name)) {
		return failure(
			"invalid_input",
			`${JSON.stringify(input.runner)} is not a runner name: a lowercase letter, then lowercase letters, digits and hyphens, at most 64 in all, such as herdr.`,
			{ details: { field: "runner" } },
		);
	}
	if (input.instance === undefined) return success({ name, instance: null });
	const instance = typeof input.instance === "string" ? input.instance.trim() : "";
	if (
		instance === "" ||
		!isSingleLine(instance) ||
		instance.length > EXECUTION_RUNNER_INSTANCE_MAX
	) {
		return failure(
			"invalid_input",
			`A runner's instance is one line of 1 to ${EXECUTION_RUNNER_INSTANCE_MAX} characters.`,
			{ details: { field: "instance" } },
		);
	}
	return success({ name, instance });
}

/**
 * The attempts a runner runs, by UID: those whose `runner` names it, and with an instance asked for, those naming
 * that instance or none.
 */
function runnersAttempts(
	context: ControlContext,
	runner: { readonly name: string; readonly instance: string | null },
): ReadonlyMap<string, AttemptFacts> {
	const mine = new Map<string, AttemptFacts>();
	for (const attempt of context.attempts.values()) {
		const named = attempt.runner;
		if (named === null || named.name !== runner.name) continue;
		if (runner.instance !== null && named.instance !== null && named.instance !== runner.instance)
			continue;
		mine.set(attempt.uid, attempt);
	}
	return mine;
}

/**
 * What a runner has to do (ADR 0030), from its attempts' controls (every state, before the `state` filter) and its
 * attempts. Stateless but for `to_stop`, which lists the ends since its previous check-in.
 */
function runnerGroups(
	runner: { readonly name: string; readonly instance: string | null },
	checkedIn: { readonly at: string; readonly previous: string | null },
	views: readonly ControlView[],
	attempts: ReadonlyMap<string, AttemptFacts>,
	context: ControlContext,
	only: { readonly issueUid: string | null; readonly executionUid: string | null },
): RunnerControls {
	// Ends are kept to the second, so the previous check-in is too: an end in the same second is listed again rather
	// than lost, and stopping an attempt twice is harmless.
	const since =
		checkedIn.previous === null
			? Number.NaN
			: Math.floor(Date.parse(checkedIn.previous) / 1000) * 1000;
	const toStop: RunnerStop[] = [];
	for (const attempt of attempts.values()) {
		if (only.issueUid !== null && attempt.issueUid !== only.issueUid) continue;
		if (only.executionUid !== null && attempt.uid !== only.executionUid) continue;
		const closed =
			attempt.issueUid !== null && context.blocking?.issues.get(attempt.issueUid)?.closed === true;
		const reason: RunnerStop["reason"] | null =
			attempt.live && closed
				? "issue_closed"
				: attempt.endState === "revoked" ||
						attempt.endState === "expired" ||
						attempt.endState === "reset"
					? attempt.endState
					: null;
		if (reason === null) continue;
		// An end since the previous check-in; one at an unknown time is listed until it is known.
		const ended = attempt.endedAt === null ? Number.NaN : Date.parse(attempt.endedAt);
		if (
			reason !== "issue_closed" &&
			!Number.isNaN(since) &&
			!Number.isNaN(ended) &&
			ended < since
		) {
			continue;
		}
		toStop.push({
			issue: { uid: attempt.issueUid, id: attempt.issueId },
			execution: { uid: attempt.uid, id: attempt.id },
			state: attempt.live ? "running" : (attempt.endState ?? "orphaned"),
			reason,
			ended_at: attempt.endedAt,
		});
	}
	toStop.sort((a, b) =>
		a.execution.id < b.execution.id ? -1 : a.execution.id > b.execution.id ? 1 : 0,
	);
	return {
		name: runner.name,
		instance: runner.instance,
		checked_in_at: checkedIn.at,
		previous_check_in: checkedIn.previous,
		to_answer: views.filter((view) => view.state === "pending"),
		to_start: views
			.filter((view) => view.kind === "retry" && view.state === "accepted")
			.map((control) => ({ control, dispatch_key: control.id })),
		to_stop: toStop,
		blocked: views.filter((view) => view.state === "blocked"),
	};
}

/**
 * An attempt's controls with their states (ADR 0030), newest first, for `execution show` and a resume: null when none
 * names it or the folder can't be read, so a result without controls is as before. The context is read only then.
 */
export async function attemptControls(
	ports: ReadPorts,
	project: ProjectDetail,
	executionUid: string | null,
): Promise<ControlView[] | null> {
	if (executionUid === null) return null;
	const loaded = await loadControls(ports.content, project.path, project.uid);
	if (!loaded.ok) return null;
	const mine = loaded.value.filter((record) => record.control.executionUid === executionUid);
	if (mine.length === 0) return null;
	const context = await contextOf(ports, project);
	if (!context.ok) return null;
	return mine.map((record) => controlViewOf(record, context.value));
}

async function contextOf(ports: ReadPorts, project: ProjectDetail) {
	const loaded = await loadProjectIssues(ports.content, project);
	return contextFor(
		ports,
		project,
		loaded.ok ? loaded.value.files : [],
		loaded.ok ? statesOf(loaded.value.workflow) : [],
	);
}

/** The context controls are judged in, `blocked` included, from the project's issues and workflow states. */
function contextFor(
	ports: ReadPorts,
	project: ProjectDetail,
	issues: readonly IssueFile[],
	states: ReturnType<typeof statesOf>,
) {
	const ids = new Map<string, string | null>();
	for (const issue of issues) {
		if (issue.detail.uid !== null) ids.set(issue.detail.uid, issue.detail.id);
	}
	return controlContext(
		{ content: ports.content, reader: ports.claims.reader, now: ports.claims.clock.now() },
		project,
		ids,
		{ issues, states },
	);
}
