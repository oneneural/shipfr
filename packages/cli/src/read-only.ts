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

/**
 * The API (or service control) a command calls: the read-only one once `on()` says so, the full one otherwise.
 */
export function switching<T extends object>(full: T, readOnly: T, on: () => boolean): T {
	return new Proxy(full, {
		get: (_target, property) => Reflect.get(on() ? readOnly : full, property),
	});
}

/**
 * The read-only API (or service control) of a CLI given none (a test's, or the site's help reader): every call is
 * refused, so a run asked to be read-only never falls back to the full one.
 */
export function refusingApi<T extends object = ShipfrApi>(): T {
	return new Proxy({} as T, {
		// Not a thenable: `await` on it, or a promise resolved with it, gets the API itself.
		get: (_target, property) =>
			property === "then"
				? undefined
				: async (): Promise<Outcome<never>> => ({
						ok: false,
						error: {
							code: "access.read_only",
							message: `This shipfr has no read-only connection to the service, so ${String(property)} was refused. Nothing was written.`,
							details: { method: String(property), access: "read", where: "cli" },
						},
					}),
	});
}

/** An API (or service control, or token store) that answers every call with one error: nothing can work here. */
export function failingApi<T extends object>(error: ShipfrError): T {
	return new Proxy({} as T, {
		// Not a thenable, as above.
		get: (_target, property) =>
			property === "then" ? undefined : async (): Promise<Outcome<never>> => ({ ok: false, error }),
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

/**
 * A read-only run's `--output` naming a file already there (ADR 0035, call 4-A): its exports make a new file only, so
 * that file, a ShipFR record or any other, is left as it was.
 */
export function outputExists(command: string, path: string): ShipfrError {
	return {
		code: "export.exists",
		message: `${path} is already there, and a read-only \`shipfr ${command}\` writes only a new file, so nothing was written and it was left as it was.`,
		hint: "Give --output the name of a file that isn't there yet.",
		details: { path, command, access: "read", where: "cli" },
	};
}
