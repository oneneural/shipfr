import type { ProjectListItem } from "@shipfr/contracts";
import { useSyncExternalStore } from "react";
import { privateValue, subscribePrivate, updatePrivate } from "./private-cookies.ts";
import { isHiddenPath } from "./state.ts";

// SHIP-418: which folder an issue's coding tool opens in. It is where the issue's code is on this machine, which isn't
// always where the project's records are, and it is never a guess: a folder that isn't known, or isn't on the disk any
// more, isn't offered. The cases are in docs/open-in.md.

/** What the page knows of a project's folders and an issue's live attempt. A path is `""` to a page off loopback. */
export interface FolderFacts {
	readonly project: Pick<ProjectListItem, "uid" | "key" | "path" | "location"> & {
		/** Whether its folder still holds it. */
		readonly present: boolean;
	};
	/** The repositories its descriptor lists, in its order. */
	readonly repositories: readonly {
		readonly key: string;
		readonly remote: string | null;
		/** The bound checkout; null when it isn't bound on this machine. */
		readonly checkout: string | null;
		/** The folder of that checkout the binding covers, when it is on the disk now; else null. */
		readonly folder: string | null;
	}[];
	/** The issue's live attempt, when this machine recorded the work tree it works in. */
	readonly attempt: {
		readonly id: string;
		/** The project's repository it works in, by key; null for one the project doesn't list. */
		readonly repository: string | null;
		readonly worktree: string;
		/** The folder of that work tree to start in, when it is on the disk now; else null. */
		readonly folder: string | null;
	} | null;
}

/** A folder a tool can open in. */
interface OpenFolder {
	/** `attempt:<execution>`, `project` or `repository:<key>`: what a kept choice names. */
	readonly id: string;
	readonly label: string;
	/** Absolute, on this machine. */
	readonly path: string;
}

export type FolderPlan =
	/**
	 * One folder or more. `chosen` is null while the person has to pick. `pick`: there is a choice to make, so the
	 * folders show as one, a single folder beside a missing one included. `gone`: known, but not found on the disk now.
	 */
	| {
			readonly kind: "folders";
			readonly folders: readonly OpenFolder[];
			readonly chosen: string | null;
			readonly pick: boolean;
			readonly gone: readonly string[];
	  }
	/** No folder is known here: `bind` is the command that tells ShipFR one. */
	| { readonly kind: "none"; readonly bind: string; readonly gone: readonly string[] }
	/** The page is on another machine: no path, only the repositories with a remote. */
	| {
			readonly kind: "elsewhere";
			readonly repositories: readonly { readonly key: string; readonly remote: string }[];
	  };

/** The id of the project's own folder. */
const PROJECT = "project";

/**
 * Where an issue's tool opens (SHIP-418). In order:
 *
 * 1. A live attempt's work tree, in a repository of the project (or, for a project in its code repository, its own).
 * 2. The project's folder, when its records are in a repository of their own. Never a folder of the ShipFR home, which
 *    holds records and no code.
 * 3. Each repository bound on this machine, at the folder its binding covers.
 *
 * The first kind is chosen at once. Otherwise the one `kept` for the project is, or the only one the project has. With
 * several and none kept the person picks, and so they do when only one is left because another isn't found now: the
 * issue's code may be in the missing one.
 */
export function folderPlan(facts: FolderFacts, kept: string | null): FolderPlan {
	const { project, repositories, attempt } = facts;
	if (isHiddenPath(project.path)) {
		return {
			kind: "elsewhere",
			repositories: repositories.flatMap(({ key, remote }) =>
				remote === null ? [] : [{ key, remote }],
			),
		};
	}
	const known: OpenFolder[] = [];
	const gone: string[] = [];
	const inOwnRepository = project.location === "folder";
	if (inOwnRepository) {
		if (project.present) {
			known.push({ id: PROJECT, label: "The project's folder", path: project.path });
		} else gone.push(project.path);
	}
	for (const { key, checkout, folder } of repositories) {
		if (folder === null) {
			if (checkout !== null) gone.push(checkout);
		} else if (!known.some(({ path }) => path === folder)) {
			known.push({ id: `repository:${key}`, label: key, path: folder });
		}
	}
	/** A folder of the project itself isn't found; an attempt's work tree, looked at next, is not one. */
	const missing = gone.length > 0;
	let working: OpenFolder | null = null;
	if (attempt !== null && (attempt.repository !== null || inOwnRepository)) {
		if (attempt.folder === null) {
			// With no repository named, it may be another project's, not gone: then it only isn't offered.
			if (attempt.repository !== null) gone.unshift(attempt.worktree);
		} else {
			// The bound checkout itself keeps its own entry, first.
			const same = known.findIndex(({ path }) => path === attempt.folder);
			working = known.splice(same, same < 0 ? 0 : 1)[0] ?? {
				id: `attempt:${attempt.id}`,
				label: `Where ${attempt.id} works`,
				path: attempt.folder,
			};
		}
	}
	const folders = working === null ? known : [working, ...known];
	if (folders.length === 0) return { kind: "none", bind: bindCommand(facts), gone };
	const pick = folders.length > 1 || missing;
	const chosen = working ?? folders.find(({ id }) => id === kept) ?? (pick ? null : folders[0]);
	return { kind: "folders", folders, chosen: chosen?.id ?? null, pick, gone };
}

/** The command that binds a repository to the project, run in its checkout; with the key when only one is waiting. */
function bindCommand({ project, repositories }: FolderFacts): string {
	const [only, ...more] = repositories;
	return [
		`shipfr project bind --project ${project.key ?? project.uid}`,
		...(only === undefined || more.length > 0 ? [] : [`--key ${only.key}`]),
	].join(" ");
}

// The kept choice: each project's folder, by its id, so no path is stored. A repository's key can be a client's name, so
// it is sealed like the page's other private preferences (ADR 0033).

const COOKIE = "shipfr_open_in";
/** The most the text takes before it is sealed, as the other private preferences' (`me.ts`). */
const MAX_BYTES = 2_800;

function entries(text: string | undefined): [uid: string, id: string][] {
	if (text === undefined) return [];
	try {
		return decodeURIComponent(text)
			.split("\n")
			.flatMap((line) => {
				const [uid = "", id = ""] = line.split(" ");
				return uid === "" || id === "" ? [] : [[uid, id]];
			});
	} catch {
		return [];
	}
}

/** The folder kept for a project, by its id; null when none is. */
export function keptFolder(text: string | undefined, uid: string): string | null {
	return entries(text).find(([project]) => project === uid)?.[1] ?? null;
}

/**
 * The text that keeps `id` for a project, the oldest choices dropped when it would be too long. An attempt's work tree
 * isn't kept: the next issue's is another.
 */
export function keepFolder(text: string | undefined, uid: string, id: string): string | null {
	let kept = entries(text);
	if (!id.startsWith("attempt:")) {
		kept = [...kept.filter(([project]) => project !== uid), [uid, id]];
	}
	const textOf = (): string => encodeURIComponent(kept.map((entry) => entry.join(" ")).join("\n"));
	while (kept.length > 0 && textOf().length > MAX_BYTES) kept = kept.slice(1);
	return kept.length === 0 ? null : textOf();
}

/** The folder kept for a project, as this page has it now. */
export function keptFolderNow(uid: string): string | null {
	return keptFolder(privateValue(COOKIE), uid);
}

/** The folder kept for a project, kept current. */
export function useKeptFolder(uid: string): string | null {
	return useSyncExternalStore(subscribePrivate, () => keptFolderNow(uid));
}

/** Keeps the folder a person picked for a project. */
export function setKeptFolder(uid: string, id: string): void {
	void updatePrivate(COOKIE, (text) => keepFolder(text, uid, id));
}
