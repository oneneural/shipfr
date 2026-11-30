import type {
	Outcome,
	RelocateProjectInput,
	RelocateProjectResult,
	ShipfrError,
} from "@shipfr/contracts";
import { pathRegistered, registrableDescriptor, viewRegistered } from "./add-project.ts";
import { publish } from "./events.ts";
import { failure, success } from "./outcome.ts";
import { checkOldPath } from "./placement.ts";
import type { Ports, RegistryDecision, RegistryEntry } from "./ports.ts";
import { DESCRIPTOR_FILE } from "./project-view.ts";

/**
 * Points a registered project at the folder it now lives in (SHIP-19). The project is the one whose descriptor is at
 * or above the path; its UID picks the registry entry. Only that entry's path changes, so the UID, key, issues and
 * project lock (keyed by UID) carry over. Writes only the registry, never a project file (ADR 0001).
 *
 * Refused, with nothing written, unless the old path shows the project left it: no descriptor there, another
 * project's, or the old path now leads here.
 */
export async function relocateProject(
	ports: Ports,
	input: RelocateProjectInput,
): Promise<Outcome<RelocateProjectResult>> {
	const { content, registry, locks } = ports;
	const folder = await content.resolveDirectory(input.cwd, input.path ?? ".");
	if (folder === null) {
		return failure("invalid_input", `There is no folder at ${input.path ?? input.cwd}.`, {
			details: { path: input.path ?? input.cwd },
		});
	}
	const root = await content.findProjectRoot(folder);
	if (root === null) {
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
		if (entry.path === root) return unchanged(ports, entry);

		const old = await checkOldPath(content, entry, root);
		if (old.kind !== "moved") {
			return {
				ok: false,
				error: present(uid, entry, root, old.kind === "unclear" ? old.reason : null),
			};
		}

		const decision = await registry.update((current): RegistryDecision => {
			const now = current.entries.find((e) => e.uid === uid);
			if (now === undefined) return { kind: "refuse", error: notRegistered(uid, root) };
			if (now.path === root) return { kind: "keep", entry: now };
			// Only a ShipFR holding this project's lock changes its path, so this is another program's edit.
			if (now.path !== entry.path) {
				return {
					kind: "refuse",
					error: {
						code: "store.locked",
						message: `The registration of uid ${uid} changed while relocating it (now ${now.path}).`,
						hint: "Run `shipfr project relocate` again.",
						details: { uid, registered_path: now.path, path: root },
					},
				};
			}
			const holder = current.entries.find((e) => e.path === root && e.uid !== uid);
			if (holder !== undefined)
				return { kind: "refuse", error: pathRegistered(root, holder).error };
			return { kind: "move", entry: { ...now, path: root } };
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
		return success(
			{ outcome: "relocated", previous_path: entry.path, previous_state: old.state, project },
			warnings,
		);
	});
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
				hint: `ShipFR works with one checkout per project for now: keep working in ${entry.path}, or remove one of the two folders, then run \`shipfr project relocate\` in the one you keep.`,
				details,
			}
		: {
				code: "conflict.project_present",
				message: `${entry.path}/${DESCRIPTOR_FILE} can't be read (${reason}), so ShipFR can't tell whether ${root} is a move or a copy. Nothing was changed.`,
				hint: `Fix or move aside ${entry.path}/${DESCRIPTOR_FILE}, then run \`shipfr project relocate\` again.`,
				details: { ...details, reason },
			};
}
