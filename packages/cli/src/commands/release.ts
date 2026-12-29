import {
	CHANGELOG_MARKER,
	type EditReleaseInput,
	isGeneratedChangelog,
	type ReleaseChangelog,
} from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import { outputExists } from "../read-only.ts";
import { byActor, keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import { readBody } from "./issue-input.ts";

// `release` (ADR 0031, calls 5 to 7): create, list, show, edit, ship and roll back a project's releases, files in
// .shipfr/releases/, read and regenerate their notes, and derive the changelog. Issues are planned for one with `issue create --release` or `issue edit --release`. Ship and roll
// back are status moves of one release file; the version is the create's argument, since `--version` is the CLI's own.

type Shared = { project?: string; expectedRevision?: string; idempotencyKey?: string };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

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
			"replace the notes with this file's text, or standard input with -; needs --expected-revision",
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

	release
		.command("notes <ref>")
		.description(
			"a release's notes, as its ship wrote them or people edited them; --regenerate rewrites them from what it shipped",
		)
		.option(
			"--regenerate",
			"replace the notes with ones regenerated from the issues it shipped, after showing the diff",
		)
		.option("--yes", "with --regenerate: replace them without asking (needed off a terminal)")
		.option("--dry-run", "with --regenerate: show the diff and write nothing")
		.option("--expected-revision <revision>", REVISION_HELP)
		.option("--idempotency-key <key>", KEY_HELP)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "release.notes";
			const options = command.optsWithGlobals<
				Shared & { regenerate?: boolean; yes?: boolean; dryRun?: boolean }
			>();
			const { io } = cli;
			if (options.regenerate !== true) {
				const extra = options.yes === true ? "--yes" : options.dryRun === true ? "--dry-run" : null;
				const writeOnly =
					extra ??
					(options.expectedRevision !== undefined
						? "--expected-revision"
						: options.idempotencyKey !== undefined
							? "--idempotency-key"
							: null);
				if (writeOnly !== null) {
					return cli.usage(`${writeOnly} goes only with --regenerate.`);
				}
			}
			const scope = scopeOf(io.cwd, options.project);
			const read = await io.api.releaseNotes({ scope, ref });
			if (options.regenerate !== true) {
				return cli.report(
					"release.notes",
					read,
					(value, here) => human.releaseNotesText(value, here),
					"written",
				);
			}
			if (!read.ok) return cli.fail("release.notes", read.error);
			const notes = read.value;
			if (options.dryRun === true) {
				return cli.report("release.notes", read, (value, here) =>
					human.releaseNotesDiff(value, here),
				);
			}
			const changed = notes.diff.some((line) => line.op !== " ");
			if (notes.generated !== null && changed && options.yes !== true) {
				const terminal =
					!cli.json &&
					io.stdin.isTTY === true &&
					io.stdout.isTTY === true &&
					io.stdin.readLine !== undefined;
				if (!terminal) {
					return cli.usage(
						"release notes --regenerate replaces the notes people may have edited: give --yes to replace them, or --dry-run to see the diff first.",
					);
				}
				const shown = human.readable(notes);
				const name = shown.release.version ?? shown.release.id ?? human.plain(ref);
				io.stdout.write(human.releaseNotesDiff(shown, cli.ctx));
				io.stdout.write(`\nReplace the notes of ${name} with the ones above? [y/N] `);
				const answer = (await io.stdin.readLine?.()) ?? null;
				if (answer === null || !/^\s*y(es)?\s*$/i.test(answer)) {
					return cli.fail("release.notes", {
						code: "invalid_input",
						message: "Not confirmed, so the notes were not replaced and nothing was written.",
						hint: "Run it again and answer y, or give --yes.",
						details: { field: "confirmation" },
					});
				}
			}
			const expected = options.expectedRevision ?? notes.release.revision ?? undefined;
			const outcome = await io.api.editRelease({
				scope,
				ref,
				regenerate_notes: true,
				...(expected === undefined ? {} : { expected_revision: expected }),
				...keyOf(options),
				...byActor(cli),
			});
			cli.report("release.notes", keyedHint(outcome, options), (value, here) =>
				human.releaseEdit(value, here),
			);
		});

	release
		.command("changelog")
		.description(
			"the project's changelog: each released and rolled-back release newest first, with its notes, as Markdown",
		)
		.option(
			"--output <file>",
			"write it to this file: a new one, or one ShipFR wrote before (its first line is ShipFR's marker); under --read-only, a new one only",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "release.changelog";
			const options = command.optsWithGlobals<{ project?: string; output?: string }>();
			const { io } = cli;
			const outcome = await io.api.releaseChangelog({ scope: scopeOf(io.cwd, options.project) });
			if (options.output === undefined) {
				return cli.report("release.changelog", outcome, (value) => value.markdown, "written");
			}
			if (!outcome.ok) return cli.fail("release.changelog", outcome.error);
			const refused = await notGenerated(cli, options.output);
			if (refused !== null) return cli.fail("release.changelog", refused);
			let output: string | null;
			try {
				// Read-only (ADR 0035, call 4-A), a new file only: never over one, ShipFR's own changelog included.
				output =
					cli.readOnly === null
						? await io.writeFile(options.output, encoder.encode(outcome.value.markdown))
						: await io.writeNewFile(options.output, encoder.encode(outcome.value.markdown), {
								shared: true,
							});
			} catch (error) {
				return cli.fail("release.changelog", {
					code: "io.failure",
					message: `${options.output} can't be written: ${error instanceof Error ? error.message : String(error)}.`,
					hint: "Give --output a file in a folder you can write to.",
					details: { path: options.output },
				});
			}
			if (output === null) {
				return cli.fail("release.changelog", outputExists("release changelog", options.output));
			}
			const written: ReleaseChangelog & { readonly output: string } = { ...outcome.value, output };
			cli.report("release.changelog", { ...outcome, value: written }, (value, here) =>
				human.changelogWritten(value, here),
			);
		});
}

/**
 * Why `--output` must not replace the file there (ADR 0031): null when there is none, or its first line is ShipFR's
 * marker; `changelog.not_generated` for any other file, which people wrote and ShipFR never overwrites.
 */
async function notGenerated(
	cli: Runner,
	path: string,
): Promise<Parameters<Runner["fail"]>[1] | null> {
	let bytes: Uint8Array;
	try {
		bytes = await cli.io.readFile(path);
	} catch (error) {
		if ((error as { code?: unknown }).code === "ENOENT") return null;
		return {
			code: "io.failure",
			message: `${path} can't be read to check it is a changelog ShipFR wrote: ${error instanceof Error ? error.message : String(error)}.`,
			hint: "Give --output a file you can read and write, or a new one.",
			details: { path },
		};
	}
	if (isGeneratedChangelog(decoder.decode(bytes))) return null;
	return {
		code: "changelog.not_generated",
		message: `${path} is not a changelog ShipFR wrote (its first line is not ${CHANGELOG_MARKER}), so it was not replaced.`,
		hint: "Give --output a new file, or move this one aside; ShipFR replaces only a file it wrote.",
		details: { path, marker: CHANGELOG_MARKER },
	};
}

function revisionOf(options: Shared): { expected_revision?: string } {
	return options.expectedRevision === undefined
		? {}
		: { expected_revision: options.expectedRevision };
}
