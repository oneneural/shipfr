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

/** An output stream: what the CLI writes to, and the error event a real stream reports, such as a closed pipe. */
interface AppOutput extends OutputStream {
	on?(event: "error", listener: (error: Error) => void): unknown;
}

/** What the app takes from its process. `bin.ts` passes the real values; tests pass temporary ones. */
export interface AppIo {
	readonly argv: readonly string[];
	readonly cwd: string;
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly platform: NodeJS.Platform;
	readonly home: string;
	readonly stdout: AppOutput;
	readonly stderr: AppOutput;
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
		stdout: dropOnceClosed(io.stdout),
		stderr: dropOnceClosed(io.stderr),
		stdin: inputOf(io.stdin),
		readFile: async (path) => new Uint8Array(await readFile(resolve(io.cwd, path))),
		api: createApi(io),
		version: VERSION,
	});
}

/**
 * Output whose reader may stop early, as in `shipfr issue list | head -1`. Node reports the closed pipe as an
 * `EPIPE` error on the stream (and `ERR_STREAM_DESTROYED` for writes after it); without a listener that is an
 * uncaught exception and a stack trace. From then on the output is dropped, and the command finishes and exits
 * with its own code. Any other stream error surfaces as before.
 */
function dropOnceClosed(stream: AppOutput): OutputStream {
	let closed = false;
	stream.on?.("error", (error) => {
		const code = (error as NodeJS.ErrnoException).code;
		if (code !== "EPIPE" && code !== "ERR_STREAM_DESTROYED") throw error;
		closed = true;
	});
	return {
		write: (text) => (closed ? false : stream.write(text)),
		...(stream.isTTY === undefined ? {} : { isTTY: stream.isTTY }),
		...(stream.columns === undefined ? {} : { columns: stream.columns }),
	};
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
