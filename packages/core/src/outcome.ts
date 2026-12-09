import type { Diagnostic, ErrorCode, Outcome, ShipfrError } from "@shipfr/contracts";
import { PortFailure } from "./ports.ts";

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

/**
 * A port's expected failure as its error, and anything else as `internal`: what every operation returns instead of
 * throwing.
 */
export function caught<T>(error: unknown): Outcome<T> {
	if (error instanceof PortFailure) return { ok: false, error: error.error };
	const message = error instanceof Error ? error.message : String(error);
	return failure("internal", `Unexpected error: ${withStop(message)} This is a bug in ShipFR.`, {
		hint: "Run `shipfr diagnostics` and include the file in a report; nothing is sent.",
	});
}

/** A sentence's text with its full stop, so another sentence can follow it. */
function withStop(text: string): string {
	const trimmed = text.trim();
	return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}
