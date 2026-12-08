import type { CommandName } from "@shipfr/contracts";

// What the arguments say before Commander parses them: `mcp`, `--json`, and the command a failed parse was for.

/**
 * `shipfr mcp start` (or `shipfr mcp` alone), which owns stdout for the protocol: the first word that isn't an option
 * is `mcp`, and the next isn't `setup` or `doctor`, which print like any command.
 */
export function isMcp(argv: readonly string[]): boolean {
	const end = argv.indexOf("--");
	const args = end === -1 ? argv : argv.slice(0, end);
	const values = new Set(["--project", "--actor", "--agent", "--client", "--name"]);
	const words = args.filter((arg, i) => !arg.startsWith("-") && !values.has(args[i - 1] ?? ""));
	return words[0] === "mcp" && words[1] !== "setup" && words[1] !== "doctor";
}

/** `--json` anywhere before a `--` separator. */
export function wantsJson(argv: readonly string[]): boolean {
	const end = argv.indexOf("--");
	return (end === -1 ? argv : argv.slice(0, end)).includes("--json");
}

/** The command a failed parse was for, as far as the arguments name one. */
export function commandOf(argv: readonly string[]): CommandName {
	const takesValue = new Set([
		"--project",
		"--key",
		"--name",
		"--title",
		"--status",
		"--priority",
		"--assignee",
		"--delegate",
		"--due",
		"--add-label",
		"--remove-label",
		"--labels",
		"--estimate",
		"--body-file",
		"--clear",
		"--expected-revision",
		"--idempotency-key",
		"--port",
		"--actor",
		"--for",
		"--type",
		"--reason",
		"--next",
		"--owner",
		"--limit",
		"--offset",
		"--cursor",
		"--map",
		"--client",
		"--notes",
		"--agent",
		"--phase",
		"--summary",
		"--link",
		"--blocker",
		"--branch",
		"--revision",
		"--to",
		"--budget",
		"--format",
		"--folder",
		"--into",
		"--description",
		"--ac",
		"--source",
		"--artifact",
		"--commit",
		"--where",
		"--sort",
		"--direction",
		"--parent",
		"--milestone",
		"--epic",
		"--cycle",
		"--release",
		"--label",
	]);
	const words = argv.filter((arg, i) => !arg.startsWith("-") && !takesValue.has(argv[i - 1] ?? ""));
	if (words[0] === "workspace") return "workspace";
	if (words[0] === "home") return words[1] === "set" ? "home.set" : "home.show";
	if (words[0] === "open") return "open";
	if (words[0] === "search") return "search";
	if (words[0] === "next") return "issue.next";
	if (words[0] === "context") return "issue.context";
	if (words[0] === "index") {
		if (words[1] === "status") return "index.status";
		if (words[1] === "rebuild") return "index.rebuild";
	}
	if (words[0] === "project") {
		if (words[1] === "add") return "project.add";
		if (words[1] === "create") return "project.create";
		if (words[1] === "relocate") return "project.relocate";
		if (words[1] === "detach") return "project.detach";
		if (words[1] === "list") return "project.list";
		if (words[1] === "show") return "project.show";
		if (words[1] === "reset-claims") return "project.reset-claims";
		if (words[1] === "archive") return "project.archive";
		if (words[1] === "unarchive") return "project.unarchive";
		if (words[1] === "unregister") return "project.unregister";
	}
	if (words[0] === "claim" && words[1] === "list") return "claim.list";
	if (words[0] === "agent") {
		if (words[1] === "add") return "agent.add";
		if (words[1] === "list") return "agent.list";
		if (words[1] === "show") return "agent.show";
		if (words[1] === "remove") return "agent.remove";
	}
	if (words[0] === "service") {
		if (words[1] === "start") return "service.start";
		if (words[1] === "status") return "service.status";
		if (words[1] === "stop") return "service.stop";
		if (words[1] === "set") return "service.set";
	}
	if (words[0] === "mcp") {
		if (words[1] === "setup") return "mcp.setup";
		if (words[1] === "doctor") return "mcp.doctor";
	}
	if (words[0] === "milestone") {
		if (words[1] === "create") return "milestone.create";
		if (words[1] === "list") return "milestone.list";
		if (words[1] === "show") return "milestone.show";
		if (words[1] === "edit") return "milestone.edit";
	}
	if (words[0] === "epic") {
		if (words[1] === "create") return "epic.create";
		if (words[1] === "list") return "epic.list";
		if (words[1] === "show") return "epic.show";
		if (words[1] === "edit") return "epic.edit";
	}
	if (words[0] === "cycle") {
		if (words[1] === "create") return "cycle.create";
		if (words[1] === "list") return "cycle.list";
		if (words[1] === "show") return "cycle.show";
		if (words[1] === "edit") return "cycle.edit";
		if (words[1] === "move-unfinished") return "cycle.move-unfinished";
	}
	if (words[0] === "release") {
		if (words[1] === "create") return "release.create";
		if (words[1] === "list") return "release.list";
		if (words[1] === "show") return "release.show";
		if (words[1] === "edit") return "release.edit";
		if (words[1] === "ship") return "release.ship";
		if (words[1] === "rollback") return "release.rollback";
		if (words[1] === "notes") return "release.notes";
		if (words[1] === "changelog") return "release.changelog";
	}
	if (words[0] === "import" && (words[1] === "backlog-md" || words[1] === "backlog"))
		return "import.backlog-md";
	if (words[0] === "import" && words[1] === "schema") return "import.schema";
	if (words[0] === "import" && words[1] === "check") return "import.check";
	if (words[0] === "import" && words[1] === "bundle") return "import.bundle";
	if (words[0] === "export" && words[1] === "bundle") return "export.bundle";
	if (words[0] === "export" && words[1] === "archive") return "export.archive";
	if (words[0] === "backup" && words[1] === "create") return "backup.create";
	if (words[0] === "backup" && words[1] === "list") return "backup.list";
	if (words[0] === "backup" && words[1] === "restore") return "backup.restore";
	if (words[0] === "backup" && words[1] === "trust") return "backup.trust";
	if (words[0] === "diagnostics") return "diagnostics";
	if (words[0] === "import" && words[1] === "csv") return "import.csv";
	if (words[0] === "import" && words[1] === "json") return "import.json";
	if (words[0] === "workflow") {
		if (words[1] === "show") return "workflow.show";
		if (words[1] === "use") return "workflow.use";
		if (words[1] === "validate") return "workflow.validate";
	}
	if (words[0] === "issue") {
		if (words[1] === "list") return "issue.list";
		if (words[1] === "ready") return "issue.ready";
		if (words[1] === "next") return "issue.next";
		if (words[1] === "show") return "issue.show";
		if (words[1] === "deps") return "issue.deps";
		if (words[1] === "context") return "issue.context";
		if (words[1] === "edit") return "issue.edit";
		if (words[1] === "bulk") return "issue.bulk";
		if (words[1] === "rank") return "issue.rank";
		if (words[1] === "block") return "issue.block";
		if (words[1] === "unblock") return "issue.unblock";
		if (words[1] === "dep" && words[2] === "add") return "issue.dep.add";
		if (words[1] === "dep" && words[2] === "remove") return "issue.dep.remove";
		if (words[1] === "relate") return "issue.relate";
		if (words[1] === "unrelate") return "issue.unrelate";
		if (words[1] === "duplicate") return "issue.duplicate";
		if (words[1] === "create") return "issue.create";
		if (words[1] === "comment") return "issue.comment";
		if (words[1] === "comments") return "issue.comments";
		if (words[1] === "link") return "issue.link";
		if (words[1] === "links") return "issue.links";
		if (words[1] === "unlink") return "issue.unlink";
		if (words[1] === "approve") return "issue.approve";
		if (words[1] === "request-changes") return "issue.request-changes";
		if (words[1] === "plan") return "issue.plan";
		if (words[1] === "reviews") return "issue.reviews";
		if (words[1] === "evidence") {
			return argv.some((word) => word === "--ac" || word.startsWith("--ac="))
				? "issue.evidence"
				: "issue.evidence-list";
		}
		if (words[1] === "claim") return "issue.claim";
		if (words[1] === "renew") return "issue.renew";
		if (words[1] === "release") return "issue.release";
		if (words[1] === "revoke") return "issue.revoke";
		if (words[1] === "submit") return "issue.submit";
	}
	return "shipfr";
}

/** Commander's message as one sentence: `Unknown command 'lst'. Did you mean list?` */
export function usageMessage(message: string): string {
	return sentence(
		message
			.replace(/^error: /, "")
			.replace(/\s*\(Did you mean (.+?)\?\)\s*$/s, ". Did you mean $1?")
			.replace(/\s*\n\s*/g, " "),
	);
}

function sentence(text: string): string {
	const trimmed = text.trim();
	const capital = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
	return /[.!?]$/.test(capital) ? capital : `${capital}.`;
}
