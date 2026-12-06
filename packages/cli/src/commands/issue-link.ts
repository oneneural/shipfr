import type { AddGitLinkInput, GitLinkKind } from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import { keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import { readBody } from "./issue-input.ts";

interface LinkOptions {
	readonly project?: string;
	readonly branch?: string;
	readonly commit?: string;
	readonly pr?: string;
	readonly repo?: string;
	readonly remote?: string;
	readonly path?: readonly string[];
	readonly note?: string;
	readonly bodyFile?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

interface LinksOptions {
	readonly project?: string;
	readonly history?: boolean;
}

const collect = (value: string, previous: readonly string[] | undefined): string[] => [
	...(previous ?? []),
	value,
];

// `issue link` and `issue links` (ADR 0028): a Git link is its own file in `.shipfr/git-links/`, so recording one
// needs no claim and no revision. It is recorded as told: nothing asks Git or the network.
export function registerLink(cli: Runner, issue: Command): void {
	issue
		.command("link <ref>")
		.description(
			"record a Git branch, commit or pull request on an issue, as told: one of --branch, --commit or --pr",
		)
		.option("--branch <name>", "a branch, by its name (not proof of a merge)")
		.option("--commit <sha>", "a commit, by 7 to 64 hex digits")
		.option("--pr <url>", "a pull request, by its https URL")
		.option("--repo <key>", "the repository, by its key in `shipfr project show`")
		.option("--remote <url>", "the repository's remote, as `git remote get-url origin` prints it")
		.option(
			"--path <path>",
			"a changed path, relative to the repository's root (repeat it)",
			collect,
		)
		.option("--note <text>", "a note in Markdown")
		.option("--body-file <path>", "the note: this file's, or standard input's with -")
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.option("--actor <name>", "who the link names (default: SHIPFR_ACTOR, else your user name)")
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "issue.link";
			const options = command.optsWithGlobals<LinkOptions>();
			const given: [GitLinkKind, string][] = [];
			if (options.branch !== undefined) given.push(["branch", options.branch]);
			if (options.commit !== undefined) given.push(["commit", options.commit]);
			if (options.pr !== undefined) given.push(["pull_request", options.pr]);
			const [target] = given;
			if (given.length !== 1 || target === undefined) {
				return cli.usage(
					"Give one of --branch <name>, --commit <sha> or --pr <url>, such as --pr https://github.com/acme/atlas/pull/812.",
				);
			}
			if (options.note !== undefined && options.bodyFile !== undefined) {
				return cli.usage("Give --note or --body-file, not both.");
			}
			let note: string | undefined = options.note;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, `issue link ${ref}`, options.bodyFile);
				if (!read.ok) return cli.fail("issue.link", read.error);
				note = read.body;
			}
			const actor = cli.actorOf(options);
			if (actor === null) {
				return cli.usage(
					"No actor for the link: give --actor <name> or set SHIPFR_ACTOR, such as --actor dana.",
				);
			}
			const [kind, value] = target;
			const input: AddGitLinkInput = {
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				kind,
				...(kind === "branch"
					? { branch: value }
					: kind === "commit"
						? { commit: value }
						: { url: value }),
				...(options.repo === undefined ? {} : { repository: options.repo }),
				...(options.remote === undefined ? {} : { remote: options.remote }),
				...(options.path === undefined ? {} : { paths: options.path }),
				...(note === undefined ? {} : { note }),
				author: { actor, via: "cli" },
				...keyOf(options),
			};
			const outcome = await cli.io.api.addGitLink(input);
			cli.report("issue.link", keyedHint(outcome, options), (result, here) =>
				human.gitLinkAdd(result, here),
			);
		});

	issue
		.command("links <ref>")
		.description("list an issue's Git links: the current ones, or every record with --history")
		.option("--history", "every record, oldest first, removals and earlier states included")
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "issue.links";
			const options = command.optsWithGlobals<LinksOptions>();
			const outcome = await cli.io.api.listGitLinks({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
			});
			cli.report("issue.links", outcome, (value, here) =>
				human.gitLinkList(value, options.history === true, here),
			);
		});
}
