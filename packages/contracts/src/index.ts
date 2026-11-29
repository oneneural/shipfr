export type { AddProjectInput, Outcome, Scope, ShipfrApi } from "./api.ts";
export type {
	Diagnostic,
	DiagnosticCode,
	MalformedCode,
	RefusedCode,
	RegistryCode,
	Severity,
	ValidationCode,
} from "./diagnostic.ts";
export {
	type CommandName,
	ENVELOPE_VERSION,
	type Envelope,
	type FailureEnvelope,
	type SuccessEnvelope,
} from "./envelope.ts";
export {
	ERROR_CATEGORY,
	type ErrorCategory,
	type ErrorCode,
	isRetryable,
	type ShipfrError,
} from "./errors.ts";
export type {
	AddProjectOutcome,
	AddProjectResult,
	ProjectDetail,
	ProjectList,
	ProjectState,
	ProjectSummary,
	WorkspaceInfo,
} from "./records.ts";
export type { ParsedSource } from "./source.ts";

/** The file format version this ShipFR reads and writes (ADR 0001). */
export const FORMAT_VERSION = 1;
