import { createHash, randomBytes } from "node:crypto";
import { chmod, link, lstat, mkdir, open, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Outcome } from "@shipfr/contracts";
import { syncFolder, tempPath } from "./atomic.ts";
import { nodeFileOps } from "./file-ops.ts";
import { errorCode, ioFailure } from "./io-failure.ts";
import { makeDataFolder } from "./windows-acl.ts";

/** The folder of the CLI's holder tokens, in the data folder. */
export const HOLDERS_FOLDER = "holders";

/** What a token looks like: 32 random bytes in base64url. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** The CLI's claim tokens (SHIP-41): one per actor, so the commands of one actor are one holder. */
export interface HolderTokens {
	/** The actor's token, made the first time it is asked for; never printed. */
	tokenFor(actor: string): Promise<Outcome<string>>;
	/**
	 * The actor's token if it has one; null when it never claimed (no file, or no folder). Never creates anything,
	 * so an edit that sends its actor's claim (SHIP-39) leaves the data folder as it is.
	 */
	existingToken(actor: string): Promise<Outcome<string | null>>;
}

/**
 * Holder tokens in `<data folder>/holders/`, one file per actor named by the SHA-256 of the actor's name, 0600 in a
 * 0700 folder, so only the user can read them, as with the service's token (ADR 0003). A file is created complete
 * (written, flushed, then linked to its name) and never replaced, so two commands racing for a new actor's token end
 * with the same one. A file that isn't a regular file or doesn't hold a token is refused, never repaired.
 */
export function createHolderTokens(dataFolder: string): HolderTokens {
	const folder = join(dataFolder, HOLDERS_FOLDER);
	const pathOf = (actor: string): string =>
		join(folder, createHash("sha256").update(actor).digest("hex"));
	return {
		async existingToken(actor) {
			const path = pathOf(actor);
			try {
				let info: Awaited<ReturnType<typeof lstat>>;
				try {
					info = await lstat(folder);
				} catch (error) {
					if (errorCode(error) === "ENOENT") return { ok: true, value: null, warnings: [] };
					throw error;
				}
				if (!info.isDirectory()) return refused(folder, "is not a folder");
				return (await read(path)) ?? { ok: true, value: null, warnings: [] };
			} catch (error) {
				const failure = ioFailure("read the claim token file", path, error);
				return { ok: false, error: failure.error };
			}
		},
		async tokenFor(actor) {
			const path = pathOf(actor);
			try {
				await makeDataFolder(dataFolder);
				await mkdir(folder, { recursive: true, mode: 0o700 });
				const info = await lstat(folder);
				if (!info.isDirectory()) return refused(folder, "is not a folder");
				const found = await read(path);
				if (found !== null) return found;
				const created = await create(path);
				return created ?? (await read(path)) ?? refused(path, "vanished while it was read");
			} catch (error) {
				const failure = ioFailure("use the claim token file", path, error);
				return { ok: false, error: failure.error };
			}
		},
	};
}

/** The token in `path`; null when there is no file yet. */
async function read(path: string): Promise<Outcome<string> | null> {
	let info: Awaited<ReturnType<typeof lstat>>;
	try {
		info = await lstat(path);
	} catch (error) {
		if (errorCode(error) === "ENOENT") return null;
		throw error;
	}
	if (!info.isFile()) return refused(path, "is not a regular file");
	const token = (await readFile(path, "utf8")).trim();
	if (!TOKEN.test(token)) return refused(path, "doesn't hold a claim token");
	// Only now that it is known to be ShipFR's: a looser mode is set back to 0600.
	if ((info.mode & 0o077) !== 0) await chmod(path, 0o600);
	return { ok: true, value: token, warnings: [] };
}

/** Makes a new token at `path`; null when another command made one first. */
async function create(path: string): Promise<Outcome<string> | null> {
	const token = randomBytes(32).toString("base64url");
	const temp = tempPath(path);
	const handle = await open(temp, "wx", 0o600);
	try {
		await handle.writeFile(`${token}\n`);
		await handle.chmod(0o600);
		await handle.sync();
	} finally {
		await handle.close();
	}
	try {
		await link(temp, path);
	} catch (error) {
		if (errorCode(error) === "EEXIST") return null;
		throw error;
	} finally {
		await unlink(temp).catch(() => undefined);
	}
	await syncFolder(join(path, ".."), nodeFileOps);
	return { ok: true, value: token, warnings: [] };
}

function refused(path: string, what: string): Outcome<never> {
	return {
		ok: false,
		error: {
			code: "io.failure",
			message: `${path} ${what}, so ShipFR can't tell which claims are this actor's. Nothing was changed.`,
			hint: "Move it aside: the actor then gets a new token, and its earlier claims can only expire or be revoked.",
			details: { path },
		},
	};
}
