import { link, open, rename, unlink } from "node:fs/promises";

/** The part of an open file a write uses. Node's `FileHandle` is one. */
export interface WriteHandle {
	writeFile(data: Uint8Array): Promise<void>;
	chmod(mode: number): Promise<void>;
	sync(): Promise<void>;
	close(): Promise<void>;
}

/**
 * The filesystem calls an atomic write makes, so a test can fail any one of them (a full disk, a failed rename or
 * link) and check that the old file survives, no new file appears and no temporary file is left.
 */
export interface FileOps {
	open(path: string, flags: string, mode?: number): Promise<WriteHandle>;
	rename(from: string, to: string): Promise<void>;
	/** Creates `to` as another name of `from`; fails with EEXIST when `to` exists. */
	link(from: string, to: string): Promise<void>;
	unlink(path: string): Promise<void>;
}

export const nodeFileOps: FileOps = { open, rename, link, unlink };
