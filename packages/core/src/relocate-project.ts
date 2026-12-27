import type {
	CheckoutDifferences,
	Outcome,
	PreviousPathState,
	ProjectGit,
	RelocateProjectInput,
	RelocateProjectResult,
	ShipfrError,
} from "@shipfr/contracts";
import { pathRegistered, registrableDescriptor, viewRegistered } from "./add-project.ts";
import { COPY_HINT, checkoutDifferences, differCount } from "./copies.ts";
import { publish } from "./events.ts";
import { descriptorLinkedOut } from "./link-out.ts";
import { failure, success } from "./outcome.ts";
import { checkOldPath } from "./placement.ts";
import type {
	Ports,
	RegistryCheckout,
	RegistryDecision,
	RegistryEntry,
	RegistryGit,
} from "./ports.ts";
import { DESCRIPTOR_FILE } from "./project-view.ts";
import { wholeSeconds } from "./time.ts";
import { branchSwitched, otherWorktree } from "./worktree.ts";

/**
 * Points a registered project at the folder it now lives in (SHIP-19). The project is the one whose descriptor is at
 * or above the path; its UID picks the registry entry. Only that entry's path and Git record change, so the UID, key,
 * issues and project lock (keyed by UID) carry over. Writes only the registry, never a project file (ADR 0001).
 *
 * Refused, with nothing written, unless the old path shows the project left it: no descriptor there, another
 * project's, or the old path now leads here; or the folder is another Git worktree of the same repository, which
 * moves the queue there (ADR 0008). Run in the registered checkout itself, it records the branch checked out there
 * as the home branch, which ends a pause (`branch_accepted`); a detached HEAD is refused.
 */
export async function relocateProject(
	ports: Ports,
	input: RelocateProjectInput,
): Promise<Outcome<RelocateProjectResult>> {
	const { content, registry, locks, git } = ports;
	const folder = await content.resolveDirectory(input.cwd, input.path ?? ".");
	if (folder === null) {
		return failure("invalid_input", `There is no folder at ${input.path ?? input.cwd}.`, {
			details: { path: input.path ?? input.cwd },
		});
	}
	const root = await content.findProjectRoot(folder);
	if (root === null) {
		const linked = await descriptorLinkedOut<never>(content, folder, "project.not_initialized");
		if (linked !== null) return linked;
		return failure("project.not_initialized", `No ${DESCRIPTOR_FILE} at or above ${folder}.`, {
			hint: "Run `shipfr project relocate` inside the moved project's folder.",
			details: { path: folder },
		});
	}
	const checked = await registrableDescriptor(content, root, "relocated");
	if (!checked.ok) return checked;
	const uid = checked.value;

	// The project lock: an edit in flight finishes first, and two relocations of one project never interleave.
	return locks.withProjectLock(uid, async () => {
		const entry = (await registry.read()).entries.find((e) => e.uid === uid);
		if (entry === undefined) return { ok: false, error: notRegistered(uid, root) };
		const here = await git.inspect(root);
		const project = { uid, key: null, path: root, git: null };
		if (here.kind === "worktree" && here.branch === null) {
			return { ok: false, error: branchSwitched(project, entry.git?.branch ?? null, here) };
		}
		// What to record: the repository and branch here; none outside Git; as it was when Git can't be asked.
		const recorded: RegistryGit | undefined =
			here.kind === "worktree" && here.branch !== null
				? { common_dir: here.commonDir, branch: here.branch }
				: here.kind === "none"
					? undefined
					: entry.git;
		if (entry.path === root) {
			if (sameGit(entry.git, recorded)) return unchanged(ports, entry);
			return record(ports, entry, root, recorded, null);
		}

		const old = await checkOldPath(content, entry, root);
		let state: PreviousPathState;
		if (old.kind === "moved") {
			state = old.state;
		} else if (
			old.kind === "copied" &&
			here.kind === "worktree" &&
			(await otherWorktree(git, viewOf(entry), here)) !== null
		) {
			state = "other_worktree";
		} else if (
			old.kind === "copied" &&
			(entry.checkouts ?? []).some((checkout) => checkout.path === root)
		) {
			// An attached checkout becomes the registered one, and the old path an attached checkout (ADR 0034). Its own
			// `.shipfr/` becomes the queue, so files that differ need the person's yes.
			const differs = await checkoutDifferences(ports, root, entry.path);
			// Two folders that couldn't be compared may differ: they need the same yes (ADR 0034).
			if ((differs === null || differCount(differs) > 0) && input.accept_differences !== true) {
				return { ok: false, error: checkoutDiffers(entry, root, differs) };
			}
			const checkouts = [
				...(entry.checkouts ?? []).filter((checkout) => checkout.path !== root),
				{ path: entry.path, added_at: wholeSeconds(ports.clock.now()) },
			];
			return record(ports, entry, root, recorded, "attached_checkout", checkouts);
		} else {
			return {
				ok: false,
				error: present(uid, entry, root, old.kind === "unclear" ? old.reason : null),
			};
		}
		return record(ports, entry, root, recorded, state);
	});
}

/**
 * Writes the entry's new path and Git record, if the registry still holds it as read, and answers: `relocated` when
 * the path changed (`state` says what the old path held), else `branch_accepted`.
 */
async function record(
	ports: Ports,
	entry: RegistryEntry,
	root: string,
	git: RegistryGit | undefined,
	state: PreviousPathState | null,
	/** The entry's checkouts after the move, when it moves into an attached checkout (ADR 0034). */
	checkouts?: readonly RegistryCheckout[],
): Promise<Outcome<RelocateProjectResult>> {
	const { uid } = entry;
	const decision = await ports.registry.update((current): RegistryDecision => {
		const now = current.entries.find((e) => e.uid === uid);
		if (now === undefined) return { kind: "refuse", error: notRegistered(uid, root) };
		if (now.path === root && sameGit(now.git, git)) return { kind: "keep", entry: now };
		// Only a ShipFR holding this project's lock changes its path, so this is another program's edit.
		if (now.path !== entry.path || !sameGit(now.git, entry.git)) {
			return { kind: "refuse", error: changedMeanwhile(uid, now.path, root) };
		}
		const holder = current.entries.find((e) => e.path === root && e.uid !== uid);
		if (holder !== undefined) return { kind: "refuse", error: pathRegistered(root, holder).error };
		const { git: _old, ...rest } = now;
		const moved = git === undefined ? { ...rest, path: root } : { ...rest, path: root, git };
		if (checkouts !== undefined) {
			if (!sameCheckouts(now.checkouts, entry.checkouts)) {
				return { kind: "refuse", error: changedMeanwhile(uid, now.path, root) };
			}
			return { kind: "checkouts", entry: withCheckouts(moved, checkouts), move: true };
		}
		// The new path is never also a checkout of the entry (ADR 0034: a path is in one place), even when the
		// registered folder is gone and the move is a plain one.
		const kept = (now.checkouts ?? []).filter((checkout) => checkout.path !== root);
		if (kept.length !== (now.checkouts ?? []).length) {
			return { kind: "checkouts", entry: withCheckouts(moved, kept), move: true };
		}
		return { kind: "move", entry: moved };
	});
	if (decision.kind === "refuse") return { ok: false, error: decision.error };
	if (decision.kind === "keep") return unchanged(ports, decision.entry);

	const { project, warnings } = await viewRegistered(ports, decision.entry);
	publish(ports.events, {
		kind: "project.relocated",
		origin: "shipfr",
		project: { uid: project.uid, key: project.key, path: project.path },
		issue: null,
		revision: null,
		fields: null,
	});
	const branchChanged = entry.git?.branch !== git?.branch;
	return success(
		{
			outcome: state === null ? "branch_accepted" : "relocated",
			previous_path: entry.path,
			previous_state: state,
			previous_home_branch: branchChanged ? (entry.git?.branch ?? null) : null,
			project,
		},
		warnings,
	);
}

/** `entry` with these checkouts, the key left out when there are none. */
function withCheckouts(
	entry: RegistryEntry,
	checkouts: readonly RegistryCheckout[],
): RegistryEntry {
	const { checkouts: _old, ...rest } = entry;
	return checkouts.length === 0 ? rest : { ...rest, checkouts };
}

function changedMeanwhile(uid: string, now: string, root: string): ShipfrError {
	return {
		code: "store.locked",
		message: `The registration of uid ${uid} changed while relocating it (now ${now}).`,
		hint: "Run `shipfr project relocate` again.",
		details: { uid, registered_path: now, path: root },
	};
}

function sameCheckouts(
	a: readonly RegistryCheckout[] | undefined,
	b: readonly RegistryCheckout[] | undefined,
): boolean {
	const paths = (list: readonly RegistryCheckout[] | undefined): string =>
		(list ?? []).map((checkout) => checkout.path).join("\u0000");
	return paths(a) === paths(b);
}

/** Relocating into an attached checkout whose `.shipfr/` differs, unconfirmed (ADR 0034). Nothing is written. */
function checkoutDiffers(
	entry: RegistryEntry,
	root: string,
	differs: CheckoutDifferences | null,
): ShipfrError {
	const count = differCount(differs);
	const what =
		differs === null
			? `${root}/.shipfr/ couldn't be compared with the registered checkout's (${entry.path}), so its files may differ`
			: `${count} ${count === 1 ? "file" : "files"} in ${root}/.shipfr/ ${count === 1 ? "differs" : "differ"} from the registered checkout's (${entry.path})`;
	return {
		code: "conflict.checkout_differs",
		message: `${what}: relocating here would make this checkout's files the queue. Nothing was changed.`,
		hint: "Run `shipfr project relocate --accept-differences` to make this checkout's files the queue, or bring the files in line first.",
		details: {
			uid: entry.uid,
			registered_path: entry.path,
			path: root,
			differs,
		},
	};
}

function sameGit(a: RegistryGit | undefined, b: RegistryGit | undefined): boolean {
	return a?.common_dir === b?.common_dir && a?.branch === b?.branch;
}

/** An entry as the worktree rules read it. */
function viewOf(entry: RegistryEntry): {
	uid: string;
	key: null;
	path: string;
	git: ProjectGit | null;
} {
	return {
		uid: entry.uid,
		key: null,
		path: entry.path,
		git:
			entry.git === undefined
				? null
				: { common_dir: entry.git.common_dir, home_branch: entry.git.branch },
	};
}

async function unchanged(
	ports: Ports,
	entry: RegistryEntry,
): Promise<Outcome<RelocateProjectResult>> {
	const { project, warnings } = await viewRegistered(ports, entry);
	return success(
		{
			outcome: "already_registered",
			previous_path: entry.path,
			previous_state: null,
			previous_home_branch: null,
			project,
		},
		warnings,
	);
}

function notRegistered(uid: string, root: string): ShipfrError {
	return {
		code: "project.not_registered",
		message: `The project at ${root} (uid ${uid}) is not registered, so there is nothing to relocate.`,
		hint: "Run `shipfr project add` to register it.",
		details: { uid, path: root },
	};
}

/** The old path still holds the project (a copy), or its descriptor can't be read (`reason`), so it can't be moved. */
function present(
	uid: string,
	entry: RegistryEntry,
	root: string,
	reason: string | null,
): ShipfrError {
	const details = { uid, registered_path: entry.path, path: root };
	return reason === null
		? {
				code: "conflict.project_present",
				message: `${entry.path} still holds this project (uid ${uid}), so ${root} is a copy, not a move. Nothing was changed.`,
				hint: COPY_HINT,
				details,
			}
		: {
				code: "conflict.project_present",
				message: `${entry.path}/${DESCRIPTOR_FILE} can't be read (${reason}), so ShipFR can't tell whether ${root} is a move or a copy. Nothing was changed.`,
				hint: `Fix or move aside ${entry.path}/${DESCRIPTOR_FILE}, then run \`shipfr project relocate\` again.`,
				details: { ...details, reason },
			};
}
