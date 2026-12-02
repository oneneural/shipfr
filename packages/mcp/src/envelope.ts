import {
	type CommandName,
	ENVELOPE_VERSION,
	type Envelope,
	ERROR_CATEGORY,
	isRetryable,
	type Outcome,
} from "@shipfr/contracts";

/** An outcome as the `--json` envelope `shipfr` prints for the same command (decision-11). */
export function envelopeOf<T>(command: CommandName, outcome: Outcome<T>): Envelope<T> {
	if (outcome.ok) {
		return {
			schema_version: ENVELOPE_VERSION,
			ok: true,
			command,
			data: outcome.value,
			meta:
				outcome.worktree === undefined
					? { warnings: outcome.warnings }
					: { warnings: outcome.warnings, worktree: outcome.worktree },
		};
	}
	const { error } = outcome;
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

export function toolResult<T>(command: CommandName, outcome: Outcome<T>): ToolResult {
	const envelope = envelopeOf(command, outcome);
	return {
		content: [{ type: "text", text: JSON.stringify(envelope) }],
		structuredContent: envelope as unknown as Record<string, unknown>,
		...(envelope.ok ? {} : { isError: true }),
	};
}
