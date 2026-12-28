import { randomUUIDv7 } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { chmod, link, lstat, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, parse, resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { type Browser, failingApi, type InputStream, type OutputStream, runCli } from "@shipfr/cli";
import type {
	HealthRanIn,
	ImageReader,
	InstallKind,
	LogSink,
	Outcome,
	ServiceControl,
	ServiceStatus,
	ShipfrApi,
	ShipfrError,
	SiteRenderer,
} from "@shipfr/contracts";
import { oneLine } from "@shipfr/contracts";
import {
	type BackupRowsReader,
	type Clock,
	checkProject,
	createActivitySink,
	createReconciler,
	createShipfr,
	type EventSink,
	fanOut,
	fixShellOf,
	type HealthPorts,
	type IdGenerator,
	type LimitsSource,
	PortFailure,
	type Ports,
	type RestoreStep,
	type RetentionSource,
	type RuntimeStore,
	settleOnStart,
	type UpgradePorts,
} from "@shipfr/core";
import {
	createProjectWatching,
	createTurns,
	createWebApp,
	loadWebApp,
	type ProjectWatching,
	type StallWatch,
	type WatchFolders,
} from "@shipfr/service";
import {
	createBacklogReader,
	createBackupArchiveReader,
	createBackupFolder,
	createBackupKeyReader,
	createBundleReader,
	createDiagnosticsFiles,
	createFileActivityStore,
	createFileAgents,
	createFileContentStore,
	createFileLimits,
	createFileProjectLocks,
	createFileRegistry,
	createFileRetention,
	createFileRuntimeStore,
	createFileSearchIndex,
	createGitReader,
	createHealthFiles,
	createHolderTokens,
	createHomeFolders,
	createLiveCredentials,
	createRestoreFolders,
	createReviewSeals,
	createSealChecks,
	createServiceFiles,
	createServiceSettings,
	createSettingsFile,
	createShipfrFilesReader,
	createSiteFolderWriter,
	createTrustedKeys,
	createZipWriter,
	type FileActivityStore,
	type FileOps,
	type FileRuntimeStore,
	findShipfr,
	type HolderTokens,
	leftByEmptyHome,
	resolveDataFolder,
	watchProjectFolders,
} from "@shipfr/store";
import { systemBrowser } from "./browser.ts";
import { createLogFunnel, funnelledOutput, type LogFunnel } from "./log-funnel.ts";

export { createLogFunnel, logModeOf, routeConsole } from "./log-funnel.ts";

import { mcpApi, serviceApi } from "./mcp-api.ts";
import { readMcpClients } from "./mcp-clients.ts";
import { createMcpControl } from "./mcp-control.ts";
import { mcpDoctor } from "./mcp-doctor.ts";
import { mcpSetup } from "./mcp-setup.ts";
import { placesOf } from "./places.ts";
import { routedApi } from "./routed-api.ts";
import { createServiceControl, type LocalServiceControl } from "./service-control.ts";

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
	/** The Node version and the processor's architecture (`process.version`, `process.arch`), for diagnostics. */
	readonly node?: string;
	readonly arch?: string;
	readonly home: string;
	/** The OS user's name: who claims when neither --actor nor SHIPFR_ACTOR says. */
	readonly user?: string;
	/**
	 * The OS user's UID, which the service checks each connection from this machine against (ADR 0033). None on
	 * Windows, and in tests that run the service in this process without the check.
	 */
	readonly ownerUid?: number;
	readonly stdout: AppOutput;
	readonly stderr: AppOutput;
	/** Standard input, read only for `--body-file -`. None reads as empty. */
	readonly stdin?: AsyncIterable<Uint8Array | string> & { readonly isTTY?: boolean };
	readonly clock?: Clock;
	readonly ids?: IdGenerator;
	/** Tests only: the filesystem calls an issue write makes, to simulate a full disk or a crash. */
	readonly fileOps?: FileOps;
	/** Tests only: wraps the runtime store, to stop the process at a step of a write (the crash tests). */
	readonly runtime?: (store: RuntimeStore) => RuntimeStore;
	/** Tests only: wraps a backup's runtime-rows read, to change a file between its two passes. */
	readonly backupRows?: (rows: BackupRowsReader) => BackupRowsReader;
	/** Tests only: called after each step of a restore, to stop the process there (the crash tests). */
	readonly restoreStep?: (step: RestoreStep) => void;
	/** Tests only: the system whose rules a restore judges names by, so Windows' are tested on every system. */
	readonly restorePlatform?: NodeJS.Platform;
	/**
	 * Tests only: the format upgrade's steps (ADR 0032, call 8: production has none) and a call after each file it
	 * writes, to stop the process there.
	 */
	readonly upgrade?: UpgradePorts;
	/** The Node binary and this script, so `shipfr service start` can run the service as a new process. */
	readonly execPath?: string;
	readonly entry?: string;
	/** This process's id, recorded by the service it runs. */
	readonly pid?: number;
	/** Registers what a running service does on SIGTERM or SIGINT. */
	readonly onShutdownSignal?: (stop: () => void) => void;
	/** The module of the service's thread that names a file which keeps it busy (SHIP-707). None: nothing names it. */
	readonly stallWatch?: URL;
	/** The process's own standard input and output, for `shipfr mcp start` to speak MCP over. */
	readonly stdio?: { readonly input: Readable; readonly output: Writable };
	/**
	 * The funnel every log line goes through (ADR 0033); `bin.ts` makes it over the process's stderr, so its uncaught
	 * error handlers share the credentials it holds. One over `stderr` when left out.
	 */
	readonly logs?: LogFunnel;
	/** Tests only: what `shipfr open` and `shipfr feedback` open links with, instead of the system's browser. */
	readonly browser?: Browser;
	/** Tests only: run in-process even while a service runs, to race the two. */
	readonly service?: "off";
	/**
	 * Tests only: how the service watches the projects' files. `folders` replaces the store's watcher (to make it
	 * fail), `hold` runs inside each reconcile's project lock (to make it slow), `sweepMs` sets the sweep, and
	 * `armLooked` hears when the full look after a project's watcher starts has run (to wait for it).
	 */
	readonly watch?: {
		readonly folders?: WatchFolders;
		readonly hold?: () => Promise<void>;
		readonly sweepMs?: number;
		readonly armLooked?: (path: string) => void;
	};
}

type ApiIo = Pick<
	AppIo,
	| "env"
	| "platform"
	| "node"
	| "arch"
	| "home"
	| "clock"
	| "ids"
	| "fileOps"
	| "runtime"
	| "backupRows"
	| "restoreStep"
	| "restorePlatform"
	| "upgrade"
	| "entry"
>;

/**
 * The real adapters: files, the registry, the project locks, the runtime store and the search index in the data
 * folder, the clock and new UIDs. The runtime store opens `runtime.sqlite` only when a write first needs it, and the
 * index opens `index.sqlite` only for a search or an index command.
 */
function realPorts(
	io: ApiIo,
	/** The local service as `shipfr service status` finds it, for diagnostics. */
	serviceStatus: () => Promise<ServiceStatus | null>,
	/** The process `shipfr doctor`'s checks run in (ADR 0034): the service's judges no install. */
	ranIn: HealthRanIn,
	/** Hears which file's text is worked on: the service's stall watch. */
	workingOn?: StallWatch["working"],
): Ports & {
	readonly health: HealthPorts;
	readonly activity: FileActivityStore;
	readonly limits: LimitsSource;
	readonly retention: RetentionSource;
	readonly close: () => void;
} {
	const located = resolveDataFolder(io);
	// `main` asked first and refused it in words; this is for a caller of its own, such as a test.
	if (!located.ok) throw new PortFailure(located.error);
	const dataFolder = located.value;
	const diagnosticsFiles = createDiagnosticsFiles(dataFolder);
	const runtime: FileRuntimeStore = createFileRuntimeStore(dataFolder);
	// The limits in config.json (ADR 0033), read again whenever the file changes: every reader and writer keeps them.
	const limits = createFileLimits(dataFolder);
	// Retention in config.json (ADR 0033), read the same way: what activity records and keeps, prune's ages, transcripts.
	const retention = createFileRetention(dataFolder);
	// The running service's token and read token, which no project file, index row or snippet may hold (ADR 0033, 0035).
	const credentials = createLiveCredentials(dataFolder);
	const index = createFileSearchIndex(dataFolder, { credentials });
	const activity = createFileActivityStore(dataFolder, {
		retention: () => {
			const chosen = retention.current();
			return { days: chosen.activity_days, entries: chosen.activity_entries };
		},
	});
	return {
		runtime: io.runtime === undefined ? runtime : io.runtime(runtime),
		index,
		credentials,
		activity,
		close: () => {
			runtime.close();
			index.close();
			activity.close();
		},
		content: createFileContentStore({
			limits,
			platform: io.platform,
			places: placesOf(io),
			...(workingOn === undefined ? {} : { workingOn }),
			...(io.fileOps === undefined ? {} : { fileOps: io.fileOps }),
		}),
		limits,
		retention,
		settings: createSettingsFile(dataFolder),
		seals: createReviewSeals(dataFolder),
		// Backups (ADR 0032): the service writes them only into `backups/`; `--output` is the CLI's own process's.
		backup: {
			files: createShipfrFilesReader({ places: placesOf(io) }),
			writer: createZipWriter(),
			folder: createBackupFolder(dataFolder),
			rows: io.backupRows === undefined ? runtime : io.backupRows(runtime),
			key: createBackupKeyReader(dataFolder),
			version: VERSION,
			// Restores (ADR 0032): the service restores only into the home; the CLI's process also into --into, and only
			// it trusts a key, after a person confirms at its terminal.
			archive: createBackupArchiveReader(),
			restore: createRestoreFolders(dataFolder, { platform: io.restorePlatform ?? io.platform }),
			importer: runtime,
			trusted: createTrustedKeys(dataFolder),
			...(io.restoreStep === undefined ? {} : { restoreStep: io.restoreStep }),
		},
		// `shipfr diagnostics` (ADR 0033): this machine's facts, read the same way in-process and in the service.
		diagnostics: {
			shipfr: {
				version: VERSION,
				node: io.node ?? "unknown",
				platform: io.platform,
				arch: io.arch ?? "unknown",
				install: INSTALL,
			},
			homes: homesOf(io.home),
			inspectDataFolder: diagnosticsFiles.inspectDataFolder,
			readSettings: diagnosticsFiles.readSettings,
			readLog: diagnosticsFiles.readLog,
			serviceStatus,
			files: createShipfrFilesReader({ places: placesOf(io) }),
		},
		health: healthPorts(io, dataFolder, ranIn),
		// No format upgrade step exists yet (ADR 0032, call 8); tests give their own.
		...(io.upgrade === undefined ? {} : { upgrade: io.upgrade }),
		registry: createFileRegistry(dataFolder),
		agents: createFileAgents(dataFolder),
		backlog: createBacklogReader({ limits, places: placesOf(io) }),
		bundle: createBundleReader({ limits }),
		git: createGitReader({ env: io.env, platform: io.platform }),
		// SHIPFR_PROJECTS_HOME and ~/ShipFR (ADR 0016): the home, from the environment bin.ts passes.
		home: createHomeFolders({ env: io.env, home: io.home, platform: io.platform }),
		locks: createFileProjectLocks(dataFolder),
		clock: io.clock ?? { now: () => new Date() },
		ids: io.ids ?? { uuid: () => randomUUIDv7() },
	};
}

/**
 * `shipfr doctor`'s own reads (ADR 0034): the data folder's facts in every process, and the install's (Node, PATH, the
 * MCP clients' files) only in the process whose environment is the caller's, never in the service's.
 */
function healthPorts(io: ApiIo, dataFolder: string, ranIn: HealthRanIn): HealthPorts {
	const files = createHealthFiles(dataFolder);
	return {
		ranIn,
		// Fixes are written for the shell a person here pastes them in: PowerShell on Windows (ADR 0036).
		shell: fixShellOf(io.platform),
		inspectFolder: files.inspectFolder,
		schemas: files.schemas,
		readJournal: files.readJournal,
		seals: createSealChecks(dataFolder),
		...(ranIn === "service"
			? {}
			: {
					install: {
						node: io.node ?? null,
						findShipfr: () =>
							findShipfr({
								path: io.env.PATH ?? "",
								entry: io.entry,
								version: VERSION,
								platform: io.platform,
								...(io.env.PATHEXT === undefined ? {} : { pathext: io.env.PATHEXT }),
							}),
						readMcpClients: (ask) =>
							readMcpClients(
								{
									home: io.home,
									env: io.env,
									platform: io.platform,
									...(io.entry === undefined ? {} : { entry: io.entry }),
								},
								ask,
							),
					},
				}),
	};
}

/**
 * What the service runs: ShipFR over the real adapters, its writes published through the reconciler's sink to the
 * event log, the watching of every registered project's files, which publishes outside changes to the same log, and
 * settling the writes processes left open, once as it starts.
 * The CLI in-process runs `createShipfr(realPorts(io))` with only the activity log to tell, and nothing to watch.
 */
export function createServing(
	io: ApiIo & Pick<AppIo, "watch">,
	log: LogSink,
	/** For diagnostics; none answers that the service's state can't be told. */
	serviceStatus: () => Promise<ServiceStatus | null> = async () => null,
): (
	events: EventSink,
	workingOn?: StallWatch["working"],
) => {
	api: ShipfrApi;
	images: ImageReader;
	watching: ProjectWatching;
	recover: () => Promise<void>;
	close: () => void;
	requestBytes: number;
} {
	return (events, workingOn) => {
		const base = realPorts(io, serviceStatus, "service", workingOn);
		// Read once as the service starts (ADR 0033): a change needs a restart, which setSettings says.
		const requestBytes = base.limits.current().request_bytes;
		const ports = { ...base, runningService: async () => ({ request_bytes: requestBytes }) };
		// Each change goes to the event stream and the activity log (ADR 0024); a skipped entry is logged once per reason.
		const logged = new Set<string>();
		const recorder = createActivitySink(
			ports.activity,
			ports.clock,
			(skipped) => {
				if (logged.has(skipped.reason)) return;
				logged.add(skipped.reason);
				log("activity", `not recorded: ${skipped.message}`);
			},
			ports.retention,
		);
		// The watching's reads take turns with the requests (SHIP-148.2).
		const reconciler = createReconciler(
			{ ...ports, events: fanOut(recorder, events), pause: createTurns() },
			io.watch?.hold === undefined ? {} : { hold: io.watch.hold },
		);
		const shipfr = createShipfr({ ...ports, events: reconciler.sink });
		return {
			api: shipfr,
			images: shipfr,
			// Settled as each project's next write would settle it, its claim changes published like a write's.
			recover: async () => {
				for (const result of await settleOnStart({ ...ports, events: reconciler.sink })) {
					log(
						"settle",
						result.kind === "settled"
							? `settled ${result.settled} interrupted ${result.settled === 1 ? "write" : "writes"} in ${result.project}${result.blocked > 0 ? ` (${result.blocked} blocked until someone sees the file)` : ""}`
							: `left interrupted writes in ${result.project} for its next write: ${result.reason}`,
					);
					if (result.kind === "settled") {
						for (const warning of result.warnings) log("settle", `${result.project}: ${warning}`);
					}
				}
			},
			watching: createProjectWatching({
				reconciler,
				watchFolders:
					io.watch?.folders ??
					((root, onHint, mounts) =>
						watchProjectFolders(root, onHint, mounts, { places: placesOf(io) })),
				log,
				...(io.watch?.sweepMs === undefined ? {} : { sweepMs: io.watch.sweepMs }),
				...(io.watch?.armLooked === undefined ? {} : { onArmLook: io.watch.armLooked }),
			}),
			close: ports.close,
			requestBytes,
		};
	};
}

/**
 * Runs one `shipfr` command and returns its exit code. Commands go through the local service when it runs, and run
 * in-process otherwise. `shipfr service start --foreground` returns once the service answers; the process then
 * keeps serving until the service stops.
 */
export function main(given: AppIo): Promise<number> {
	const stdout = dropOnceClosed(given.stdout);
	const stderr = dropOnceClosed(given.stderr);
	// Every log line goes through the funnel (ADR 0033): the service's to its log, MCP's to its client's stderr.
	const logs = given.logs ?? createLogFunnel((text) => stderr.write(text));
	// Asked once, before anything is made: everything below gets this folder, always an absolute path (SHIP-653).
	const located = resolveDataFolder(given);
	if (!located.ok) return refusedRun(given, stdout, stderr, logs, located.error);
	const dataFolder = located.value;
	// With no home at all, the root stands for it, as Docker has it: never the working folder.
	const io = given.home === "" ? { ...given, home: parse(dataFolder).root } : given;
	const left = leftByEmptyHome(given);
	if (left !== null) {
		if (logs.mode !== "cli") logs.line(logs.mode, left);
		else if (!io.argv.includes("--json")) stderr.write(`warning: ${oneLine(left)}\n`);
	}
	const files = createServiceFiles(dataFolder);
	// The service's status, for diagnostics: asked of the service control made below, the same in either path.
	let control: ServiceControl | undefined;
	const serviceStatus = async (): Promise<ServiceStatus | null> => {
		const status = await control?.status();
		return status?.ok === true ? status.value : null;
	};
	const ports = realPorts(io, serviceStatus, "cli");
	// In-process, a write's change is told only to the activity log (ADR 0024): no stream, nothing watched.
	const inProcess = createShipfr({
		...ports,
		// A service running beside this process (another version's): its request body limit isn't known here.
		runningService: async () => {
			const { record, lock, lockDead } = await files.read();
			return record !== null && lock !== null && !lockDead ? { request_bytes: null } : null;
		},
		events: createActivitySink(ports.activity, ports.clock, undefined, ports.retention),
		// `export archive` writes its file here, never through the service (ADR 0025).
		archive: {
			files: createShipfrFilesReader({ places: placesOf(io) }),
			writer: createZipWriter(),
			version: VERSION,
		},
		// `export site` writes its folder here too (ADR 0034), with the web app's static renderer loaded only for it.
		site: {
			files: createShipfrFilesReader({ places: placesOf(io) }),
			writer: createSiteFolderWriter(),
			renderer: loadSiteRenderer,
			version: VERSION,
		},
	});
	// Read-only (ADR 0035), the control sends the read token, never the token, even to see that the service answers.
	const makeControl = (readOnly: boolean): LocalServiceControl =>
		createServiceControl({
			files,
			settings: createServiceSettings(dataFolder),
			version: VERSION,
			env: io.env,
			pid: io.pid ?? 0,
			cwd: io.cwd,
			platform: io.platform,
			serving: createServing(io, logs.service, serviceStatus),
			log: logs.service,
			hold: logs.hold,
			// An installed package's files are replaced by an upgrade while its service may go on; a checkout's are rebuilt.
			web: async () => (INSTALL === "package" ? loadWebApp(WEB_ROOT) : createWebApp(WEB_ROOT)),
			...(io.user === undefined ? {} : { user: io.user }),
			home: io.home,
			...(io.ownerUid === undefined ? {} : { ownerUid: io.ownerUid }),
			...(io.execPath === undefined ? {} : { execPath: io.execPath }),
			...(io.entry === undefined ? {} : { entry: io.entry }),
			...(io.onShutdownSignal === undefined ? {} : { onShutdownSignal: io.onShutdownSignal }),
			...(io.stallWatch === undefined ? {} : { stallWatch: io.stallWatch }),
			...(readOnly ? { readOnly } : {}),
		});
	const service = makeControl(false);
	const readOnlyService = makeControl(true);
	control = service;
	const api =
		io.service === "off"
			? inProcess
			: ownHome(routedApi(inProcess, files, VERSION), inProcess, io.env);
	// Read-only (ADR 0035): every call through the service with its read token, starting it when none runs, and a
	// service of another version refused. Only `shipfr doctor`'s checks run here; the exports write in this process.
	const readOnlyApi: ShipfrApi = {
		...serviceApi({
			askedBy: "a read-only shipfr command",
			files,
			version: VERSION,
			control: readOnlyService,
			log: () => undefined,
			hold: logs.hold,
			readOnly: true,
		}).api,
		checkHealth: (input) => inProcess.checkHealth(input),
	};
	const run = runCli({
		...processIo(io, stdout, stderr, logs),
		exportArchive: ({ output, ...input }) =>
			inProcess.exportArchive({
				...input,
				...(output === undefined ? {} : { output: resolve(io.cwd, output) }),
			}),
		exportSite: ({ output, ...input }) =>
			inProcess.exportSite({
				...input,
				...(output === undefined ? {} : { output: resolve(io.cwd, output) }),
			}),
		writeBackup: ({ output, ...input }) =>
			inProcess.writeBackup({
				...input,
				...(output === undefined ? {} : { output: resolve(io.cwd, output) }),
			}),
		// `backup restore --into` and a key's trust: this process only, never the service (ADR 0032).
		restoreBackupInto: ({ backup, into, ...input }) =>
			inProcess.restoreBackupInto({
				...input,
				backup: resolve(io.cwd, backup),
				into: resolve(io.cwd, into),
			}),
		trustBackupKey: ({ backup, ...input }) =>
			inProcess.trustBackupKey({ ...input, backup: resolve(io.cwd, backup) }),
		// `project check` (ADR 0037): this process reads the folder, never the service. The registry and Git are only
		// read, to find the project of a folder with none of its own; no index, lock or runtime store is used. The seal
		// check is doctor's, which never sets a looser key's mode back.
		checkProject: (input) =>
			checkProject(
				{
					content: ports.content,
					files: createShipfrFilesReader({ places: placesOf(io) }),
					seals: createSealChecks(dataFolder),
					registry: ports.registry,
					git: ports.git,
				},
				input,
			),
		api,
		readOnlyApi,
		service,
		readOnlyService,
		mcp: createMcpControl({
			cwd: io.cwd,
			version: VERSION,
			api: (readOnly, actor) =>
				mcpApi({
					askedBy: `shipfr mcp start (${actor})`,
					files,
					version: VERSION,
					control: readOnly ? readOnlyService : service,
					log: logs.mcp,
					hold: logs.hold,
					readOnly,
					// `health_check` with no service running judges this MCP server's own environment (ADR 0034).
					local: createShipfr({ ...ports, health: { ...ports.health, ranIn: "mcp" } }),
				}),
			log: logs.mcp,
			hold: logs.hold,
			...(io.user === undefined ? {} : { user: io.user }),
			...(io.stdio === undefined ? {} : { stdio: io.stdio }),
			...(io.onShutdownSignal === undefined ? {} : { onShutdownSignal: io.onShutdownSignal }),
			setup: (input) =>
				mcpSetup(
					{
						api: input.read_only === true ? readOnlyApi : api,
						env: io.env,
						home: io.home,
						platform: io.platform,
						...(io.entry === undefined ? {} : { entry: io.entry }),
					},
					input,
				),
			doctor: (input) =>
				mcpDoctor(
					{
						cwd: io.cwd,
						env: io.env,
						home: io.home,
						version: VERSION,
						api: input.read_only === true ? readOnlyApi : api,
						service: input.read_only === true ? readOnlyService : service,
						platform: io.platform,
						...(io.entry === undefined ? {} : { entry: io.entry }),
					},
					input,
				),
		}),
		holders: heldTokens(createHolderTokens(dataFolder), logs.hold),
	});
	// The command has finished with this process's runtime store (a service started here has its own).
	return run.finally(ports.close);
}

/** What a run takes from its process, whether or not it has a data folder. */
function processIo(io: AppIo, stdout: OutputStream, stderr: OutputStream, logs: LogFunnel) {
	return {
		...io,
		homes: homesOf(nonEmpty(io.env.HOME) ?? io.home),
		stdout,
		// The service's stderr is its log: an `error:` line from a failed serve goes through the funnel (ADR 0033).
		stderr: logs.mode === "service" ? funnelledOutput(logs.service) : stderr,
		stderrIsLog: logs.mode !== "cli",
		stdin: inputOf(io.stdin),
		readFile: async (path: string) => new Uint8Array(await readFile(resolve(io.cwd, path))),
		writeFile: (path: string, bytes: Uint8Array) => writeWhole(resolve(io.cwd, path), bytes),
		writeNewFile: (path: string, bytes: Uint8Array, options?: { readonly shared?: boolean }) =>
			writeNew(resolve(io.cwd, path), bytes, options?.shared === true),
		browser: io.browser ?? systemBrowser(io.platform, io.env),
		// What `shipfr feedback` fills its form in with (SHIP-366).
		...(io.node === undefined ? {} : { host: { platform: io.platform, node: io.node } }),
		version: VERSION,
	};
}

/**
 * A run whose data folder is refused (SHIP-653): help, the version and usage errors as always, and every call answers
 * with the reason. Nothing is made or written. `mcp start` serves too, since a client shows of a server that exits only
 * that it failed: each tool then gives the reason and how to fix it.
 */
function refusedRun(
	io: AppIo,
	stdout: OutputStream,
	stderr: OutputStream,
	logs: LogFunnel,
	error: ShipfrError,
): Promise<number> {
	const refuse = async (): Promise<Outcome<never>> => ({ ok: false, error });
	const api = failingApi<ShipfrApi>(error);
	const service = failingApi<LocalServiceControl>(error);
	return runCli({
		...processIo(io, stdout, stderr, logs),
		refused: error,
		api,
		readOnlyApi: api,
		service,
		readOnlyService: service,
		holders: failingApi<HolderTokens>(error),
		exportArchive: refuse,
		exportSite: refuse,
		writeBackup: refuse,
		restoreBackupInto: refuse,
		trustBackupKey: refuse,
		checkProject: refuse,
		mcp: createMcpControl({
			cwd: io.cwd,
			version: VERSION,
			api: () => ({ api, ensure: refuse, serviceVersion: async () => null }),
			log: logs.mcp,
			...(io.stdio === undefined ? {} : { stdio: io.stdio }),
			...(io.onShutdownSignal === undefined ? {} : { onShutdownSignal: io.onShutdownSignal }),
			setup: refuse,
			doctor: refuse,
		}),
	});
}

/** The CLI's holder tokens, each handed to the log funnel as it is read, so no log line shows it (ADR 0033). */
function heldTokens(tokens: HolderTokens, hold: (credential: string) => void): HolderTokens {
	const held = <T extends Outcome<string | null>>(outcome: T): T => {
		if (outcome.ok && outcome.value !== null) hold(outcome.value);
		return outcome;
	};
	return {
		tokenFor: async (actor) => held(await tokens.tokenFor(actor)),
		existingToken: async (actor) => held(await tokens.existingToken(actor)),
	};
}

/**
 * With SHIPFR_PROJECTS_HOME set, the calls that resolve the home run in this process, so the variable is always the
 * command's own: a running service resolves the home with the environment it was started with (ADR 0016). They take
 * the same locks as the service; a project made here is followed by the service's next sweep of the registry.
 */
function ownHome(api: ShipfrApi, inProcess: ShipfrApi, env: AppIo["env"]): ShipfrApi {
	if ((env.SHIPFR_PROJECTS_HOME ?? "") === "") return api;
	return {
		...api,
		home: inProcess.home,
		setHome: inProcess.setHome,
		createProject: inProcess.createProject,
		restoreBackup: inProcess.restoreBackup,
		listProjects: inProcess.listProjects,
		workspace: inProcess.workspace,
	};
}

/**
 * The built web app, beside this app's code: `apps/shipfr/web/` in the repository (written by `pnpm build:web`) and
 * `web/` in the installed package, which the pack copies there (ADR 0007).
 */
const WEB_ROOT = fileURLToPath(new URL("../web/", import.meta.url));

/**
 * The web app's static renderer (ADR 0034), beside this app's code: `apps/shipfr/static/render.js` in the repository
 * (written by `pnpm build:web`) and `static/render.js` in the installed package. Loaded only by `export site`, so no
 * other command pays for React.
 */
const SITE_RENDERER = new URL("../static/render.js", import.meta.url);

async function loadSiteRenderer(): Promise<SiteRenderer> {
	let loaded: { readonly siteRenderer?: SiteRenderer };
	try {
		loaded = (await import(SITE_RENDERER.href)) as { readonly siteRenderer?: SiteRenderer };
	} catch (error) {
		throw new PortFailure({
			code: "internal",
			message: `The static site renderer can't be loaded from ${fileURLToPath(SITE_RENDERER)}: ${error instanceof Error ? error.message : String(error)}.`,
			hint: "Reinstall shipfr; in a checkout, run pnpm build:web.",
		});
	}
	if (loaded.siteRenderer === undefined) {
		throw new PortFailure({
			code: "internal",
			message: `${fileURLToPath(SITE_RENDERER)} is not the static site renderer.`,
			hint: "Reinstall shipfr; in a checkout, run pnpm build:web.",
		});
	}
	return loaded.siteRenderer;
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
		// One typed line (ADR 0026's confirmation): a terminal hands over a line at a time, so this reads up to its end.
		readLine: async () => {
			let text = "";
			for await (const chunk of stream ?? []) {
				text += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
				const end = text.indexOf("\n");
				if (end >= 0) return text.slice(0, end).replace(/\r$/, "");
			}
			return text === "" ? null : text;
		},
	};
}

function nonEmpty(value: string | undefined): string | undefined {
	return value === undefined || value === "" ? undefined : value;
}

/**
 * The home as given and as its real path, each shown as `~` in diagnostics and the CLI's output. The system's own
 * realpath, as ShipFR's recorded paths take it: on Windows it expands a short 8.3 name such as `RUNNER~1` (SHIP-364.3).
 */
function homesOf(home: string): string[] {
	try {
		const real = realpathSync.native(home);
		return real === home ? [home] : [home, real];
	} catch {
		return [home];
	}
}

/**
 * Where this `shipfr` runs from: a checkout's build has the sources beside it (`src/bin.ts`); the installed package
 * holds only `dist/`.
 */
const INSTALL: InstallKind = existsSync(fileURLToPath(new URL("../src/bin.ts", import.meta.url)))
	? "checkout"
	: "package";

const VERSION: string = (
	JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
		version: string;
	}
).version;

/**
 * A file a command writes (`export bundle --output`): a temporary file beside it, then a rename over it, so the file is
 * whole or as it was. Answers its absolute path.
 */
async function writeWhole(target: string, bytes: Uint8Array): Promise<string> {
	const temporary = join(dirname(target), `.${basename(target)}.${randomUUIDv7()}.tmp`);
	try {
		await writeFile(temporary, bytes, { flag: "wx" });
		await rename(temporary, target);
	} catch (error) {
		await rm(temporary, { force: true });
		throw error;
	}
	return target;
}

/**
 * A new file readable only by the user (`diagnostics`, ADR 0033), or `shared` with the umask's mode (a read-only
 * run's `--output`, ADR 0035): written whole to a temporary file made exclusively, flushed, then linked to its name,
 * which fails when anything is there. Answers its path, or null then; with something there already, it makes nothing
 * beside it either, so its folder is left as it was.
 */
async function writeNew(target: string, bytes: Uint8Array, shared = false): Promise<string | null> {
	const there = await lstat(target).then(
		() => true,
		() => false,
	);
	if (there) return null;
	const temporary = join(dirname(target), `.${basename(target)}.${randomUUIDv7()}.tmp`);
	try {
		const handle = await open(temporary, "wx", shared ? 0o666 : 0o600);
		try {
			await handle.writeFile(bytes);
			await handle.sync();
		} finally {
			await handle.close();
		}
		// The process's umask can only take bits away; set it plainly all the same.
		if (!shared) await chmod(temporary, 0o600);
		try {
			await link(temporary, target);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") return null;
			throw error;
		}
		return target;
	} finally {
		await rm(temporary, { force: true });
	}
}
