import {
	type Attribution,
	type CommandName,
	ENVELOPE_VERSION,
	type Envelope,
	ERROR_CATEGORY,
	isRetryable,
	type Outcome,
	withNextStep,
} from "@shipfr/contracts";

/** An outcome as the `--json` envelope `shipfr` prints for the same command (decision-11). */
export function envelopeOf<T>(
	command: CommandName,
	outcome: Outcome<T>,
	attribution?: Attribution,
): Envelope<T> {
	if (outcome.ok) {
		return {
			schema_version: ENVELOPE_VERSION,
			ok: true,
			command,
			data: outcome.value,
			meta: {
				warnings: outcome.warnings,
				...(outcome.worktree === undefined ? {} : { worktree: outcome.worktree }),
				...(outcome.binding === undefined ? {} : { binding: outcome.binding }),
				...(outcome.checkout === undefined ? {} : { checkout: outcome.checkout }),
				...(attribution === undefined ? {} : { attribution }),
			},
		};
	}
	// The error as the CLI prints it: core's hint, or the code's next step (ADR 0034).
	const error = withNextStep(outcome.error);
	return {
		schema_version: ENVELOPE_VERSION,
		ok: false,
		command,
		error: {
			code: error.code,
			category: ERROR_CATEGORY[error.code],
			message: error.message,
			hint: error.hint ?? null,
			retryable: isRetryable(error.code),
			details: error.details ?? {},
		},
	};
}

/** What a tool call answers: the envelope as structured content and as its JSON text, an error when it failed. */
export interface ToolResult {
	[key: string]: unknown;
	readonly content: { readonly type: "text"; readonly text: string }[];
	readonly structuredContent: Record<string, unknown>;
	readonly isError?: true;
}

/** A write tool's result names who made it (`meta.attribution`, ADR 0014); a read's has none. */
export function toolResult<T>(
	command: CommandName,
	outcome: Outcome<T>,
	attribution?: Attribution,
): ToolResult {
	const envelope = envelopeOf(command, outcome, attribution);
	return {
		content: [{ type: "text", text: JSON.stringify(envelope) }],
		structuredContent: envelope as unknown as Record<string, unknown>,
		...(envelope.ok ? {} : { isError: true }),
	};
}
