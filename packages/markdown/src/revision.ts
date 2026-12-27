import { createHash } from "node:crypto";

/** A revision names exact file content: `sha256:` and the hex SHA-256 of the bytes. Any byte change is a new revision. */
export function revisionOf(bytes: Uint8Array): string {
	return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

/**
 * Whether `revision` names this content, or the same content with every line ending as LF or every one as CRLF: what
 * Git's line ending conversion (`core.autocrlf`, the default of Git for Windows) makes of a file. Any other byte
 * change is another content.
 */
export function isRevisionOf(bytes: Uint8Array, revision: string): boolean {
	if (revisionOf(bytes) === revision) return true;
	// Latin-1 gives each byte one character and back, so nothing but the line endings changes.
	const lf = Buffer.from(bytes).toString("latin1").replaceAll("\r\n", "\n");
	return [lf, lf.replaceAll("\n", "\r\n")].some(
		(text) => revisionOf(Buffer.from(text, "latin1")) === revision,
	);
}
