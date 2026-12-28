import {
	CONTROL_STATES,
	type ControlList,
	type ControlShow,
	type ControlState,
	type ControlView,
	type Diagnostic,
	EXECUTION_RUNNER_INSTANCE_MAX,
	EXECUTION_RUNNER_NAME,
	type ListControlsInput,
	type Outcome,
	type ProjectDetail,
	type RunnerControls,
	type RunnerStop,
} from "@shipfr/contracts";
import { type ControlReadPorts, findControl, loadControls } from "./control-records.ts";
import {
	type AttemptFacts,
	attemptsNamed,
	type ControlContext,
	controlContext,
	controlViewOf,
	isListed,
	parseControlRef,
	underlyingState,
} from "./controls.ts";
import { parseExecutionRef } from "./executions.ts";
import type { IssueFile } from "./issue-view.ts";
import { findIssue, loadProjectIssues, parseIssueRef, refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import type { ClaimReader, Clock, ContentReader, ReviewSeals } from "./ports.ts";
import { isSingleLine } from "./values.ts";
import { statesOf } from "./workflow.ts";

type ReadPorts = {
	readonly content: ContentReader;
	readonly seals: Pick<ReviewSeals, "check">;
	readonly claims: { readonly reader: ClaimReader; readonly clock: Clock };
	/** False when the checkout is known to be off its home branch, so a missing file is no warning. */
	readonly atHome?: boolean;
};

const recordPorts = ({ content, seals, claims }: ReadPorts): ControlReadPorts => ({
	content,
	seals,
	reader: claims.reader,
});

/** Records a runner's check-in on this machine and returns the one before it (ADR 0030); the only write a list makes. */
export type CheckIn = (runner: string, instance: string, at: string) => Promise<string | null>;

/**
 * How long before `since` an end still counts for `to_stop`: a revoke stamped just before a check-in's time but
 * committed after its reads is listed on the next one rather than lost. Listing a stop twice is harmless.
 */
const STOP_MARGIN_MS = 5_000;

/** The youngest attempt `shipfr prune` removes: one day after its end. */
const PRUNE_MIN_AGE_MS = 24 * 60 * 60 * 1000;

/** One control with its acknowledgement and state (ADR 0030); writes nothing. */
export async function showControl(
	ports: ReadPorts,
	project: ProjectDetail,
	input: { readonly id: string },
): Promise<Outcome<ControlShow>> {
	const ref = parseControlRef(input.id);
	if (!ref.ok) return ref;
	const found = await findControl(recordPorts(ports), project, ref.value);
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
 * A project's controls, or one issue's or attempt's, newest first, kept to the states asked for (ADR 0030); a blocked
 * control also matches the state it is in underneath (`pending` or `accepted`). Reads the issue files for readable
 * IDs, the execution files and the runtime store for each attempt's state, then the control files. With `runner`, a
 * list without `issue` or `execution` records the check-in once every read has succeeded: its only write.
 */
export async function listControls(
	ports: ReadPorts & { readonly checkIn?: CheckIn },
	project: ProjectDetail,
	input: Omit<ListControlsInput, "scope">,
): Promise<Outcome<ControlList>> {
	const runner = parseRunnerAsk(input);
	if (!runner.ok) return runner;
	const since = parseSince(input, runner.value !== null);
	if (!since.ok) return since;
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
	// The runner counts as seen by the controls it is shown now; its check-in is recorded only at the end.
	let checkedIn: { readonly at: string; readonly previous: string | null } | null = null;
	if (runner.value !== null) {
		const at = ports.claims.clock.now().toISOString();
		const read = await ports.claims.reader.readRunnerCheckins(project.uid);
		const instance = runner.value.instance ?? "";
		const row =
			read.kind === "read"
				? read.checkins.find(
						(one) => one.runner === runner.value?.name && one.instance === instance,
					)
				: undefined;
		checkedIn = { at, previous: row?.seenAt ?? null };
	}
	const context = await contextFor(
		ports,
		project,
		issues.value,
		statesOf(loadedIssues.value.workflow),
		runner.value === null || checkedIn === null
			? undefined
			: {
					runner: runner.value.name,
					instance: runner.value.instance ?? "",
					seenAt: checkedIn.at,
				},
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
		const hit =
			ref.kind === "uid"
				? context.value.attempts.get(ref.uid)
				: ref.kind === "id"
					? attemptsNamed(context.value, ref.id)[0]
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
	const loaded = await loadControls(recordPorts(ports), project);
	if (!loaded.ok) return loaded;
	const ran = runner.value === null ? null : runnersAttempts(context.value, runner.value);
	const unread = unreadWarning(loaded.value.unread);
	const views = loaded.value.records
		.filter(
			(record) =>
				(issueUid === null || record.control.issueUid === issueUid) &&
				(executionUid === null || record.control.executionUid === executionUid) &&
				(ran === null ||
					(record.control.executionUid !== null && ran.has(record.control.executionUid))),
		)
		.map((record) => controlViewOf(record, context.value))
		.filter(isListed);
	const controls = views.filter(
		(view) => states.includes(view.state) || states.includes(underlyingState(view)),
	);
	if (runner.value === null || checkedIn === null || ran === null) {
		return success({ project: refOf(project), controls }, unread);
	}
	// Only a whole answer moves the previous check-in: one kept to an issue or an attempt leaves out other stops.
	const recorded = input.issue === undefined && input.execution === undefined;
	const groups = runnerGroups(
		runner.value,
		{ ...checkedIn, since: since.value ?? checkedIn.previous, recorded },
		views,
		ran,
		context.value,
		{ issueUid, executionUid },
	);
	if (recorded) {
		if (ports.checkIn === undefined) throw new Error("a runner's check-in needs the runtime store");
		await ports.checkIn(runner.value.name, runner.value.instance ?? "", checkedIn.at);
	}
	return success({ project: refOf(project), controls, runner: groups }, unread);
}

/** The warning of a list that shows only the files, since the record of the controls given here can't be read. */
function unreadWarning(unread: string | null): Diagnostic[] {
	return unread === null
		? []
		: [
				{
					code: "claims.unavailable",
					severity: "warning",
					message: `The controls given on this machine can't be read, so one whose file is gone isn't shown: ${unread}`,
				},
			];
}

/** The time a runner counts `to_stop` from, when it gives one; it needs `runner`. */
function parseSince(
	input: Omit<ListControlsInput, "scope">,
	hasRunner: boolean,
): Outcome<string | null> {
	if (input.since === undefined) return success(null);
	if (!hasRunner) {
		return failure("invalid_input", "since goes with runner: give the runner's name too.", {
			details: { field: "since" },
		});
	}
	const at = typeof input.since === "string" ? Date.parse(input.since) : Number.NaN;
	if (
		typeof input.since !== "string" ||
		!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(input.since) ||
		Number.isNaN(at)
	) {
		return failure(
			"invalid_input",
			`since is an ISO 8601 date-time with its zone, such as the checked_in_at of the last answer: 2026-12-07T10:40:00.000Z.`,
			{ details: { field: "since" } },
		);
	}
	return success(new Date(at).toISOString());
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
 * attempts. Stateless but for `to_stop`, which lists the ends since its previous check-in. Only attempts that ran on this
 * machine, and controls it can verify: a file from elsewhere that names the runner gives it nothing to do. What such a
 * control still asks is in `unverified`.
 */
function runnerGroups(
	runner: { readonly name: string; readonly instance: string | null },
	checkedIn: {
		readonly at: string;
		readonly previous: string | null;
		readonly since: string | null;
		readonly recorded: boolean;
	},
	views: readonly ControlView[],
	attempts: ReadonlyMap<string, AttemptFacts>,
	context: ControlContext,
	only: { readonly issueUid: string | null; readonly executionUid: string | null },
): RunnerControls {
	// Ends are kept to the second, so `since` is too, less a margin: an end near it is listed again rather than lost,
	// and stopping an attempt twice is harmless.
	const since =
		checkedIn.since === null
			? Number.NaN
			: Math.floor((Date.parse(checkedIn.since) - STOP_MARGIN_MS) / 1000) * 1000;
	const toStop: RunnerStop[] = [];
	const ranHere = (view: ControlView): boolean =>
		view.execution.uid !== null && attempts.get(view.execution.uid)?.here === true;
	for (const attempt of attempts.values()) {
		if (attempt.here !== true) continue;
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
		// An end since `since`; one at an unknown time is listed until it is known.
		const ended = attempt.endedAt === null ? Number.NaN : Date.parse(attempt.endedAt);
		// Without a file it may have been pruned, which takes none that ended less than a day ago: a runner that never
		// checked in hears only of those, so the pruned past never comes up.
		if (attempt.lost && reason !== "issue_closed") {
			const from = Number.isNaN(since) ? Date.parse(checkedIn.at) - PRUNE_MIN_AGE_MS : since;
			if (Number.isNaN(ended) || ended < from) continue;
		}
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
			state: attempt.state,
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
		since: checkedIn.since,
		recorded: checkedIn.recorded,
		// A blocked control is in its group underneath too: it still waits on this runner's answer or start.
		to_answer: views.filter((view) => ranHere(view) && underlyingState(view) === "pending"),
		to_start: views
			.filter(
				(view) => ranHere(view) && view.kind === "retry" && underlyingState(view) === "accepted",
			)
			.map((control) => ({ control, dispatch_key: control.id })),
		to_stop: toStop,
		blocked: views.filter((view) => ranHere(view) && view.state === "blocked"),
		unverified: views.filter((view) => view.state === "unverified" && !view.over),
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
	const loaded = await loadControls(recordPorts(ports), project);
	if (!loaded.ok) return null;
	const mine = loaded.value.records.filter(({ control }) => control.executionUid === executionUid);
	if (mine.length === 0) return null;
	const context = await contextOf(ports, project);
	if (!context.ok) return null;
	const shown = mine.map((record) => controlViewOf(record, context.value)).filter(isListed);
	return shown.length === 0 ? null : shown;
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
async function contextFor(
	ports: ReadPorts,
	project: ProjectDetail,
	issues: readonly IssueFile[],
	states: ReturnType<typeof statesOf>,
	seen?: { readonly runner: string; readonly instance: string; readonly seenAt: string },
): Promise<Outcome<ControlContext>> {
	const ids = new Map<string, string | null>();
	for (const issue of issues) {
		if (issue.detail.uid !== null) ids.set(issue.detail.uid, issue.detail.id);
	}
	const context = await controlContext(
		{ content: ports.content, reader: ports.claims.reader, now: ports.claims.clock.now() },
		project,
		ids,
		{ issues, states, ...(seen === undefined ? {} : { seen }) },
	);
	return context.ok && ports.atHome === false
		? success({ ...context.value, atHome: false })
		: context;
}
