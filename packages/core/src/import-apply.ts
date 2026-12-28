import {
	type BacklogImportApplied,
	type BacklogImportReport,
	COMMENTS_FOLDER,
	type ImportBacklogInput,
	type ImportOrigin,
	type ImportPlannedFile,
	MILESTONES_FOLDER,
	type Outcome,
	type ProjectDetail,
	type SecretDetails,
} from "@shipfr/contracts";
import {
	addExtensionNamespace,
	editSource,
	insertNestedKey,
	type NestedMapping,
	revisionOf,
} from "@shipfr/markdown";
import { publish } from "./events.ts";
import {
	type ImportReaders,
	planImport,
	refusedPlan,
	type SecretReaders,
} from "./import-backlog.ts";
import { leftOutHint } from "./import-left-out.ts";
import type { ImportPlan, ReportSource } from "./import-plan.ts";
import { ISSUES_FOLDER } from "./issue-view.ts";
import { journaledWrite, type WriteSession } from "./journal.ts";
import { limitExceeded } from "./limits.ts";
import { caught, failure, success } from "./outcome.ts";
import type { ContentReader, KeyedOperation, Ports, WriteJournal, WrittenFile } from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import { detailsOf, SECRET_HINT, type SecretPolicy } from "./secret-writes.ts";
import { findSecrets } from "./secrets.ts";
import { wholeSeconds } from "./time.ts";
import { decorate, withWriteLock } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";
import { writableMount } from "./write-docs.ts";

const WORKFLOWS_FOLDER = ".shipfr/workflows";
export const SOURCE_REVISION = /^sha256:[0-9a-f]{64}$/;

/** The origin the descriptor records (ADR 0017, Repeat rules), as read, and whether the import's namespace exists. */
export interface ReadOrigin {
	/** `extensions.<namespace>` is there, with or without an origin. */
	readonly namespace: boolean;
	readonly origin: ImportOrigin | null;
}

/** A failure that stops the import mid-way; the run is undone and this is its outcome. */
export class ImportStop extends Error {
	readonly outcome: Outcome<never>;
	constructor(outcome: Outcome<never>) {
		super("import stopped");
		this.outcome = outcome;
	}
}

export const BACKLOG_VERIFY = "shipfr import backlog-md <folder> --verify";

/**
 * The dry run (`shipfr import backlog-md <folder> --dry-run`): the plan's report, or the import's refusal in the
 * apply's order: `import.unmapped_status` or `import.records_invalid` with the whole report in `details.report`, then
 * `conflict.already_imported` for a finished import, so it never prints an import that would be refused. An import that
 * left finished tasks out says that first (SHIP-582). Writes nothing.
 */
export async function importBacklogDryRun(
	readers: ImportReaders,
	project: ProjectDetail,
	input: Omit<ImportBacklogInput, "scope">,
	cwd: string,
): Promise<Outcome<BacklogImportReport>> {
	const planned = await planImport(readers, project, input, cwd);
	if (!planned.ok) return planned;
	const { report, warnings, namespace } = planned.value;
	const { origin } = readOrigin(await readers.content.readDescriptor(project.path), namespace);
	const leftOut = leftOutHint(planned.value, origin);
	const imported = alreadyImported(project, "Backlog.md", BACKLOG_VERIFY, origin, leftOut);
	// A record that can't be imported is no matter once the import is done and only lacks its finished tasks.
	if (leftOut !== null && imported !== null) return imported;
	return (
		refusedPlan<BacklogImportReport>(report) ??
		imported ??
		(await plannedSecrets(readers, project, planned.value, origin)) ??
		success(report, warnings)
	);
}

/**
 * The import's apply step (ADR 0019's pipeline; `shipfr import backlog-md <folder> --apply`, ADR 0017). Under the project lock, after the write
 * gate, through the write journal: plans again from the source and the project as they are now, refuses what the dry
 * run refuses, and refuses a source whose revision is not the one given (the dry run's), a project that is not empty,
 * and one already imported. Then it records the origin in the descriptor, writes every planned file with its exact
 * bytes, sets their modification times, and records `completed_at`. A run that fails mid-way is undone: the files it
 * wrote are removed (only while they still have its bytes), the folders it made too when empty, and the descriptor
 * gets its bytes back. A process killed mid-way leaves the origin without `completed_at`, and the next run resumes it.
 */
export async function applyBacklogImport(
	ports: Ports,
	project: ProjectDetail,
	input: Omit<ImportBacklogInput, "scope">,
	cwd: string,
): Promise<Outcome<BacklogImportApplied>> {
	const given = input.source_revision;
	if (typeof given !== "string" || !SOURCE_REVISION.test(given)) {
		return failure(
			"invalid_input",
			"Give the source revision the dry run reported, so the import writes exactly what it said.",
			{
				hint: "Run `shipfr import backlog-md <folder> --dry-run` first; it prints the revision to give with --source-revision.",
				details: { field: "source_revision" },
			},
		);
	}
	return withWriteLock(ports, project, async (gate) => {
		return decorate(
			await journaledWrite(ports, project, "import.backlog", null, (session) =>
				apply(ports, project, input, given, cwd, session),
			),
			gate.value,
			undefined,
		);
	});
}

async function apply(
	ports: Ports,
	project: ProjectDetail,
	input: Omit<ImportBacklogInput, "scope">,
	given: string,
	cwd: string,
	session: WriteSession,
): Promise<Outcome<BacklogImportApplied>> {
	const { content } = ports;
	// Read again under the lock: another writer may have changed the project since it was resolved.
	const current = await viewProject(content, entryOf(project));
	const writable = checkProjectWritable(current);
	if (!writable.ok) return writable;
	const planned = await planImport({ content, backlog: ports.backlog }, current, input, cwd);
	if (!planned.ok) return planned;
	const plan = planned.value;
	const { report } = plan;
	const { origin } = readOrigin(await content.readDescriptor(current.path), plan.namespace);
	const leftOut = leftOutHint(plan, origin);
	const imported = alreadyImported(current, "Backlog.md", BACKLOG_VERIFY, origin, leftOut);
	if (leftOut !== null && imported !== null) return imported;
	const refused = refusedPlan<BacklogImportApplied>(report);
	if (refused !== null) return refused;

	const before = await content.readDescriptorBytes(current.path);
	if (before === null) {
		return failure(
			"not_found.project",
			`${current.path} has no descriptor to record the import in.`,
			{
				details: { project: current.path },
			},
		);
	}
	const revision = report.source.revision;
	const applied = await applyPlan(ports, current, session, {
		what: "Backlog.md",
		plan,
		place: descriptorPlace(ports, current, plan, before),
		check: () => (given === revision ? null : sourceChanged(given, revision)),
		verifyCommand: BACKLOG_VERIFY,
		namespaceDetail: "backlog_extension",
		...(input.plan_revision === undefined ? {} : { planRevision: input.plan_revision }),
	});
	if (!applied.ok) return applied;
	return success({
		mode: "apply",
		project: { uid: current.uid, key: current.key, name: current.name, path: current.path },
		source: {
			folder: report.source.folder,
			revision: report.source.revision,
			files: report.source.files,
			skipped: report.source.skipped ?? [],
		},
		origin: applied.value.origin,
		resumed: applied.value.resumed,
		counts: report.counts,
		workflow: report.workflow,
		files: report.files,
		written: applied.value.written,
	});
}

/** Where an import records its origin (ADR 0017's descriptor, or a bundle's config file), and how it writes it. */
export interface OriginPlace {
	/** The origin there now, and whether the import's namespace or file holds anything of an import. */
	read(): Promise<ReadOrigin>;
	/** Records the origin, with any setting the plan writes, before the first file; returns how to undo it, or null. */
	start(
		startedAt: string,
		session: WriteSession,
	): Promise<(session: WriteSession) => Promise<string[]>>;
	/** Records `completed_at` after the last file; returns the descriptor's revision for the change event. */
	complete(completedAt: string, session: WriteSession): Promise<string>;
}

/** What one apply run writes and how its origin is kept: everything that differs between readers. */
export interface ImportRun {
	/** The source as messages name it (`Backlog.md`, `the bundle`). */
	readonly what: string;
	readonly plan: ImportPlan<ReportSource>;
	readonly place: OriginPlace;
	/** A refusal found once the origin is read and before anything is written (a revision that moved on). */
	readonly check: (origin: ReadOrigin) => Outcome<never> | null;
	/** The command that checks a finished import, for the hint of a repeat run. */
	readonly verifyCommand: string;
	/** The detail naming whether the origin's place already held the import's namespace. */
	readonly namespaceDetail: string;
	/** The start time the plan was made with, when it depends on it; else the clock's, when nothing was started. */
	readonly startedAt?: string;
	/** The plan's revision the dry run reported: needed to import into a project in use (SHIP-293.3). */
	readonly planRevision?: string;
	/** The import's command with `--plan-revision`, for the hint when it is missing. */
	readonly applyCommand?: string;
}

/** What an apply run did. */
export interface AppliedRun {
	readonly origin: ImportOrigin;
	readonly resumed: boolean;
	readonly written: number;
}

/**
 * The shared apply step (ADR 0019's pipeline): refuses an import already finished, a moved revision (`run.check`), and
 * a project that is not empty unless a stopped run of the same plan is there to resume; then records the origin,
 * writes every planned file with its exact bytes, sets their modification times and records `completed_at`. A run
 * that fails mid-way is undone: the files it wrote are removed while they still have its bytes, the folders it made
 * too when empty, and the origin's place gets its bytes back. Runs under the caller's lock, write gate and journal.
 */
export async function applyPlan(
	ports: Ports,
	current: ProjectDetail,
	session: WriteSession,
	run: ImportRun,
): Promise<Outcome<AppliedRun>> {
	const { content, clock } = ports;
	const { plan } = run;
	const { report } = plan;
	const read = await run.place.read();
	const revision = report.source.revision;
	const done = alreadyImported(current, run.what, run.verifyCommand, read.origin);
	if (done !== null) return done;
	const moved = run.check(read);
	if (moved !== null) return moved;

	// A project in use takes the import only with the plan the dry run reported (ADR 0019 section 8, SHIP-293.3).
	const { target } = report;
	const inUse = target.issues + target.milestones + target.comments > 0;
	if (run.planRevision !== undefined && run.planRevision !== report.plan_revision) {
		return targetChanged(current, run.planRevision, report.plan_revision);
	}
	if (inUse && run.planRevision === undefined && read.origin === null) {
		const held = (
			[
				[target.issues, "issue"],
				[target.milestones, "milestone"],
				[target.comments, "comment"],
			] as const
		)
			.map(([n, noun]) => `${n} ${noun}${n === 1 ? "" : "s"}`)
			.join(", ");
		return failure(
			"conflict.project_not_empty",
			`${shown(current)} is in use (${held}), and the import was given no plan revision; nothing was written.`,
			{
				hint: `An import into a project in use adds records only, with the plan the dry run reported: run the dry run and the import it prints, with --plan-revision${run.applyCommand === undefined ? "" : ` (${run.applyCommand})`}.`,
				details: { target },
			},
		);
	}

	// What the run finds there: an import to resume, or a project that must be empty.
	const existing = new Set<string>();
	if (read.origin !== null) {
		const diverged: string[] = [];
		if (read.origin.source_revision !== revision) diverged.push("source");
		for (const write of plan.writes) {
			const now = await revisionAt(ports, current.path, write.path);
			if (now === null) continue;
			if (carriedRevisions(write.bytes, current).includes(now)) existing.add(write.path);
			else diverged.push(write.path);
		}
		// A file the stopped run wrote (one of the plan's UIDs) that the plan now puts elsewhere: its IDs moved.
		const planned = new Set(plan.writes.map((w) => w.path));
		for (const path of await ownPaths(ports, current.path, report)) {
			if (!planned.has(path)) diverged.push(path);
		}
		if (diverged.length > 0) {
			return failure(
				"conflict.import_diverged",
				`An import into ${shown(current)} started at ${read.origin.started_at} and never finished, and ${diverged.includes("source") ? "the source changed since" : "files it wrote differ from the plan"}; nothing was written.`,
				{
					hint: "Look at the files listed. Put back the source the import started from, or undo the partial import by hand, then run the import again.",
					details: { paths: diverged, origin: read.origin },
				},
			);
		}
	} else if (report.collisions.length > 0 && inUse) {
		return failure(
			"conflict.project_not_empty",
			`${shown(current)} already has ${report.collisions.length === 1 ? "a file or UID" : "files or UIDs"} the import would write: ${report.collisions
				.slice(0, 3)
				.map((c) => c.existing)
				.join(", ")}${report.collisions.length > 3 ? ", ..." : ""}; nothing was written.`,
			{
				hint: "An import adds records only and never writes over one. The dry run lists each collision: move or remove what is in the way, then run the dry run again.",
				details: { collisions: report.collisions },
			},
		);
	} else if (read.namespace || (!inUse && !report.empty_target) || report.collisions.length > 0) {
		return failure(
			"conflict.project_not_empty",
			`${shown(current)} is not empty: the import runs once, into a project with no issues, no milestones and none of the planned files; nothing was written.`,
			{
				hint: "Import into a new project made with `shipfr project create`. The dry run lists what is in the way.",
				details: {
					issues: report.collisions.filter((c) => c.kind === "issue_id").length,
					collisions: report.collisions,
					[run.namespaceDetail]: read.namespace,
				},
			},
		);
	}

	// Every file it would write is checked first: a secret in any refuses the whole import, naming each (ADR 0033).
	const secrets = importSecrets(
		plan.writes.filter((write) => !existing.has(write.path)),
		ports.secrets,
		ports.credentials?.live() ?? [],
	);
	if (secrets !== null) return secrets;

	// The folders the planned files need that are missing now: made by this run, so undone with it.
	const folders: string[] = [];
	for (const folder of foldersOf(plan.writes.map((w) => w.path))) {
		if ((await content.inspectMount(current.path, folder)).kind === "missing") folders.push(folder);
	}

	const resumed = read.origin !== null;
	const startedAt = read.origin?.started_at ?? run.startedAt ?? wholeSeconds(clock.now());
	const written: WrittenFile[] = [];
	let restore: ((session: WriteSession) => Promise<string[]>) | null = null;
	try {
		if (!resumed) restore = await run.place.start(startedAt, session);
		for (const write of plan.writes) {
			if (existing.has(write.path)) continue;
			const file = report.files.find((f) => f.path === write.path) as ImportPlannedFile;
			// Listed before the write: a failure after the bytes landed still removes them (they are this run's).
			written.push({ path: write.path, revision: revisionOf(write.bytes) });
			const journal = session.attempt({
				issueUid: file.uid,
				issueId: file.id,
				expectedRevision: null,
				operation: operationOf(file.kind),
			});
			const created = await create(ports, current, file, write.bytes, journal);
			if (typeof created === "object") {
				await session.discard();
				written.pop();
				throw new ImportStop(
					limitExceeded("document_bytes", created.max, created.size, write.path, write.path),
				);
			}
			if (created !== "created") {
				await session.discard();
				written.pop();
				throw new ImportStop(
					failure(
						"conflict.project_not_empty",
						`${write.path} ${created === "exists" ? "appeared" : "could not be written"} while ShipFR was importing; the import was undone and nothing is left of it.`,
						{
							hint: "Run the dry run again to see what is in the way, then import into an empty project.",
							details: { path: write.path, reason: created },
						},
					),
				);
			}
			session.wrote();
			await session.finish();
		}
		await content.setModifiedTimes(
			current.path,
			plan.writes.flatMap((w) =>
				w.modifiedAt === null ? [] : [{ path: w.path, at: w.modifiedAt }],
			),
		);
		const completedAt = wholeSeconds(clock.now());
		const finalRevision = await run.place.complete(completedAt, session);
		publish(ports.events, {
			kind: "project.edited",
			origin: "shipfr",
			project: { uid: current.uid, key: current.key, path: current.path },
			issue: null,
			revision: finalRevision,
			fields: ["import"],
		});
		return success({
			origin: { source_revision: revision, started_at: startedAt, completed_at: completedAt },
			resumed,
			written: written.length,
		});
	} catch (error) {
		await session.discard().catch(() => undefined);
		const outcome: Outcome<never> = error instanceof ImportStop ? error.outcome : caught(error);
		const left = await undo(ports, current, session, written, folders, restore);
		if (outcome.ok) return outcome;
		return failure(outcome.error.code, `${outcome.error.message}${undoneNote(left)}`, {
			...(outcome.error.hint === undefined ? {} : { hint: outcome.error.hint }),
			details: { ...outcome.error.details, undone: left.length === 0, left },
		});
	}
}

/** ADR 0017's place: the descriptor's `extensions.<namespace>.import`, with the workflow the plan sets. */
function descriptorPlace(
	ports: Ports,
	current: ProjectDetail,
	plan: ImportPlan,
	before: Uint8Array,
): OriginPlace {
	const { content } = ports;
	return {
		read: async () => readOrigin(await content.readDescriptor(current.path), plan.namespace),
		start: async (startedAt, session) => {
			const bytes = originBytes(before, plan, startedAt);
			const revision = await replaceDescriptor(ports, current, session, bytes, revisionOf(before));
			return (undoSession) => restoreDescriptor(ports, current, undoSession, before, revision);
		},
		complete: async (completedAt, session) => {
			const now = await content.readDescriptorBytes(current.path);
			if (now === null)
				throw new ImportStop(
					failure("not_found.project", "The descriptor was removed during the import."),
				);
			const done = insertNestedKey(now, {
				path: ["extensions", plan.namespace, "import"],
				after: "started_at",
				key: "completed_at",
				value: completedAt,
				quote: true,
				expectedRevision: revisionOf(now),
			});
			if (!done.ok) throw new ImportStop(refusedDescriptor(current, done.error));
			return replaceDescriptor(ports, current, session, done.bytes, revisionOf(now));
		},
	};
}

/**
 * What the import would say of the secrets in the files it would write, for its dry run: a stopped import's files that
 * are there as planned are not written again, so not asked.
 */
export async function plannedSecrets(
	readers: SecretReaders & { readonly content: ContentReader },
	project: ProjectDetail,
	plan: Pick<ImportPlan<ReportSource>, "writes">,
	origin: ImportOrigin | null,
): Promise<Outcome<never> | null> {
	const refused = importSecrets(plan.writes, readers.secrets, readers.credentials?.live() ?? []);
	if (refused === null || origin === null) return refused;
	const left: PlannedBytes[] = [];
	for (const write of plan.writes) {
		const now = await revisionAt(readers, project.path, write.path);
		if (now === null || !carriedRevisions(write.bytes, project).includes(now)) left.push(write);
	}
	return importSecrets(left, readers.secrets, readers.credentials?.live() ?? []);
}

interface PlannedBytes {
	readonly path: string;
	readonly bytes: Uint8Array;
}

/** The most secrets a message names; `details.files` has every one. */
const SECRETS_NAMED = 20;

/**
 * `content.secret` for an import whose files would hold a secret, naming each (file, part, pattern and line,
 * never the value), unless the call said `allow_secret`; null when none would, or when allowed (each file's write
 * then warns `content.secret_allowed`).
 */
export function importSecrets(
	writes: readonly PlannedBytes[],
	policy: SecretPolicy | undefined,
	live: readonly string[],
): Outcome<never> | null {
	if (policy?.allow === true) return null;
	const credentials = policy?.credentials ?? live;
	const decoder = new TextDecoder();
	const files: SecretDetails[] = [];
	for (const write of writes) {
		const text = decoder.decode(write.bytes);
		for (const match of findSecrets(text, credentials)) {
			files.push(detailsOf(write.path, text, match, credentials));
		}
	}
	const [first] = files;
	if (first === undefined) return null;
	const holding = new Set(files.map((file) => file.path)).size;
	const named = files
		.slice(0, SECRETS_NAMED)
		.map((file) => `${file.path} (${file.pattern}, line ${file.line})`)
		.join(", ");
	return failure(
		"content.secret",
		`The import would write ${holding === 1 ? "a file" : `${holding} files`} holding a secret: ${named}${files.length > SECRETS_NAMED ? ` and ${files.length - SECRETS_NAMED} more` : ""}; nothing was written.`,
		{ hint: SECRET_HINT, details: { ...first, files } },
	);
}

/** Puts the descriptor's bytes back while it still has the revision the run wrote; returns what it had to leave. */
export async function restoreDescriptor(
	ports: Ports,
	project: ProjectDetail,
	session: WriteSession,
	restore: Uint8Array,
	revision: string,
): Promise<string[]> {
	try {
		const put = await ports.content.replaceDescriptor(
			project.path,
			{ bytes: restore, expectedRevision: revision },
			session.attempt({ issueUid: null, issueId: null, expectedRevision: revision }),
		);
		session.wrote();
		await session.finish();
		return put.kind === "written" ? [] : [".shipfr/project.md"];
	} catch {
		await session.discard().catch(() => undefined);
		return [".shipfr/project.md"];
	}
}

/** Undoes what this run wrote, newest first; returns what it had to leave. Never throws. */
export async function undo(
	ports: Ports,
	project: ProjectDetail,
	session: WriteSession,
	written: readonly WrittenFile[],
	folders: readonly string[],
	restore: ((session: WriteSession) => Promise<string[]>) | null,
): Promise<string[]> {
	const left: string[] = [];
	try {
		left.push(...(await ports.content.discardFiles(project.path, written, folders)));
	} catch {
		left.push(...written.map((w) => w.path));
	}
	if (restore !== null) left.push(...(await restore(session)));
	return left;
}

export function undoneNote(left: readonly string[]): string {
	return left.length === 0
		? " The import was undone: the project is as it was."
		: ` ShipFR undid the import except ${left.join(", ")}, which changed meanwhile or could not be removed; the next \`--apply\` resumes or refuses with what it finds.`;
}

/** The descriptor with `workflow` (when the plan writes one) and the origin in `extensions.<namespace>` (ADR 0017). */
function originBytes(before: Uint8Array, plan: ImportPlan, startedAt: string): Uint8Array {
	let bytes = before;
	if (plan.descriptor.workflow !== null) {
		const set = editSource(bytes, {
			fields: [{ key: "workflow", value: plan.descriptor.workflow }],
			expectedRevision: revisionOf(bytes),
		});
		if (!set.ok) throw new ImportStop(refusedDescriptor(null, set.error));
		bytes = set.bytes;
	}
	const count = (...kinds: string[]): number =>
		plan.report.counts.filter((c) => kinds.includes(c.kind)).reduce((n, c) => n + c.total, 0);
	const value: Record<string, NestedMapping> = {
		import: {
			source_revision: plan.report.source.revision,
			started_at: startedAt,
			tasks: count("task"),
			archived_tasks: count("archived_task"),
			drafts: count("draft"),
			milestones: count("milestone", "archived_milestone"),
			documents: count("document"),
			decisions: count("decision"),
		},
	};
	if (Object.keys(plan.descriptor.config).length > 0) value.config = plan.descriptor.config;
	const added = addExtensionNamespace(bytes, {
		namespace: plan.namespace,
		value,
		quote: true,
		expectedRevision: revisionOf(bytes),
	});
	if (!added.ok) throw new ImportStop(refusedDescriptor(null, added.error));
	return added.bytes;
}

export function refusedDescriptor(
	project: ProjectDetail | null,
	error: { code: string; message?: string },
): Outcome<never> {
	return failure(
		"edit.refused",
		`ShipFR can't record the import in ${project === null ? "the descriptor" : `${project.path}/.shipfr/project.md`} (${error.code}); nothing is left of the import.`,
		{
			hint: "Make `extensions` in .shipfr/project.md a block mapping without a `backlog` namespace, or remove it, then run the import again.",
			details: { reason: error.code },
		},
	);
}

export async function replaceDescriptor(
	ports: Ports,
	project: ProjectDetail,
	session: WriteSession,
	bytes: Uint8Array,
	expectedRevision: string,
): Promise<string> {
	const put = await ports.content.replaceDescriptor(
		project.path,
		{ bytes, expectedRevision },
		session.attempt({ issueUid: null, issueId: null, expectedRevision }),
	);
	if (put.kind !== "written") {
		await session.discard();
		throw new ImportStop(
			failure(
				put.kind === "stale" ? "conflict.stale_revision" : "edit.refused",
				`${project.path}/.shipfr/project.md changed while ShipFR was importing.`,
				{ details: { reason: put.kind } },
			),
		);
	}
	session.wrote();
	await session.finish();
	return put.revision;
}

/** Writes one planned file through the port for its kind. */
/** A document the import would write larger than `limits.document_bytes`. */
interface TooLarge {
	readonly kind: "too_large";
	readonly size: number;
	readonly max: number;
}

async function create(
	ports: Ports,
	project: ProjectDetail,
	file: ImportPlannedFile,
	bytes: Uint8Array,
	journal: WriteJournal,
): Promise<"created" | "exists" | "refused" | TooLarge> {
	const { content } = ports;
	const name = file.path.slice(file.path.lastIndexOf("/") + 1);
	switch (file.kind) {
		case "workflow":
			return (await content.createWorkflowFile(project.path, name, { bytes }, journal)).kind;
		case "milestone":
		case "archived_milestone":
			return (await content.createMilestoneFile(project.path, name, { bytes }, journal)).kind;
		case "comment":
			return (await content.createCommentFile(project.path, name, { bytes }, journal)).kind;
		case "document":
		case "decision": {
			// The mount `doc create` would write it in; the plan refused the import when there is none.
			const mount = writableMount(project, file.path);
			if (!mount.ok) return "refused";
			const made = await content.createDocument(
				project.path,
				{ mount: mount.value.path, path: file.path },
				{ bytes },
				journal,
			);
			// Over limits.document_bytes: the limit's refusal, as for any other write (ADR 0033).
			if (made.kind === "too_large") return { kind: "too_large", size: made.size, max: made.max };
			return made.kind === "created" || made.kind === "exists" ? made.kind : "refused";
		}
		default:
			return (await content.createIssueFile(project.path, name, { bytes }, journal)).kind;
	}
}

/** The journal operation of a planned file's create, which settling an interrupted one reads. */
function operationOf(kind: ImportPlannedFile["kind"]): KeyedOperation {
	switch (kind) {
		case "workflow":
			return "workflow.create";
		case "milestone":
		case "archived_milestone":
			return "milestone.create";
		case "comment":
			return "comment.add";
		case "document":
		case "decision":
			return "doc.create";
		default:
			return "issue.create";
	}
}

/** The issue, milestone and comment files that carry a UID the plan writes, wherever they are. */
async function ownPaths(
	ports: Ports,
	root: string,
	report: ImportPlan<ReportSource>["report"],
): Promise<string[]> {
	const { content } = ports;
	const uids = new Set(report.files.flatMap((f) => (f.uid === null ? [] : [f.uid])));
	const paths: string[] = [];
	const folders = [
		[ISSUES_FOLDER, content.listIssueFiles, content.readIssueFile],
		[MILESTONES_FOLDER, content.listMilestoneFiles, content.readMilestoneFile],
		[COMMENTS_FOLDER, content.listCommentFiles, content.readCommentFile],
	] as const;
	for (const [folder, list, read] of folders) {
		const listed = await list.call(content, root);
		if (listed.kind !== "read") continue;
		for (const name of listed.names) {
			const file = await read.call(content, root, name);
			const uid = file.kind === "read" && file.source.ok ? file.source.data.uid : null;
			if (typeof uid === "string" && uids.has(uid)) paths.push(`${folder}/${name}`);
		}
	}
	return paths;
}

/** A planned file's revision now, or null when nothing is there. */
async function revisionAt(
	{ content }: { readonly content: ContentReader },
	root: string,
	path: string,
): Promise<string | null> {
	const name = path.slice(path.lastIndexOf("/") + 1);
	const folder = path.slice(0, path.lastIndexOf("/"));
	if (
		folder === ISSUES_FOLDER ||
		folder === MILESTONES_FOLDER ||
		folder === WORKFLOWS_FOLDER ||
		folder === COMMENTS_FOLDER
	) {
		const read =
			folder === ISSUES_FOLDER
				? await content.readIssueFile(root, name)
				: folder === MILESTONES_FOLDER
					? await content.readMilestoneFile(root, name)
					: folder === COMMENTS_FOLDER
						? await content.readCommentFile(root, name)
						: await content.readWorkflowFile(root, name);
		if (read.kind === "missing") return null;
		// Something there that can't be read is not what the plan wrote.
		return read.kind === "read" ? read.source.revision : "unreadable";
	}
	const read = await content.documentRevision(root, path);
	return read.kind === "read" ? read.revision : read.kind === "missing" ? null : "unreadable";
}

/** Every folder the paths sit in, with their parents, except `.shipfr` itself; shallowest first. */
function foldersOf(paths: readonly string[]): string[] {
	const folders = new Set<string>();
	for (const path of paths) {
		const segments = path.split("/").slice(0, -1);
		for (let i = 1; i <= segments.length; i++) {
			const folder = segments.slice(0, i).join("/");
			if (folder !== ".shipfr") folders.add(folder);
		}
	}
	return [...folders].sort((a, b) => a.split("/").length - b.split("/").length);
}

/** The origin in the descriptor's `extensions.<namespace>.import`, as written; malformed values read as none. */
export function readOrigin(
	read: Awaited<ReturnType<Ports["content"]["readDescriptor"]>>,
	namespace: string,
): ReadOrigin {
	if (read.kind !== "read" || !read.source.ok) return { namespace: false, origin: null };
	const extensions = read.source.data.extensions;
	// The descriptor's own key only: a namespace named `constructor` is no mapping every object has.
	const backlog =
		typeof extensions === "object" && extensions !== null && Object.hasOwn(extensions, namespace)
			? (extensions as Record<string, unknown>)[namespace]
			: undefined;
	if (backlog === undefined) return { namespace: false, origin: null };
	const origin =
		typeof backlog === "object" && backlog !== null
			? (backlog as Record<string, unknown>).import
			: undefined;
	if (typeof origin !== "object" || origin === null) return { namespace: true, origin: null };
	const { source_revision, started_at, completed_at } = origin as Record<string, unknown>;
	if (typeof source_revision !== "string" || typeof started_at !== "string") {
		return { namespace: true, origin: null };
	}
	return {
		namespace: true,
		origin: {
			source_revision,
			started_at,
			completed_at: typeof completed_at === "string" ? completed_at : null,
		},
	};
}

/**
 * `conflict.already_imported` when the origin records a finished import, else null: the import runs once (ADR 0017,
 * ADR 0019). The apply refuses with it, and the dry run answers the same, so it never prints an import to be refused.
 */
export function alreadyImported(
	project: ProjectDetail,
	what: string,
	verifyCommand: string,
	origin: ImportOrigin | null,
	leftOut: string | null = null,
): Outcome<never> | null {
	if (origin === null || origin.completed_at === null) return null;
	return failure(
		"conflict.already_imported",
		`${shown(project)} already holds an import from ${what}, finished at ${origin.completed_at}; nothing was written.`,
		{
			hint: `The import runs once. Check it with \`${verifyCommand}\`.${leftOut === null ? "" : ` ${leftOut}`}`,
			details: { origin },
		},
	);
}

/** `conflict.source_changed`: the folder isn't the one the dry run read. */
export function sourceChanged(given: string, revision: string): Outcome<never> {
	return failure(
		"conflict.source_changed",
		`The Backlog.md folder changed since the dry run (it was ${short(given)}, it is ${short(revision)}); nothing was written.`,
		{
			hint: "Run the dry run again, check its report, then import with the revision it prints.",
			details: { expected_revision: given, current_revision: revision },
		},
	);
}

/** `conflict.target_changed`: the project changed, so the plan isn't the one the dry run reported. */
export function targetChanged(
	project: ProjectDetail,
	expected: string,
	actual: string,
): Outcome<never> {
	return failure(
		"conflict.target_changed",
		`${shown(project)} changed since the dry run, so the import would write other files than it reported; nothing was written.`,
		{
			hint: "Run the dry run again, read what it reports now, and run the import it prints.",
			details: { expected, actual },
		},
	);
}

function shown(project: ProjectDetail): string {
	return project.key ?? project.path;
}

export function short(revision: string): string {
	return revision.slice(0, "sha256:".length + 12);
}

/**
 * The revisions a planned file may have in the project: its own, and in a fork (ADR 0034) the same bytes with the
 * `project_uid` of each UID it was forked from, as a stopped run wrote it before the fork.
 */
function carriedRevisions(bytes: Uint8Array, project: ProjectDetail): string[] {
	const own = revisionOf(bytes);
	const former = (project.forked_from ?? []).map((fork) => fork.uid);
	if (former.length === 0) return [own];
	const text = new TextDecoder().decode(bytes);
	const line = `project_uid: "${project.uid}"`;
	if (!text.includes(line)) return [own];
	return [
		own,
		...former.map((uid) =>
			revisionOf(new TextEncoder().encode(text.replace(line, `project_uid: "${uid}"`))),
		),
	];
}
