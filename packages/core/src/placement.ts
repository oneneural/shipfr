import type { PreviousPathState, ShipfrError } from "@shipfr/contracts";
import { pathsOf } from "./paths.ts";
import type { ContentReader, RegistryEntry } from "./ports.ts";
import { DESCRIPTOR_FILE } from "./project-view.ts";

/**
 * What a registered project's old path holds now, seen from a folder `root` that holds the same project:
 * - `moved`: the old path no longer holds it, so `root` is where it lives now (`state` says what was found there).
 * - `copied`: the old path still holds the same project, so `root` is a copy.
 * - `unclear`: the old path holds a descriptor that can't be read or parsed, so ShipFR can't tell.
 */
export type OldPath =
	| { readonly kind: "moved"; readonly state: PreviousPathState }
	| { readonly kind: "copied" }
	| { readonly kind: "unclear"; readonly reason: string };

/** Checks the old path of `entry` against `root`, the folder where its project's descriptor was found. Reads only. */
export async function checkOldPath(
	content: ContentReader,
	entry: Pick<RegistryEntry, "uid" | "path">,
	root: string,
): Promise<OldPath> {
	// The old path may now lead to the new folder: a symbolic link, or a case-only rename on a case-insensitive disk.
	const real = await content.resolveDirectory(entry.path, ".");
	if (real !== null && pathsOf(content).same(real, root)) {
		return { kind: "moved", state: "same_folder" };
	}
	const read = await content.readDescriptor(entry.path);
	switch (read.kind) {
		case "missing":
			return { kind: "moved", state: "missing" };
		case "unreadable":
			return { kind: "unclear", reason: read.message };
		case "read":
			if (!read.source.ok) return { kind: "unclear", reason: "it is not well-formed" };
			return read.source.data.uid === entry.uid
				? { kind: "copied" }
				: { kind: "moved", state: "other_project" };
	}
}

/** Who the project in a folder is, as far as its descriptor tells: its UID and key, or null when unreadable. */
export interface FolderProject {
	readonly uid: string;
	readonly key: string | null;
}

export async function folderProject(
	content: ContentReader,
	root: string,
): Promise<FolderProject | null> {
	const read = await content.readDescriptor(root);
	if (read.kind !== "read" || !read.source.ok) return null;
	const { uid, key } = read.source.data;
	if (typeof uid !== "string") return null;
	return { uid, key: typeof key === "string" ? key : null };
}

/**
 * The error for a project found at `root` that is registered at another path: `conflict.project_moved`, with a hint
 * that follows what the old path holds (relocate after a move; a copy; or an old descriptor to fix first).
 */
export function movedError(
	project: FolderProject,
	entry: Pick<RegistryEntry, "path">,
	root: string,
	old: OldPath,
): ShipfrError {
	const who = `${project.key ?? "This project"} (uid ${project.uid})`;
	const details = { uid: project.uid, key: project.key, registered_path: entry.path, path: root };
	switch (old.kind) {
		case "moved":
			return {
				code: "conflict.project_moved",
				message: `${who} is registered at ${entry.path}, not at ${root}.`,
				hint: "If you moved it here, run `shipfr project relocate` in this folder.",
				details,
			};
		case "copied":
			return {
				code: "conflict.project_moved",
				message: `${who} is registered at ${entry.path}, which still holds it, so ${root} is a copy.`,
				hint: "Run `shipfr project add` here to attach this checkout or fork it.",
				details,
			};
		case "unclear":
			return {
				code: "conflict.project_moved",
				message: `${who} is registered at ${entry.path}, whose ${DESCRIPTOR_FILE} can't be read (${old.reason}).`,
				hint: `If you moved it here, fix or move aside ${entry.path}/${DESCRIPTOR_FILE}, then run \`shipfr project relocate\` in this folder.`,
				details,
			};
	}
}
