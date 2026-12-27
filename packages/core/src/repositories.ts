import type { Diagnostic, ProjectDetail, ProjectRepository } from "@shipfr/contracts";
import { withoutEnding } from "@shipfr/markdown";
import { checkPathForm } from "./doc-paths.ts";
import type { ContentReader, RegistryBinding } from "./ports.ts";

// The descriptor's `repositories` (ADR 0016): the shared half of each repository binding. Every problem is a
// warning and the item is skipped, as for `documentation` (ADR 0010), so a broken binding never stops the queue.

/** A repository item's key: 2 to 32 characters, a lowercase letter, then lowercase letters, digits and hyphens. */
const REPOSITORY_KEY = /^[a-z][a-z0-9-]{1,31}$/;

/** The keys a repository item defines; any other is kept as written and noted. */
const ITEM_KEYS = new Set(["key", "remote", "path_base"]);

/** One valid item of the descriptor's `repositories`. */
export interface RepositoryItem {
	readonly key: string;
	readonly remote: string | null;
	readonly path_base: string | null;
}

export interface Repositories {
	/** The usable items, in file order. */
	readonly items: readonly RepositoryItem[];
	/** Warnings (`repositories.invalid`) and notes (`metadata.unknown_key`): never an error. */
	readonly diagnostics: readonly Diagnostic[];
}

export function isRepositoryKey(value: string): boolean {
	return REPOSITORY_KEY.test(value);
}

/**
 * Reads the descriptor's `repositories` value. Skipped with a `repositories.invalid` warning: a value that is not a
 * list, an item that is not a mapping, a missing or malformed `key`, a `remote` that is not normalized, a refused
 * `path_base`, a key an earlier item uses. Missing or null means none.
 */
export function readRepositories(value: unknown, line: number | undefined): Repositories {
	const diagnostics: Diagnostic[] = [];
	const at = line === undefined ? { key: "repositories" } : { key: "repositories", line };
	const warn = (message: string): void => {
		diagnostics.push({ code: "repositories.invalid", severity: "warning", message, ...at });
	};
	if (value === undefined || value === null) return { items: [], diagnostics };
	if (!Array.isArray(value)) {
		warn("`repositories` is not a list of repositories, so nothing is bound.");
		return { items: [], diagnostics };
	}
	const items = new Map<string, RepositoryItem>();
	value.forEach((raw: unknown, index) => {
		const name = `Repository ${index + 1} of \`repositories\``;
		if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
			warn(`${name} is not a mapping, so it is skipped.`);
			return;
		}
		const entries = raw as Readonly<Record<string, unknown>>;
		const item = readItem(entries);
		if (typeof item === "string") {
			warn(`${name} ${item}, so it is skipped.`);
			return;
		}
		for (const key of Object.keys(entries)) {
			if (ITEM_KEYS.has(key)) continue;
			diagnostics.push({
				code: "metadata.unknown_key",
				severity: "note",
				message: `\`${key}\` in repository \`${item.key}\` is not a ShipFR key; it is kept as written.`,
				...at,
			});
		}
		if (items.has(item.key)) {
			warn(`${name} uses the key \`${item.key}\` of an earlier repository, so it is skipped.`);
			return;
		}
		items.set(item.key, item);
	});
	return { items: [...items.values()], diagnostics };
}

function readItem(entries: Readonly<Record<string, unknown>>): RepositoryItem | string {
	const { key, remote, path_base: pathBase } = entries;
	if (typeof key !== "string") return "has no `key`";
	if (!isRepositoryKey(key)) {
		return `has the key ${JSON.stringify(key)}: use 2 to 32 lowercase letters, digits and hyphens, starting with a letter`;
	}
	let shared: string | null = null;
	if (remote !== undefined && remote !== null) {
		if (typeof remote !== "string") return "has a `remote` that is not text";
		if (normalizeRemote(remote) !== remote) {
			return `has the remote ${JSON.stringify(remote)}, which is not normalized (host and path, such as github.com/example/atlas)`;
		}
		shared = remote;
	}
	let base: string | null = null;
	if (pathBase !== undefined && pathBase !== null) {
		if (typeof pathBase !== "string") return "has a `path_base` that is not a path";
		const form = checkPathForm(pathBase);
		if (!form.ok) return `has a path_base ${JSON.stringify(pathBase)} ShipFR refuses: ${form.why}`;
		base = form.path;
	}
	return { key, remote: shared, path_base: base };
}

/**
 * A remote URL as ADR 0016 stores it: the host in lowercase, then the path, without scheme, user, password, port,
 * trailing `/` or `.git`. `git@github.com:oneneural/shipfr.git`, `https://github.com/oneneural/shipfr` and
 * `ssh://git@github.com:22/oneneural/shipfr.git` all give `github.com/oneneural/shipfr`. Null for what names no host
 * and path (a local folder, a `file://` URL).
 */
export function normalizeRemote(url: string): string | null {
	const text = url.trim();
	if (text === "" || /[\s\\]/.test(text)) return null;
	let host: string;
	let path: string;
	const scheme = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(text);
	if (scheme !== null) {
		const kind = (scheme[1] ?? "").toLowerCase();
		if (kind === "file") return null;
		const rest = scheme[2] ?? "";
		const slash = rest.indexOf("/");
		if (slash === -1) return null;
		host = rest.slice(0, slash);
		path = rest.slice(slash + 1);
	} else {
		// scp-like: [user@]host:path, where the host has no `/` before the `:`.
		const scp = /^(?:[^@/:]+@)?([^/:]+):(.+)$/.exec(text);
		if (scp !== null) {
			host = scp[1] ?? "";
			path = scp[2] ?? "";
		} else if (!text.startsWith("/") && !text.startsWith(".") && text.includes("/")) {
			// Already normalized: host/path.
			const slash = text.indexOf("/");
			host = text.slice(0, slash);
			path = text.slice(slash + 1);
		} else {
			return null;
		}
	}
	host = host.slice(host.lastIndexOf("@") + 1);
	host = host.replace(/:\d*$/, "").toLowerCase();
	if (!/^[a-z0-9][a-z0-9.-]*$/.test(host)) return null;
	path = withoutEnding(path.replace(/^\/+/, ""), "/").replace(/\.git$/i, "");
	const segments = path.split("/");
	if (path === "" || segments.some((s) => s === "" || s === "." || s === "..")) return null;
	return `${host}/${path}`;
}

/** A repository key made from a name (a remote's last segment, a folder): lowercase, other characters as hyphens. */
export function repositoryKeyFor(name: string): string | null {
	const key = name
		.toLowerCase()
		.replace(/\.git$/, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^[^a-z]+/, "")
		.slice(0, 32)
		.replace(/-+$/, "");
	return isRepositoryKey(key) ? key : null;
}

/** The descriptor's items joined with this machine's halves, in the descriptor's order. */
export function joinRepositories(
	items: readonly RepositoryItem[],
	bindings: readonly RegistryBinding[],
): ProjectRepository[] {
	return items.map((item) => {
		const local = bindings.find((binding) => binding.key === item.key);
		return {
			...item,
			local: local === undefined ? null : { common_dir: local.common_dir, path: local.path },
		};
	});
}

/** This machine's bindings whose key the descriptor no longer lists: stale, never used to resolve a folder. */
export function staleBindings(
	items: readonly RepositoryItem[],
	bindings: readonly RegistryBinding[],
): RegistryBinding[] {
	return bindings.filter((binding) => !items.some((item) => item.key === binding.key));
}

/** The warning for a stale binding, with the command that removes it. */
export function staleWarning(binding: RegistryBinding, why: string): Diagnostic {
	return {
		code: "project.binding_stale",
		severity: "warning",
		message: `This machine's binding \`${binding.key}\` (${binding.path}) is stale: ${why}. It is not used to find the project; remove it with \`shipfr project unbind --local ${binding.key}\`.`,
		key: "repositories",
	};
}

/** Each binding on this machine with the folder it covers, when that is on the disk now (SHIP-418). */
export function withFolders(
	content: ContentReader,
	repositories: readonly ProjectRepository[],
): Promise<ProjectRepository[]> {
	return Promise.all(
		repositories.map(async (repository) => {
			const { local, path_base: base } = repository;
			if (local === null) return repository;
			const now = await content.folderNow(local.path, base ?? ".");
			return {
				...repository,
				local: { ...local, folder: now.state === "there" ? now.path : null },
			};
		}),
	);
}

/** What the disk says of the project's bindings here: a stale warning for each repository that is gone, and why it can't say of the others. */
export interface BindingsNow {
	readonly gone: readonly Diagnostic[];
	readonly unknown: readonly string[];
}

/** Whether each binding's common Git directory is there now. One the disk can't say of isn't stale, nor known to be fine. */
export async function bindingsNow(
	content: ContentReader,
	project: ProjectDetail,
): Promise<BindingsNow> {
	const gone: Diagnostic[] = [];
	const unknown: string[] = [];
	// Together, so a mount that doesn't answer is waited for once.
	const found = await Promise.all(
		(project.repositories ?? []).flatMap(({ key, local }) =>
			local === null
				? []
				: [content.folderNow(local.common_dir, ".").then((now) => ({ key, local, now }))],
		),
	);
	for (const { key, local, now } of found) {
		if (now.state === "unknown") unknown.push(now.why);
		if (now.state !== "gone") continue;
		gone.push(
			staleWarning(
				{ key, common_dir: local.common_dir, path: local.path },
				`its repository (${local.common_dir}) is no longer on this machine`,
			),
		);
	}
	return { gone, unknown };
}
