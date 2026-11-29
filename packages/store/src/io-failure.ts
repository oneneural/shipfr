import { PortFailure } from "@shipfr/core";

/** Wraps a filesystem error as `io.failure`, naming what ShipFR was doing. */
export function ioFailure(doing: string, path: string, error: unknown): PortFailure {
	const reason = error instanceof Error ? error.message : String(error);
	return new PortFailure({
		code: "io.failure",
		message: `Could not ${doing} ${path}: ${reason}`,
		details: { path, ...(errorCode(error) === undefined ? {} : { errno: errorCode(error) }) },
	});
}

export function errorCode(error: unknown): string | undefined {
	return typeof error === "object" &&
		error !== null &&
		"code" in error &&
		typeof error.code === "string"
		? error.code
		: undefined;
}
