import type { Outcome, ShipfrApi, ShipfrError } from "@shipfr/contracts";

// Read-only (ADR 0035): the one global `--read-only`, or SHIPFR_READ_ONLY in the environment. Every method call then
// goes through the service with its read token, which refuses each write with `access.read_only`; the few writes the
// CLI makes itself are refused here, with the same code and `details.where: "cli"`.

/** How a run was made read-only: by `--read-only` (a person's choice) or by SHIPFR_READ_ONLY alone; null when not. */
export type ReadOnlyBy = "flag" | "env" | null;

export const READ_ONLY_OPTION = [
	"--read-only",
	"only read: every change is refused with access.read_only, through the service (default: SHIPFR_READ_ONLY)",
] as const;

/**
 * Whether the environment turns read-only on: SHIPFR_READ_ONLY with any value but empty or `0`, so a typo turns it on
 * rather than off (ADR 0035).
 */
export function readOnlyFromEnv(env: Readonly<Record<string, string | undefined>>): boolean {
	const value = env.SHIPFR_READ_ONLY;
	return value !== undefined && value !== "" && value !== "0";
}

/** The API a command calls: the read-only one once `readOnly()` says so, the full one otherwise. */
export function switching(full: ShipfrApi, readOnly: ShipfrApi, on: () => boolean): ShipfrApi {
	return new Proxy(full, {
		get: (_target, property) => Reflect.get(on() ? readOnly : full, property),
	});
}

/**
 * The read-only API of a CLI given none (a test's, or the site's help reader): every call is refused, so a run asked to
 * be read-only never falls back to the full one.
 */
export function refusingApi(): ShipfrApi {
	return new Proxy({} as ShipfrApi, {
		get: (_target, property) => async (): Promise<Outcome<never>> => ({
			ok: false,
			error: {
				code: "access.read_only",
				message: `This shipfr has no read-only connection to the service, so ${String(property)} was refused. Nothing was written.`,
				details: { method: String(property), access: "read", where: "cli" },
			},
		}),
	});
}

/** A write the CLI makes in its own process (`command` as typed, such as `backup restore`), refused under read-only. */
export function refusedHere(command: string): ShipfrError {
	return {
		code: "access.read_only",
		message: `This run is read-only, and \`shipfr ${command}\` writes, so it was refused. Nothing was written.`,
		details: { command, access: "read", where: "cli" },
	};
}

/**
 * `backup create --output` with the review key, refused under read-only: the key seals approvals, so ShipFR's own
 * command never hands it to a read-only caller (ADR 0035).
 */
export function reviewKeyRefused(): ShipfrError {
	return {
		code: "access.read_only",
		message:
			"This run is read-only, and a backup with the review key would copy the key that seals approvals, so it was refused. Nothing was written.",
		hint: "Run it again with --no-review-key, or ask the person you work with to make the backup.",
		details: {
			command: "backup create",
			access: "read",
			where: "cli",
			reason: "review_key",
		},
	};
}
