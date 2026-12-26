import type { CheckedBackup } from "./backup-check.ts";
import { windowsNameProblem } from "./doc-paths.ts";
import type { HeldNames } from "./ports.ts";

// The names of a backup its restore can't write as they are (SHIP-498): Windows refuses some, or reads them as another
// file's (`Plan 1:2.md` is a stream of `Plan 1`), and a disk that folds case or Unicode normalisation holds one of two.

export interface NamesNotHeld {
	/** Each file, or folder (ending in `/`, once for all it holds), Windows can't hold, with why; in path order. */
	readonly windows: readonly { readonly path: string; readonly why: string }[];
	/** The pairs of names the disk can't tell apart. */
	readonly collisions: CheckedBackup["collisions"];
	/** The pairs it couldn't be asked about without writing: the restore finds out in its temporary folder. */
	readonly unsure: CheckedBackup["collisions"];
}

/** Which of the backup's names a system that holds names as `held` says can't hold. */
export function namesNotHeld(
	checked: Pick<CheckedBackup, "files" | "folders" | "collisions">,
	held: HeldNames,
): NamesNotHeld {
	const windows = new Map<string, string>();
	if (held.windows) {
		const paths = [
			...checked.files.map((file) => file.path),
			...checked.folders.map((folder) => `${folder}/`),
		];
		for (const path of paths) {
			const segments = path.split("/");
			// The first segment it can't hold is the one to rename; what is inside goes with it.
			for (const [i, segment] of segments.entries()) {
				const why = segment === "" ? null : windowsNameProblem(segment);
				if (why === null) continue;
				const last = i === segments.length - 1;
				windows.set(`${segments.slice(0, i + 1).join("/")}${last ? "" : "/"}`, why);
				break;
			}
		}
	}
	return {
		windows: [...windows]
			.map(([path, why]) => ({ path, why }))
			.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
		collisions: checked.collisions.filter((each) => held.tellsApart[each.kind] === false),
		unsure: checked.collisions.filter((each) => held.tellsApart[each.kind] === null),
	};
}
