import type { Attribution } from "./agents.ts";
import type { BindingRoute } from "./bindings.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { ErrorCategory, ErrorCode } from "./errors.ts";

/** The version of the `--json` envelope. It changes only when a client parsing version 1 would misread it. */
export const ENVELOPE_VERSION = 1;

/**
 * Every command that produces an envelope, as `<noun>.<verb>`: the CLI's commands (its command table names each), MCP's
 * `server.info`, `shipfr` for a usage error no command owns, and `shipfr.start` for bare `shipfr` (ADR 0034).
 */
export const COMMAND_NAMES = [
	"project.add",
	"project.create",
	"home.show",
	"home.set",
	"project.relocate",
	"project.detach",
	"project.bind",
	"project.unbind",
	"project.list",
	"project.show",
	"project.reset-claims",
	"project.archive",
	"project.unarchive",
	"project.unregister",
	"project.upgrade",
	"project.check",
	"issue.list",
	"issue.show",
	"issue.deps",
	"issue.context",
	"issue.ready",
	"issue.next",
	"issue.edit",
	"issue.rank",
	"issue.move",
	"issue.bulk",
	"issue.block",
	"issue.unblock",
	"issue.dep.add",
	"issue.dep.remove",
	"issue.relate",
	"issue.unrelate",
	"issue.duplicate",
	"issue.ac.add",
	"issue.ac.check",
	"issue.ac.uncheck",
	"issue.ac.remove",
	"issue.dod.add",
	"issue.dod.check",
	"issue.dod.uncheck",
	"issue.dod.remove",
	"issue.note",
	"issue.create",
	"issue.comment",
	"issue.comments",
	"issue.link",
	"issue.links",
	"issue.unlink",
	"issue.approve",
	"issue.request-changes",
	"issue.plan",
	"issue.reviews",
	"issue.evidence",
	"issue.evidence-list",
	"issue.ask",
	"request.show",
	"request.list",
	"request.answer",
	"request.withdraw",
	"inbox",
	"execution.cancel",
	"execution.retry",
	"control.list",
	"control.show",
	"control.ack",
	"issue.claim",
	"issue.renew",
	"issue.release",
	"issue.revoke",
	"claim.list",
	"milestone.create",
	"milestone.list",
	"milestone.show",
	"milestone.edit",
	"milestone.rank",
	"epic.create",
	"epic.list",
	"epic.show",
	"epic.edit",
	"cycle.create",
	"cycle.list",
	"cycle.show",
	"cycle.edit",
	"cycle.move-unfinished",
	"release.create",
	"release.list",
	"release.show",
	"release.edit",
	"release.ship",
	"release.rollback",
	"release.notes",
	"release.changelog",
	"view.list",
	"view.show",
	"view.save",
	"view.edit",
	"view.remove",
	"doc.list",
	"doc.show",
	"doc.links",
	"doc.create",
	"doc.update",
	"doc.append",
	"doc.rename",
	"doc.review",
	"doc.archive",
	"doc.unarchive",
	"doc.mount",
	"doc.unmount",
	"import.backlog-md",
	"import.schema",
	"import.check",
	"import.bundle",
	"export.bundle",
	"export.archive",
	"export.site",
	"backup.create",
	"backup.list",
	"backup.restore",
	"backup.trust",
	"diagnostics",
	"doctor",
	"completion",
	"import.csv",
	"import.json",
	"import.markdown",
	"workflow.show",
	"workflow.use",
	"workflow.validate",
	"agent.add",
	"agent.list",
	"agent.show",
	"agent.remove",
	"execution.start",
	"execution.list",
	"execution.show",
	"execution.resume",
	"execution.progress",
	"execution.handoff",
	"issue.submit",
	"search",
	"activity",
	"index.status",
	"index.rebuild",
	"service.start",
	"service.status",
	"service.stop",
	"service.set",
	"settings.show",
	"settings.set",
	"prune",
	"mcp.setup",
	"mcp.doctor",
	"server.info",
	"workspace",
	"open",
	"feedback",
	"shipfr",
	"shipfr.start",
] as const;

/** The command that produced an envelope, as `<noun>.<verb>`. */
export type CommandName = (typeof COMMAND_NAMES)[number];

export interface SuccessEnvelope<T> {
	readonly schema_version: typeof ENVELOPE_VERSION;
	readonly ok: true;
	readonly command: CommandName;
	readonly data: T;
	readonly meta: {
		readonly warnings: readonly Diagnostic[];
		/** The Git worktree the command ran in, when it reached the project's registered checkout from another one. */
		readonly worktree?: string;
		/** The repository binding the command reached its project through (ADR 0016), when it did. */
		readonly binding?: BindingRoute;
		/** The attached checkout the command ran in, when it reached the project's registered checkout from one (ADR 0034). */
		readonly checkout?: string;
		/** Who made a write through an MCP session (ADR 0014): its profile, actor, `via` and session ID. */
		readonly attribution?: Attribution;
	};
}

export interface FailureEnvelope {
	readonly schema_version: typeof ENVELOPE_VERSION;
	readonly ok: false;
	readonly command: CommandName;
	readonly error: {
		readonly code: ErrorCode;
		readonly category: ErrorCategory;
		readonly message: string;
		readonly hint: string | null;
		readonly retryable: boolean;
		readonly details: Readonly<Record<string, unknown>>;
	};
}

export type Envelope<T> = SuccessEnvelope<T> | FailureEnvelope;
