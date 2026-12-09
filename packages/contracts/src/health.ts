import type { Scope } from "./api.ts";
import type { DiagnosticCode } from "./diagnostic.ts";
import type { ErrorCode } from "./errors.ts";

// `shipfr doctor` (ADR 0034, SHIP-357.5): what is wrong and how to fix it, from one read of this machine's ShipFR.
// Nothing is written, started, rebuilt or settled.

/** The groups of checks, in the order a report gives them. */
export const HEALTH_GROUPS = ["install", "data", "service", "project", "links", "index"] as const;
export type HealthGroup = (typeof HEALTH_GROUPS)[number];

/** Each check's name, in the order a report gives them within its group (ADR 0034's table). */
export const HEALTH_CHECK_NAMES = [
	"node",
	"path",
	"mcp",
	"folder",
	"registry",
	"stores",
	"service",
	"state",
	"format",
	"git",
	"copies",
	"checkouts",
	"journal",
	"bindings",
	"reviews",
	"fork",
	"documents",
	"records",
	"index",
] as const;
export type HealthCheckName = (typeof HEALTH_CHECK_NAMES)[number];

/** `ok`; `warn`: worth fixing, nothing fails for it yet; `fail`: something fails until it is fixed; `skipped`. */
export type HealthStatus = "ok" | "warn" | "fail" | "skipped";

/** The codes only `doctor` gives: a finding's code, never an error's (ADR 0034). */
export const DOCTOR_FINDINGS = [
	"doctor.node_old",
	"doctor.data_folder",
	"doctor.duplicate_uid",
	"doctor.store",
	"doctor.link_unresolved",
	"doctor.checkout_gone",
	"doctor.fork_reviews",
	"doctor.fork_after",
] as const;
export type DoctorFinding = (typeof DOCTOR_FINDINGS)[number];

/** A finding's code: one of doctor's own, or an error or diagnostic code ShipFR already has. */
export type HealthCode = DoctorFinding | ErrorCode | DiagnosticCode;

/** Where a report was made, which decides the `install` checks (ADR 0034): the CLI's, the MCP server's or the service's process. */
export type HealthRanIn = "cli" | "mcp" | "service";

/** The project a check is about, in `details.project`. */
export interface HealthProject {
	readonly uid: string;
	readonly key: string | null;
	readonly path: string;
}

/** One check's finding. */
export interface HealthCheck {
	readonly group: HealthGroup;
	readonly name: HealthCheckName;
	readonly status: HealthStatus;
	/** The code found; null when ok, and when skipped. */
	readonly code: HealthCode | null;
	readonly message: string;
	/** A command to run or one step to take; null when ok. */
	readonly fix: string | null;
	/**
	 * Facts such as paths and counts, never a body, a token or a key. A project's check names it in `project`; a
	 * skipped one says why in `reason`.
	 */
	readonly details: Readonly<Record<string, unknown>>;
}

/** How many checks ended each way. */
export interface HealthSummary {
	readonly ok: number;
	readonly warn: number;
	readonly fail: number;
	readonly skipped: number;
}

/** `checkHealth`'s answer: every check in the table's order, each project's in turn, projects by key then path. */
export interface HealthReport {
	readonly checks: readonly HealthCheck[];
	readonly summary: HealthSummary;
	/** The projects checked, sorted by key, then path. */
	readonly projects: readonly HealthProject[];
	readonly ran_in: HealthRanIn;
}

export interface CheckHealthInput {
	/**
	 * `scope.project`, or the project `scope.cwd` is in: that project. Neither, or `all`: every registered project. The
	 * install, data folder, service and index checks run every time.
	 */
	readonly scope: Scope;
	/** Every registered project, wherever `scope.cwd` is. Not with `scope.project`. */
	readonly all?: boolean;
	/** Also the record link audit (ADR 0032), which reads every file of each project. */
	readonly links?: boolean;
}
