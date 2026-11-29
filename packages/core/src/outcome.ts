import type { Diagnostic, ErrorCode, Outcome, ShipfrError } from "@shipfr/contracts";

export function success<T>(value: T, warnings: readonly Diagnostic[] = []): Outcome<T> {
	return { ok: true, value, warnings };
}

export function failure<T>(
	code: ErrorCode,
	message: string,
	extra: { readonly hint?: string; readonly details?: Readonly<Record<string, unknown>> } = {},
): Outcome<T> {
	const error: ShipfrError = { code, message, ...extra };
	return { ok: false, error };
}
