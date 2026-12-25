import type {
	BindingChange,
	BindingResult,
	BindRepositoryInput,
	Outcome,
	ProjectDetail,
	ProjectRepository,
	UnbindRepositoryInput,
} from "@shipfr/contracts";
import { checkPathForm } from "./doc-paths.ts";
import { publish } from "./events.ts";
import { refOf } from "./issues.ts";
import { interrupted, isDescriptorWrite, journaledWrite } from "./journal.ts";
import { failure, success } from "./outcome.ts";
import { baseName, pathsOf } from "./paths.ts";
import {
	type DescriptorListEdit,
	type GitRead,
	type InterruptedWrite,
	PortFailure,
	type Ports,
	type RegistryBinding,
	type RegistryDecision,
} from "./ports.ts";
import { DESCRIPTOR_FILE, entryOf, viewProject } from "./project-view.ts";
import {
	isRepositoryKey,
	normalizeRemote,
	type RepositoryItem,
	repositoryKeyFor,
} from "./repositories.ts";
import { withGate } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

// `project bind` and `project unbind` (ADR 0016): the descriptor's `repositories` item (the shared half), under the
// project lock with the branch gate and the write journal, then this machine's half in the registry, under the
// registry lock taken inside the project lock (the order `project relocate` uses).

const KEY_HINT =
	"Pass a key with `--key`: 2 to 32 lowercase letters, digits and hyphens, starting with a letter.";
/** An unbind takes the key as its argument and has no `--key`. */
const UNBIND_HINT =
	"Run `shipfr project unbind <key>` with the repository's key, as `shipfr project show` shows it.";

/** What a bind decided before it takes the lock: the item, and where the repository is on this machine. */
interface Planned {
	readonly item: RepositoryItem;
	readonly local: RegistryBinding;
}

/**
 * Binds the repository holding `input.path` to `project` (resolved by the caller from `--project` or the folder).
 * `projects` are every registered project as read for the resolution, to refuse a repository and `path_base` another
 * binding has, or one inside a registered project's folder.
 */
export async function bindRepository(
	ports: Ports,
	project: ProjectDetail,
	projects: readonly ProjectDetail[],
	input: BindRepositoryInput,
	here: Extract<GitRead, { kind: "worktree" }>,
): Promise<Outcome<BindingResult>> {
	const planned = await plan(ports, input, here);
	if (!planned.ok) return planned;
	const { item, local } = planned.value;
	const shown = (p: ProjectDetail): string => p.key ?? p.path;
	const paths = pathsOf(ports.content);
	const base = item.path_base === null ? here.root : paths.join(here.root, item.path_base);

	const inside = projects.find((p) => paths.inside(p.path, base));
	if (inside !== undefined) {
		return taken(
			`${base} is inside the project folder of ${shown(inside)}, whose own descriptor always decides there, so it can't be bound.`,
			"inside_project",
			inside,
			"Bind a folder outside it with `--path-base`, or work on that project there.",
		);
	}
	// A path is in one place in the registry (ADR 0034): an attached checkout isn't bound too.
	const attached = (await ports.registry.read()).entries.find((e) =>
		(e.checkouts ?? []).some((checkout) => checkout.path === local.path),
	);
	if (attached !== undefined) {
		return failure(
			"conflict.path_registered",
			`${local.path} is attached as a checkout of the project uid ${attached.uid}, so it can't be bound too. Nothing was changed.`,
			{
				hint: `Run \`shipfr project detach ${local.path}\` first if it should be bound instead.`,
				details: { path: local.path, registered_uid: attached.uid },
			},
		);
	}
	for (const other of projects) {
		for (const repository of other.repositories ?? []) {
			if (repository.local?.common_dir !== local.common_dir) continue;
			if (repository.path_base !== item.path_base) continue;
			if (other.uid === project.uid && repository.key === item.key) continue;
			return taken(
				`This repository${item.path_base === null ? "" : `'s ${item.path_base}`} is already bound here by ${shown(other)} as \`${repository.key}\`.`,
				"repository",
				other,
				other.uid === project.uid
					? `It is bound already; to rename it, run \`shipfr project unbind ${repository.key}\` first.`
					: `A folder reaches one project: unbind it there first (\`shipfr project unbind ${repository.key} --project ${shown(other)}\`), or bind another --path-base.`,
			);
		}
	}

	return withGate(ports, project, async (check) => {
		const current = await viewProject(ports.content, entryOf(project));
		const readable = checkProjectWritable(current);
		if (!readable.ok) return readable;
		const listed = (current.repositories ?? []).find((r) => r.key === item.key);
		if (
			listed !== undefined &&
			(listed.remote !== item.remote || listed.path_base !== item.path_base)
		) {
			return taken(
				`${shown(current)} already lists the repository \`${item.key}\` with ${describe(listed)}, not ${describe(item)}.`,
				"key",
				current,
				"Pass another key with `--key`, or bind with the remote and --path-base the descriptor lists.",
			);
		}
		let previous = current.descriptor.revision;
		let revision = previous;
		const shared = listed === undefined;
		if (shared) {
			const gate = await check(current);
			if (!gate.ok) return gate;
			const written = await writeDescriptor(ports, current, "project.bind", {
				key: "repositories",
				append: itemData(item),
			});
			if (!written.ok) return written;
			previous = written.value.previous;
			revision = written.value.revision;
		}
		const recorded = await setLocal(ports, current.uid, item.key, local);
		const change: BindingChange = shared ? "bound" : recorded ? "bound_here" : "unchanged";
		const after = await viewProject(ports.content, {
			...entryOf(current),
			bindings: withBinding(entryOf(current).bindings ?? [], local),
		});
		return success({
			project: refOf(after),
			change,
			repository: { ...item, local: { common_dir: local.common_dir, path: local.path } },
			previous_revision: previous,
			revision,
		});
	});
}

/**
 * Removes the binding `key` of `project`: the descriptor's item and this machine's half, or with `local` only this
 * machine's (also a stale one, whose key the descriptor no longer lists).
 */
export async function unbindRepository(
	ports: Ports,
	project: ProjectDetail,
	input: Omit<UnbindRepositoryInput, "cwd" | "project">,
): Promise<Outcome<BindingResult>> {
	const { key } = input;
	if (typeof key !== "string" || !isRepositoryKey(key)) {
		return invalid(`${JSON.stringify(key)} is not a repository key.`, "key", {
			hint: UNBIND_HINT,
			key,
		});
	}
	const local = input.local === true;
	return withGate(ports, project, async (check) => {
		const entry = (await ports.registry.read()).entries.find((e) => e.uid === project.uid);
		const binding = entry?.bindings?.find((b) => b.key === key);
		const current = await viewProject(ports.content, entry ?? entryOf(project));
		const listed = (current.repositories ?? []).find((r) => r.key === key);
		if (
			(local && binding === undefined) ||
			(!local && listed === undefined && binding === undefined)
		) {
			const keys = [
				...new Set([
					...(current.repositories ?? []).map((r) => r.key),
					...(entry?.bindings ?? []).map((b) => b.key),
				]),
			];
			return failure(
				"not_found.binding",
				local
					? `This machine has no binding \`${key}\` of ${current.key ?? current.path}.`
					: `${current.key ?? current.path} has no repository \`${key}\`.`,
				{
					hint:
						keys.length === 0
							? "It binds no repository."
							: `Its repositories are ${keys.map((k) => `\`${k}\``).join(", ")}.`,
					details: { key, repositories: keys },
				},
			);
		}
		let previous = current.descriptor.revision;
		let revision = previous;
		if (!local && listed !== undefined) {
			const writable = checkProjectWritable(current);
			if (!writable.ok) return writable;
			const gate = await check(current);
			if (!gate.ok) return gate;
			const read = await ports.content.readDescriptor(current.path);
			const list =
				read.kind === "read" && read.source.ok ? read.source.data.repositories : undefined;
			const items: readonly unknown[] = Array.isArray(list) ? list : [];
			const index = items.findIndex(
				(raw) =>
					typeof raw === "object" && raw !== null && (raw as Record<string, unknown>).key === key,
			);
			if (index !== -1) {
				const written = await writeDescriptor(ports, current, "project.unbind", {
					key: "repositories",
					removeAt: index,
				});
				if (!written.ok) return written;
				previous = written.value.previous;
				revision = written.value.revision;
			}
		}
		if (binding !== undefined) await setLocal(ports, current.uid, key, null);
		const repository: ProjectRepository = listed ?? {
			key,
			remote: null,
			path_base: null,
			local: binding === undefined ? null : { common_dir: binding.common_dir, path: binding.path },
		};
		return success({
			project: refOf(current),
			change: local ? "unbound_here" : "unbound",
			repository,
			previous_revision: previous,
			revision,
		});
	});
}

/** The item and the local half a bind asks for, from its input and what Git says; or why it can't be made. */
async function plan(
	ports: Ports,
	input: BindRepositoryInput,
	here: Extract<GitRead, { kind: "worktree" }>,
): Promise<Outcome<Planned>> {
	if (input.remote !== undefined && input.no_remote === true) {
		return invalid("Pass --remote or --no-remote, not both.", "remote", {});
	}
	let remote: string | null = null;
	if (input.remote !== undefined) {
		remote = normalizeRemote(input.remote);
		if (remote === null) {
			return invalid(
				`${JSON.stringify(input.remote)} is not a remote ShipFR can record.`,
				"remote",
				{
					hint: "Give the remote's URL, such as git@github.com:example/atlas.git or https://github.com/example/atlas, or pass --no-remote.",
					remote: input.remote,
				},
			);
		}
	} else if (input.no_remote !== true) {
		const origin = await ports.git.origin(here.root);
		remote = origin === null ? null : normalizeRemote(origin);
	}

	let pathBase: string | null = null;
	if (input.path_base !== undefined) {
		const form = checkPathForm(input.path_base.replace(/\/+$/, ""), { root: true });
		if (!form.ok) {
			return invalid(
				`${JSON.stringify(input.path_base)} can't be a path_base: ${form.why}.`,
				"path_base",
				{
					hint: "Give a folder relative to the repository's root, with `/` between folders.",
					path_base: input.path_base,
				},
			);
		}
		if (form.path !== ".") {
			const folder = await ports.content.resolveDirectory(here.root, form.path);
			const paths = pathsOf(ports.content);
			if (folder === null || !paths.same(folder, paths.join(here.root, form.path))) {
				return invalid(
					`${form.path} is not a folder of the repository at ${here.root}.`,
					"path_base",
					{ hint: "Give a folder relative to the repository's root.", path_base: form.path },
				);
			}
			pathBase = form.path;
		}
	}

	let key: string;
	if (input.key !== undefined) {
		if (!isRepositoryKey(input.key)) {
			return invalid(`${JSON.stringify(input.key)} is not a repository key.`, "key", {
				hint: KEY_HINT,
				key: input.key,
			});
		}
		key = input.key;
	} else {
		const name = remote === null ? baseName(here.root) : (remote.split("/").at(-1) ?? "");
		const derived = repositoryKeyFor(name);
		if (derived === null) {
			return invalid(`No repository key can be made from ${JSON.stringify(name)}.`, "key", {
				hint: KEY_HINT,
			});
		}
		key = derived;
	}
	return success({
		item: { key, remote, path_base: pathBase },
		local: { key, common_dir: here.commonDir, path: here.root },
	});
}

/** Writes this machine's half of `key` (null removes it); true when the registry changed. */
async function setLocal(
	ports: Ports,
	uid: string,
	key: string,
	binding: RegistryBinding | null,
): Promise<boolean> {
	const decision = await ports.registry.update((current): RegistryDecision => {
		const now = current.entries.find((e) => e.uid === uid);
		if (now === undefined) {
			return {
				kind: "refuse",
				error: {
					code: "not_found.project",
					message: `The project ${uid} was unregistered meanwhile.`,
					details: { uid },
				},
			};
		}
		// A path is in one place in the registry (ADR 0034): never both a binding and an attached checkout.
		if (binding !== null) {
			const attached = current.entries.find((e) =>
				(e.checkouts ?? []).some((checkout) => checkout.path === binding.path),
			);
			if (attached !== undefined) {
				return {
					kind: "refuse",
					error: {
						code: "conflict.path_registered",
						message: `${binding.path} is attached as a checkout of the project uid ${attached.uid}, so it can't be bound too. Nothing was changed.`,
						hint: `Run \`shipfr project detach ${binding.path}\` first if it should be bound instead.`,
						details: { path: binding.path, registered_uid: attached.uid },
					},
				};
			}
		}
		const bindings = now.bindings ?? [];
		const same = bindings.find((b) => b.key === key);
		if (binding === null) {
			if (same === undefined) return { kind: "keep", entry: now };
			return { kind: "bind", entry: { ...now, bindings: bindings.filter((b) => b.key !== key) } };
		}
		if (same?.common_dir === binding.common_dir && same.path === binding.path) {
			return { kind: "keep", entry: now };
		}
		return { kind: "bind", entry: { ...now, bindings: withBinding(bindings, binding) } };
	});
	if (decision.kind === "refuse") throw new PortFailure(decision.error);
	return decision.kind === "bind";
}

/** The bindings with `binding` added, or put in place of the one with its key. */
function withBinding(
	bindings: readonly RegistryBinding[],
	binding: RegistryBinding,
): RegistryBinding[] {
	return bindings.some((b) => b.key === binding.key)
		? bindings.map((b) => (b.key === binding.key ? binding : b))
		: [...bindings, binding];
}

/**
 * One journaled, revision-checked whole-item edit of the descriptor's `repositories`, under the project lock the
 * caller holds. A blocked bind or unbind entry is dropped (the command reads the file as it is now and decides again);
 * any other blocked descriptor write is reported as it is for a mount.
 */
async function writeDescriptor(
	ports: Ports,
	project: ProjectDetail,
	operation: "project.bind" | "project.unbind",
	edit: Omit<DescriptorListEdit, "expectedRevision">,
): Promise<Outcome<{ previous: string; revision: string }>> {
	return journaledWrite(ports, project, operation, null, async (session) => {
		const current = await viewProject(ports.content, entryOf(project));
		const writable = checkProjectWritable(current);
		if (!writable.ok) return writable;
		const revision = current.descriptor.revision;
		const shown = current.key ?? current.path;
		if (revision === null) {
			return failure("not_found.project", `${DESCRIPTOR_FILE} at ${current.path} can't be read.`, {
				details: { uid: current.uid, path: current.path },
			});
		}
		for (const block of session.blocked.filter((entry) => isDescriptorWrite(entry))) {
			if (block.operation !== "project.bind" && block.operation !== "project.unbind") {
				return interrupted(shown, DESCRIPTOR_FILE, revision, block as InterruptedWrite);
			}
			await ports.runtime.dropWrite(block.id);
		}
		const write = await ports.content.editDescriptorList(
			current.path,
			{ ...edit, expectedRevision: revision },
			session.attempt({ issueUid: null, issueId: null, expectedRevision: revision }),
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
					fields: ["repositories"],
				});
				return success({ previous: revision, revision: write.revision });
			case "stale":
				return failure(
					"conflict.stale_revision",
					`${DESCRIPTOR_FILE} of ${shown} changed while ShipFR was editing it. Nothing was written.`,
					{
						hint: "Run the command again.",
						details: {
							file: DESCRIPTOR_FILE,
							expected_revision: revision,
							current_revision: write.currentRevision,
						},
					},
				);
			case "missing":
				return failure(
					"not_found.project",
					`${DESCRIPTOR_FILE} of ${shown} was removed while ShipFR was editing it.`,
					{ details: { uid: current.uid, path: current.path } },
				);
			case "refused":
				return failure(
					"edit.refused",
					`\`repositories\` in ${DESCRIPTOR_FILE} of ${shown} is written in a way ShipFR can't change item by item, so it was not edited.`,
					{
						hint: "Edit the descriptor by hand; the problem below says what stops ShipFR.",
						details: { file: DESCRIPTOR_FILE, diagnostics: write.diagnostics },
					},
				);
		}
	});
}

/** The descriptor item's entries, in the order ADR 0016 lists them; a null value is left out. */
function itemData(item: RepositoryItem): Record<string, string> {
	return {
		key: item.key,
		...(item.remote === null ? {} : { remote: item.remote }),
		...(item.path_base === null ? {} : { path_base: item.path_base }),
	};
}

function describe(item: Pick<RepositoryItem, "remote" | "path_base">): string {
	return `${item.remote ?? "no remote"} and ${item.path_base ?? "the whole repository"}`;
}

function taken<T>(
	message: string,
	reason: "repository" | "key" | "inside_project",
	holder: ProjectDetail,
	hint: string,
): Outcome<T> {
	return failure("conflict.binding_taken", message, {
		hint,
		details: {
			reason,
			project: { uid: holder.uid, key: holder.key, name: holder.name, path: holder.path },
		},
	});
}

function invalid<T>(
	message: string,
	reason: string,
	{ hint, ...details }: { readonly hint?: string } & Readonly<Record<string, unknown>>,
): Outcome<T> {
	return failure("invalid_input", message, {
		...(hint === undefined ? {} : { hint }),
		details: { reason, ...details },
	});
}
