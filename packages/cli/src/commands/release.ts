import type { EditReleaseInput } from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import { byActor, keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import { readBody } from "./issue-input.ts";

// `release` (ADR 0031, calls 5 and 6): create, list, show, edit, ship and roll back a project's releases, files in
// .shipfr/releases/. Issues are planned for one with `issue create --release` or `issue edit --release`. Ship and roll
// back are status moves of one release file; the version is the create's argument, since `--version` is the CLI's own.

type Shared = { project?: string; expectedRevision?: string; idempotencyKey?: string };

const KEY_HELP =
	"apply this write at most once: running it again with the same key returns the first result";
const REVISION_HELP =
	"write only if the file still has this revision (as release show prints it); alone, only check it";

export function registerRelease(cli: Runner, program: Command): void {
	const release = program
		.command("release")
		.description("plan a project's issues into releases and record what each one shipped");

	release
		.command("list")
		.description(
			"the project's releases by ID, each with its version, status and planned issues done",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "release.list";
			const { project } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.listReleases({ scope: scopeOf(cli.io.cwd, project) });
			cli.report("release.list", outcome, (value, here) => human.releaseList(value, here));
		});

	release
		.command("show <ref>")
		.description(
			"one release by ID (release-1), UID or version, with its planned issues and what it shipped",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "release.show";
			const { project } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.showRelease({ scope: scopeOf(cli.io.cwd, project), ref });
			cli.report("release.show", outcome, (value, here) => human.releaseShow(value, here));
		});

	release
		.command("create <version>")
		.description(
			"create a planned release with the next ID: .shipfr/releases/release-<n>-<version>.md",
		)
		.option("--title <title>", "a title beside the version")
		.option("--due <date>", "the due date, YYYY-MM-DD")
		.option("--tag <name>", "the Git tag it is released as (recorded, never created)")
		.option("--url <url>", "a URL for it, such as its release page")
		.option("--body-file <path>", "the notes: this file's text, or standard input with -")
		.option("--idempotency-key <key>", KEY_HELP)
		.action(async (version: string, _options: unknown, command: Command) => {
			cli.ran = "release.create";
			const options = command.optsWithGlobals<
				Shared & { title?: string; due?: string; tag?: string; url?: string; bodyFile?: string }
			>();
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, `release create ${version}`, options.bodyFile);
				if (!read.ok) return cli.fail("release.create", read.error);
				body = read.body;
			}
			const outcome = await cli.io.api.createRelease({
				scope: scopeOf(cli.io.cwd, options.project),
				version,
				...(options.title === undefined ? {} : { title: options.title }),
				...(options.due === undefined ? {} : { due: options.due }),
				...(options.tag === undefined ? {} : { tag: options.tag }),
				...(options.url === undefined ? {} : { url: options.url }),
				...(body === undefined ? {} : { body }),
				...keyOf(options),
				...byActor(cli),
			});
			cli.report("release.create", keyedHint(outcome, options), (value, here) =>
				human.releaseCreate(value, here),
			);
		});

	release
		.command("edit <ref>")
		.description(
			"change a release's version, title, due date, tag, URL or notes in one write; ship and rollback move its status",
		)
		.option(
			"--new-version <version>",
			"the new version, while it is planned, which no other release may have",
		)
		.option("--title <title>", "the new title")
		.option("--no-title", "clear the title")
		.option("--due <date>", "the due date, YYYY-MM-DD")
		.option("--no-due", "clear the due date")
		.option("--tag <name>", "the Git tag")
		.option("--no-tag", "clear the tag")
		.option("--url <url>", "the URL")
		.option("--no-url", "clear the URL")
		.option(
			"--body-file <path>",
			"replace the notes with this file's text, or standard input with -",
		)
		.option("--expected-revision <revision>", REVISION_HELP)
		.option("--idempotency-key <key>", KEY_HELP)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "release.edit";
			const options = command.optsWithGlobals<
				Shared & {
					newVersion?: string;
					title?: string | false;
					due?: string | false;
					tag?: string | false;
					url?: string | false;
					bodyFile?: string;
				}
			>();
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, `release edit ${ref}`, options.bodyFile);
				if (!read.ok) return cli.fail("release.edit", read.error);
				body = read.body;
			}
			const clearable = (value: string | false): string | null => (value === false ? null : value);
			const asked: Partial<EditReleaseInput> = {
				...(options.newVersion === undefined ? {} : { version: options.newVersion }),
				...(options.title === undefined ? {} : { title: clearable(options.title) }),
				...(options.due === undefined ? {} : { due: clearable(options.due) }),
				...(options.tag === undefined ? {} : { tag: clearable(options.tag) }),
				...(options.url === undefined ? {} : { url: clearable(options.url) }),
				...(body === undefined ? {} : { body }),
			};
			if (Object.keys(asked).length === 0 && options.expectedRevision === undefined) {
				return cli.usage(
					"release edit needs a change: --new-version, --title, --due, --tag, --url (or --no-title, --no-due, --no-tag, --no-url) or --body-file; or only --expected-revision to check it. To ship or roll back, use release ship or release rollback.",
				);
			}
			const outcome = await cli.io.api.editRelease({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				...asked,
				...revisionOf(options),
				...keyOf(options),
				...byActor(cli),
			});
			cli.report("release.edit", keyedHint(outcome, options), (value, here) =>
				human.releaseEdit(value, here),
			);
		});

	release
		.command("ship <ref>")
		.description(
			"ship a planned release: freeze the issues done, the time and the commit in its file; open issues refuse it",
		)
		.option(
			"--commit <hash>",
			"the full commit it shipped from; left out, the bound checkout's HEAD (none without a binding)",
		)
		.option("--repository <key>", "which of the project's repositories it shipped from")
		.option("--leave-out", "first take each open issue out of the release, then ship")
		.option(
			"--move-open-to <ref>",
			"first move each open issue to this other planned release, then ship",
		)
		.option("--expected-revision <revision>", REVISION_HELP)
		.option("--idempotency-key <key>", KEY_HELP)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "release.ship";
			const options = command.optsWithGlobals<
				Shared & { commit?: string; repository?: string; leaveOut?: boolean; moveOpenTo?: string }
			>();
			const outcome = await cli.io.api.editRelease({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				status: "released",
				...(options.commit === undefined ? {} : { commit: options.commit }),
				...(options.repository === undefined ? {} : { repository: options.repository }),
				...(options.leaveOut === true ? { leave_out: true } : {}),
				...(options.moveOpenTo === undefined ? {} : { move_open_to: options.moveOpenTo }),
				...revisionOf(options),
				...keyOf(options),
				...byActor(cli),
			});
			cli.report("release.ship", keyedHint(outcome, options), (value, here) =>
				human.releaseEdit(value, here),
			);
		});

	release
		.command("rollback <ref>")
		.description("roll back a released release, with the reason; no issue is touched")
		.option("--reason <text>", "why it was rolled back, in one line (required)")
		.option("--expected-revision <revision>", REVISION_HELP)
		.option("--idempotency-key <key>", KEY_HELP)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "release.rollback";
			const options = command.optsWithGlobals<Shared & { reason?: string }>();
			if (options.reason === undefined) {
				return cli.usage(
					'release rollback needs --reason, such as --reason "Sign-in broke on Safari".',
				);
			}
			const outcome = await cli.io.api.editRelease({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				status: "rolled_back",
				reason: options.reason,
				...revisionOf(options),
				...keyOf(options),
				...byActor(cli),
			});
			cli.report("release.rollback", keyedHint(outcome, options), (value, here) =>
				human.releaseEdit(value, here),
			);
		});
}

function revisionOf(options: Shared): { expected_revision?: string } {
	return options.expectedRevision === undefined
		? {}
		: { expected_revision: options.expectedRevision };
}
