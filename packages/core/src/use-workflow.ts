import type {
	ClaimHolder,
	Outcome,
	ProjectDetail,
	UseWorkflowInput,
	ValidateWorkflowInput,
	WorkflowMove,
	WorkflowUse,
	WorkflowView,
} from "@shipfr/contracts";
import { attributionOf, fenceCheck, parseActor, parseHolder } from "./claims.ts";
import { parseExpectedRevision, short } from "./edit-issue.ts";
import { attributed, publish } from "./events.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { fileNameId } from "./issue-ids.ts";
import type { IssueFile } from "./issue-view.ts";
import { loadProjectIssues, refOf } from "./issues.ts";
import { interrupted, isDescriptorWrite, journaledWrite } from "./journal.ts";
import { failure, success } from "./outcome.ts";
import type {
	Clock,
	ContentReader,
	ContentStore,
	EventSink,
	GitReader,
	InterruptedWrite,
	ProjectLocks,
	Registry,
	RuntimeStore,
} from "./ports.ts";
import { DESCRIPTOR_FILE, entryOf, viewProject } from "./project-view.ts";
import {
	type ProjectWorkflow,
	parseState,
	readWorkflow,
	resolveWorkflow,
	viewWorkflow,
} from "./workflow.ts";
import { decorate, gateWrite } from "./worktree.ts";
import { checkProjectWritable, unavailableError } from "./writable.ts";

interface UsePorts {
	readonly content: ContentStore;
	readonly registry: Registry;
	readonly git: GitReader;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly runtime: RuntimeStore;
	readonly events?: EventSink;
}

/** The project's workflow as it is now (ADR 0012); reads only. An invalid one is shown with why, not refused. */
export async function showWorkflow(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Outcome<WorkflowView>> {
	const readable = readableProject(project);
	if (!readable.ok) return readable;
	return success(viewWorkflow(project, await readWorkflow(content, project)));
}

/**
 * Checks a workflow without choosing it: the one the project uses, or `simple`, `software` or `<name>.md`. Invalid is
 * `workflow.invalid` with its diagnostics, so every client refuses alike; valid is the workflow, with its notes.
 */
export async function validateWorkflow(
	content: ContentReader,
	project: ProjectDetail,
	input: Omit<ValidateWorkflowInput, "scope">,
): Promise<Outcome<WorkflowView>> {
	const readable = readableProject(project);
	if (!readable.ok) return readable;
	let workflow: ProjectWorkflow;
	if (input.workflow === undefined) {
		workflow = await readWorkflow(content, project);
	} else {
		const value = parseValue(input.workflow);
		if (!value.ok) return value;
		const current = await readWorkflow(content, project);
		workflow = await resolveWorkflow(content, project, value.value, current.descriptorRevision);
	}
	const view = viewWorkflow(project, workflow);
	if (view.valid) return success(view);
	return failure(
		"workflow.invalid",
		`${workflow.file ?? `The workflow ${JSON.stringify(workflow.setting)}`} is not a valid workflow${input.workflow === undefined ? `, so ShipFR writes no issue in ${project.key ?? project.path} until it is fixed` : ""}.`,
		{
			hint: "Fix the problems below in an editor, then run `shipfr workflow validate` again.",
			details: {
				workflow: workflow.setting,
				file: workflow.file,
				revision: workflow.revision,
				diagnostics: workflow.diagnostics,
			},
		},
	);
}

/**
 * Chooses the project's workflow (SHIP-79 to SHIP-81): one source-preserving write of the descriptor's `workflow`
 * value, under the project lock, with the branch gate, the write journal, an optional idempotency key and expected
 * revision, as `doc mount` is. The new workflow must be valid. Changing it changes no issue file (ADR 0012), so while
 * any issue's status isn't one of its states nothing is written (`workflow.unmapped_status`), unless `map` names a
 * state for each such status: then those issues' status lines are moved first, each in its own journaled write,
 * fenced as `issue edit` is (one claimed by someone else refuses the whole command before anything is written).
 */
export async function useWorkflow(
	given: UsePorts,
	project: ProjectDetail,
	input: Omit<UseWorkflowInput, "scope">,
): Promise<Outcome<WorkflowUse>> {
	const value = parseValue(input.workflow);
	if (!value.ok) return value;
	const map = parseMap(input.map);
	if (!map.ok) return map;
	const expected = parseExpectedRevision(input.expected_revision);
	if (!expected.ok) return expected;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	let holder: ClaimHolder | null = null;
	if (input.holder !== undefined) {
		const parsed = parseHolder(input.holder);
		if (!parsed.ok) return parsed;
		holder = parsed.value;
	}
	let actor: string | null = null;
	if (input.actor !== undefined) {
		const parsed = parseActor(input.actor);
		if (!parsed.ok) return parsed;
		actor = parsed.value;
	}
	const { holder: _holder, actor: _actor, idempotency_key: _key, ...submitted } = input;
	// Every change it publishes (the descriptor's and each issue moved) names who switched (ADR 0024).
	const ports = attributed(given, attributionOf(holder, actor));
	const keyed =
		key.value === null
			? null
			: {
					key: key.value,
					operation: "workflow.use" as const,
					projectUid: project.uid,
					input: { ...submitted, idempotency_key: key.value },
				};

	return ports.locks.withProjectLock(project.uid, async () => {
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		const written = await journaledWrite<WorkflowUse>(
			ports,
			project,
			"workflow.use",
			keyed,
			async (session) => {
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const revision = current.descriptor.revision;
				if (revision === null) {
					return failure(
						"not_found.project",
						`${DESCRIPTOR_FILE} at ${current.path} can't be read.`,
						{
							details: { uid: current.uid, path: current.path },
						},
					);
				}
				const shown = current.key ?? current.path;

				// A descriptor write that stopped mid-way and found the file changed: go on only from the file as it is now.
				const blocks = session.blocked.filter((entry) => isDescriptorWrite(entry));
				if (blocks.length > 0) {
					if (expected.value === null || !revision.startsWith(expected.value)) {
						return interrupted(shown, DESCRIPTOR_FILE, revision, blocks[0] as InterruptedWrite);
					}
					for (const entry of blocks) await ports.runtime.dropWrite(entry.id);
				}
				if (expected.value !== null && !revision.startsWith(expected.value)) {
					return stale(current, expected.value, revision);
				}

				const before = await readWorkflow(ports.content, current);
				const target = await resolveWorkflow(ports.content, current, value.value, revision);
				if (target.definition === null) {
					return failure(
						"workflow.invalid",
						`${target.file ?? JSON.stringify(value.value)} is not a valid workflow, so ${shown} keeps ${before.setting ?? "simple"}. Nothing was written.`,
						{
							hint: "Run `shipfr workflow validate <name>` to see why, fix it, then try again.",
							details: {
								workflow: value.value,
								file: target.file,
								diagnostics: target.diagnostics,
							},
						},
					);
				}
				const { states } = target.definition;
				const slugs = new Set(states.map((state) => state.slug));
				const mapping = new Map<string, string>();
				for (const [from, to] of map.value) {
					const state = parseState(to, states);
					if (!state.ok) {
						return failure(
							"invalid_input",
							`--map ${from}=${to}: "${to}" is not a state of ${target.definition.name}. Use one of ${states.map((s) => s.slug).join(", ")}.`,
							{ details: { ...state.error.details, from, to } },
						);
					}
					mapping.set(from, state.value);
				}

				// Statuses are read as written (form only), so an issue the new workflow doesn't know is still seen.
				const read = await loadProjectIssues(ports.content, current, {
					...target,
					definition: null,
				});
				if (!read.ok) return read;
				const outside = read.value.files.filter(
					({ detail }) => detail.status !== null && !slugs.has(detail.status),
				);
				const unmapped = outside.filter(({ detail }) => !mapping.has(detail.status ?? ""));
				if (unmapped.length > 0) {
					const missing = [...new Set(unmapped.map(({ detail }) => detail.status ?? ""))];
					return failure(
						"workflow.unmapped_status",
						`${unmapped.length === 1 ? "1 issue has a status" : `${unmapped.length} issues have statuses`} that ${target.definition.name} doesn't have (${missing.join(", ")}), so ${shown} keeps ${before.setting ?? "simple"}. Nothing was written.`,
						{
							hint: `Move them first, or give each status a state of the new workflow: ${missing.map((status) => `--map ${status}=<state>`).join(" ")} (its states are ${states.map((s) => s.slug).join(", ")}).`,
							details: {
								workflow: value.value,
								statuses: missing,
								states: states.map(({ slug, label }) => ({ slug, label })),
								issues: unmapped.map(({ name, detail }) => ({
									uid: detail.uid,
									id: detail.id ?? fileNameId(name),
									title: detail.title,
									status: detail.status,
									file: detail.file,
								})),
							},
						},
					);
				}

				// Every issue to move must be writable and not fenced, before any of them is written.
				for (const file of outside) {
					const refused = await checkMovable(ports, current, file, holder, actor);
					if (refused !== null) return refused;
					// An issue whose interrupted write found it changed is left until someone has seen it.
					const block = session.blocked.find(
						(entry) =>
							!isDescriptorWrite(entry) &&
							(entry.file === file.name ||
								(entry.issueUid !== null && entry.issueUid === file.detail.uid)),
					);
					if (block !== undefined) {
						return interrupted(
							file.detail.id ?? file.name,
							file.detail.file,
							file.detail.revision,
							block,
						);
					}
				}
				const moved: WorkflowMove[] = [];
				for (const file of outside) {
					const to = mapping.get(file.detail.status ?? "") ?? "";
					const move = await moveStatus(ports, current, file, to);
					if (!move.ok) return move;
					moved.push(move.value);
				}

				const result = (now: string, change: WorkflowUse["change"]): WorkflowUse => ({
					project: refOf(current),
					change,
					previous: before.setting,
					moved,
					workflow: viewWorkflow(current, { ...target, descriptorRevision: now }),
					previous_revision: revision,
					revision: now,
				});
				if (before.setting === value.value)
					return success(result(revision, moved.length > 0 ? "switched" : "unchanged"));
				const write = await ports.content.editDescriptorFields(
					current.path,
					{
						// A list or mapping there is an invalid workflow: the chosen value takes its place (SHIP-272).
						fields: [{ key: "workflow", value: value.value, replaceCollection: true }],
						expectedRevision: revision,
					},
					session.attempt({
						issueUid: null,
						issueId: null,
						expectedRevision: revision,
						planned: (plan) => result(plan.newRevision, "switched"),
					}),
				);
				switch (write.kind) {
					case "written":
						session.wrote();
						publish(ports.events, {
							kind: "project.edited",
							origin: "shipfr",
							project: { uid: current.uid, key: current.key, path: current.path },
							issue: null,
							revision: write.revision,
							fields: ["workflow"],
						});
						return success(result(write.revision, "switched"));
					case "unchanged":
						return success(result(revision, moved.length > 0 ? "switched" : "unchanged"));
					case "stale":
						return stale(current, expected.value ?? revision, write.currentRevision);
					case "missing":
						return failure(
							"not_found.project",
							`${DESCRIPTOR_FILE} of ${shown} was removed while ShipFR was editing it.`,
							{ details: { uid: current.uid, path: current.path } },
						);
					case "refused": {
						// Exactly what to edit by hand: the hand edit is all that is left (SHIP-272).
						const line = write.diagnostics.find((d) => d.key === "workflow")?.line;
						const where = line === undefined ? "" : ` on line ${line}`;
						const movedNote =
							moved.length === 0
								? ""
								: ` The ${moved.length === 1 ? "issue" : `${moved.length} issues`} --map named ${moved.length === 1 ? "was" : "were"} moved.`;
						return failure(
							"edit.refused",
							`\`workflow\` in ${DESCRIPTOR_FILE} of ${shown} is written in a way ShipFR can't change by replacing one value, so it was not edited.${movedNote}`,
							{
								hint: `In ${DESCRIPTOR_FILE}, replace \`workflow:\`${where} and every line indented under it with the one line \`workflow: ${value.value}\`; no issue needs to move.`,
								details: {
									file: DESCRIPTOR_FILE,
									...(line === undefined ? {} : { line }),
									diagnostics: write.diagnostics,
								},
							},
						);
					}
				}
			},
		);
		return decorate(written, gate.value, undefined);
	});
}

/** Refuses an issue `--map` can't move: a file ShipFR must not write, or a claim the caller doesn't hold. */
async function checkMovable(
	ports: UsePorts,
	project: ProjectDetail,
	{ name, detail }: IssueFile,
	holder: ClaimHolder | null,
	actor: string | null,
): Promise<Outcome<never> | null> {
	const shown = detail.id ?? fileNameId(name) ?? detail.uid ?? name;
	// Only the status is unknown to the new workflow; any other error stops the move.
	const problems = detail.diagnostics.filter((d) => d.severity === "error");
	if (detail.state === "read_only" || problems.length > 0 || detail.revision === null) {
		return failure(
			"validation.failed",
			`${shown} (${detail.file}) has problems, so ShipFR won't move it until they are fixed. Nothing was written.`,
			{
				hint: `Fix the errors below in an editor; \`shipfr issue show ${shown}\` lists them.`,
				details: { file: detail.file, diagnostics: detail.diagnostics },
			},
		);
	}
	if (detail.uid === null) return null;
	const state = await ports.runtime.readFence(
		{ projectUid: project.uid, issueUid: detail.uid },
		holder?.token ?? null,
	);
	return fenceCheck<never>(state, ports.clock.now(), {
		fields: ["status"],
		submitted: { status: detail.status },
		holder,
		actor,
		shown,
	});
}

/** Moves one issue's status line to a state of the new workflow: its own journaled, revision-checked write. */
async function moveStatus(
	ports: UsePorts,
	project: ProjectDetail,
	{ name, detail }: IssueFile,
	to: string,
): Promise<Outcome<WorkflowMove>> {
	const revision = detail.revision ?? "";
	const from = detail.status ?? "";
	const shown = detail.id ?? fileNameId(name) ?? detail.uid ?? name;
	return journaledWrite<WorkflowMove>(ports, project, "issue.edit", null, async (session) => {
		const write = await ports.content.editIssueFields(
			project.path,
			name,
			{ fields: [{ key: "status", value: to }], expectedRevision: revision },
			session.attempt({ issueUid: detail.uid, issueId: detail.id, expectedRevision: revision }),
		);
		switch (write.kind) {
			case "written":
				session.wrote();
				publish(ports.events, {
					kind: "issue.edited",
					origin: "shipfr",
					project: { uid: project.uid, key: project.key, path: project.path },
					issue: { uid: detail.uid, id: detail.id, file: name, previous_file: null },
					revision: write.revision,
					fields: ["status"],
					move: { from: from === "" ? null : from, to },
				});
				return success({
					uid: detail.uid,
					id: detail.id,
					file: detail.file,
					from,
					to,
					revision: write.revision,
				});
			case "unchanged":
				return success({ uid: detail.uid, id: detail.id, file: detail.file, from, to, revision });
			case "stale":
				return failure(
					"conflict.stale_revision",
					`${shown} (${detail.file}) changed while ShipFR was moving it: it is now ${short(write.currentRevision)}. The issues before it were moved; the workflow was not changed.`,
					{
						hint: "Run `shipfr workflow use` again: issues already moved are left as they are.",
						details: {
							file: detail.file,
							expected_revision: revision,
							current_revision: write.currentRevision,
						},
					},
				);
			case "review_exists":
				// Only an issue edit that writes a review with it (an override, ADR 0026) gets this.
				throw new Error("a review was written with an edit that asked for none");
			case "missing":
				return failure(
					"not_found.issue",
					`${detail.file} was removed while ShipFR was moving it.`,
					{
						details: { file: detail.file },
					},
				);
			case "refused":
				return failure(
					"edit.refused",
					`${shown} (${detail.file}) is written in a way ShipFR can't change by replacing its status, so it was not moved. The workflow was not changed.`,
					{
						hint: "Change its status by hand, then run `shipfr workflow use` again.",
						details: { file: detail.file, diagnostics: write.diagnostics },
					},
				);
		}
	});
}

/** `simple`, `software` or `<name>.md`, as given; whether it names a valid workflow is decided under the lock. */
function parseValue(value: unknown): Outcome<string> {
	if (
		typeof value === "string" &&
		value.trim() === value &&
		value !== "" &&
		!/[\p{Cc}]/u.test(value)
	) {
		return success(value);
	}
	return failure(
		"invalid_input",
		`${JSON.stringify(value)} is not a workflow: use simple, software or the name of a file in .shipfr/workflows/, such as delivery.md.`,
		{ details: { field: "workflow", value } },
	);
}

/** The `old=new` pairs, each old status once. */
function parseMap(map: unknown): Outcome<ReadonlyMap<string, string>> {
	const pairs = new Map<string, string>();
	if (map === undefined) return success(pairs);
	if (typeof map !== "object" || map === null || Array.isArray(map)) {
		return failure("invalid_input", "The status map must pair each old status with a new state.", {
			details: { field: "map" },
		});
	}
	for (const [from, to] of Object.entries(map)) {
		if (from.trim() === "" || typeof to !== "string" || to.trim() === "") {
			return failure(
				"invalid_input",
				`${JSON.stringify(from)}=${JSON.stringify(to)} is not a status mapping: use old=new.`,
				{
					hint: "Give one `--map old=new` for each status the new workflow doesn't have.",
					details: { field: "map", from, to },
				},
			);
		}
		pairs.set(from.trim(), to);
	}
	return success(pairs);
}

function readableProject(project: ProjectDetail): Outcome<null> {
	if (project.state !== "missing") return success(null);
	return { ok: false, error: unavailableError(project) };
}

function stale<T>(project: ProjectDetail, expected: string, current: string): Outcome<T> {
	return failure(
		"conflict.stale_revision",
		`${DESCRIPTOR_FILE} of ${project.key ?? project.path} changed since revision ${short(expected)}: it is now ${short(current)}. Nothing was written.`,
		{
			hint: "Run `shipfr workflow show` to see the change, then try again.",
			details: { file: DESCRIPTOR_FILE, expected_revision: expected, current_revision: current },
		},
	);
}
