import { randomUUIDv7 } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type InputStream, type OutputStream, runCli } from "@shipfr/cli";
import type { ShipfrApi } from "@shipfr/contracts";
import { type Clock, createShipfr, type IdGenerator } from "@shipfr/core";
import {
	createFileContentStore,
	createFileProjectLocks,
	createFileRegistry,
	type FileOps,
	resolveDataFolder,
} from "@shipfr/store";

/** What the app takes from its process. `bin.ts` passes the real values; tests pass temporary ones. */
export interface AppIo {
	readonly argv: readonly string[];
	readonly cwd: string;
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly platform: NodeJS.Platform;
	readonly home: string;
	readonly stdout: OutputStream;
	readonly stderr: OutputStream;
	/** Standard input, read only for `--body-file -`. None reads as empty. */
	readonly stdin?: AsyncIterable<Uint8Array | string> & { readonly isTTY?: boolean };
	readonly clock?: Clock;
	readonly ids?: IdGenerator;
	/** Tests only: the filesystem calls an issue write makes, to simulate a full disk. */
	readonly fileOps?: FileOps;
}

/** ShipFR in-process over the real filesystem: core with the store's adapters. */
function createApi(
	io: Pick<AppIo, "env" | "platform" | "home" | "clock" | "ids" | "fileOps">,
): ShipfrApi {
	const dataFolder = resolveDataFolder(io);
	return createShipfr({
		content: createFileContentStore(io.fileOps === undefined ? {} : { fileOps: io.fileOps }),
		registry: createFileRegistry(dataFolder),
		locks: createFileProjectLocks(dataFolder),
		clock: io.clock ?? { now: () => new Date() },
		ids: io.ids ?? { uuid: () => randomUUIDv7() },
	});
}

/** Runs one `shipfr` command and returns its exit code. */
export function main(io: AppIo): Promise<number> {
	return runCli({
		...io,
		stdin: inputOf(io.stdin),
		readFile: async (path) => new Uint8Array(await readFile(resolve(io.cwd, path))),
		api: createApi(io),
		version: VERSION,
	});
}

/** Standard input as the CLI reads it: all of it, only when asked. */
function inputOf(stream: AppIo["stdin"]): InputStream {
	return {
		...(stream?.isTTY === undefined ? {} : { isTTY: stream.isTTY }),
		readAll: async () => {
			const chunks: Uint8Array[] = [];
			for await (const chunk of stream ?? []) {
				chunks.push(typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk);
			}
			return Buffer.concat(chunks);
		},
	};
}

const VERSION: string = (
	JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
		version: string;
	}
).version;
