import { randomUUIDv7 } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { type InputStream, type OutputStream, runCli } from "@shipfr/cli";
import type { ShipfrApi } from "@shipfr/contracts";
import { type Clock, createShipfr, type EventSink, type IdGenerator } from "@shipfr/core";
import {
	createFileContentStore,
	createFileProjectLocks,
	createFileRegistry,
	createServiceFiles,
	type FileOps,
	resolveDataFolder,
} from "@shipfr/store";
import { mcpApi } from "./mcp-api.ts";
import { createMcpControl } from "./mcp-control.ts";
import { routedApi } from "./routed-api.ts";
import { createServiceControl } from "./service-control.ts";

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
	/** The Node binary and this script, so `shipfr service start` can run the service as a new process. */
	readonly execPath?: string;
	readonly entry?: string;
	/** This process's id, recorded by the service it runs. */
	readonly pid?: number;
	/** Registers what a running service does on SIGTERM or SIGINT. */
	readonly onShutdownSignal?: (stop: () => void) => void;
	/** The process's own standard input and output, for `shipfr mcp start` to speak MCP over. */
	readonly stdio?: { readonly input: Readable; readonly output: Writable };
	/** Tests only: run in-process even while a service runs, to race the two. */
	readonly service?: "off";
}

/**
 * ShipFR in-process over the real filesystem: core with the store's adapters. The service passes its event log as
 * `events`, so each write it makes reaches its event stream; the CLI in-process has no one to tell.
 */
function createApi(
	io: Pick<AppIo, "env" | "platform" | "home" | "clock" | "ids" | "fileOps">,
	events?: EventSink,
): ShipfrApi {
	const dataFolder = resolveDataFolder(io);
	return createShipfr({
		content: createFileContentStore(io.fileOps === undefined ? {} : { fileOps: io.fileOps }),
		registry: createFileRegistry(dataFolder),
		locks: createFileProjectLocks(dataFolder),
		clock: io.clock ?? { now: () => new Date() },
		ids: io.ids ?? { uuid: () => randomUUIDv7() },
		...(events === undefined ? {} : { events }),
	});
}

/**
 * Runs one `shipfr` command and returns its exit code. Commands go through the local service when it runs, and run
 * in-process otherwise. `shipfr service start --foreground` returns once the service answers; the process then
 * keeps serving until the service stops.
 */
export function main(io: AppIo): Promise<number> {
	const stdout = dropOnceClosed(io.stdout);
	const stderr = dropOnceClosed(io.stderr);
	const files = createServiceFiles(resolveDataFolder(io));
	const inProcess = createApi(io);
	const log = (line: string): unknown => stderr.write(`${line}\n`);
	const service = createServiceControl({
		files,
		version: VERSION,
		env: io.env,
		pid: io.pid ?? 0,
		api: (events) => createApi(io, events),
		log,
		...(io.execPath === undefined ? {} : { execPath: io.execPath }),
		...(io.entry === undefined ? {} : { entry: io.entry }),
		...(io.onShutdownSignal === undefined ? {} : { onShutdownSignal: io.onShutdownSignal }),
	});
	return runCli({
		...io,
		stdout,
		stderr,
		stdin: inputOf(io.stdin),
		readFile: async (path) => new Uint8Array(await readFile(resolve(io.cwd, path))),
		api: io.service === "off" ? inProcess : routedApi(inProcess, files, VERSION),
		service,
		mcp: createMcpControl({
			cwd: io.cwd,
			version: VERSION,
			api: () => mcpApi({ files, version: VERSION, control: service, log }),
			log,
			...(io.stdio === undefined ? {} : { stdio: io.stdio }),
			...(io.onShutdownSignal === undefined ? {} : { onShutdownSignal: io.onShutdownSignal }),
		}),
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
