import type { DiagnosticCode, Severity } from "./diagnostic.ts";
import type { ErrorCode } from "./errors.ts";
import type { ProjectState } from "./records.ts";
import type { IndexProjectState } from "./search.ts";
import type { SecretPattern } from "./secrets.ts";
import type { OwnerCheckState, ServiceSettings } from "./service.ts";

// `shipfr diagnostics` (ADR 0033, SHIP-346.6): one readable JSON file, made only when a person runs the command, with
// secrets and content left out, to read before sharing. Nothing is ever sent.

/** The file's `format`. */
export const DIAGNOSTICS_FORMAT = "shipfr-diagnostics";

/** The file's `version`: it stays 1 while keys are only added. */
export const DIAGNOSTICS_VERSION = 1;

/** How many of `service.log`'s last lines the file keeps. */
export const DIAGNOSTICS_LOG_LINES = 200;

/** The file's sections, in the order the file and the command's summary give them. */
export const DIAGNOSTICS_SECTIONS = [
	"shipfr",
	"settings",
	"data_folder",
	"service",
	"projects",
	"log",
	"redactions",
] as const;

export type DiagnosticsSection = (typeof DIAGNOSTICS_SECTIONS)[number];

/**
 * The bundle, as `collectDiagnostics` answers it and the file holds it, pretty-printed. It holds no body, title,
 * label, comment, document text, actor, agent or person name, token or key, and no absolute path: the home is `~`, a
 * project's folder `<KEY>` and any other absolute path `<path>`.
 */
export interface DiagnosticsBundle {
	readonly format: typeof DIAGNOSTICS_FORMAT;
	readonly version: typeof DIAGNOSTICS_VERSION;
	/** When it was made, ISO 8601 in UTC. */
	readonly created_at: string;
	readonly shipfr: DiagnosticsShipfr;
	readonly settings: DiagnosticsSettings;
	readonly data_folder: DiagnosticsDataFolder;
	readonly service: DiagnosticsService;
	/** One per registered project, in `project list`'s order. */
	readonly projects: readonly DiagnosticsProject[];
	readonly log: DiagnosticsLog;
	readonly redactions: DiagnosticsRedactions;
}

/** Where `shipfr` runs from: the installed package, or a build in a checkout of the repository. */
export type InstallKind = "package" | "checkout";

/** This ShipFR and the Node it runs on. */
export interface DiagnosticsShipfr {
	readonly version: string;
	/** `process.version`, such as `v26.13.1`. */
	readonly node: string;
	/** `process.platform`, such as `linux`. */
	readonly platform: string;
	/** `process.arch`, such as `x64`. */
	readonly arch: string;
	readonly install: InstallKind;
}

/**
 * The machine's settings in the data folder's `config.json`: `service` with its defaults filled in, and `limits` and
 * `retention` as the file holds them (null when it has none).
 */
export interface DiagnosticsSettings {
	/** False when `config.json` can't be read; the values are then the defaults. */
	readonly readable: boolean;
	readonly service: ServiceSettings;
	readonly limits: unknown;
	readonly retention: unknown;
}

/** The data folder: its known files and the schema versions of its SQLite files. */
export interface DiagnosticsDataFolder {
	/** Where it is: `~/…` inside the home, `<path>` elsewhere. */
	readonly path: string;
	readonly exists: boolean;
	readonly files: readonly DiagnosticsDataFile[];
	/** Each SQLite file's `user_version`, read without opening it for writing; null when absent or unreadable. */
	readonly schemas: {
		readonly runtime: number | null;
		readonly index: number | null;
		readonly activity: number | null;
	};
}

/** One known file or folder of the data folder. A credential's content and size are never read. */
export interface DiagnosticsDataFile {
	/** Relative to the data folder, `/`-separated; a folder ends with `/`. */
	readonly name: string;
	/** One of ShipFR's credential store (ADR 0033): its mode and owner only. */
	readonly credential: boolean;
	/** What is there, never followed: null when nothing is. */
	readonly kind: "file" | "folder" | "link" | "other" | null;
	/** Bytes, for a file that isn't a credential; else null. */
	readonly size: number | null;
	/** The permission bits in octal, such as `0600`; null when absent. */
	readonly mode: string | null;
	/** Whether the user running ShipFR owns it; null when absent or where the system doesn't say. */
	readonly owned: boolean | null;
}

/** The local service, as `shipfr service status` finds it. */
export interface DiagnosticsService {
	readonly running: boolean;
	/** Not running, but a killed service's files are still there. */
	readonly stale: boolean;
	readonly version: string | null;
	readonly port: number | null;
	/** Whether it answers from the local network too (ADR 0022); null when it isn't running. */
	readonly network: boolean | null;
	readonly owner_check: OwnerCheckState | null;
	readonly uptime_seconds: number | null;
}

/** One registered project, by key and UID only. */
export interface DiagnosticsProject {
	readonly key: string | null;
	readonly uid: string;
	readonly state: ProjectState;
	/** The descriptor's `schema_version`; null when it can't be read. */
	readonly schema_version: number | null;
	readonly archived: boolean;
	/**
	 * The files of each record kind: the `*.md` files of each folder of `.shipfr/` by its name (`issues`, `comments`,
	 * `git-links`, …), and `documents`, every document its mounts list.
	 */
	readonly records: Readonly<Record<string, number>>;
	/** The descriptor's and issues' diagnostics and the mounts' warnings, by code, with no message. */
	readonly diagnostics: readonly DiagnosticsCount[];
	/** Its documentation mounts. */
	readonly mounts: number;
	/** How current its part of the search index is (`index status`). */
	readonly index: IndexProjectState;
}

/** One diagnostic code in a project: how often, and in which files. */
export interface DiagnosticsCount {
	/** A diagnostic's code, or an error's where a part couldn't be read (`io.failure` on `.shipfr/issues`). */
	readonly code: DiagnosticCode | ErrorCode;
	readonly severity: Severity;
	readonly count: number;
	/**
	 * Project-relative, sorted. An issue file is named by its ID (`.shipfr/issues/ATL-42-….md`): the rest of its name is
	 * made from its title.
	 */
	readonly files: readonly string[];
}

/** `service.log`'s last lines, each through the log funnel again. */
export interface DiagnosticsLog {
	readonly present: boolean;
	readonly lines: readonly string[];
	/** The lines before the ones kept. */
	readonly omitted: number;
}

/**
 * Every secret the bundle kept out, by pattern name: each value masked in its text (`[redacted:<pattern>]`), and
 * each secret a project file holds (its `content.secret_suspected`), left out with the file's text.
 */
export type DiagnosticsRedactions = Readonly<Partial<Record<SecretPattern, number>>>;

/** One section and its one-line summary, as `shipfr diagnostics` prints it. */
export interface DiagnosticsSectionSummary {
	readonly name: DiagnosticsSection;
	readonly summary: string;
}

/** What `shipfr diagnostics` wrote: `--json`'s data. */
export interface DiagnosticsWritten {
	/** The file's absolute path, or `-` for standard output. */
	readonly path: string;
	readonly sections: readonly DiagnosticsSectionSummary[];
	readonly redactions: DiagnosticsRedactions;
}
