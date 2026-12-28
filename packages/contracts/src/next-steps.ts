import type { ErrorCode, ShipfrError } from "./errors.ts";

/**
 * The next step for every error code (ADR 0034, calm errors): the hint every client gives when core gave none, so the
 * CLI, MCP and the HTTP API answer alike. Core's hint wins, since it knows the case; these say what to do for any case
 * of the code. Each is plain text in one or two short sentences, and every `shipfr` command and flag one names is real
 * (`packages/cli/test/next-steps.test.ts`).
 */
export const NEXT_STEPS: Readonly<Record<ErrorCode, string>> = {
	invalid_input:
		"Fix the input the message names, then try again; `shipfr --help` lists every command.",
	"not_found.project": "See the registered projects with `shipfr project list`.",
	"not_found.issue": "Find the issue with `shipfr issue list` or `shipfr search`.",
	"not_found.document": "Find the document with `shipfr doc list` or `shipfr search`.",
	"not_found.image":
		"Check the image's path in the document; it is relative to the document's folder.",
	"not_found.mount":
		"See the project's mounts with `shipfr doc list`, or add one with `shipfr doc mount`.",
	"not_found.binding": "See the project's bindings with `shipfr project show`.",
	"not_found.git_link": "List the issue's links with `shipfr issue links`.",
	"not_found.criterion": "See the issue's criteria with `shipfr issue show`.",
	"not_found.agent":
		"See the agent profiles with `shipfr agent list`, or add one with `shipfr agent add`.",
	"not_found.execution": "See the project's executions with `shipfr execution list`.",
	"not_found.milestone": "See the project's milestones with `shipfr milestone list`.",
	"not_found.epic": "See the project's epics with `shipfr epic list`.",
	"not_found.cycle": "See the project's cycles with `shipfr cycle list`.",
	"not_found.release": "See the project's releases with `shipfr release list`.",
	"not_found.view": "See the project's views with `shipfr view list`.",
	"not_found.heading": "See the document's headings with `shipfr doc show`.",
	"not_found.request": "See the project's requests with `shipfr request list`.",
	"not_found.control": "See the project's controls with `shipfr control list`.",
	"scope.no_project":
		"Run `shipfr project add` in the project's folder, or pass `--project <key>`.",
	"scope.ambiguous":
		"Pass `--project <key>` to say which project; `shipfr project list` shows the keys.",
	"identity.ambiguous_id": "Name it by one of the UIDs listed, or give one of the files a new id.",
	"project.not_initialized":
		"Make a new project with `shipfr project create`, or run the command in a project's folder.",
	"project.already_initialized": "Register the project with `shipfr project add` instead.",
	"project.not_registered": "Register the folder with `shipfr project add`.",
	"project.archived":
		"Bring the project back with `shipfr project unarchive`, then run the command again.",
	"project.unavailable":
		"Check that the project's folder is there and readable; if it moved, run `shipfr project relocate`.",
	"project.copy_found":
		"Run `shipfr project add` again with `--attach` for another checkout of the project, or `--fork` for a new project.",
	"binding.not_a_repository": "Bind a Git repository's folder: one with a `.git` in it.",
	"git_link.no_checkout":
		"Run the command in the clone or worktree you work in, or name the branch with `--branch`.",
	"ready.none":
		"See what waits on what with `shipfr issue deps`, or list the open issues with `shipfr issue list`.",
	"conflict.project_moved":
		"If you moved the project here, run `shipfr project relocate`; otherwise run the command in its registered folder.",
	"conflict.path_registered": "See what is registered there with `shipfr project list`.",
	"conflict.project_present":
		"See what is registered with `shipfr project list`, then choose another folder.",
	"conflict.checkout_differs":
		"Make the checkout's `.shipfr` folder match the registered one, then run the command again.",
	"conflict.stale_revision":
		"The file changed since it was read; nothing was written. Read it again, then run the command again.",
	"conflict.issue_exists":
		"Another program is writing issue files here. Try again when it has finished.",
	"conflict.request_exists":
		"Another program is writing request files here. Try again when it has finished.",
	"conflict.idempotency_reused": "Use a new `--idempotency-key` for a different write.",
	"conflict.idempotency_pending":
		"A write with this key is still running. Run the same command again once it has finished.",
	"conflict.write_interrupted":
		"Start the service with `shipfr service start`: it finishes or undoes the interrupted write.",
	"conflict.claim_held":
		"See who holds it with `shipfr claim list`; pick other work, or wait for its lease to end.",
	"conflict.claim_lost":
		"Claim the issue again with `shipfr issue claim`, then run the command again.",
	"conflict.branch_switched":
		"Switch the checkout back to the branch the project's issues live on, then run the command again.",
	"conflict.mount_exists":
		"Mount it under another key with `--key`, or see the mounts with `shipfr doc list`.",
	"conflict.document_exists": "Choose another path, or move that file away first.",
	"conflict.binding_taken":
		"See the project's bindings with `shipfr project show`, and unbind the other first.",
	"conflict.agent_exists": "Choose another name, or see the profiles with `shipfr agent list`.",
	"conflict.key_taken": "Choose another key; `shipfr project list` shows the keys in use.",
	"conflict.folder_exists":
		"Choose another folder, or register the project in it with `shipfr project add`.",
	"conflict.project_not_empty":
		"Run the import's dry run and read what it reports, then run the import it prints.",
	"conflict.already_imported": "The import ran already. Check it with `shipfr import check`.",
	"conflict.import_diverged": "Run the import's dry run again and read what it reports.",
	"conflict.source_changed":
		"The source changed since the dry run. Run the dry run again, then the import it prints.",
	"conflict.config_changed":
		"The import settings changed since the dry run. Run the dry run again, then the import it prints.",
	"conflict.target_changed":
		"The project changed since the dry run. Run the dry run again, then the import it prints.",
	"execution.ended":
		"Start a new execution with `shipfr execution start`, or see it with `shipfr execution show`.",
	"execution.full":
		"Hand off with `shipfr execution handoff`, release the claim and start a new execution.",
	"execution.wrong_agent":
		"Run it from an MCP session started as the agent that began the execution.",
	"dependency.cycle": "Remove one of the links in the loop; `shipfr issue deps` shows them.",
	"cycle.overlap":
		"Choose dates that don't overlap another cycle's; `shipfr cycle list` shows them.",
	"dependency.cross_project":
		"Name the other project's issue with its key, such as `ATL-42`, and check that project is registered.",
	"release.open_issues":
		"Finish or cancel the open issues, or move them to another release, then ship again.",
	"release.wrong_status": "See the release's status with `shipfr release show`.",
	"release.version_taken": "Give a version no other release has; `shipfr release list` shows them.",
	"limit.exceeded":
		"See the limits with `shipfr settings show`, and raise one with `shipfr settings set`.",
	"changelog.not_generated": "Give `--output` a new file, or move this one aside.",
	"validation.failed": "Fix the problems listed, then run the command again.",
	"workflow.invalid":
		"Check the workflow with `shipfr workflow validate`, fix what it lists, then run the command again.",
	"workflow.unmapped_status":
		"Move the issues in that status first, or give the status a state of the new workflow.",
	"workflow.transition_refused": "See the allowed moves with `shipfr workflow show`.",
	"edit.refused": "Edit the file by hand; the message says what stops ShipFR.",
	"content.secret": "Remove the secret, or give `--allow-secret` if it is meant to be there.",
	"retention.transcript_refused": "Link to a file in the project or an https URL instead.",
	"review.person_required": "Ask a person to approve it, from the web issue page or a terminal.",
	"access.read_only": "Ask the person you work with to make this change.",
	"api.version_unsupported":
		"Upgrade ShipFR, or use a version of the program written for the API this ShipFR serves.",
	"request.resolved": "The request has an answer already. See it with `shipfr request show`.",
	"control.acknowledged":
		"The control was acknowledged already. See it with `shipfr control show`.",
	"conflict.control_pending":
		"Wait for the attempt to acknowledge the control; `shipfr control list` shows it.",
	"conflict.control_exists":
		"Another program is writing control files here. Try again when it has finished.",
	"control.person_required":
		"Ask the asker, or a person from the web or a terminal, to withdraw it.",
	"request.person_required":
		"Ask the asker, or a person from the web or a terminal, to withdraw it.",
	"request.own_request":
		"A person answers it in the web inbox, or with `shipfr request answer` in a terminal; withdraw it with `shipfr request withdraw --expected-revision`.",
	"import.source_invalid":
		"Fix the source file at the place the message names, then run the dry run again.",
	"import.unmapped_status":
		"Map each status to a state of the project's workflow, then run the dry run again.",
	"import.records_invalid": "Fix each record listed in the source, then run the dry run again.",
	"import.differences":
		"Read each difference listed: it names the record, the field and both values. Fix the project or the source, then check again.",
	"import.bundle_invalid":
		"Check the bundle with `shipfr import check`, fix each line it lists, then import again.",
	"import.config_missing":
		"Make the import settings with the import's `--init`, then run the dry run.",
	"import.config_invalid":
		"Fix the import settings file at the place the message names, then run the dry run again.",
	"import.config_incomplete":
		"Give each missing setting a value in the import settings file, then run the dry run again.",
	"export.changed":
		"The project changed while it was being written out. Run the same command again.",
	"export.exists": "Remove it, or give `--output` another name.",
	"export.too_large": "Export less at once, or use `shipfr export bundle` for the records alone.",
	"doctor.problems_found": "Run each fix `shipfr doctor` lists, then run `shipfr doctor` again.",
	"diagnostics.exists": "Give `--output` another name, or move that file away first.",
	"restore.invalid_backup": "Restore another backup; `shipfr backup list` shows them.",
	"restore.runtime_conflict":
		"Restore into a new folder with `--into`, or restore the backup on another machine.",
	"upgrade.stale_plan": "Run `shipfr project upgrade --dry-run` again, then the upgrade it prints.",
	"restore.differences": "Read each difference listed; the backup is left as it was.",
	"schema.unsupported": "Update ShipFR: this file was written by a newer version.",
	"store.registry_invalid": "Fix the registry file the message names; ShipFR never overwrites it.",
	"store.agents_invalid":
		"Fix the agent profiles file the message names; ShipFR never overwrites it.",
	"store.locked": "Another ShipFR is writing here. Run the same command again in a moment.",
	"store.runtime_invalid":
		"Run `shipfr doctor`: it checks the runtime store and says how to fix it.",
	"store.browser_key_invalid":
		"Remove the browser key file the message names; ShipFR makes a new one.",
	"store.git_busy":
		"Run the same command again once the Git command there has ended. If none is running, delete the lock file the message names.",
	"store.git_unavailable": "Install Git, or check that `git` runs in this folder.",
	"store.index_unavailable": "Rebuild the search index with `shipfr index rebuild`.",
	"io.failure":
		"Check that the file or folder the message names is there and yours to write, then run the command again.",
	"service.unavailable": "Run the same command again; with `--idempotency-key` a write runs once.",
	"service.refused": "Restart the service with `shipfr service stop`, then `shipfr service start`.",
	"service.start_failed":
		"See what stopped it with `shipfr service status`, then run `shipfr service start` again.",
	"service.version_mismatch":
		"Restart the service with `shipfr service stop`, then `shipfr service start`.",
	"setup.config_invalid": "Fix the file, or move it aside and run the command again.",
	"setup.config_unsupported":
		"Add the entry with the client's own command, shown by `shipfr mcp setup`.",
	"setup.entry_exists":
		"See the entry with `shipfr mcp setup`; `--replace` gives it ShipFR's command, or choose another `--name`.",
	"mcp.not_on_path":
		"Put `shipfr` on your PATH, then check the connection with `shipfr mcp doctor`.",
	"mcp.handshake_failed": "Run `shipfr mcp doctor` in the project's folder and fix what it lists.",
	"mcp.no_tools": "Run `shipfr diagnostics` and include the file in a report; nothing is sent.",
	"context.budget_too_small": "Give a larger `--budget`.",
	internal: "Run `shipfr diagnostics` and include the file in a report; nothing is sent.",
};

/** What an `internal` error's message says, so a person knows it isn't theirs to fix. */
const BUG = "This is a bug in ShipFR.";

/**
 * The error a client shows: core's hint when it gave one, otherwise the code's next step, and an `internal` error says
 * it is a bug in ShipFR. Its code and details, and so its category and exit code, never change. Applying it twice
 * changes nothing, so a client may apply it to an error the service already did.
 */
export function withNextStep(error: ShipfrError): ShipfrError {
	const message =
		error.code === "internal" && !error.message.includes("a bug in ShipFR")
			? `${withStop(error.message)} ${BUG}`
			: error.message;
	return { ...error, message, hint: error.hint ?? NEXT_STEPS[error.code] };
}

function withStop(text: string): string {
	const trimmed = text.trim();
	return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}
