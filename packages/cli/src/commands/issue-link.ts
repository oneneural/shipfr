import {
	type AddGitLinkInput,
	type GitLinkKind,
	PULL_REQUEST_STATES,
	type PullRequestState,
} from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import { keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import { readBody } from "./issue-input.ts";

interface LinkOptions {
	readonly project?: string;
	readonly branch?: string;
	readonly commit?: string;
	readonly pr?: string;
	readonly checkout?: boolean;
	readonly base?: string;
	readonly state?: string;
	readonly mergeCommit?: string;
	readonly repo?: string;
	readonly remote?: string;
	readonly path?: readonly string[];
	readonly note?: string;
	readonly bodyFile?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

interface UnlinkOptions {
	readonly project?: string;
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
// needs no claim and no revision. It is recorded as told, or read from the checkout here with --checkout (local,
// read-only Git); nothing reaches the network.
export function registerLink(cli: Runner, issue: Command): void {
	issue
		.command("link <ref>")
		.description(
			"record a Git branch, commit or pull request on an issue: one of --branch, --commit or --pr, as told, or --checkout to read this folder's branch, commit, remote and changed paths",
		)
		.option("--branch <name>", "a branch, by its name (not proof of a merge)")
		.option("--commit <sha>", "a commit, by 7 to 64 hex digits")
		.option("--pr <url>", "a pull request, by its https URL")
		.option(
			"--checkout",
			"read the link from the Git checkout here: its branch and HEAD (a commit on a detached HEAD), origin and the paths changed since --base",
		)
		.option(
			"--base <ref>",
			"with --checkout: what the changed paths are compared with, such as main (default: origin's HEAD, when this clone has it)",
		)
		.option(
			"--state <state>",
			`with --pr: its state as you tell it, one of ${PULL_REQUEST_STATES.join(", ")}`,
		)
		.option(
			"--merge-commit <sha>",
			"with --pr: the commit it was merged as (implies --state merged)",
		)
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
			const checkout = options.checkout === true;
			const [target] = given;
			if (checkout ? given.length !== 0 : given.length !== 1 || target === undefined) {
				return cli.usage(
					"Give one of --branch <name>, --commit <sha>, --pr <url> or --checkout, such as --pr https://github.com/acme/atlas/pull/812.",
				);
			}
			if (checkout && (options.remote !== undefined || options.path !== undefined)) {
				return cli.usage(
					"--checkout reads the remote and the changed paths from Git: leave out --remote and --path.",
				);
			}
			if (!checkout && options.base !== undefined) {
				return cli.usage(
					"--base goes with --checkout: it is what the checkout's changed paths are compared with.",
				);
			}
			if (
				(options.state !== undefined || options.mergeCommit !== undefined) &&
				target?.[0] !== "pull_request"
			) {
				return cli.usage(
					"--state and --merge-commit go with --pr: only a pull request has a state, such as --pr <url> --state merged.",
				);
			}
			if (
				options.state !== undefined &&
				!(PULL_REQUEST_STATES as readonly string[]).includes(options.state)
			) {
				return cli.usage(`--state is one of ${PULL_REQUEST_STATES.join(", ")}.`);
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
			const input: AddGitLinkInput = {
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				...(target === undefined
					? { checkout: true, ...(options.base === undefined ? {} : { base: options.base }) }
					: targetOf(target)),
				...(options.state === undefined ? {} : { state: options.state as PullRequestState }),
				...(options.mergeCommit === undefined ? {} : { merge_commit: options.mergeCommit }),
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
		.command("unlink <ref> <link>")
		.description(
			"remove a Git link from an issue, by its ID from `shipfr issue links`: a new record that removes it, so --history keeps the rest",
		)
		.option("--note <text>", "why, in Markdown")
		.option("--body-file <path>", "the note: this file's, or standard input's with -")
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.option("--actor <name>", "who removes it (default: SHIPFR_ACTOR, else your user name)")
		.action(async (ref: string, link: string, _options: unknown, command: Command) => {
			cli.ran = "issue.unlink";
			const options = command.optsWithGlobals<UnlinkOptions>();
			if (options.note !== undefined && options.bodyFile !== undefined) {
				return cli.usage("Give --note or --body-file, not both.");
			}
			let note: string | undefined = options.note;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, `issue unlink ${ref}`, options.bodyFile);
				if (!read.ok) return cli.fail("issue.unlink", read.error);
				note = read.body;
			}
			const actor = cli.actorOf(options);
			if (actor === null) {
				return cli.usage(
					"No actor for the removal: give --actor <name> or set SHIPFR_ACTOR, such as --actor dana.",
				);
			}
			const outcome = await cli.io.api.addGitLink({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				link,
				removed: true,
				...(note === undefined ? {} : { note }),
				author: { actor, via: "cli" },
				...keyOf(options),
			});
			cli.report("issue.unlink", keyedHint(outcome, options), (result, here) =>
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
				human.gitLinkList(human.readable(value), options.history === true, here),
			);
		});
}

/** A told target as the input names it. */
function targetOf([kind, value]: [GitLinkKind, string]): Pick<
	AddGitLinkInput,
	"kind" | "branch" | "commit" | "url"
> {
	if (kind === "branch") return { kind, branch: value };
	if (kind === "commit") return { kind, commit: value };
	return { kind, url: value };
}
