import type {
	ArchiveExport,
	BackupCreated,
	BackupKeyTrusted,
	BackupRestored,
	ExportArchiveInput,
	ExportSiteInput,
	McpControl,
	Outcome,
	ProjectChecker,
	RestoreIntoInput,
	ServiceControl,
	ShipfrApi,
	ShipfrError,
	SiteExport,
	TrustBackupKeyInput,
	WriteBackupInput,
} from "@shipfr/contracts";

// Everything the CLI takes from its process.

export interface OutputStream {
	write(text: string): unknown;
	readonly isTTY?: boolean;
	/** The terminal width, when it is one. */
	readonly columns?: number;
}

/** Standard input, read only when a command asks for it (`--body-file -`). */
export interface InputStream {
	/** True when it is a terminal: the CLI then refuses to wait for typed input. */
	readonly isTTY?: boolean;
	/** Everything until the end of the stream. */
	readAll(): Promise<Uint8Array>;
	/**
	 * One line the person types, without its line break; null at the end of the stream. Only asked for on a terminal,
	 * to confirm a person's own act (`issue approve`, ADR 0026).
	 */
	readLine?(): Promise<string | null>;
}

/** Everything the CLI uses from its process, passed in, so it runs the same in tests and reads nothing global. */
export interface CliIo {
	/** The arguments after the program name. */
	readonly argv: readonly string[];
	readonly cwd: string;
	readonly env: Readonly<Record<string, string | undefined>>;
	/**
	 * The user's home folder as given and its real path when that differs, each shown as `~` (SHIP-364.3). None: `HOME`
	 * alone.
	 */
	readonly homes?: readonly string[];
	readonly stdin: InputStream;
	/** The bytes of a file a command names, such as `--body-file notes.md`, relative to `cwd`. */
	readFile(path: string): Promise<Uint8Array>;
	/**
	 * Writes a file a command names, such as `export bundle --output bundle.jsonl`, relative to `cwd`: whole or not at
	 * all, replacing a file there. Answers the file's absolute path; throws with the system's message when it can't.
	 */
	writeFile(path: string, bytes: Uint8Array): Promise<string>;
	/**
	 * Writes a new file a command names (`diagnostics --output`), relative to `cwd`: whole, readable only by the user
	 * (0600) unless `shared` (then as `writeFile` makes one), and never over anything there. Answers its absolute
	 * path, or null when something is already there (left as it was); throws with the system's message when it can't.
	 */
	writeNewFile(
		path: string,
		bytes: Uint8Array,
		options?: { readonly shared?: boolean },
	): Promise<string | null>;
	readonly stdout: OutputStream;
	/**
	 * True when stderr is a log rather than a person's terminal: the service's (`service start --foreground`) or an MCP
	 * client's. A command that throws there is thrown on, so the process's crash handler logs it with its frames and
	 * exits; in a terminal the CLI reports it as `internal`, with no stack (ADR 0034).
	 */
	readonly stderrIsLog?: boolean;
	readonly stderr: OutputStream;
	readonly api: ShipfrApi;
	/**
	 * The API a read-only run calls (`--read-only` or SHIPFR_READ_ONLY, ADR 0035): every method through the service with
	 * its read token, starting the service when none runs, never in this process but `checkHealth`. None (a test's, or a
	 * help reader's): a read-only run's every call is refused.
	 */
	readonly readOnlyApi?: ShipfrApi;
	/**
	 * Writes the project's zip archive (`export archive`, ADR 0025) in this process, never through the service.
	 * `output` is relative to `cwd`; never replaces a file.
	 */
	exportArchive(input: ExportArchiveInput): Promise<Outcome<ArchiveExport>>;
	/**
	 * Writes a static site (`export site`, ADR 0034) in this process, never through the service. `output` is relative
	 * to `cwd`; never replaces anything.
	 */
	exportSite(input: ExportSiteInput): Promise<Outcome<SiteExport>>;
	/**
	 * Writes a backup to `--output` (`backup create`, ADR 0032) in this process, never through the service. `output` is
	 * relative to `cwd`; never replaces a file.
	 */
	writeBackup(input: WriteBackupInput): Promise<Outcome<BackupCreated>>;
	/**
	 * Restores a backup into `--into` (`backup restore`, ADR 0032) in this process, never through the service. `backup`
	 * and `into` are relative to `cwd`.
	 */
	restoreBackupInto(input: RestoreIntoInput): Promise<Outcome<BackupRestored>>;
	/**
	 * Trusts a backup's review key for its restored project (`backup trust`, a terminal restore's step 7, ADR 0032) in
	 * this process, only after a person confirms at the terminal. `backup` is relative to `cwd`.
	 */
	trustBackupKey(input: TrustBackupKeyInput): Promise<Outcome<BackupKeyTrusted>>;
	/**
	 * Checks a project folder's files (`project check`, ADR 0037) in this process, never through the service: it reads
	 * the folder, registered or not, and changes nothing in the project or the data folder. `path` is relative to `cwd`.
	 */
	readonly checkProject: ProjectChecker["checkProject"];
	/** Starts, inspects and stops the local service. */
	readonly service: ServiceControl;
	/**
	 * The control a read-only run uses (ADR 0035): it sends the service's read token, never its token, and refuses
	 * `stop` and `set`. None (a test's) refuses every call of a read-only run.
	 */
	readonly readOnlyService?: ServiceControl;
	/** A warning about where this run works, not about its command: one line on stderr before it, not with `--json`. */
	readonly notice?: string;
	/**
	 * Why no command that needs ShipFR's data can work here, such as a data folder that isn't an absolute path (SHIP-653):
	 * what `api`, `service` and the rest then answer. `mcp start` serves all the same, so that its client can show it.
	 */
	readonly refused?: ShipfrError;
	/** Serves MCP on standard input and output (`shipfr mcp start`). */
	readonly mcp: McpControl;
	/** Opens a link in the person's default browser (`shipfr open`, `shipfr feedback`). */
	readonly browser: Browser;
	/** The CLI's claim tokens, one per actor, kept where only the user can read them (SHIP-41). */
	readonly holders: HolderTokens;
	/** The OS user's name: the actor of a claim when neither --actor nor SHIPFR_ACTOR gives one. */
	readonly user?: string;
	/** The clock, for a window measured back from now (`inbox --resolved`); the system's when left out. */
	readonly clock?: { now(): Date };
	readonly version: string;
	/**
	 * The machine `shipfr feedback` describes in its link: Node's platform (`darwin`, `linux`, `win32`) and its version
	 * (`v24.16.0`). Left out, the link names neither.
	 */
	readonly host?: { readonly platform: string; readonly node: string };
}

/** Where the CLI keeps each actor's claim token; the token is never printed or put on a command line. */
export interface HolderTokens {
	tokenFor(actor: string): Promise<Outcome<string>>;
	/** The actor's token if it ever claimed; null otherwise. Creates nothing. */
	existingToken(actor: string): Promise<Outcome<string | null>>;
}

/** The person's default browser. */
export interface Browser {
	/** Asks the system to open `url`; false when no browser could be started. */
	open(url: string): Promise<boolean>;
}
