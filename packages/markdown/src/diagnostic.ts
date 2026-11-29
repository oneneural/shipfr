import type { Diagnostic, MalformedCode, RefusedCode } from "@shipfr/contracts";

/** Every problem this package reports stops a read or an edit, so it is an error, located by its line. */
export type SourceDiagnostic = Diagnostic & {
	readonly code: MalformedCode | RefusedCode;
	readonly severity: "error";
	readonly line: number;
};

export function sourceError(
	code: MalformedCode | RefusedCode,
	message: string,
	line: number,
	column?: number,
	key?: string,
): SourceDiagnostic {
	return {
		code,
		severity: "error",
		message,
		...(key === undefined ? {} : { key }),
		line,
		...(column === undefined ? {} : { column }),
	};
}

export function isMalformed(diagnostic: Diagnostic): boolean {
	return diagnostic.code.startsWith("malformed.");
}
