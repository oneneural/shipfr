import type { Diagnostic, ProjectDetail } from "@shipfr/contracts";
import { PortFailure } from "./ports.ts";

/** Why a file can't be read when ShipFR's own reading of it failed. */
export const UNREAD_WHY = "ShipFR can't read its text";

/** How many files a warning names; the rest are a number. */
const NAMED_MAX = 5;

/** Files by name for a message: `a.md, b.md`, and of many the first ones with how many more there are. */
export function namesOf(files: readonly string[]): string {
	const named = files.slice(0, NAMED_MAX).join(", ");
	const more = files.length - NAMED_MAX;
	return more > 0 ? `${named} and ${more} more` : named;
}

/**
 * The files of one project whose text a command could not read, because ShipFR's own reading of it failed (SHIP-711).
 * Such a file never stops what the command does with the others: it is left out, and one warning names it. A port's
 * failure, such as a busy lock, is no file's fault and stays the command's.
 */
export class UnreadFiles {
	readonly #files = new Set<string>();

	/** What `read` gives of `file` (its path from the project root), or `otherwise` when reading it fails. */
	async of<T, U>(file: string, read: () => T | Promise<T>, otherwise: U): Promise<T | U> {
		try {
			return await read();
		} catch (error) {
			if (error instanceof PortFailure) throw error;
			this.add(file);
			return otherwise;
		}
	}

	add(file: string): void {
		this.#files.add(file);
	}

	/** One warning for all of them; none when every file was read. */
	warnings(project: Pick<ProjectDetail, "key" | "path">): Diagnostic[] {
		if (this.#files.size === 0) return [];
		const one = this.#files.size === 1;
		return [
			{
				code: "file.unreadable",
				severity: "warning",
				message: `${project.key ?? project.path}: ShipFR can't read the text of ${namesOf([...this.#files].sort())}, so ${one ? "its text and links are" : "their text and links are"} left out here. ${one ? "It is" : "They are"} read again after a change.`,
			},
		];
	}
}

/**
 * The stamp an index row has whose file this version could not read: never the file's own, so the row stands in for
 * nothing, and the file is read again once it changes or another version of ShipFR comes.
 */
export function unreadStamp(stamp: string, version: string): string {
	return `unread ${version} ${stamp}`;
}
