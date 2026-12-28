import type { Diagnostic, Outcome } from "@shipfr/contracts";
import { parentOf } from "./home.ts";
import { failure } from "./outcome.ts";
import type { ContentReader, FolderUnreadable, LinkOut } from "./ports.ts";

// The words for a link that leads out of the project (SHIP-709): which link, where it leads as written, and what to do.

const LEADS_OUT = "is a symbolic link that leads out of the project, to ";
const LEADS_OUT_OF_SOURCE = "is a symbolic link that leads out of the Backlog.md folder, to ";

/** A link's text in ShipFR's words. `quoted` leaves no quote in it, so where it ends is never in doubt. */
const QUOTED =
	/(is a symbolic link that leads out of the (?:project|Backlog\.md folder), to )"[^"]*"/g;

/** A link's text as written, a Windows one's backslashes included; only a quote and a control character are escaped. */
function quoted(target: string): string {
	const text = JSON.stringify(target).slice(1, -1);
	return `"${text.replace(/\\(["\\])/g, (_, char: string) => (char === '"' ? "\\u0022" : char))}"`;
}

/** The two ways on from a link out of the project. In the message itself: the web app shows no hint. */
export const LINK_OUT_WAYS_ON =
	"Put the folder or file itself in the link's place, or work in the folder the link leads to.";

/** In place of the code's general hint, which speaks of a file's permissions. */
const AGAIN = "When the link is out of the way, run the command again.";

/** `is a symbolic link that leads out of the project, to "../../x"`, to follow the link's own name. */
function leadsOut(target: string): string {
	return `${LEADS_OUT}${quoted(target)}`;
}

/** Why nothing is read through a link: a clause, for a message that ends its own sentence. */
export function linkOutReason(link: LinkOut): string {
	return `${link.path} ${leadsOut(link.target)}, so ShipFR reads nothing through it`;
}

/** Why an import reads nothing through a link out of the Backlog.md folder, and what to do. */
export function sourceLinkReason(link: LinkOut): string {
	return `${link.path} ${LEADS_OUT_OF_SOURCE}${quoted(link.target)}, so the import reads nothing through it. Put the folder itself in the link's place, then import again`;
}

/** ShipFR's words without where a link leads: what another computer is told of it (ADR 0034). */
export function withoutTargets(text: string): string {
	return text.replace(QUOTED, "$1a place that is only shown on the machine ShipFR runs on");
}

/** `io.failure` for a record folder that can't be listed: why, and for a link out of the project what to do. */
export function folderFailure<T>(folder: string, root: string, read: FolderUnreadable): Outcome<T> {
	const why = `${folder} at ${root} can't be read: ${read.message}.`;
	if (read.link === undefined) return failure("io.failure", why, { details: { path: root } });
	return failure("io.failure", `${why} ${LINK_OUT_WAYS_ON}`, {
		hint: AGAIN,
		details: { path: root, link: read.link.path },
	});
}

/** The warning of an answer that goes on without what a link out of the project stands for. */
export function linkOutWarning(name: string, link: LinkOut): Diagnostic {
	return {
		code: "file.unreadable",
		severity: "warning",
		message: `${name}: ${linkOutReason(link)}. ${LINK_OUT_WAYS_ON}`,
	};
}

/** Whether ShipFR's words name a link out of the project, so what to do is `LINK_OUT_WAYS_ON`. */
export function saysLinkOut(text: string): boolean {
	return text.includes(LEADS_OUT);
}

/**
 * A folder's listing for what follows its files (the index, the live view): one linked out of the project holds none
 * of them any more. Any other folder that can't be listed stays so: it may be back in a moment, with every file.
 */
export function emptyWhenLinkedOut<T extends { readonly kind: "read" }>(
	read: T | FolderUnreadable,
	empty: T,
): T | FolderUnreadable {
	return read.kind === "unreadable" && read.link !== undefined ? empty : read;
}

/**
 * The refusal for a folder that would be a project's, but for a link out of it on the way to its descriptor: in the
 * folder or the nearest one above. Null when there is none.
 */
export async function descriptorLinkedOut<T>(
	content: ContentReader,
	folder: string,
	code: "project.not_initialized" | "scope.no_project" | "not_found.project",
): Promise<Outcome<T> | null> {
	for (let at: string | null = folder; at !== null; at = above(at)) {
		const read = await content.readDescriptor(at);
		if (read.kind !== "unreadable" || read.link === undefined) continue;
		const why = `${at} holds no project ShipFR can read: ${linkOutReason(read.link)}.`;
		return failure(code, `${why} ${LINK_OUT_WAYS_ON}`, {
			hint: AGAIN,
			details: { path: at, link: read.link.path },
		});
	}
	return null;
}

/** The folder above, or null at the top. */
function above(folder: string): string | null {
	const parent = parentOf(folder);
	// Not past a drive or a share: `C:`, `\\\\computer`.
	return parent === folder || !/^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\]+\\)/.test(parent) ? null : parent;
}
