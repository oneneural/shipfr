import { createHash } from "node:crypto";

/** A revision names exact file content: `sha256:` and the hex SHA-256 of the bytes. Any byte change is a new revision. */
export function revisionOf(bytes: Uint8Array): string {
	return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}
