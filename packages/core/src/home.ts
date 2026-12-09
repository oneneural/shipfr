import type {
	Diagnostic,
	HomeInfo,
	HomeLocation,
	HomeProject,
	Outcome,
	SetHomeInput,
	SetHomeResult,
} from "@shipfr/contracts";
import { failure, success } from "./outcome.ts";
import { baseName, isInside } from "./paths.ts";
import type {
	ContentReader,
	HomeListing,
	Ports,
	RegistryEntry,
	RegistryReader,
	RegistrySnapshot,
} from "./ports.ts";

/** What the home's reads need: the reading half of each port, so they can't write (SHIP-45). */
type HomeReaders = Pick<Ports, "home"> & {
	readonly registry: RegistryReader;
	readonly content: ContentReader;
};

// The ShipFR home (ADR 0016): where it is, what is in it, and `home set`. Reads never create it.

/** The variable that overrides the home, named in errors and hints. */
const HOME_VARIABLE = "SHIPFR_PROJECTS_HOME";

/**
 * The home: `SHIPFR_PROJECTS_HOME` when set (it must be absolute), else `home` in `config.json`, else `~/ShipFR`.
 * A relative variable is `invalid_input` for every command that uses the home.
 */
export function resolveHome(
	home: Ports["home"],
	snapshot: Pick<RegistrySnapshot, "home">,
): Outcome<HomeLocation> {
	if (home.override !== null) {
		if (!isAbsolutePath(home.override)) {
			return failure(
				"invalid_input",
				`${HOME_VARIABLE} is "${home.override}", which is not an absolute path.`,
				{
					hint: `Set ${HOME_VARIABLE} to an absolute path, or unset it to use \`shipfr home set\`'s home.`,
					details: { variable: HOME_VARIABLE, value: home.override },
				},
			);
		}
		return success({ path: trimSeparator(home.override), source: "env" });
	}
	if (snapshot.home !== undefined) return success({ path: snapshot.home, source: "config" });
	return success({ path: home.fallback, source: "default" });
}

/** The home and its real path, from one registry read. */
export async function locateHome(
	ports: Omit<HomeReaders, "content">,
): Promise<Outcome<{ location: HomeLocation; listing: HomeListing; snapshot: RegistrySnapshot }>> {
	const snapshot = await ports.registry.read();
	const location = resolveHome(ports.home, snapshot);
	if (!location.ok) return location;
	const listing = await ports.home.list(location.value.path);
	return success({ location: location.value, listing, snapshot });
}

/** Whether a registered project's folder is directly in the home: where it lives, for `project list`. */
export function inHome(real: string, path: string): boolean {
	return parentOf(path) === trimSeparator(real);
}

/** `shipfr home`: the path, where it came from, its Git state and its projects. Writes nothing. */
export async function showHome(ports: HomeReaders): Promise<Outcome<HomeInfo>> {
	const located = await locateHome(ports);
	if (!located.ok) return located;
	const { location, listing, snapshot } = located.value;
	const warnings: Diagnostic[] = [];
	if (listing.kind === "unreadable") {
		warnings.push({
			code: "file.unreadable",
			severity: "warning",
			message: `The home ${location.path} can't be listed: ${listing.message}.`,
		});
	}
	if (listing.kind === "not_a_folder") {
		warnings.push({
			code: "file.unreadable",
			severity: "warning",
			message: `The home ${location.path} is not a folder.`,
		});
	}
	const git =
		listing.kind === "read"
			? await ports.home.status(location.path)
			: { state: "none" as const, branch: null, uncommitted: null };
	const found =
		listing.kind === "read"
			? await homeProjects(ports, listing.real, listing.folders, snapshot.entries)
			: [];
	const seen = new Set(found.map((p) => p.path));
	// Only a home that was listed (or is gone) says a folder is gone; one that can't be read says nothing.
	const listed = listing.kind === "read" || listing.kind === "missing";
	const missing: HomeProject[] = snapshot.entries
		.filter((entry) => listed && inHome(listing.real, entry.path) && !seen.has(entry.path))
		.map((entry) => ({
			folder: baseName(entry.path),
			path: entry.path,
			uid: entry.uid,
			key: null,
			name: null,
			state: "missing",
			hint: null,
		}));
	return success(
		{
			...location,
			exists: listing.kind === "read" || listing.kind === "unreadable",
			git,
			projects: [...found, ...missing],
		},
		warnings,
	);
}

/** Each folder directly in the home holding `.shipfr/project.md`, and how this machine's registry knows it. */
export async function homeProjects(
	ports: Pick<HomeReaders, "content">,
	real: string,
	folders: readonly string[],
	entries: readonly RegistryEntry[],
): Promise<HomeProject[]> {
	const projects: HomeProject[] = [];
	for (const folder of folders) {
		const path = childPath(real, folder);
		const read = await ports.content.readDescriptor(path);
		if (read.kind === "missing") continue;
		const data = read.kind === "read" && read.source.ok ? read.source.data : {};
		const uid = text(data.uid);
		const identity = { folder, path, uid, key: text(data.key), name: text(data.name) };
		if (entries.some((entry) => entry.path === path)) {
			projects.push({ ...identity, state: "registered", hint: null });
			continue;
		}
		const elsewhere = uid === null ? undefined : entries.find((entry) => entry.uid === uid);
		projects.push(
			elsewhere === undefined
				? { ...identity, state: "unregistered", hint: `shipfr project add ${quoted(path)}` }
				: {
						...identity,
						state: "registered_elsewhere",
						hint: `Registered at ${elsewhere.path}. If you moved it here, run \`shipfr project relocate\` in ${quoted(path)}; if it is a copy, run \`shipfr project add\` there to attach it as another checkout or fork it.`,
					},
		);
	}
	return projects;
}

/**
 * `shipfr home set <path>`: records the home in `config.json` under the registry lock. Nothing moves: projects
 * registered in the old home stay registered where they are.
 */
export async function setHome(
	ports: Pick<Ports, "home" | "registry">,
	input: SetHomeInput,
): Promise<Outcome<SetHomeResult>> {
	if (typeof input.path !== "string" || input.path.trim() === "") {
		return failure("invalid_input", "Name the folder for the home.", {
			details: { field: "path" },
		});
	}
	const target = await ports.home.locate(input.cwd, input.path);
	if (target.kind === "not_a_folder") {
		return failure("invalid_input", `${target.path} exists and is not a folder.`, {
			details: { path: target.path, reason: "not_a_folder" },
		});
	}
	const data = await ports.home.locate("/", ports.registry.location.dataFolder);
	if (
		isInside(data.path, target.path) ||
		isInside(ports.registry.location.dataFolder, target.path)
	) {
		return failure(
			"invalid_input",
			`${target.path} is inside the data folder, which holds this machine's own state; the home holds content to share.`,
			{
				hint: "Choose a folder outside the data folder (`shipfr workspace` shows it), such as ~/ShipFR.",
				details: { path: target.path, reason: "inside_data_folder" },
			},
		);
	}
	const { previous } = await ports.registry.setHome(target.path);
	const warnings: Diagnostic[] =
		ports.home.override === null
			? []
			: [
					{
						code: "home.overridden",
						severity: "warning",
						message: `${HOME_VARIABLE} is set (${ports.home.override}), so it stays the home while it is set.`,
					},
				];
	return success({ previous: previous ?? ports.home.fallback, path: target.path }, warnings);
}

/** `<parent>/<name>`, keeping the parent's separator. */
export function childPath(parent: string, name: string): string {
	const trimmed = trimSeparator(parent);
	const separator = trimmed.includes("\\") && !trimmed.includes("/") ? "\\" : "/";
	return `${trimmed}${separator}${name}`;
}

export function parentOf(path: string): string {
	const trimmed = trimSeparator(path);
	const at = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
	return at <= 0 ? trimmed.slice(0, at + 1) : trimmed.slice(0, at);
}

/** A path without its trailing separators, except a root's own. */
function trimSeparator(path: string): string {
	const trimmed = path.replace(/[/\\]+$/, "");
	return trimmed === "" || /^[A-Za-z]:$/.test(trimmed)
		? path.slice(0, trimmed.length + 1)
		: trimmed;
}

function isAbsolutePath(path: string): boolean {
	return path.startsWith("/") || /^[A-Za-z]:[/\\]/.test(path) || path.startsWith("\\\\");
}

function text(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

/** A path as a shell word: as it is when it is plain, else single-quoted. */
function quoted(path: string): string {
	return /^[\w@%+=:,./~-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;
}
