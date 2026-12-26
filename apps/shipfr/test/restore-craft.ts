import { createHash } from "node:crypto";

// Crafting a backup a restore is given (restore.test.ts, restore-names.test.ts): its entries by name, changed in place.

export const jsonOf = (bytes: Uint8Array | null | undefined): Record<string, unknown> =>
	JSON.parse(Buffer.from(bytes ?? new Uint8Array()).toString("utf8")) as Record<string, unknown>;
export const bytesOf = (value: unknown): Uint8Array => Buffer.from(JSON.stringify(value), "utf8");
export const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** Adds a content file to a crafted backup, listed in its manifest with the revision made again. */
export function listFile(
	entries: Map<string, Uint8Array | null>,
	path: string,
	role: string,
	bytes: Uint8Array,
): void {
	const contentPath = "atlas/shipfr-export.json";
	const content = jsonOf(entries.get(contentPath));
	const files = [
		...(content.files as { path: string; sha256: string }[]),
		{ path, role, size: bytes.length, sha256: sha(bytes) },
	];
	const revision = `sha256:${sha(
		Buffer.from(
			[...files]
				.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))
				.map((file) => `${file.path}\n${file.sha256}\n`)
				.join(""),
		),
	)}`;
	entries.set(contentPath, bytesOf({ ...content, files, revision }));
	const manifest = jsonOf(entries.get("shipfr-backup/backup.json"));
	entries.set("shipfr-backup/backup.json", bytesOf({ ...manifest, content_revision: revision }));
	entries.set(`atlas/${path}`, bytes);
}
