import type {
	Diagnostic,
	Outcome,
	ProjectArchiveResult,
	ProjectDetail,
	ProjectUnregisterResult,
	ShipfrError,
} from "@shipfr/contracts";
import { liveClaims, parseActor } from "./claims.ts";
import { publish } from "./events.ts";
import { failure, success } from "./outcome.ts";
import type { Ports, RegistryDecision, RegistryEntry } from "./ports.ts";
import { summarize } from "./project-view.ts";
import { isToTell, type RenameEntryPlan } from "./rename-plan.ts";
import { wholeSeconds } from "./time.ts";

/** Whether `project archive` sets `archived_at` or `project unarchive` removes it. */
export type ArchiveChange = "archive" | "unarchive";

/**
 * Archives or unarchives a project on this machine (ADR 0013, SHIP-300.7): sets `archived_at` on its registry entry,
 * or removes it. Writes only the registry, never a project file, under the project lock, so a write in flight lands
 * first and a write that follows sees the archive. Archiving is refused while the project has a live claim or a write
 * that never finished (ADR 0013, call 4); unarchiving never is, since it only makes the project writable again. Either
 * changes nothing when the project already is as asked.
 */
export function changeArchive(
	ports: Ports,
	project: ProjectDetail,
	change: ArchiveChange,
	actor: string | null = null,
): Promise<Outcome<ProjectArchiveResult>> {
	return ports.locks.withProjectLock(project.uid, async () => {
		if (change === "archive") {
			const busy = await busyProject(ports, project, "archive");
			if (busy !== null) return { ok: false, error: busy };
		}
		const at = wholeSeconds(ports.clock.now());
		const decision = await ports.registry.update((current): RegistryDecision => {
			const now = current.entries.find((e) => e.uid === project.uid);
			if (now === undefined) return { kind: "refuse", error: notRegistered(project) };
			if ((now.archived_at !== undefined) === (change === "archive")) {
				return { kind: "keep", entry: now };
			}
			const { archived_at: _old, ...rest } = now;
			return { kind: "archive", entry: change === "archive" ? { ...rest, archived_at: at } : rest };
		});
		if (decision.kind === "refuse") return { ok: false, error: decision.error };
		const entry = decision.entry;
		const changed = decision.kind === "archive";
		const now = { ...summarize(project), archived_at: entry.archived_at ?? null };
		if (changed) {
			announce(
				ports,
				project,
				change === "archive" ? "project.archived" : "project.unarchived",
				actor,
			);
		}
		const ref = refFor(project);
		return success({
			changed,
			project: now,
			undo:
				entry.archived_at === undefined
					? `shipfr project archive ${ref}`
					: `shipfr project unarchive ${ref}`,
		});
	});
}

/**
 * Forgets a project on this machine (ADR 0013, SHIP-300.7): deletes its registry entry and nothing else. Its files
 * stay, and so do its rows in the runtime store (receipts and the claim epoch, keyed by UID), so `project add` in its
 * folder brings it back with the same UID. Refused while it has a live claim or a write that never finished, unless
 * its folder can't be read: those can't be settled without its files, and they come back with it. A settled rename's
 * warnings still waiting to be told (`isToTell`) are told on its answer and ended, so no later start reports them.
 */
export function unregisterProject(
	ports: Ports,
	project: ProjectDetail,
	actor: string | null = null,
): Promise<Outcome<ProjectUnregisterResult>> {
	return ports.locks.withProjectLock(project.uid, async () => {
		if (project.state !== "missing") {
			const busy = await busyProject(ports, project, "unregister");
			if (busy !== null) return { ok: false, error: busy };
		}
		const decision = await ports.registry.update((current): RegistryDecision => {
			const now = current.entries.find((e) => e.uid === project.uid);
			if (now === undefined) return { kind: "refuse", error: notRegistered(project) };
			return { kind: "unregister", entry: now };
		});
		if (decision.kind === "refuse") return { ok: false, error: decision.error };
		const warnings = await tellWaiting(ports, project);
		announce(ports, project, "project.unregistered", actor);
		return success(
			{
				project: { ...summarize(project), archived_at: archivedAt(decision.entry) },
				undo: `shipfr project add ${quoted(project.path)}`,
			},
			warnings,
		);
	});
}

/**
 * Ends the project's entries that keep a settled rename's warnings (`isToTell`) and gives their warnings, for an answer
 * to tell. An entry that can't be read or ended is left: its project is gone, so it is never told, only skipped.
 */
async function tellWaiting(ports: Ports, project: ProjectDetail): Promise<readonly Diagnostic[]> {
	const waiting = await ports.runtime
		.peekInterruptedWrites(project.uid)
		.then((writes) => writes.filter(isToTell))
		.catch(() => []);
	const warnings: Diagnostic[] = [];
	for (const entry of waiting) {
		const ended = await ports.runtime
			.endWrite(entry.id, { key: null, receipt: null }, ports.clock.now())
			.then(() => true)
			.catch(() => false);
		if (ended) warnings.push(...((entry.planned as RenameEntryPlan | null)?.warnings ?? []));
	}
	return warnings;
}

/**
 * Why the project can't be archived or unregistered now: a live claim (`conflict.claim_held`), a write that never
 * finished (`conflict.write_interrupted`), or claims that can't be read (`store.runtime_invalid`); null when none.
 * Reads the runtime store only, never creating it.
 */
async function busyProject(
	ports: Ports,
	project: ProjectDetail,
	verb: "archive" | "unregister",
): Promise<ShipfrError | null> {
	const shown = project.key ?? project.path;
	const ref = refFor(project);
	const live = await liveClaims(ports.runtime, ports.clock, project.uid);
	const unreadable = live.warnings[0];
	if (unreadable !== undefined) {
		return {
			code: "store.runtime_invalid",
			message: `ShipFR can't tell whether ${shown} has live claims, so it won't ${verb} it: ${unreadable.message}`,
			details: { uid: project.uid },
		};
	}
	if (live.claims.size > 0) {
		const claims = [...live.claims.entries()].map(([issue_uid, claim]) => ({
			issue_uid,
			actor: claim.actor,
			expires_at: claim.expires_at,
		}));
		return {
			code: "conflict.claim_held",
			message: `${shown} has ${claims.length === 1 ? "a live claim" : `${claims.length} live claims`}, so ShipFR won't ${verb} it: nobody is left holding a claim in a project that refuses claims.`,
			hint: `Let the holders release them, or end them all with \`shipfr project reset-claims --project ${ref}\`, then try again.`,
			details: { uid: project.uid, claims },
		};
	}
	// A settled rename's warnings waiting to be told (`isToTell`) are no write left unfinished.
	const writes = (await ports.runtime.peekInterruptedWrites(project.uid)).filter(
		(write) => !isToTell(write),
	);
	if (writes.length > 0) {
		return {
			code: "conflict.write_interrupted",
			message: `${writes.length === 1 ? "A write" : `${writes.length} writes`} in ${shown} never finished (${writes.map((w) => w.file).join(", ")}), so ShipFR won't ${verb} it until ${writes.length === 1 ? "it is" : "they are"} settled.`,
			hint: `Start the service (\`shipfr service start\`) or run any write in ${ref} to settle them, then try again.`,
			details: { uid: project.uid, files: writes.map((w) => w.file) },
		};
	}
	return null;
}

function announce(
	ports: Ports,
	project: ProjectDetail,
	kind: "project.archived" | "project.unarchived" | "project.unregistered",
	actor: string | null,
): void {
	publish(ports.events, {
		kind,
		origin: "shipfr",
		project: { uid: project.uid, key: project.key, path: project.path },
		issue: null,
		revision: null,
		fields: null,
		...(actor === null ? {} : { actor }),
	});
}

function notRegistered(project: ProjectDetail): ShipfrError {
	return {
		code: "project.not_registered",
		message: `The project ${project.key ?? project.uid} at ${project.path} was unregistered meanwhile.`,
		hint: "Run `shipfr project list` to see the registered projects.",
		details: { uid: project.uid, path: project.path },
	};
}

/**
 * How a command names the project again: its key, unless it has none or another registered project shares it (then
 * its UID, which names an unavailable project too).
 */
function refFor(project: ProjectDetail): string {
	const shared = project.diagnostics.some((d) => d.code === "registry.duplicate_key");
	return project.key !== null && !shared && project.state !== "missing" ? project.key : project.uid;
}

function archivedAt(entry: RegistryEntry): string | null {
	return entry.archived_at ?? null;
}

function quoted(path: string): string {
	return /^[\w@%+=:,./~-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;
}

/** Who the call names, checked as a claim's actor is (ADR 0020, SHIP-301); null for none. */
export function checkActor(actor: unknown): Outcome<string | null> {
	if (actor === undefined) return success(null);
	return parseActor(actor);
}

/** The refusal for an empty or missing reference. */
export function checkRef(ref: unknown): Outcome<string> {
	if (typeof ref === "string" && ref.trim() !== "") return success(ref.trim());
	return failure("invalid_input", "Name the project: its key, UID or path.", {
		hint: "Run `shipfr project list` to see the registered projects.",
		details: { field: "ref" },
	});
}
