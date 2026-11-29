import {
	type AddProjectInput,
	type AddProjectResult,
	type Diagnostic,
	FORMAT_VERSION,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { failure, success } from "./outcome.ts";
import { baseName } from "./paths.ts";
import type { DescriptorField, Ports, RegistryDecision, RegistryEntry } from "./ports.ts";
import { DESCRIPTOR_FILE, markDuplicateKeys, viewProject } from "./project-view.ts";
import { validateDescriptor } from "./validate-descriptor.ts";
import { isProjectKey, isSingleLine } from "./values.ts";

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
		return register(ports, folder, "initialized");
	}

	const root = await content.findProjectRoot(folder);
	if (root === null) {
		return failure("project.not_initialized", `No ${DESCRIPTOR_FILE} at or above ${folder}.`, {
			hint: "To start a new project here, run `shipfr project add --init --key KEY`.",
			details: { path: folder },
		});
	}
	return register(ports, root, "registered");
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

async function register(
	ports: Ports,
	root: string,
	outcome: "registered" | "initialized",
): Promise<Outcome<AddProjectResult>> {
	const { content, registry, clock } = ports;
	const read = await content.readDescriptor(root);
	if (read.kind !== "read") {
		return failure("io.failure", `${DESCRIPTOR_FILE} at ${root} can't be read.`, {
			details: { path: root, ...(read.kind === "unreadable" ? { reason: read.message } : {}) },
		});
	}
	const { source } = read;
	const validation = source.ok ? validateDescriptor(source) : null;
	const diagnostics = validation?.diagnostics ?? (source.ok ? [] : source.diagnostics);
	if (validation?.newerSchema === true) {
		return failure(
			"schema.unsupported",
			`${DESCRIPTOR_FILE} at ${root} uses a newer schema than this ShipFR supports, so it was not registered.`,
			{ hint: "Upgrade ShipFR to work with this project.", details: { path: root, diagnostics } },
		);
	}
	if (!source.ok || diagnostics.some((d) => d.severity === "error")) {
		return failure(
			"validation.failed",
			`${DESCRIPTOR_FILE} at ${root} is not a valid v1 descriptor, so it was not registered. Nothing was changed.`,
			{
				hint: "Fix the problems listed, then run `shipfr project add` again.",
				details: { path: root, diagnostics },
			},
		);
	}

	const uid = source.data.uid as string;
	const entry: RegistryEntry = { uid, path: root, added_at: wholeSeconds(clock.now()) };
	const decision = await registry.update((current): RegistryDecision => {
		const same = current.entries.find((e) => e.uid === uid);
		if (same !== undefined && same.path === root) return { kind: "keep", entry: same };
		if (same !== undefined) {
			return {
				kind: "refuse",
				error: {
					code: "conflict.project_moved",
					message: `This project (uid ${uid}) is already registered at ${same.path}.`,
					hint: "A copy or a moved checkout of a registered project can't be registered twice yet; relocation comes later (SHIP-19).",
					details: { uid, registered_path: same.path, path: root },
				},
			};
		}
		const holder = current.entries.find((e) => e.path === root);
		if (holder !== undefined) return { kind: "refuse", error: pathRegistered(root, holder).error };
		return { kind: "add", entry };
	});
	if (decision.kind === "refuse") return { ok: false, error: decision.error };

	const { entries } = await registry.read();
	const others = await Promise.all(
		entries.filter((e) => e.uid !== uid).map((e) => viewProject(content, e)),
	);
	const project = await viewProject(content, decision.entry);
	const [marked] = markDuplicateKeys([project, ...others]) as [ProjectDetail];
	const warnings: Diagnostic[] = marked.diagnostics.filter((d) => d.severity === "warning");
	return success(
		{ outcome: decision.kind === "keep" ? "already_registered" : outcome, project: marked },
		warnings,
	);
}

function alreadyInitialized<T>(folder: string): Outcome<T> {
	return failure("project.already_initialized", `${folder} already has a ${DESCRIPTOR_FILE}.`, {
		hint: "Run `shipfr project add` without --init to register it.",
		details: { path: folder },
	});
}

function pathRegistered(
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

/** ShipFR writes timestamps in whole seconds (ADR 0001). */
function wholeSeconds(date: Date): string {
	return `${date.toISOString().slice(0, 19)}Z`;
}
