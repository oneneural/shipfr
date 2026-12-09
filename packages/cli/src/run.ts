import { Command, CommanderError } from "commander";
import { commandOf, isMcp, usageMessage, wantsJson } from "./argv.ts";
import { registerActivity } from "./commands/activity.ts";
import { registerAgent } from "./commands/agent.ts";
import { registerBackup } from "./commands/backup.ts";
import { registerClaimList, registerClaims, registerNext } from "./commands/claim.ts";
import { registerContext } from "./commands/context.ts";
import { registerControl } from "./commands/control.ts";
import { registerCycle } from "./commands/cycle.ts";
import { registerDiagnostics } from "./commands/diagnostics.ts";
import { registerDoc } from "./commands/doc.ts";
import { registerDoctor } from "./commands/doctor.ts";
import { registerEpic } from "./commands/epic.ts";
import { registerExecution, registerSubmit } from "./commands/execution.ts";
import { registerExport } from "./commands/export.ts";
import { registerHome } from "./commands/home.ts";
import { registerImport } from "./commands/import.ts";
import { registerInbox } from "./commands/inbox.ts";
import { registerIssue } from "./commands/issue.ts";
import { registerBlock } from "./commands/issue-block.ts";
import { registerBulk } from "./commands/issue-bulk.ts";
import { registerComment } from "./commands/issue-comment.ts";
import { registerCriteria } from "./commands/issue-criteria.ts";
import { registerEvidence } from "./commands/issue-evidence.ts";
import { registerLink } from "./commands/issue-link.ts";
import { registerNote } from "./commands/issue-note.ts";
import { registerRelate } from "./commands/issue-relate.ts";
import { registerReview } from "./commands/issue-review.ts";
import { registerMcp } from "./commands/mcp.ts";
import { registerMilestone } from "./commands/milestone.ts";
import { registerProject, registerWorkspace } from "./commands/project.ts";
import { registerPrune } from "./commands/prune.ts";
import { registerRelease } from "./commands/release.ts";
import { registerAsk, registerRequest } from "./commands/request.ts";
import { registerSearch } from "./commands/search.ts";
import { registerService } from "./commands/service.ts";
import { registerSettings } from "./commands/settings.ts";
import { registerView } from "./commands/view.ts";
import { registerWorkflow } from "./commands/workflow.ts";
import { EXIT_OK, EXIT_USAGE } from "./exit-codes.ts";
import { HELP_AFTER } from "./help.ts";
import type { CliIo } from "./io.ts";
import { createRunner } from "./runner.ts";
import { addSecretFlag, allowing } from "./secrets.ts";

/** Runs one `shipfr` command and returns its exit code. */
export async function runCli(io: CliIo): Promise<number> {
	// `mcp start` owns stdout for the protocol, so even its usage errors go to stderr as text.
	const mcp = isMcp(io.argv);
	const json = wantsJson(io.argv) && !mcp;
	// Whether the command being run said --allow-secret (ADR 0033), known once the commands are registered.
	let allowSecret = (): boolean => false;
	const cli = createRunner({ ...io, api: allowing(io.api, () => allowSecret()) }, json);

	const program = new Command("shipfr")
		.description("Manage local projects, Markdown issues and docs for you and your coding agents.")
		.version(io.version, "-V, --version")
		.option("--json", "print one JSON envelope on stdout instead of text")
		.option("--project <ref>", "the project to work on: a key, a UID or a path")
		.showHelpAfterError(false)
		.exitOverride()
		.configureOutput({
			writeOut: (text) => io.stdout.write(text),
			writeErr: (text) => io.stderr.write(text),
			// Usage errors are reported once, below, as text or as an envelope.
			outputError: () => undefined,
		})
		.addHelpText("after", HELP_AFTER);

	// Commander lists commands in the order they are added: this order is the help's.
	registerProject(cli, program);
	const issue = registerIssue(cli, program);
	registerBulk(cli, issue);
	registerBlock(cli, issue);
	registerRelate(cli, issue);
	registerCriteria(cli, issue);
	registerNote(cli, issue);
	registerComment(cli, issue);
	registerLink(cli, issue);
	registerReview(cli, issue);
	registerEvidence(cli, issue);
	registerAsk(cli, issue);
	registerRequest(cli, program);
	registerInbox(cli, program);
	registerDoc(cli, program);
	registerWorkflow(cli, program);
	registerMilestone(cli, program);
	registerEpic(cli, program);
	registerCycle(cli, program);
	registerView(cli, program);
	registerRelease(cli, program);
	registerClaims(cli, issue);
	registerClaimList(cli, program);
	registerSubmit(cli, issue);
	registerNext(cli, issue, "next");
	registerNext(cli, program, "next");
	registerContext(cli, issue, "context");
	registerContext(cli, program, "context");
	registerExecution(cli, program);
	registerControl(cli, program);
	registerActivity(cli, program);
	registerSearch(cli, program);
	registerWorkspace(cli, program);
	registerImport(cli, program);
	registerExport(cli, program);
	registerBackup(cli, program);
	registerDiagnostics(cli, program);
	registerDoctor(cli, program);
	registerHome(cli, program);
	registerAgent(cli, program);
	registerService(cli, program);
	registerSettings(cli, program);
	registerPrune(cli, program);
	registerMcp(cli, program);
	allowSecret = addSecretFlag(program);

	try {
		await program.parseAsync([...io.argv], { from: "user" });
	} catch (error) {
		if (!(error instanceof CommanderError)) throw error;
		if (error.code === "commander.helpDisplayed" || error.code === "commander.version") {
			return EXIT_OK;
		}
		// A group without its subcommand (`shipfr`, `shipfr project`) prints help as a usage error.
		if (error.code === "commander.help") return EXIT_USAGE;
		cli.ran = commandOf(io.argv);
		cli.usage(usageMessage(error.message));
	}
	return cli.exitCode;
}
