/**
 * Why an operation failed. Codes are dotted lowercase and stable: clients branch on them. Each belongs to one
 * category of the product brief's error taxonomy (section 16.8), and each client maps categories once (doc-3).
 */
export type ErrorCode =
	| "invalid_input"
	| "not_found.project"
	| "not_found.issue"
	| "not_found.document"
	| "not_found.image"
	| "not_found.mount"
	| "not_found.binding"
	| "not_found.git_link"
	| "not_found.criterion"
	| "not_found.agent"
	| "not_found.execution"
	| "not_found.milestone"
	| "not_found.epic"
	| "not_found.cycle"
	| "not_found.release"
	| "not_found.view"
	| "not_found.heading"
	| "not_found.request"
	| "not_found.control"
	| "scope.no_project"
	| "scope.ambiguous"
	| "identity.ambiguous_id"
	| "project.not_initialized"
	| "project.already_initialized"
	| "project.not_registered"
	| "project.archived"
	| "project.unavailable"
	/** `project add` in a copy without `--attach` or `--fork` (ADR 0034): `details.revision` is the copy's descriptor. */
	| "project.copy_found"
	| "binding.not_a_repository"
	| "git_link.no_checkout"
	| "ready.none"
	| "conflict.project_moved"
	| "conflict.path_registered"
	| "conflict.project_present"
	/** `project relocate` into an attached checkout whose `.shipfr/` differs from the registered one (ADR 0034). */
	| "conflict.checkout_differs"
	| "conflict.stale_revision"
	| "conflict.issue_exists"
	| "conflict.request_exists"
	| "conflict.idempotency_reused"
	| "conflict.idempotency_pending"
	| "conflict.write_interrupted"
	| "conflict.claim_held"
	| "conflict.claim_lost"
	| "conflict.branch_switched"
	| "conflict.mount_exists"
	| "conflict.document_exists"
	| "conflict.binding_taken"
	| "conflict.agent_exists"
	| "conflict.key_taken"
	| "conflict.folder_exists"
	| "conflict.project_not_empty"
	| "conflict.already_imported"
	| "conflict.import_diverged"
	| "conflict.source_changed"
	| "conflict.config_changed"
	| "conflict.target_changed"
	| "execution.ended"
	| "execution.full"
	| "execution.wrong_agent"
	| "dependency.cycle"
	| "cycle.overlap"
	| "dependency.cross_project"
	| "release.open_issues"
	| "release.wrong_status"
	| "release.version_taken"
	| "limit.exceeded"
	| "changelog.not_generated"
	| "validation.failed"
	| "workflow.invalid"
	| "workflow.unmapped_status"
	| "workflow.transition_refused"
	| "edit.refused"
	| "content.secret"
	| "retention.transcript_refused"
	| "review.person_required"
	| "access.read_only"
	/** `ShipFR-API-Version` asks for another major, or a newer minor, than the service has (ADR 0035). */
	| "api.version_unsupported"
	| "request.resolved"
	| "control.acknowledged"
	| "conflict.control_pending"
	| "conflict.control_exists"
	| "control.person_required"
	| "request.person_required"
	| "request.own_request"
	| "import.source_invalid"
	| "import.unmapped_status"
	| "import.records_invalid"
	| "import.differences"
	| "import.bundle_invalid"
	| "import.config_missing"
	| "import.config_invalid"
	| "import.config_incomplete"
	| "export.changed"
	| "export.exists"
	| "export.too_large"
	| "diagnostics.exists"
	/** `shipfr doctor` found a failed check (ADR 0034): the CLI's only; `details.report` holds the whole report. */
	| "doctor.problems_found"
	| "restore.invalid_backup"
	| "restore.runtime_conflict"
	| "upgrade.stale_plan"
	| "restore.differences"
	| "schema.unsupported"
	| "store.registry_invalid"
	| "store.agents_invalid"
	| "store.locked"
	| "store.runtime_invalid"
	| "store.browser_key_invalid"
	| "store.git_unavailable"
	/** A Git command is at work in the registered checkout (ADR 0008): `details.lock_path` is the file that says so. */
	| "store.git_busy"
	| "store.index_unavailable"
	| "io.failure"
	| "service.unavailable"
	| "service.refused"
	| "service.start_failed"
	| "service.version_mismatch"
	| "setup.config_invalid"
	| "setup.config_unsupported"
	| "setup.entry_exists"
	| "mcp.not_on_path"
	| "mcp.handshake_failed"
	| "mcp.no_tools"
	| "context.budget_too_small"
	| "internal";

export type ErrorCategory =
	| "invalid_argument"
	| "not_found"
	| "ambiguous_project"
	| "ambiguous_issue"
	| "recovery_required"
	| "conflict"
	| "validation_failed"
	| "schema_unsupported"
	| "store_unavailable"
	| "io_failure"
	| "internal";

export const ERROR_CATEGORY: Readonly<Record<ErrorCode, ErrorCategory>> = {
	invalid_input: "invalid_argument",
	"not_found.project": "not_found",
	"not_found.issue": "not_found",
	"not_found.document": "not_found",
	"not_found.image": "not_found",
	"not_found.mount": "not_found",
	"not_found.binding": "not_found",
	"not_found.git_link": "not_found",
	"not_found.criterion": "not_found",
	"not_found.agent": "not_found",
	"not_found.execution": "not_found",
	"not_found.milestone": "not_found",
	"not_found.epic": "not_found",
	"not_found.cycle": "not_found",
	"not_found.release": "not_found",
	"not_found.view": "not_found",
	"not_found.heading": "not_found",
	"not_found.request": "not_found",
	"not_found.control": "not_found",
	"scope.no_project": "not_found",
	"scope.ambiguous": "ambiguous_project",
	"identity.ambiguous_id": "ambiguous_issue",
	"project.not_initialized": "not_found",
	"project.already_initialized": "invalid_argument",
	"project.not_registered": "not_found",
	"project.archived": "conflict",
	"project.unavailable": "store_unavailable",
	"project.copy_found": "ambiguous_project",
	"binding.not_a_repository": "invalid_argument",
	"git_link.no_checkout": "invalid_argument",
	"ready.none": "not_found",
	"conflict.project_moved": "recovery_required",
	"conflict.path_registered": "recovery_required",
	"conflict.project_present": "recovery_required",
	"conflict.checkout_differs": "conflict",
	"conflict.stale_revision": "conflict",
	"conflict.issue_exists": "conflict",
	"conflict.request_exists": "conflict",
	"conflict.idempotency_reused": "conflict",
	"conflict.idempotency_pending": "recovery_required",
	"conflict.write_interrupted": "recovery_required",
	"conflict.claim_held": "conflict",
	"conflict.claim_lost": "conflict",
	"conflict.branch_switched": "recovery_required",
	"conflict.mount_exists": "conflict",
	"conflict.document_exists": "conflict",
	"conflict.binding_taken": "conflict",
	"conflict.agent_exists": "conflict",
	"conflict.key_taken": "conflict",
	"conflict.folder_exists": "conflict",
	"conflict.project_not_empty": "conflict",
	"conflict.already_imported": "conflict",
	"conflict.import_diverged": "conflict",
	"conflict.source_changed": "conflict",
	"conflict.config_changed": "conflict",
	"conflict.target_changed": "conflict",
	"execution.ended": "conflict",
	"execution.full": "conflict",
	"execution.wrong_agent": "conflict",
	"dependency.cycle": "conflict",
	"cycle.overlap": "conflict",
	"dependency.cross_project": "invalid_argument",
	"release.open_issues": "conflict",
	"release.wrong_status": "conflict",
	"release.version_taken": "conflict",
	"limit.exceeded": "validation_failed",
	"changelog.not_generated": "conflict",
	"validation.failed": "validation_failed",
	"workflow.invalid": "validation_failed",
	"workflow.unmapped_status": "conflict",
	"workflow.transition_refused": "validation_failed",
	"edit.refused": "validation_failed",
	"content.secret": "validation_failed",
	"retention.transcript_refused": "validation_failed",
	"review.person_required": "validation_failed",
	"access.read_only": "validation_failed",
	"api.version_unsupported": "schema_unsupported",
	"request.resolved": "conflict",
	"control.acknowledged": "conflict",
	"conflict.control_pending": "conflict",
	"conflict.control_exists": "conflict",
	"control.person_required": "validation_failed",
	"request.person_required": "validation_failed",
	"request.own_request": "validation_failed",
	"import.source_invalid": "validation_failed",
	"import.unmapped_status": "validation_failed",
	"import.records_invalid": "validation_failed",
	"import.differences": "validation_failed",
	"import.bundle_invalid": "validation_failed",
	"import.config_missing": "not_found",
	"import.config_invalid": "validation_failed",
	"import.config_incomplete": "validation_failed",
	"export.changed": "conflict",
	"export.exists": "conflict",
	"export.too_large": "validation_failed",
	"diagnostics.exists": "conflict",
	"doctor.problems_found": "validation_failed",
	"restore.invalid_backup": "validation_failed",
	"restore.runtime_conflict": "conflict",
	"upgrade.stale_plan": "conflict",
	"restore.differences": "validation_failed",
	"schema.unsupported": "schema_unsupported",
	"store.registry_invalid": "store_unavailable",
	"store.agents_invalid": "store_unavailable",
	"store.locked": "store_unavailable",
	"store.runtime_invalid": "store_unavailable",
	"store.browser_key_invalid": "store_unavailable",
	"store.git_unavailable": "store_unavailable",
	"store.git_busy": "store_unavailable",
	"store.index_unavailable": "store_unavailable",
	"io.failure": "io_failure",
	"service.unavailable": "store_unavailable",
	"service.refused": "store_unavailable",
	"service.start_failed": "io_failure",
	"service.version_mismatch": "store_unavailable",
	"setup.config_invalid": "validation_failed",
	"setup.config_unsupported": "validation_failed",
	"setup.entry_exists": "conflict",
	"mcp.not_on_path": "not_found",
	"mcp.handshake_failed": "io_failure",
	"mcp.no_tools": "internal",
	"context.budget_too_small": "invalid_argument",
	internal: "internal",
};

const CATEGORIES: ReadonlySet<unknown> = new Set<ErrorCategory>(Object.values(ERROR_CATEGORY));

/**
 * The `details.reason` of a `service.refused` whose service couldn't tell which OS user called (ADR 0033): its check
 * failed or ran out of time. It refused the call before reading it, so nothing ran, and the same call may pass.
 */
export const OWNER_UNCHECKED = "owner_unchecked";

/** Whether a call was refused only because the service couldn't check who called. */
export function isOwnerUnchecked(error: Pick<ShipfrError, "code" | "details">): boolean {
	return error.code === "service.refused" && error.details?.reason === OWNER_UNCHECKED;
}

/** Codes where trying the same call again later can succeed without changing anything. */
const RETRYABLE: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
	"store.locked",
	"store.git_busy",
	"service.unavailable",
	"export.changed",
]);

/** Whether trying the same call again later can succeed without changing anything. */
export function isRetryable(error: Pick<ShipfrError, "code" | "details">): boolean {
	return RETRYABLE.has(error.code) || isOwnerUnchecked(error);
}

export interface ShipfrError {
	readonly code: ErrorCode;
	/** One or two sentences for a person: what went wrong, where. */
	readonly message: string;
	/** What to do next, when there is an obvious step. */
	readonly hint?: string;
	/** Machine-readable facts, such as the candidates of an ambiguous match. */
	readonly details?: Readonly<Record<string, unknown>>;
	/**
	 * The code's category, on every failure the HTTP API answers: a client older than the service reads it for a code it
	 * doesn't know (`categoryOf`). None where the code was made in this process, which knows its category.
	 */
	readonly category?: ErrorCategory;
}

/**
 * An error's category: its code's, or for a code from a newer ShipFR the one its service sent with it. `internal` when
 * neither says, so a failure always has one, and with it an exit code that isn't 0.
 */
export function categoryOf(error: ShipfrError): ErrorCategory {
	if (Object.hasOwn(ERROR_CATEGORY, error.code)) return ERROR_CATEGORY[error.code];
	return isCategory(error.category) ? error.category : "internal";
}

/** Whether this ShipFR knows the category, as a value from the wire may be any. */
export function isCategory(value: unknown): value is ErrorCategory {
	return CATEGORIES.has(value);
}
