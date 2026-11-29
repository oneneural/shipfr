import { randomUUIDv7 } from "node:crypto";
import { readFileSync } from "node:fs";
import { type OutputStream, runCli } from "@shipfr/cli";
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
	return runCli({ ...io, api: createApi(io), version: VERSION });
}

const VERSION: string = (
	JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
		version: string;
	}
).version;
