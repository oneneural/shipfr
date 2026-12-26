import { link, open, rename, unlink } from "node:fs/promises";
import { platform } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { errorCode, HeldFileError } from "./io-failure.ts";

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
	/**
	 * The same calls tried once, when these retry (Windows' held-file retry): for a best-effort cleanup whose failure
	 * is swallowed, which must not wait out the bound while a lock is held.
	 */
	readonly once?: FileOps;
}

/** `ops`' calls tried once: its `once`, or `ops` itself when it doesn't retry. */
export function onceOf(ops: FileOps): FileOps {
	return ops.once ?? ops;
}

/** Looks at a path right before a call changes it, and throws to refuse the call. */
export type PathCheck = (path: string) => void;

/**
 * How `retryHeldFiles` gives the same calls with something added to each try, by the calls it made. Not a property of
 * them: a copy with one call replaced (`{ ...ops, rename }`, as a test makes) must not answer with the original's calls.
 */
const retries = new WeakMap<FileOps, (each: (ops: FileOps) => FileOps) => FileOps>();

/** Gives `copy`, which has the calls of `of` as they are, its retry too, so what is added to it runs before every try. */
export function withRetryOf<T extends FileOps>(copy: T, of: FileOps): T {
	const retry = retries.get(of);
	if (retry !== undefined) retries.set(copy, retry);
	return copy;
}

/**
 * `ops`, except that `check` looks at each path before a call changes it: before every try, when these retry a held
 * file, since the wait is long enough for a folder to change. A file opened to read (`r`) isn't checked.
 */
export function checkedOps(ops: FileOps, check: PathCheck): FileOps {
	const retry = retries.get(ops);
	if (retry !== undefined) return retry((each) => checkedOps(each, check));
	return {
		async open(path, flags, mode) {
			if (flags !== "r") check(path);
			return ops.open(path, flags, mode);
		},
		async rename(from, to) {
			check(from);
			check(to);
			await ops.rename(from, to);
		},
		async link(from, to) {
			check(from);
			check(to);
			await ops.link(from, to);
		},
		async unlink(path) {
			check(path);
			await ops.unlink(path);
		},
		...(ops.once === undefined ? {} : { once: checkedOps(ops.once, check) }),
	};
}

/** What `changeIf` stops a change with: never an error of the file system, so never tried again. */
const CHANGED = Symbol("the file changed");

/**
 * Makes one `change` (a rename, link or unlink of `ops`) only while `still` answers true, asked right before every try
 * of it (SHIP-495). On Windows a refused call is tried again for up to a second, and the program that held the file is
 * often an editor saving it, so an answer from before the wait says nothing. False, with nothing changed, once `still`
 * answers false. A look refused because the file is held is a refused try: it goes on until the bound.
 */
export async function changeIf(
	ops: FileOps,
	still: () => Promise<boolean>,
	change: (ops: FileOps) => Promise<void>,
): Promise<boolean> {
	try {
		await change(
			lookingFirst(ops, async () => {
				if (!(await still())) throw CHANGED;
			}),
		);
		return true;
	} catch (error) {
		if (error === CHANGED) return false;
		throw error;
	}
}

/** `ops`, with `look` run before every try of a rename, link or unlink, ahead of the check `checkedOps` makes. */
function lookingFirst(ops: FileOps, look: () => Promise<void>): FileOps {
	const retry = retries.get(ops);
	if (retry !== undefined) return retry((each) => lookingFirst(each, look));
	return {
		open: (path, flags, mode) => ops.open(path, flags, mode),
		async rename(from, to) {
			await look();
			await ops.rename(from, to);
		},
		async link(from, to) {
			await look();
			await ops.link(from, to);
		},
		async unlink(path) {
			await look();
			await ops.unlink(path);
		},
		...(ops.once === undefined ? {} : { once: lookingFirst(ops.once, look) }),
	};
}

/** Node's calls, tried once. */
export const plainFileOps: FileOps = { open, rename, link, unlink };

/**
 * How long a rename, link or unlink keeps trying while another program holds the file on Windows (ADR 0036, call 8):
 * about a second, what a CLI write can wait without seeming stuck.
 */
export const HELD_FILE_BOUND_MS = 1000;

/** The errors Windows gives when another program has a file open without delete sharing (an editor, a scanner). */
const HELD_CODES: ReadonlySet<string> = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * Whether `error`, from creating a lock file with O_EXCL on `os`, means the lock is in flux rather than a failure. On
 * Windows a file another process is deleting stays until its last handle closes, and opening its name meanwhile gives
 * EPERM (or EACCES, or EBUSY while a scanner has it): the lock is being released, so the caller waits as for a holder.
 */
export function heldOnWindows(error: unknown, os: NodeJS.Platform): boolean {
	return os === "win32" && HELD_CODES.has(errorCode(error) ?? "");
}

/** The first wait between tries, doubled after each, up to the longest. */
export const FIRST_WAIT_MS = 10;
export const LONGEST_WAIT_MS = 250;

export interface HeldFileRetry {
	/** How long a call keeps trying, in milliseconds; `HELD_FILE_BOUND_MS` when omitted. */
	readonly boundMs?: number;
	/** Waits between tries; tests pass a fake one. */
	readonly wait?: (ms: number) => Promise<void>;
	/** The time now in milliseconds; tests pass a fake clock. */
	readonly now?: () => number;
	/** Told of each refused try before the wait, so a test can release the file then. */
	readonly onRetry?: (error: unknown) => void;
}

/**
 * `ops`, except that a rename, link or unlink refused with EPERM, EACCES or EBUSY is tried again with backoff until
 * `boundMs` has passed, then fails with a `HeldFileError`. Any other error, EEXIST included, fails at once. Windows
 * refuses these calls while another program holds the file open without delete sharing; the caller still removes its
 * temporary file on the failure, so the old file stays as it was.
 */
export function retryHeldFiles(ops: FileOps, retry: HeldFileRetry = {}): FileOps {
	const {
		boundMs = HELD_FILE_BOUND_MS,
		wait = (ms: number) => sleep(ms),
		now = Date.now,
		onRetry,
	} = retry;
	const retried =
		<A extends unknown[]>(call: (...args: A) => Promise<void>) =>
		async (...args: A): Promise<void> => {
			const start = now();
			let delay = FIRST_WAIT_MS;
			for (;;) {
				try {
					await call(...args);
					return;
				} catch (error) {
					if (!HELD_CODES.has(errorCode(error) ?? "")) throw error;
					const waited = now() - start;
					if (waited >= boundMs) throw new HeldFileError(error, waited);
					onRetry?.(error);
					await wait(Math.min(delay, boundMs - waited));
					delay = Math.min(delay * 2, LONGEST_WAIT_MS);
				}
			}
		};
	const retrying: FileOps = {
		open: (path, flags, mode) => ops.open(path, flags, mode),
		rename: retried((from: string, to: string) => ops.rename(from, to)),
		link: retried((from: string, to: string) => ops.link(from, to)),
		unlink: retried((path: string) => ops.unlink(path)),
		once: onceOf(ops),
	};
	retries.set(retrying, (each) => retryHeldFiles(each(ops), retry));
	return retrying;
}

/** The calls a write makes on `os`: on Windows `ops` with the held-file retry, elsewhere `ops` tried once. */
export function fileOpsFor(
	os: NodeJS.Platform,
	retry: HeldFileRetry = {},
	ops: FileOps = plainFileOps,
): FileOps {
	return os === "win32" ? retryHeldFiles(ops, retry) : ops;
}

/** The calls every write of this process makes. */
export const nodeFileOps: FileOps = fileOpsFor(platform());
