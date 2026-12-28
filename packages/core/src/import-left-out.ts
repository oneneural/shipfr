import type {
	BacklogCompletedAddition,
	BacklogImportApplied,
	BacklogImportReport,
	BacklogMissingLink,
	BacklogSharedId,
	BundleIssue,
	BundleRecord,
	ImportBacklogInput,
	ImportOrigin,
	Outcome,
	ProjectDetail,
} from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import type { BacklogBundle } from "./backlog-md-reader.ts";
import { COMPLETED_FOLDER } from "./backlog-source.ts";
import { publish } from "./events.ts";
import {
	BACKLOG_VERIFY,
	ImportStop,
	importSecrets,
	readOrigin,
	SOURCE_REVISION,
	sourceChanged,
	targetChanged,
	undo,
	undoneNote,
} from "./import-apply.ts";
import {
	type BacklogImportRead,
	type ImportReaders,
	readImport,
	refusedPlan,
} from "./import-backlog.ts";
import {
	type ImportPlan,
	type ImportTarget,
	importTarget,
	NUMBERED_KEY,
	planBundleImport,
} from "./import-plan.ts";
import { fileNameId } from "./issue-ids.ts";
import { journaledWrite, type WriteSession } from "./journal.ts";
import { nameUid } from "./name-uid.ts";
import { caught, failure, success } from "./outcome.ts";
import type { Ports, WrittenFile } from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import { decorate, withWriteLock } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

/**
 * The finished tasks an earlier import left out (SHIP-582; `shipfr import backlog-md <folder> --completed`). Backlog.md
 * moves a finished task to `completed/`, which the import didn't read once. This adds only the tasks of that folder the
 * project doesn't have, and writes no file that is there, the descriptor included. It is refused once the recorded
 * revision covers `completed/`: nothing was left out then, so a task that isn't there was removed since. A run killed
 * part-way is finished by running it again: a task that is there, by its UID, is skipped whatever it says by now.
 */

const COMMAND = "shipfr import backlog-md <folder> --completed --dry-run";

/** The tasks of `completed/` against what a project holds. */
export interface FinishedTasks {
	/** The project as the plan names its records' UIDs in it (a fork's, ADR 0034). */
	readonly target: ImportTarget;
	/** Those with an ID no other file of the source has: the ones that can be brought in. */
	readonly tasks: ReadonlySet<BundleRecord>;
	/** Those whose ID another file has too, by record: only one of them can be in the project, by the one UID. */
	readonly shared: ReadonlyMap<BundleRecord, BacklogSharedId>;
	/** The ID each of `tasks` has in the project, or gets. */
	readonly ids: ReadonlyMap<BundleRecord, string>;
	/** Those of `tasks` the project doesn't have, in ID order. */
	readonly missing: readonly BundleIssue[];
	/** Links from issues the project holds to `tasks`, which those issues don't have. */
	readonly links: readonly BacklogMissingLink[];
	/**
	 * What an import that didn't read `completed/` kept in the extension of an issue linked to one of `tasks`: the names,
	 * since they named no record then. By record, then by the extension's key.
	 */
	readonly copies: ReadonlyMap<BundleRecord, ReadonlyMap<string, readonly string[]>>;
	readonly uidOf: (record: BundleIssue) => string;
}

/** Compares the source's `completed/` with the project. Pure. */
export function finishedTasks(bundle: BacklogBundle["bundle"], given: ImportTarget): FinishedTasks {
	const { mapping } = bundle;
	const issues = bundle.entries.flatMap(({ record, facts }) =>
		record.kind === "issue" ? [{ record, from: facts.from ?? "" }] : [],
	);
	const target = importTarget(
		given,
		bundle.entries.flatMap(({ record }) =>
			record.kind === "issue" || record.kind === "milestone"
				? [mapping.uidName(record.kind, record.id)]
				: [],
		),
	);
	const naming = target.namedUnder ?? target.project.uid;
	const uids = new Map<string, string>();
	const uidOf = ({ id }: BundleIssue): string => {
		const uid = uids.get(id) ?? nameUid(naming, mapping.uidName("issue", id));
		uids.set(id, uid);
		return uid;
	};

	const files = new Map<string, string[]>();
	for (const { record, from } of issues) {
		const id = record.id.toUpperCase();
		files.set(id, [...(files.get(id) ?? []), from]);
	}
	const tasks = new Map<string, BundleIssue>();
	const shared = new Map<BundleRecord, BacklogSharedId>();
	for (const { record, from } of issues) {
		if (!from.startsWith(COMPLETED_FOLDER)) continue;
		const others = (files.get(record.id.toUpperCase()) ?? []).filter((path) => path !== from);
		if (others.length > 0) shared.set(record, { record: record.id, source: from, others });
		else tasks.set(record.id, record);
	}
	const inProject = new Map(
		target.issues.flatMap((issue) =>
			typeof issue.uid === "string" ? [[issue.uid, issue] as const] : [],
		),
	);
	const missing = [...tasks.values()].filter((record) => !inProject.has(uidOf(record)));
	const ids = idsOf(
		issues.map(({ record }) => record),
		new Set(tasks.values()),
		target,
		uidOf,
	);

	const links: BacklogMissingLink[] = [];
	const linked = new Set<string>();
	const copies = new Map<BundleRecord, Map<string, readonly string[]>>();
	for (const { record, from } of issues) {
		if (from.startsWith(COMPLETED_FOLDER)) continue;
		const kept = new Map<string, readonly string[]>();
		const issue = inProject.get(uidOf(record));
		const link = (field: BacklogMissingLink["field"], to: BundleIssue): void => {
			const there =
				field === "parent"
					? issue?.parent_uid
					: issue?.blocked_by?.find((uid) => uid === uidOf(to));
			// An issue filed under another parent since keeps it: that is the person's choice.
			if (issue === undefined || issue.id === null || typeof there === "string") return;
			// A dependency listed twice is one link.
			const key = `${issue.id}\t${field}\t${to.id}`;
			if (linked.has(key)) return;
			linked.add(key);
			links.push({
				record: record.id,
				issue: issue.id,
				field,
				target: to.id,
				target_issue: ids.get(to) ?? to.id,
			});
		};
		const parent = typeof record.parent === "string" ? tasks.get(record.parent) : undefined;
		if (parent !== undefined) {
			kept.set(mapping.names.parent, [parent.id]);
			link("parent", parent);
		}
		for (const relation of record.relations ?? []) {
			if (mapping.relations[relation.type] !== "blocked_by") continue;
			const blocker = tasks.get(relation.target);
			if (blocker === undefined) continue;
			kept.set(
				relation.type,
				(record.relations ?? []).filter((r) => r.type === relation.type).map((r) => r.target),
			);
			link("blocked_by", blocker);
		}
		if (kept.size > 0) copies.set(record, kept);
	}
	return { target, tasks: new Set(tasks.values()), shared, ids, missing, links, copies, uidOf };
}

/**
 * The ID each finished task gets: its own number when no file has it, the next free one when an issue made since does.
 * A task the project has keeps the ID it has there, so a second run after a kill plans the same IDs; a subtask goes
 * under the number its parent has. No issue that is there changes its ID.
 */
function idsOf(
	issues: readonly BundleIssue[],
	tasks: ReadonlySet<BundleRecord>,
	target: ImportTarget,
	uidOf: (record: BundleIssue) => string,
): Map<BundleRecord, string> {
	const numberOf = (id: string): string | null => NUMBERED_KEY.exec(id)?.[2] ?? null;
	const bySource = new Map(
		issues.flatMap((record) => {
			const number = numberOf(record.key ?? record.id);
			return number === null ? [] : [[number, record] as const];
		}),
	);
	// Every number in use, and the one each record of the source has in the project.
	const taken = new Set<string>();
	const has = new Map<string, string>();
	for (const file of target.issues) {
		const number = numberOf(
			file.id ?? fileNameId(file.path.slice(file.path.lastIndexOf("/") + 1)) ?? "",
		);
		if (number === null) continue;
		taken.add(number);
		if (typeof file.uid === "string") has.set(file.uid, number);
	}
	// The number of a family whose parent isn't in the project, by a subtask of it that is.
	const above = new Map<string, string>();
	// The highest number under each number (`""` for the top level), the source's own counted: the next one is free.
	const highest = new Map<string, number>();
	const count = (number: string): void => {
		const cut = number.lastIndexOf(".");
		const parent = cut < 0 ? "" : number.slice(0, cut);
		highest.set(parent, Math.max(highest.get(parent) ?? 0, Number(number.slice(cut + 1))));
		if (cut >= 0) count(parent);
	};
	for (const number of taken) count(number);
	for (const [number, record] of bySource) {
		count(number);
		const from = number.split(".");
		const to = has.get(uidOf(record))?.split(".") ?? [];
		if (to.length !== from.length) continue;
		for (let depth = 1; depth < from.length; depth++) {
			const source = from.slice(0, depth).join(".");
			if (!above.has(source)) above.set(source, to.slice(0, depth).join("."));
		}
	}
	const placed = new Map<string, string>();
	const place = (number: string): string => {
		const known = placed.get(number);
		if (known !== undefined) return known;
		const record = bySource.get(number);
		let to = record === undefined ? undefined : has.get(uidOf(record));
		if (to === undefined) {
			const cut = number.lastIndexOf(".");
			const parent = cut < 0 ? "" : place(number.slice(0, cut));
			const under = (last: string | number): string =>
				parent === "" ? `${last}` : `${parent}.${last}`;
			const family = above.get(number);
			to = family ?? under(number.slice(cut + 1));
			const written = record !== undefined && tasks.has(record);
			if (taken.has(to) && (written || family === undefined)) {
				const next = (highest.get(parent) ?? 0) + 1;
				to = under(next);
			}
			taken.add(to);
			count(to);
		}
		placed.set(number, to);
		return to;
	};
	const ids = new Map<BundleRecord, string>();
	for (const record of issues) {
		const number = tasks.has(record) ? numberOf(record.key ?? record.id) : null;
		if (number !== null) ids.set(record, `${target.project.key ?? ""}-${place(number)}`);
	}
	return ids;
}

/** The hint naming the command that adds what an import left out; null when it left out nothing that can be added. */
export function leftOutHint(
	read: Pick<BacklogImportRead, "read" | "target">,
	origin: ImportOrigin | null,
): string | null {
	const { bundle } = read.read;
	if (origin === null || origin.completed_at === null) return null;
	if (origin.source_revision === bundle.source.summary.revision) return null;
	const n = finishedTasks(bundle, read.target).missing.length;
	return n === 0
		? null
		: `${n} ${n === 1 ? "task" : "tasks"} of ${COMPLETED_FOLDER} ${n === 1 ? "isn't" : "aren't"} in the project: \`${COMMAND}\` lists ${n === 1 ? "it" : "them"} and prints the command that adds only ${n === 1 ? "it" : "them"}.`;
}

/** The plan of only what is left out, and the origin the project keeps. */
interface LeftOutPlan {
	readonly plan: ImportPlan;
	readonly report: BacklogImportReport;
	readonly completed: BacklogCompletedAddition;
	readonly origin: ImportOrigin;
}

async function planLeftOut(
	readers: ImportReaders,
	project: ProjectDetail,
	input: Pick<ImportBacklogInput, "folder">,
	cwd: string,
): Promise<Outcome<LeftOutPlan>> {
	const writable = checkProjectWritable(project);
	if (!writable.ok) return writable;
	const given = await readImport(readers, project, input, cwd);
	if (!given.ok) return given;
	const { read, target, revisionWithoutCompleted } = given.value;
	const { bundle } = read;
	const { source } = bundle;
	const { origin } = readOrigin(
		await readers.content.readDescriptor(project.path),
		bundle.mapping.namespace,
	);
	const shown = project.key ?? project.path;
	if (origin === null || origin.completed_at === null) {
		return failure(
			"invalid_input",
			origin === null
				? `${shown} holds no import from Backlog.md, so none left its finished tasks out; nothing was written.`
				: `The import into ${shown} started at ${origin.started_at} and never finished; nothing was written.`,
			{
				hint:
					origin === null
						? "Import the whole folder: run the command without --completed."
						: "Finish it first: run the import's --dry-run and --apply without --completed.",
				details: {
					field: "completed",
					reason: origin === null ? "no_import" : "import_unfinished",
				},
			},
		);
	}
	const { revision } = source.summary;
	if (origin.source_revision === revision) {
		return failure(
			"conflict.already_imported",
			`${shown} was imported from this folder as it is, ${COMPLETED_FOLDER} included, so no finished task was left out; nothing was written.`,
			{
				hint: `A task that isn't there was removed after the import. Check the import with \`${BACKLOG_VERIFY}\`.`,
				details: { origin },
			},
		);
	}

	const found = finishedTasks(bundle, target);
	const { tasks, ids, uidOf } = found;
	const missing = new Set<BundleRecord>(found.missing);
	// A link counts when the record it names is in the project, or comes with this plan.
	const uids = new Set([
		...[...target.issues, ...target.milestones].flatMap((f) =>
			typeof f.uid === "string" ? [f.uid] : [],
		),
		...bundle.entries.flatMap(({ record }) =>
			record.kind === "issue" && tasks.has(record) ? [uidOf(record)] : [],
		),
	]);
	const states = new Map<string, number>();
	for (const { status } of found.missing) {
		const name = status.trim() === "" ? "(none)" : status.trim();
		states.set(name, (states.get(name) ?? 0) + 1);
	}
	const only = {
		...bundle,
		source: {
			...source,
			counts: [
				{ kind: "task" as const, total: missing.size, statuses: Object.fromEntries(states) },
			],
			// A file of another folder that can't be read now is no reason to refuse a finished task.
			problems: source.problems.filter((p) => p.source?.startsWith(COMPLETED_FOLDER) === true),
			configRows: () => [],
			configLossy: [],
		},
	};
	const holds = (uid: string): boolean => uids.has(uid);
	const plan = planBundleImport(only, target, { only: missing, ids, holds });
	// The plan's revision covers the tasks that are there too, so a run killed part-way is finished with the same one.
	const whole =
		missing.size === tasks.size
			? plan
			: planBundleImport(only, target, { only: tasks, ids, holds });
	const completed: BacklogCompletedAddition = {
		source_changed: origin.source_revision !== revisionWithoutCompleted,
		present: tasks.size - missing.size,
		left_out: [...found.shared.values()],
		links: found.links,
	};
	const report = { ...plan.report, plan_revision: whole.report.plan_revision, completed };
	return success({ plan, report, completed, origin });
}

/** `--completed --dry-run`: which finished tasks it would add, and what it can't; or the refusal. Writes nothing. */
export async function leftOutDryRun(
	readers: ImportReaders,
	project: ProjectDetail,
	input: Omit<ImportBacklogInput, "scope">,
	cwd: string,
): Promise<Outcome<BacklogImportReport>> {
	const planned = await planLeftOut(readers, project, input, cwd);
	if (!planned.ok) return planned;
	const { plan, report } = planned.value;
	return (
		refusedPlan<BacklogImportReport>(report) ??
		// Only tasks the project has no file of are planned, so every one is asked.
		importSecrets(plan.writes, readers.secrets, readers.credentials?.live() ?? []) ??
		success(report)
	);
}

/**
 * `--completed --apply`: adds the finished tasks the dry run listed, under the project lock, after the write gate,
 * through the write journal. Each file gets its bytes and its modification time in one step, so a kill leaves whole
 * files only. A run that fails removes the files it wrote.
 */
export async function applyLeftOut(
	ports: Ports,
	project: ProjectDetail,
	input: Omit<ImportBacklogInput, "scope">,
	cwd: string,
): Promise<Outcome<BacklogImportApplied>> {
	for (const field of ["source_revision", "plan_revision"] as const) {
		const given = input[field];
		if (typeof given === "string" && SOURCE_REVISION.test(given)) continue;
		return failure(
			"invalid_input",
			"Give both revisions the dry run reported, so only the tasks it listed are added.",
			{ hint: `Run \`${COMMAND}\` first; it prints the command with both.`, details: { field } },
		);
	}
	return withWriteLock(ports, project, async (gate) =>
		decorate(
			await journaledWrite(ports, project, "import.backlog", null, (session) =>
				add(ports, project, input, cwd, session),
			),
			gate.value,
			undefined,
		),
	);
}

async function add(
	ports: Ports,
	project: ProjectDetail,
	input: Omit<ImportBacklogInput, "scope">,
	cwd: string,
	session: WriteSession,
): Promise<Outcome<BacklogImportApplied>> {
	const { content } = ports;
	// Read again under the lock: another writer may have changed the project since it was resolved.
	const current = await viewProject(content, entryOf(project));
	const planned = await planLeftOut({ content, backlog: ports.backlog }, current, input, cwd);
	if (!planned.ok) return planned;
	const { plan, report, completed, origin } = planned.value;
	const refused = refusedPlan<BacklogImportApplied>(report);
	if (refused !== null) return refused;
	if (input.source_revision !== report.source.revision) {
		return sourceChanged(input.source_revision ?? "", report.source.revision);
	}
	if (input.plan_revision !== report.plan_revision) {
		return targetChanged(current, input.plan_revision ?? "", report.plan_revision);
	}
	const [clash] = report.collisions;
	if (clash !== undefined) {
		return failure(
			"conflict.project_not_empty",
			`${clash.existing} is where ${clash.path} would go; nothing was written.`,
			{
				hint: "This adds files only and never writes over one. Move what the dry run lists out of the way, then run the dry run again.",
				details: { collisions: report.collisions },
			},
		);
	}
	const secrets = importSecrets(plan.writes, ports.secrets, ports.credentials?.live() ?? []);
	if (secrets !== null) return secrets;

	const byPath = new Map(report.files.map((file) => [file.path, file]));
	const written: WrittenFile[] = [];
	try {
		for (const { path, bytes, modifiedAt } of plan.writes) {
			const file = byPath.get(path);
			// Listed before the write: a failure after the bytes landed still removes them (they are this run's).
			written.push({ path, revision: revisionOf(bytes) });
			const made = await content.createIssueFile(
				current.path,
				path.slice(path.lastIndexOf("/") + 1),
				{ bytes, ...(modifiedAt === null ? {} : { modifiedAt }) },
				session.attempt({
					issueUid: file?.uid ?? null,
					issueId: file?.id ?? null,
					expectedRevision: null,
					operation: "issue.create",
				}),
			);
			if (made.kind !== "created") {
				await session.discard();
				written.pop();
				throw new ImportStop(
					failure(
						"conflict.target_changed",
						`${path} appeared while ShipFR was adding the finished tasks.`,
						{ hint: `Run \`${COMMAND}\` again.`, details: { path } },
					),
				);
			}
			session.wrote();
			await session.finish();
		}
	} catch (error) {
		await session.discard().catch(() => undefined);
		const outcome: Outcome<never> = error instanceof ImportStop ? error.outcome : caught(error);
		const left = await undo(ports, current, session, written, [], null);
		if (outcome.ok) return outcome;
		return failure(outcome.error.code, `${outcome.error.message}${undoneNote(left)}`, {
			...(outcome.error.hint === undefined ? {} : { hint: outcome.error.hint }),
			details: { ...outcome.error.details, undone: left.length === 0, left },
		});
	}
	if (written.length > 0) {
		const descriptor = await content.readDescriptorBytes(current.path);
		publish(ports.events, {
			kind: "project.edited",
			origin: "shipfr",
			project: { uid: current.uid, key: current.key, path: current.path },
			issue: null,
			revision: descriptor === null ? null : revisionOf(descriptor),
			fields: ["import"],
		});
	}
	const { folder, revision, files, skipped } = report.source;
	return success({
		mode: "apply",
		project: { uid: current.uid, key: current.key, name: current.name, path: current.path },
		source: { folder, revision, files, skipped: skipped ?? [] },
		origin,
		resumed: false,
		counts: report.counts,
		workflow: null,
		files: report.files,
		written: written.length,
		completed,
	});
}
