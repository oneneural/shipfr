import {
	type AddProjectInput,
	type AddProjectResult,
	type Diagnostic,
	FORMAT_VERSION,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { publish } from "./events.ts";
import { failure, success } from "./outcome.ts";
import { baseName } from "./paths.ts";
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
import { otherWorktree } from "./worktree.ts";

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
		return failure("project.not_initialized", `No ${DESCRIPTOR_FILE} at or above ${folder}.`, {
			hint: "To start a new project here, run `shipfr project add --init --key KEY`.",
			details: { path: folder },
		});
	}
	return registerProject(ports, root, "registered");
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
	if (existing.kind !== "missing") {
		return alreadyInitialized(folder);
	}
	const { entries } = await ports.registry.read();
	const holder = entries.find((entry) => entry.path === folder);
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
): Promise<Outcome<AddProjectResult>> {
	const { content, registry, clock } = ports;
	const checked = await registrableDescriptor(content, root, "registered");
	if (!checked.ok) return checked;
	const uid = checked.value;

	const here = await ports.git.inspect(root);
	// The same project registered at another path: another worktree of its repository uses that registration (ADR
	// 0008); otherwise say whether it moved here (relocate) or this is a copy.
	const elsewhere = (await registry.read()).entries.find((e) => e.uid === uid && e.path !== root);
	if (elsewhere !== undefined) {
		if (here.kind === "worktree") {
			const view = await viewRegistered(ports, elsewhere);
			if ((await otherWorktree(ports.git, view.project, here)) !== null) {
				return {
					ok: true,
					value: { outcome: "already_registered", project: view.project },
					warnings: view.warnings,
					worktree: here.root,
				};
			}
		}
		const project = (await folderProject(content, root)) ?? { uid, key: null };
		const old = await checkOldPath(content, elsewhere, root);
		return { ok: false, error: movedError(project, elsewhere, root, old) };
	}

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
		if (same !== undefined && same.path === root) return { kind: "keep", entry: same };
		// Registered elsewhere since the check above, by another process: the same refusal, without the old-path check.
		if (same !== undefined) {
			return {
				kind: "refuse",
				error: movedError({ uid, key: null }, same, root, { kind: "moved", state: "missing" }),
			};
		}
		const holder = current.entries.find((e) => e.path === root);
		if (holder !== undefined) return { kind: "refuse", error: pathRegistered(root, holder).error };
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
		});
	}
	return success(
		{ outcome: decision.kind === "keep" ? "already_registered" : outcome, project },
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
