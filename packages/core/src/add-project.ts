import {
	type AddProjectInput,
	type AddProjectResult,
	type Diagnostic,
	FORMAT_VERSION,
	type ForkedFrom,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import {
	attachCheckout,
	checkoutDifferences,
	copyFound,
	forkCopy,
	placeHolder,
	settleCopyForks,
	settleForks,
} from "./copies.ts";
import { publish } from "./events.ts";
import { descriptorLinkedOut, folderFailure } from "./link-out.ts";
import { failure, success } from "./outcome.ts";
import { baseName, pathsOf } from "./paths.ts";
import { checkOldPath, folderProject, movedError } from "./placement.ts";
import type {
	ContentReader,
	DescriptorField,
	Ports,
	RegistryDecision,
	RegistryEntry,
} from "./ports.ts";
import { DESCRIPTOR_FILE, markDuplicateKeys, viewProject } from "./project-view.ts";
import { checkNewFile } from "./secret-writes.ts";
import { wholeSeconds } from "./time.ts";
import { validateDescriptor } from "./validate-descriptor.ts";
import { isProjectKey, isSingleLine } from "./values.ts";
import { gitAtWork, otherWorktree } from "./worktree.ts";

/**
 * Registers a project (SHIP-16), first writing a new descriptor with `init` (SHIP-17). Without `init` the root is
 * the nearest folder at or above the path that holds `.shipfr/project.md`, like Git; with it, exactly the path.
 * Registering writes only the registry, never inside the project.
 */
export async function addProject(
	ports: Ports,
	input: AddProjectInput,
): Promise<Outcome<AddProjectResult>> {
	const { content } = ports;
	const asked = checkCopyInput(input);
	if (!asked.ok) return asked;
	const folder = await content.resolveDirectory(input.cwd, input.path ?? ".");
	if (folder === null) {
		return failure("invalid_input", `There is no folder at ${input.path ?? input.cwd}.`, {
			details: { path: input.path ?? input.cwd },
		});
	}

	if (input.init !== undefined) {
		const created = await initialize(ports, folder, input.init);
		if (!created.ok) return created;
		return registerProject(ports, folder, "initialized");
	}

	const root = await content.findProjectRoot(folder);
	if (root === null) {
		const linked = await descriptorLinkedOut<AddProjectResult>(
			content,
			folder,
			"project.not_initialized",
		);
		if (linked !== null) return linked;
		return failure("project.not_initialized", `No ${DESCRIPTOR_FILE} at or above ${folder}.`, {
			hint: "To start a new project here, run `shipfr project add --init --key KEY`.",
			details: { path: folder },
		});
	}
	// A fork a process left part-way in this folder is settled first (ADR 0034).
	await settleCopyForks(ports, root);
	return registerProject(ports, root, "registered", null, input);
}

/**
 * The copy keys of `project add` (ADR 0034): `copy` is attach or fork, never with `init`; `expected_revision` and
 * `name` go with a fork only.
 */
function checkCopyInput(input: AddProjectInput): Outcome<null> {
	const { copy } = input;
	if (copy !== undefined && copy !== "attach" && copy !== "fork") {
		return failure("invalid_input", 'copy must be "attach" or "fork".', {
			details: { field: "copy" },
		});
	}
	if (copy !== undefined && input.init !== undefined) {
		return failure("invalid_input", "A new project (init) is not a copy: give one of them.", {
			details: { field: "copy" },
		});
	}
	if (input.expected_revision !== undefined && copy !== "fork") {
		return failure("invalid_input", "expected_revision goes with a fork (copy: fork) only.", {
			details: { field: "expected_revision" },
		});
	}
	if (input.name !== undefined && copy !== "fork") {
		return failure(
			"invalid_input",
			input.init === undefined
				? "name goes with a fork (copy: fork) only."
				: "A new project's name goes in init.name.",
			{ details: { field: "name" } },
		);
	}
	// Before the copy is looked at, so a person asked attach-or-fork isn't asked for a name that can't be used.
	if (input.name !== undefined && !isSingleLine(input.name)) {
		return failure("invalid_input", "The project name must be a non-empty single line.", {
			details: { field: "name" },
		});
	}
	return success(null);
}

async function initialize(
	ports: Ports,
	folder: string,
	init: NonNullable<AddProjectInput["init"]>,
): Promise<Outcome<null>> {
	const { key } = init;
	if (!isProjectKey(key)) {
		return failure(
			"invalid_input",
			`The key "${key}" must be 2 to 10 characters: an uppercase letter, then uppercase letters or digits (such as ATL).`,
			{ details: { key } },
		);
	}
	const name = init.name ?? baseName(folder);
	if (!isSingleLine(name)) {
		return failure(
			"invalid_input",
			init.name === undefined
				? "The folder has no name to use as the project name; pass --name."
				: "The project name must be a non-empty single line.",
			{ details: { name } },
		);
	}

	const existing = await ports.content.readDescriptor(folder);
	if (existing.kind === "unreadable" && existing.link !== undefined) {
		return folderFailure(DESCRIPTOR_FILE, folder, existing);
	}
	if (existing.kind !== "missing") {
		return alreadyInitialized(folder);
	}
	const { entries } = await ports.registry.read();
	const { same } = pathsOf(ports.content);
	const holder = entries.find((entry) => same(entry.path, folder));
	if (holder !== undefined) return pathRegistered(folder, holder);

	// A secret in the key or name refuses the descriptor before it is written (ADR 0033).
	checkNewFile(ports, DESCRIPTOR_FILE, ["---", `key: ${key}`, `name: ${name}`, "---"]);
	const fields: DescriptorField[] = [
		{ key: "schema_version", value: FORMAT_VERSION, quote: false },
		{ key: "uid", value: ports.ids.uuid(), quote: true },
		{ key: "key", value: key, quote: true },
		{ key: "name", value: name, quote: true },
		{ key: "created_at", value: wholeSeconds(ports.clock.now()), quote: true },
	];
	const busy = await gitAtWork(ports.git, folder);
	if (busy !== null) return busy;
	const written = await ports.content.createDescriptor(folder, fields);
	return written === "exists" ? alreadyInitialized(folder) : success(null);
}

/**
 * Registers the project whose descriptor is at `root`, as `project add` does: refused when its UID is registered at
 * another path (unless that is another worktree of its repository) or the path holds another registration. Also used
 * by `project create` (ADR 0016).
 */
export async function registerProject(
	ports: Ports,
	root: string,
	outcome: "registered" | "initialized",
	/** Who registers it, named in the `project.added` event (`project create`'s actor, SHIP-299.3); null for none. */
	actor: string | null = null,
	/** `project add`'s answer for a copy (ADR 0034): attach it, or fork it; none from `project create`. */
	copy: Pick<AddProjectInput, "copy" | "expected_revision" | "name"> = {},
): Promise<Outcome<AddProjectResult>> {
	const { content, registry } = ports;
	const checked = await registrableDescriptor(content, root, "registered");
	if (!checked.ok) return checked;
	const uid = checked.value;
	// Machine paths compare by the system's rules (ADR 0036, call 7): on Windows `\\localhost\C$\…` is `C:\…`.
	const { same } = pathsOf(content);

	const here = await ports.git.inspect(root);
	// The same project registered at another path: another worktree of its repository uses that registration (ADR
	// 0008); an attached checkout is already one (ADR 0034); otherwise say whether it moved here (relocate), or ask
	// whether this copy is another checkout or a fork.
	const elsewhere = (await registry.read()).entries.find(
		(e) => e.uid === uid && !same(e.path, root),
	);
	if (elsewhere !== undefined) {
		if (here.kind === "worktree") {
			const view = await viewRegistered(ports, elsewhere);
			if ((await otherWorktree(ports.git, view.project, here)) !== null) {
				if (copy.copy !== undefined) return notACopy(root, "worktree");
				return {
					ok: true,
					value: { outcome: "already_registered", project: view.project },
					warnings: view.warnings,
					worktree: here.root,
				};
			}
		}
		if ((elsewhere.checkouts ?? []).some((checkout) => same(checkout.path, root))) {
			if (copy.copy === "fork") return notACopy(root, "attached");
			const view = await viewRegistered(ports, elsewhere);
			return {
				ok: true,
				value: { outcome: "already_registered", project: view.project, checkout: root },
				warnings: view.warnings,
				checkout: root,
			};
		}
		const project = (await folderProject(content, root)) ?? { uid, key: null };
		const old = await checkOldPath(content, elsewhere, root);
		if (old.kind !== "copied") {
			if (copy.copy !== undefined) return notACopy(root, "moved");
			return { ok: false, error: movedError(project, elsewhere, root, old) };
		}
		if (copy.copy === "attach") {
			const attached = await attachCheckout(ports, elsewhere, root);
			return attached.ok ? { ...attached, checkout: root } : attached;
		}
		// A fork names the revision it was asked about; without one, the answer gives it (`--fork` reads it first).
		if (copy.copy === "fork" && copy.expected_revision !== undefined) {
			return forkCopy(ports, project, root, copy, (forked) =>
				add(ports, root, null, "forked", actor, forked),
			);
		}
		const bytes = await content.readDescriptorBytes(root);
		const differs = await checkoutDifferences(ports, root, elsewhere.path);
		return {
			ok: false,
			error: copyFound(project, elsewhere, root, bytes === null ? "" : revisionOf(bytes), differs),
		};
	}
	if (copy.copy !== undefined) return notACopy(root, "none");
	const added = await add(ports, root, uid, outcome, actor, null);
	// A fork killed after its descriptor was written is registered now, and its entry settled (ADR 0034).
	if (added.ok && added.value.outcome !== "already_registered") await settleForks(ports, uid, root);
	return added;
}

/** `copy` given for a folder that isn't a copy of a project registered here (ADR 0034): `invalid_input`. */
function notACopy<T>(root: string, why: "worktree" | "attached" | "moved" | "none"): Outcome<T> {
	const message = {
		worktree: `${root} is another Git worktree of the registered project's repository, which shares its queue (ADR 0008): it is not a copy to attach or fork.`,
		attached: `${root} is attached as another checkout of its project: detach it first (\`shipfr project detach\`), then fork it.`,
		moved: `${root} holds a project registered at another path that no longer holds it, so this is a move, not a copy.`,
		none: `${root} is not a copy of a project registered at another path, so there is nothing to attach or fork.`,
	}[why];
	const hint =
		why === "moved"
			? "Run `shipfr project relocate` in this folder."
			: why === "none"
				? "Run `shipfr project add` without --attach or --fork."
				: null;
	return failure("invalid_input", `${message} Nothing was changed.`, {
		...(hint === null ? {} : { hint }),
		details: { field: "copy", path: root, reason: why },
	});
}

/** Registers the project at `root` (its descriptor's UID read again when `uid` is null, after a fork wrote it). */
async function add(
	ports: Ports,
	root: string,
	given: string | null,
	outcome: "registered" | "initialized" | "forked",
	actor: string | null,
	forked: ForkedFrom | null,
): Promise<Outcome<AddProjectResult>> {
	const { registry, clock } = ports;
	const paths = pathsOf(ports.content);
	let uid = given;
	if (uid === null) {
		const checked = await registrableDescriptor(ports.content, root, "registered");
		if (!checked.ok) return checked;
		uid = checked.value;
	}
	const here = await ports.git.inspect(root);
	// The home branch is the one checked out now (ADR 0008); none outside Git, on a detached HEAD, or without Git.
	const git =
		here.kind === "worktree" && here.branch !== null
			? { common_dir: here.commonDir, branch: here.branch }
			: undefined;
	const added_at = wholeSeconds(clock.now());
	const entry: RegistryEntry =
		git === undefined ? { uid, path: root, added_at } : { uid, path: root, added_at, git };
	const decision = await registry.update((current): RegistryDecision => {
		const same = current.entries.find((e) => e.uid === uid);
		if (same !== undefined && paths.same(same.path, root)) return { kind: "keep", entry: same };
		// Registered elsewhere since the check above, by another process: the same refusal, without the old-path check.
		if (same !== undefined) {
			return {
				kind: "refuse",
				error: movedError({ uid, key: null }, same, root, { kind: "moved", state: "missing" }),
			};
		}
		const holder = current.entries.find((e) => paths.same(e.path, root));
		if (holder !== undefined) return { kind: "refuse", error: pathRegistered(root, holder).error };
		// An attached checkout of another project is in the registry already (ADR 0034).
		const attached = placeHolder(
			current.entries.filter((e) => (e.checkouts ?? []).some((c) => paths.same(c.path, root))),
			root,
			paths,
		);
		if (attached !== null) return { kind: "refuse", error: attached };
		return { kind: "add", entry };
	});
	if (decision.kind === "refuse") return { ok: false, error: decision.error };

	const { project, warnings } = await viewRegistered(ports, decision.entry);
	if (decision.kind !== "keep") {
		publish(ports.events, {
			kind: "project.added",
			origin: "shipfr",
			project: { uid: project.uid, key: project.key, path: project.path },
			issue: null,
			revision: project.descriptor.revision,
			fields: null,
			...(actor === null ? {} : { actor }),
			...(forked === null || project.forked_from === undefined
				? {}
				: { forked_from: project.forked_from }),
		});
	}
	return success(
		{
			outcome: decision.kind === "keep" ? "already_registered" : outcome,
			project,
			...(forked === null ? {} : { forked_from: forked }),
		},
		warnings,
	);
}

/**
 * Reads the descriptor at `root` for registering it (or relocating to it) and returns its UID: it must be valid by
 * v1 rules. A newer schema passes, read-only, with its schema.unsupported warning shown later: only the registry is
 * written, and the project is shown as far as v1 allows and never written (ADR 0001). Errors in the keys v1 can read
 * refuse it.
 */
export async function registrableDescriptor(
	content: ContentReader,
	root: string,
	done: "registered" | "relocated",
): Promise<Outcome<string>> {
	const read = await content.readDescriptor(root);
	if (read.kind !== "read") {
		if (read.kind === "unreadable" && read.link !== undefined) {
			return folderFailure(DESCRIPTOR_FILE, root, read);
		}
		return failure("io.failure", `${DESCRIPTOR_FILE} at ${root} can't be read.`, {
			details: { path: root, ...(read.kind === "unreadable" ? { reason: read.message } : {}) },
		});
	}
	const { source } = read;
	const validation = source.ok ? validateDescriptor(source) : null;
	const diagnostics = validation?.diagnostics ?? (source.ok ? [] : source.diagnostics);
	if (!source.ok || diagnostics.some((d) => d.severity === "error")) {
		const again = done === "registered" ? "shipfr project add" : "shipfr project relocate";
		return failure(
			"validation.failed",
			`${DESCRIPTOR_FILE} at ${root} is not a valid v1 descriptor, so it was not ${done}. Nothing was changed.`,
			{
				hint: `Fix the problems listed, then run \`${again}\` again.`,
				details: { path: root, diagnostics },
			},
		);
	}
	return success(source.data.uid as string);
}

/** A registered project as shown after a registry write, with the duplicate-key and other warnings it carries. */
export async function viewRegistered(
	ports: Pick<Ports, "content" | "registry">,
	entry: RegistryEntry,
): Promise<{ project: ProjectDetail; warnings: Diagnostic[] }> {
	const { content, registry } = ports;
	const { entries } = await registry.read();
	const others = await Promise.all(
		entries.filter((e) => e.uid !== entry.uid).map((e) => viewProject(content, e)),
	);
	const project = await viewProject(content, entry);
	const [marked] = markDuplicateKeys([project, ...others]) as [ProjectDetail];
	return { project: marked, warnings: marked.diagnostics.filter((d) => d.severity === "warning") };
}

function alreadyInitialized<T>(folder: string): Outcome<T> {
	return failure("project.already_initialized", `${folder} already has a ${DESCRIPTOR_FILE}.`, {
		hint: "Run `shipfr project add` without --init to register it.",
		details: { path: folder },
	});
}

export function pathRegistered(
	folder: string,
	holder: RegistryEntry,
): Extract<Outcome<never>, { ok: false }> {
	return {
		ok: false,
		error: {
			code: "conflict.path_registered",
			message: `${folder} is registered to another project (uid ${holder.uid}), whose descriptor is no longer there.`,
			hint: "Removing a registration comes later; until then, edit config.json in the data folder (`shipfr workspace` shows it).",
			details: { path: folder, registered_uid: holder.uid },
		},
	};
}
