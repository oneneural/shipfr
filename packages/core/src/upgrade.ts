import {
	type BackupCreated,
	type Diagnostic,
	FORMAT_VERSION,
	type Outcome,
	type ProjectDetail,
	type ProjectUpgrade,
	type UpgradeDiffLine,
	type UpgradeFile,
	type UpgradeLeft,
	type UpgradeMode,
	type UpgradeStepUse,
	type UpgradeVersionCount,
} from "@shipfr/contracts";
import { editSource, type FieldValue, parseSource, revisionOf } from "@shipfr/markdown";
import { createBackup } from "./backup.ts";
import { publish } from "./events.ts";
import { journaledFile, journaledWrite } from "./journal.ts";
import { documentBytes, grouped } from "./limits.ts";
import { diffLines } from "./line-diff.ts";
import { caught, failure, success } from "./outcome.ts";
import type {
	ContentReader,
	InterruptedWrite,
	Ports,
	ShipfrFilesReader,
	UpgradeStep,
} from "./ports.ts";
import { DESCRIPTOR_FILE, entryOf, viewProject } from "./project-view.ts";
import { type FileOwner, upgradeErrors } from "./upgrade-rules.ts";
import { decorate, gateWrite } from "./worktree.ts";
import { archivedError, unavailableError } from "./writable.ts";

// `shipfr project upgrade` (ADR 0032, "Format upgrades", calls 8 and 9): each file's `schema_version` is read, the steps
// that apply turn its bytes into splices `@shipfr/markdown` makes (never a re-serialised YAML or a touched body), a dry
// run shows each file's diff and a plan revision, and apply, under the project lock, plans again, takes a snapshot (a
// backup without the review key) and replaces each file by a journaled write, records first and the descriptor last.
// Each file's own `schema_version` is the progress: a run stopped part way is finished by a new dry run and apply.

/** The record folders whose Markdown files an upgrade reads and writes (ADR 0032), relative to the project root. */
const UPGRADE_FOLDERS: readonly string[] = [
	".shipfr/issues",
	".shipfr/milestones",
	".shipfr/epics",
	".shipfr/cycles",
	".shipfr/releases",
	".shipfr/views",
	".shipfr/comments",
	".shipfr/evidence",
	".shipfr/git-links",
	".shipfr/requests",
	".shipfr/controls",
	".shipfr/executions",
	".shipfr/imports",
	".shipfr/workflows",
];

/** Lines of context around each change in a dry run's diff. */
const CONTEXT = 1;

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** One file the plan changes, with its bytes before and after. */
interface Planned extends UpgradeFile {
	readonly before: Uint8Array;
	readonly after: Uint8Array;
}

/** A project's files read and judged against the steps: what a dry run shows and what apply writes. */
interface Plan {
	readonly latest: number;
	readonly descriptorVersion: number | null;
	readonly versions: readonly UpgradeVersionCount[];
	readonly sealed: number;
	readonly steps: readonly UpgradeStepUse[];
	/** Record files by path, then the descriptor. */
	readonly files: readonly Planned[];
	readonly left: readonly UpgradeLeft[];
	readonly revision: string;
}

export interface UpgradeAsk {
	readonly mode: UpgradeMode;
	readonly planRevision?: string;
}

/** The newest `schema_version` this ShipFR knows: its own format, or the last step's. */
function latestVersion(steps: readonly UpgradeStep[]): number {
	return steps.reduce((latest, step) => Math.max(latest, step.to), FORMAT_VERSION);
}

/** `project upgrade`'s dry run or apply, on a project the caller resolved for writing. */
export async function upgradeProject(
	ports: Ports,
	project: ProjectDetail,
	ask: UpgradeAsk,
): Promise<Outcome<ProjectUpgrade>> {
	const steps = ports.upgrade?.steps ?? [];
	const checked = checkSteps(steps);
	if (checked !== null) return failure("internal", checked);
	if (ask.mode !== "dry_run" && ask.mode !== "apply") {
		return failure("invalid_input", "mode must be dry_run or apply.", {
			details: { field: "mode" },
		});
	}
	if (ask.mode === "apply" && (typeof ask.planRevision !== "string" || ask.planRevision === "")) {
		return failure("invalid_input", "apply needs the plan_revision the dry run gave.", {
			hint: "Run `shipfr project upgrade --dry-run` first, then `--apply --plan-revision <revision>` with the revision it prints.",
			details: { field: "plan_revision" },
		});
	}
	const backup = ports.backup;
	if (backup === undefined) {
		return failure(
			"internal",
			"This ShipFR can't upgrade a project: it has no way to take the snapshot. Run shipfr project upgrade in the shipfr command.",
		);
	}
	const usable = checkUpgradable(project);
	if (!usable.ok) return usable;

	if (ask.mode === "dry_run") {
		// Refused as the write would be (a paused project, ADR 0008), without the lock or recording a home branch.
		const gate = await gateWrite(ports, project, undefined, true);
		if (!gate.ok) return gate;
		// The journal as it is, read only: a file another write left blocked is left, as apply will leave it.
		const entries = await ports.runtime.peekInterruptedWrites(project.uid);
		const plan = await planUpgrade(
			{ files: backup.files, content: ports.content },
			project,
			steps,
			entries,
		);
		if (!plan.ok) return plan;
		const newer = newerDescriptor(project, plan.value);
		if (newer !== null) return newer;
		return success(answerOf(project, "dry_run", plan.value, null, true), [
			...gate.value,
			...leftWarnings(plan.value),
		]);
	}
	const planRevision = ask.planRevision as string;
	return ports.locks.withProjectLock(project.uid, async () => {
		// A paused project writes nothing and settles no journal entry (ADR 0008).
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		// Read again under the lock: another writer may have changed the descriptor since it was resolved.
		const current = await viewProject(ports.content, entryOf(project));
		const again = checkUpgradable(current);
		if (!again.ok) return again;
		const outcome = await apply(ports, current, steps, planRevision);
		return decorate(outcome, gate.value, undefined);
	});
}

/** Apply, under the project lock: plan again, snapshot, then each file by a journaled write. */
function apply(
	ports: Ports,
	project: ProjectDetail,
	steps: readonly UpgradeStep[],
	planRevision: string,
): Promise<Outcome<ProjectUpgrade>> {
	const backup = ports.backup as NonNullable<Ports["backup"]>;
	return journaledWrite(ports, project, "project.upgrade", null, async (session) => {
		const planned = await planUpgrade(
			{ files: backup.files, content: ports.content },
			project,
			steps,
			session.blocked,
		);
		if (!planned.ok) return planned;
		const plan = planned.value;
		const newer = newerDescriptor(project, plan);
		if (newer !== null) return newer;
		if (plan.revision !== planRevision) {
			return failure(
				"upgrade.stale_plan",
				`${shownOf(project)} changed since the dry run: its plan is now ${short(plan.revision)}, not ${short(planRevision)}. Nothing was written.`,
				{
					hint: "Run `shipfr project upgrade --dry-run` again, check what it shows, then apply its plan revision.",
					details: { expected: planRevision, current: plan.revision },
				},
			);
		}
		if (plan.files.length === 0) {
			return success(answerOf(project, "apply", plan, null, false), leftWarnings(plan));
		}
		// The snapshot first (call 9): if it can't be written, nothing else is.
		const snapshot = await createBackup({ ...ports, backup }, project, {
			reviewKey: false,
			dryRun: false,
			suffix: "pre-upgrade",
		}).catch((error: unknown) => caught<BackupCreated>(error));
		if (!snapshot.ok) {
			return failure(
				snapshot.error.code,
				`No file was upgraded: the snapshot couldn't be taken. ${snapshot.error.message}`,
				{
					...(snapshot.error.hint === undefined ? {} : { hint: snapshot.error.hint }),
					details: { ...snapshot.error.details, snapshot: true },
				},
			);
		}
		const taken = { path: snapshot.value.path ?? "", size: snapshot.value.size ?? 0 };
		// An upgrade that stopped on one of these files and found it changed is seen now: the plan read the file as it
		// is. Dropped only once the snapshot stands, so a run that writes nothing keeps every record.
		const paths = new Set(plan.files.map((file) => file.path));
		for (const block of session.blocked) {
			if (block.operation === "project.upgrade" && paths.has(`.shipfr/${block.file}`)) {
				await ports.runtime.dropWrite(block.id);
			}
		}

		const done: string[] = [];
		for (const file of plan.files) {
			const name = file.path.slice(".shipfr/".length);
			const journal = session.attempt({
				issueUid: null,
				issueId: null,
				expectedRevision: file.revision,
				// The file's own text is moved, not added: only what a step adds is checked for secrets (ADR 0033).
				held: file.before,
			});
			let begun = false;
			const tracked = {
				begin: async (plan: Parameters<typeof journal.begin>[0]): Promise<void> => {
					await journal.begin(plan);
					begun = true;
				},
			};
			const written = await ports.content
				.replaceShipfrFile(
					project.path,
					name,
					{ bytes: file.after, expectedRevision: file.revision },
					tracked,
				)
				.then(
					(value) => success(value),
					(error: unknown) => {
						// Once the journal holds the attempt, a failure is the journal's to settle, as for any write.
						if (begun) throw error;
						return caught<Awaited<ReturnType<Ports["content"]["replaceShipfrFile"]>>>(error);
					},
				);
			if (!written.ok) {
				// Refused before anything was recorded or written (a file made read-only or hard-linked since the plan, a
				// folder made a link, a secret the step would add): the run stops there as for a changed file, the files
				// done stay done and are told.
				await session.discard();
				if (done.length > 0) changed(ports, project);
				return failure(
					written.error.code,
					`The upgrade stopped at ${file.path}: ${written.error.message} ${doneText(done)}`,
					{
						hint: "Fix what it names, then run `shipfr project upgrade --dry-run` again: it lists only the files still to upgrade.",
						details: {
							...written.error.details,
							file: file.path,
							upgraded: done,
							snapshot: taken.path,
						},
					},
				);
			}
			if (written.value.kind !== "written") {
				await session.discard();
				if (done.length > 0) changed(ports, project);
				const current = written.value.kind === "stale" ? written.value.currentRevision : null;
				return failure(
					"conflict.stale_revision",
					`${file.path} changed since the dry run, so the upgrade stopped there. ${doneText(done)}`,
					{
						hint: "Run `shipfr project upgrade --dry-run` again: it lists only the files still to upgrade, and the file as it is now.",
						details: {
							file: file.path,
							expected_revision: file.revision,
							current_revision: current,
							upgraded: done,
							snapshot: taken.path,
						},
					},
				);
			}
			session.wrote();
			await session.finish();
			done.push(file.path);
			ports.upgrade?.afterFile?.(done.length);
		}
		changed(ports, project);
		return success(answerOf(project, "apply", plan, taken, false), leftWarnings(plan));
	});
}

/** What a stopped run says of the files it upgraded first. */
function doneText(done: readonly string[]): string {
	return done.length === 0
		? "No file was upgraded."
		: `${done.length} ${done.length === 1 ? "file was" : "files were"} upgraded before it and stay upgraded.`;
}

/**
 * The note a read gives when a step applies to the project's descriptor (ADR 0032): the descriptor moves last, so one
 * at an older version means files remain to upgrade. Nothing is written; without steps nothing is read.
 */
export async function upgradeNote(
	ports: { readonly content: ContentReader; readonly upgrade?: Ports["upgrade"] | undefined },
	project: ProjectDetail,
): Promise<readonly Diagnostic[]> {
	const steps = ports.upgrade?.steps ?? [];
	if (steps.length === 0 || project.state === "missing") return [];
	const read = await ports.content.readDescriptor(project.path);
	if (read.kind !== "read" || !read.source.ok) return [];
	const version = versionOf(read.source.data.schema_version);
	if (version === null) return [];
	const step = steps.find((each) => each.from === version && each.applies(DESCRIPTOR_FILE));
	if (step === undefined) return [];
	return [
		{
			code: "schema.upgrade_available",
			severity: "note",
			message: `${shownOf(project)} is at format ${version}; this ShipFR can upgrade it to ${latestVersion(steps)}. Run \`shipfr project upgrade --dry-run\` to see what would change: reads never upgrade.`,
		},
	];
}

/**
 * The project as an upgrade may write it: there, not archived, and with a valid descriptor. A descriptor newer than
 * `FORMAT_VERSION` is judged with the plan (`newerDescriptor`): one a step moved there is still this ShipFR's.
 */
function checkUpgradable(project: ProjectDetail): Outcome<null> {
	if (project.state === "missing") return { ok: false, error: unavailableError(project) };
	if (project.archived_at !== null) return { ok: false, error: archivedError(project) };
	if (project.state === "invalid") {
		return failure(
			"validation.failed",
			`${DESCRIPTOR_FILE} of ${shownOf(project)} has problems, so ShipFR won't upgrade the project's files until they are fixed.`,
			{
				hint: "Run `shipfr project show` to see them.",
				details: { file: DESCRIPTOR_FILE, diagnostics: project.diagnostics },
			},
		);
	}
	return success(null);
}

/** A descriptor newer than any step knows: the whole project is newer, and never written (ADR 0001). */
function newerDescriptor(project: ProjectDetail, plan: Plan): Outcome<never> | null {
	if (project.state !== "read_only") return null;
	if (plan.descriptorVersion !== null && plan.descriptorVersion <= plan.latest) return null;
	return failure(
		"schema.unsupported",
		`${shownOf(project)} uses a newer file format than this ShipFR knows, so it is never upgraded or written.`,
		{
			hint: "Update ShipFR to work in it.",
			details: { file: DESCRIPTOR_FILE, diagnostics: project.diagnostics },
		},
	);
}

/** Steps a bug could give: each `to` is `from + 1`, IDs are unique, and no two go from one version for one file. */
function checkSteps(steps: readonly UpgradeStep[]): string | null {
	const ids = new Set<string>();
	for (const step of steps) {
		if (step.to !== step.from + 1 || !Number.isInteger(step.from) || step.from < 1) {
			return `The upgrade step ${step.id} goes from ${step.from} to ${step.to}; a step goes up by one.`;
		}
		if (ids.has(step.id)) return `Two upgrade steps are named ${step.id}.`;
		ids.add(step.id);
	}
	return null;
}

/** Reads every file an upgrade looks at and plans each one's steps. Reads only. */
async function planUpgrade(
	ports: {
		readonly files: ShipfrFilesReader;
		readonly content: Pick<Ports["content"], "shipfrFileRefusal" | "limits">;
	},
	project: ProjectDetail,
	steps: readonly UpgradeStep[],
	journal: readonly InterruptedWrite[],
): Promise<Outcome<Plan>> {
	const { files } = ports;
	// The most an upgrade reads or writes of one file: limits.document_bytes, as every ShipFR reader (ADR 0033).
	const max = documentBytes(ports.content);
	// A file another write stopped on and left blocked: that write's owner decides it, not an upgrade (ADR 0032).
	const blocked = new Set(
		journal
			.filter((entry) => entry.state === "blocked" && entry.operation !== "project.upgrade")
			.map((entry) => journaledFile(entry)),
	);
	const listing = await files.listShipfrFiles(project.path);
	if (listing.kind === "unreadable") {
		return failure(
			"io.failure",
			`ShipFR can't read the files of ${shownOf(project)}: ${listing.message}`,
			{
				details: { path: project.path },
			},
		);
	}
	const latest = latestVersion(steps);
	const counts = new Map<string, Map<number | null, number>>();
	const count = (folder: string, version: number | null): void => {
		const versions = counts.get(folder) ?? new Map<number | null, number>();
		versions.set(version, (versions.get(version) ?? 0) + 1);
		counts.set(folder, versions);
	};
	const planned: Planned[] = [];
	const left: UpgradeLeft[] = [];
	let sealed = 0;
	let descriptorVersion: number | null = null;
	let descriptor: Planned | null = null;

	for (const entry of listing.entries) {
		const kind = kindOf(entry.path);
		if (kind === "other") continue;
		if (kind === "sealed") {
			sealed += 1;
			continue;
		}
		const folder =
			kind === "descriptor" ? ".shipfr" : entry.path.slice(0, entry.path.lastIndexOf("/"));
		if (entry.kind !== "file") {
			count(folder, null);
			left.push({
				path: entry.path,
				version: null,
				reason: "invalid",
				message: `${entry.path} is ${entry.kind === "symlink" ? "a symbolic link" : entry.kind === "unreadable" ? "unreadable" : "not a regular file"}, so it is left as it is.`,
			});
			continue;
		}
		const read = await files.readShipfrFile(project.path, entry.path, max);
		if (read.kind !== "read") {
			count(folder, null);
			left.push({
				path: entry.path,
				version: null,
				reason: "invalid",
				message:
					read.reason === "missing"
						? `${entry.path} went while it was read, so it is left out.`
						: read.reason === "too_large"
							? `${entry.path} can't be read: it is larger than document_bytes (${grouped(max)} bytes), so it is left as it is.`
							: `${entry.path} can't be read (${read.reason}), so it is left as it is.`,
			});
			continue;
		}
		const judged = judge(entry.path, read.bytes, steps, latest, project);
		count(folder, judged.version);
		if (kind === "descriptor") descriptorVersion = judged.version;
		if (judged.kind === "left") {
			left.push(judged.left);
			continue;
		}
		if (judged.kind !== "planned") continue;
		// A step that would take the file past the limit leaves it, rather than stopping the apply there (ADR 0033).
		if (judged.file.after.length > max) {
			left.push({
				path: entry.path,
				version: judged.version,
				reason: "refused",
				message: `${entry.path} would be ${grouped(judged.file.after.length)} bytes, more than document_bytes (${grouped(max)}), so it is left as it is.`,
			});
			continue;
		}
		const held = blocked.has(entry.path)
			? "has a write ShipFR stopped on and left blocked; that write's command settles it, and an upgrade leaves it as it is"
			: await ports.content.shipfrFileRefusal(project.path, entry.path.slice(".shipfr/".length));
		if (held !== null) {
			left.push({
				path: entry.path,
				version: judged.version,
				reason: "refused",
				message: held.endsWith("leaves it as it is")
					? `${entry.path} ${held}.`
					: `${entry.path} ${held}, so it is left as it is.`,
			});
			continue;
		}
		if (kind === "descriptor") descriptor = judged.file;
		else planned.push(judged.file);
	}
	planned.sort((a, b) => compare(a.path, b.path));
	// The descriptor moves last, and only once every valid record a step applies to is there (ADR 0032): a project whose
	// descriptor is at the new version has every unsealed, valid file there.
	const waiting = left.filter((each) => each.reason === "refused" || each.reason === "no_step");
	if (descriptor !== null && waiting.length > 0) {
		left.push({
			path: DESCRIPTOR_FILE,
			version: descriptor.from,
			reason: "refused",
			message: `${DESCRIPTOR_FILE} moves last, once every file a step applies to is upgraded: ${waiting.length} ${waiting.length === 1 ? "is" : "are"} left, so it waits.`,
		});
	} else if (descriptor !== null) planned.push(descriptor);
	left.sort((a, b) => compare(a.path, b.path));

	const uses = new Map<string, number>();
	for (const file of planned) for (const id of file.steps) uses.set(id, (uses.get(id) ?? 0) + 1);
	const stepUses: UpgradeStepUse[] = steps
		.filter((step) => uses.has(step.id))
		.map((step) => ({ id: step.id, from: step.from, to: step.to, files: uses.get(step.id) ?? 0 }));

	const versions: UpgradeVersionCount[] = [...counts]
		.sort(([a], [b]) => compare(a, b))
		.flatMap(([folder, byVersion]) =>
			[...byVersion]
				.sort(([a], [b]) => (a ?? -1) - (b ?? -1))
				.map(([version, files]) => ({ folder, version, files })),
		);

	return success({
		latest,
		descriptorVersion,
		versions,
		sealed,
		steps: stepUses,
		files: planned,
		left,
		revision: planRevisionOf(planned),
	});
}

type FileKind = "descriptor" | "record" | "sealed" | "other";

/** What an upgrade does with one listed path: plans it, counts it as sealed, or passes it by. */
function kindOf(path: string): FileKind {
	if (path === DESCRIPTOR_FILE) return "descriptor";
	const slash = path.lastIndexOf("/");
	const folder = path.slice(0, slash);
	const name = path.slice(slash + 1);
	if (!name.endsWith(".md") || name.startsWith(".")) return "other";
	if (folder === ".shipfr/reviews") return "sealed";
	if (folder === ".shipfr/requests" && name.endsWith("-resolution.md")) return "sealed";
	return UPGRADE_FOLDERS.includes(folder) ? "record" : "other";
}

type Judged =
	| { readonly kind: "current"; readonly version: number }
	| { readonly kind: "left"; readonly version: number | null; readonly left: UpgradeLeft }
	| { readonly kind: "planned"; readonly version: number; readonly file: Planned };

/** One file's version, and the steps it goes through with the bytes they make. */
function judge(
	path: string,
	bytes: Uint8Array,
	steps: readonly UpgradeStep[],
	latest: number,
	/** The project the file is judged against, as its read judges it: its UID, forks and key. */
	owner: FileOwner,
): Judged {
	const invalid = (
		version: number | null,
		message: string,
		reason: UpgradeLeft["reason"] = "invalid",
	): Judged => ({
		kind: "left",
		version,
		left: { path, version, reason, message },
	});
	const parsed = parseSource(bytes);
	if (!parsed.ok) {
		return invalid(
			null,
			`${path} can't be read as a ShipFR file: ${parsed.diagnostics[0]?.message ?? "its frontmatter doesn't parse"}`,
		);
	}
	const version = versionOf(parsed.data.schema_version);
	if (version === null) {
		return invalid(
			null,
			`${path} has no schema_version ShipFR can read (it must be a positive integer), so it is left as it is.`,
		);
	}
	if (version > latest) {
		return invalid(
			version,
			`${path} uses schema_version ${version}; this ShipFR knows up to ${latest}. It is never written.`,
			"newer",
		);
	}
	const through: string[] = [];
	let current = bytes;
	let data = parsed.data;
	let at = version;
	for (;;) {
		const step = steps.find((each) => each.from === at && each.applies(path));
		if (step === undefined) break;
		if (through.length === 0) {
			// A file that already breaks a rule is left and listed, never upgraded: a person fixes it first.
			const broken = upgradeErrors(path, parsed, owner);
			if (broken.length > 0) {
				return invalid(
					version,
					`${path} breaks a rule, so it is left as it is: ${broken[0]?.message ?? "it is invalid"}`,
				);
			}
		}
		const edits = step.edits(data, path);
		const fields: FieldValue[] = [];
		for (const edit of edits) {
			if (edit.key === "schema_version") {
				return invalid(
					version,
					`The upgrade step ${step.id} sets schema_version itself; only the engine does.`,
					"refused",
				);
			}
			fields.push({ key: edit.key, value: edit.value });
		}
		fields.push({ key: "schema_version", value: step.to });
		const edited = editSource(current, { fields, expectedRevision: revisionOf(current) });
		if (!edited.ok) {
			const why =
				edited.error.code === "invalid_input"
					? edited.error.message
					: edited.error.code === "conflict.stale_revision"
						? "it changed while it was read"
						: (edited.error.diagnostics[0]?.message ?? "ShipFR can't splice it");
			return invalid(
				version,
				`The upgrade step ${step.id} can't change ${path}: ${why} It is left as it is.`,
				"refused",
			);
		}
		const reread = parseSource(edited.bytes);
		if (!reread.ok || versionOf(reread.data.schema_version) !== step.to) {
			return invalid(
				version,
				`The upgrade step ${step.id} would leave ${path} unreadable at schema_version ${step.to}, so it is left as it is.`,
				"refused",
			);
		}
		// A step never writes a file that fails validation afterwards (ADR 0032).
		const breaks = upgradeErrors(path, reread, owner);
		if (breaks.length > 0) {
			return invalid(
				version,
				`The upgrade step ${step.id} would make ${path} break a rule (${breaks[0]?.message ?? "it would be invalid"}), so it is left as it is.`,
				"refused",
			);
		}
		through.push(step.id);
		current = edited.bytes;
		data = reread.data;
		at = step.to;
	}
	if (through.length === 0) {
		// A file no step moves, but one would from a later version: a gap in the steps.
		if (steps.some((step) => step.from > version && step.applies(path))) {
			return invalid(
				version,
				`No upgrade step goes from schema_version ${version} for ${path}.`,
				"no_step",
			);
		}
		return { kind: "current", version };
	}
	return {
		kind: "planned",
		version,
		file: {
			path,
			from: version,
			to: at,
			steps: through,
			revision: revisionOf(bytes),
			new_revision: revisionOf(current),
			diff: diffOf(bytes, current),
			before: bytes,
			after: current,
		},
	};
}

/** A `schema_version` as a positive integer, or null. */
function versionOf(value: unknown): number | null {
	return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
}

/** The changed lines of two texts, each with `CONTEXT` lines around it, numbered as in the file before or after. */
function diffOf(before: Uint8Array, after: Uint8Array): UpgradeDiffLine[] {
	const lines = diffLines(splitLines(before), splitLines(after));
	const numbered: UpgradeDiffLine[] = [];
	let old = 0;
	let now = 0;
	for (const line of lines) {
		if (line.op === "+") {
			now += 1;
			numbered.push({ op: "+", line: now, text: line.text });
		} else {
			old += 1;
			if (line.op === " ") now += 1;
			numbered.push({ op: line.op, line: old, text: line.text });
		}
	}
	const keep = new Set<number>();
	numbered.forEach((line, i) => {
		if (line.op === " ") return;
		for (let j = Math.max(0, i - CONTEXT); j <= Math.min(numbered.length - 1, i + CONTEXT); j++)
			keep.add(j);
	});
	return numbered.filter((_, i) => keep.has(i));
}

/** A file's lines, each without its line break; a carriage return before a line feed stays visible as `\r`. */
function splitLines(bytes: Uint8Array): string[] {
	const text = decoder.decode(bytes);
	const lines = text.split("\n");
	if (lines.at(-1) === "") lines.pop();
	return lines;
}

/** `sha256:` over each planned file's path and revision and each step it goes through, one per line, sorted. */
function planRevisionOf(files: readonly Planned[]): string {
	const lines = files.flatMap((file) => [
		`file ${file.path} ${file.revision}`,
		...file.steps.map((id) => `step ${file.path} ${id}`),
	]);
	const text = lines
		.sort(compare)
		.map((line) => `${line}\n`)
		.join("");
	return revisionOf(encoder.encode(text));
}

function answerOf(
	project: ProjectDetail,
	mode: UpgradeMode,
	plan: Plan,
	snapshot: ProjectUpgrade["snapshot"],
	withDiff: boolean,
): ProjectUpgrade {
	return {
		project: { uid: project.uid, key: project.key, name: project.name, path: project.path },
		mode,
		latest: plan.latest,
		descriptor_version: plan.descriptorVersion,
		versions: plan.versions,
		sealed: plan.sealed,
		steps: plan.steps,
		files: plan.files.map(({ before: _before, after: _after, diff, ...file }) =>
			withDiff && diff !== undefined ? { ...file, diff } : file,
		),
		left: plan.left,
		plan_revision: plan.revision,
		snapshot,
		up_to_date: plan.files.length === 0,
	};
}

/** A warning for each file the upgrade leaves: `schema.unsupported` for a newer one, `upgrade.file_invalid` otherwise. */
function leftWarnings(plan: Plan): Diagnostic[] {
	return plan.left.map((left) => ({
		code: left.reason === "newer" ? "schema.unsupported" : "upgrade.file_invalid",
		severity: "warning",
		message: left.message,
	}));
}

/** Tells clients the project's files changed, once for the whole upgrade, so they read it again. */
function changed(ports: Pick<Ports, "events">, project: ProjectDetail): void {
	publish(ports.events, {
		kind: "project.edited",
		origin: "shipfr",
		project: { uid: project.uid, key: project.key, path: project.path },
		issue: null,
		revision: null,
		fields: null,
	});
}

function shownOf(project: Pick<ProjectDetail, "key" | "path">): string {
	return project.key ?? project.path;
}

/** A revision as `issue show` prints it: `sha256:` and the first 12 hex digits. */
function short(revision: string): string {
	return revision.slice(0, "sha256:".length + 12);
}

function compare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}
