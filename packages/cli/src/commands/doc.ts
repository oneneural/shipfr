import { LIST_PAGE_MAX, type UpdateDocInput } from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import { confirmed, inTerminal, revisionNeeded } from "../revision-read.ts";
import { byActor, collect, keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import { readBody } from "./issue-input.ts";

/** The frontmatter keys `doc update --clear` takes, as the API names them. */
const CLEARABLE: Readonly<Record<string, keyof UpdateDocInput>> = {
	title: "title",
	status: "status",
	date: "date",
	"superseded-by": "superseded_by",
	superseded_by: "superseded_by",
	type: "type",
	owner: "owner",
	review: "review",
};

/** The names `doc update --clear` offers in help and completion; `superseded_by` is taken too. */
export const DOC_CLEARABLE: readonly string[] = Object.keys(CLEARABLE).filter(
	(name) => !name.includes("_"),
);

const CLEARABLE_NAMES = `${DOC_CLEARABLE.slice(0, -1).join(", ")} or ${DOC_CLEARABLE.at(-1)}`;

// `doc`. Documentation (SHIP-13.2, ADR 0010): mounts in the descriptor; documents stay where they are. ShipFR creates
// and updates documents inside writable mounts, and numbers records such as decisions (ADR 0017).
export function registerDoc(cli: Runner, program: Command): void {
	const doc = program
		.command("doc")
		.description("mount a project's documentation where it is, read it, and write documents in it");

	doc
		.command("list")
		.description("the project's mounts and every document under them, by path")
		.option("--mount <key>", "only this mount's documents")
		.option("--series <series>", "only records of this series, such as decision or doc")
		.option("--status <status>", "only records with this status, such as proposed")
		.option("--archived", "list archived documents too")
		.option("--limit <n>", `show at most this many documents (1 to ${LIST_PAGE_MAX}); default all`)
		.option("--cursor <c>", "go on from an earlier page: its next cursor, with the same mount")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "doc.list";
			const {
				project: chosen,
				mount,
				series,
				status,
				archived,
				...paging
			} = command.optsWithGlobals<{
				project?: string;
				mount?: string;
				series?: string;
				status?: string;
				archived?: boolean;
				limit?: string;
				cursor?: string;
			}>();
			const page = cli.pageOf(paging);
			if (page === null) return;
			const outcome = await cli.io.api.listDocs({
				scope: scopeOf(cli.io.cwd, chosen),
				...(mount === undefined ? {} : { mount }),
				...(series === undefined ? {} : { series }),
				...(status === undefined ? {} : { status }),
				...(archived === true ? { archived: true } : {}),
				...page,
			});
			cli.report("doc.list", outcome, (value, here) => human.docList(value, here));
		});

	doc
		.command("show <path>")
		.description(
			"one document by its path from the project root, as doc list shows it, or by its record ID (decision-42)",
		)
		.action(async (path: string, _options: unknown, command: Command) => {
			cli.ran = "doc.show";
			const { project: chosen } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.showDoc({ scope: scopeOf(cli.io.cwd, chosen), path });
			cli.report("doc.show", outcome, (value, here) => human.docShow(value, here));
		});

	doc
		.command("links")
		.description(
			"every link to a document in the project's documents and issue bodies, checked now: broken and ambiguous ones with why",
		)
		.option("--problems", "only the broken and ambiguous links")
		.option("--limit <n>", `show at most this many links (1 to ${LIST_PAGE_MAX}); default all`)
		.option("--cursor <c>", "go on from an earlier page: its next cursor, with the same --problems")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "doc.links";
			const {
				project: chosen,
				problems,
				...paging
			} = command.optsWithGlobals<{
				project?: string;
				problems?: boolean;
				limit?: string;
				cursor?: string;
			}>();
			const page = cli.pageOf(paging);
			if (page === null) return;
			const outcome = await cli.io.api.listDocLinks({
				scope: scopeOf(cli.io.cwd, chosen),
				...(problems === true ? { problems: true } : {}),
				...page,
			});
			cli.report("doc.links", outcome, (value, here) => human.docLinks(value, here));
		});

	doc
		.command("create <path>")
		.description(
			"create a document inside a writable mount, never over a file; with --series, number a new record in the folder <path>",
		)
		.option("--series <series>", "number a new record of this series, such as decision")
		.option("--title <title>", "the new record's title (with --series)")
		.option(
			"--status <status>",
			"the new record's status (with --series; a decision starts proposed)",
		)
		.option("--body-file <path>", "the text, from a file, or - for standard input")
		.option(
			"--idempotency-key <key>",
			"run it again safely with the same key: it is applied at most once",
		)
		.option(
			"--actor <name>",
			"who the activity log names as saving it (default: SHIPFR_ACTOR, else your user name)",
		)
		.action(async (path: string, _options: unknown, command: Command) => {
			cli.ran = "doc.create";
			const options = command.optsWithGlobals<CreateOptions>();
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, `doc create ${path}`, options.bodyFile);
				if (!read.ok) return cli.fail("doc.create", read.error);
				body = read.body;
			}
			const outcome = await cli.io.api.createDoc({
				scope: scopeOf(cli.io.cwd, options.project),
				path,
				...(options.series === undefined ? {} : { series: options.series }),
				...(options.title === undefined ? {} : { title: options.title }),
				...(options.status === undefined ? {} : { status: options.status }),
				...(body === undefined ? {} : { body }),
				...keyOf(options),
				...byActor(cli, options),
			});
			cli.report("doc.create", keyedHint(outcome, options), (value, here) =>
				human.docWrite(value, here),
			);
		});

	doc
		.command("update <path>")
		.alias("edit")
		.description(
			"replace a document's body (its frontmatter is kept) or set its record and lifecycle keys, by path or record ID",
		)
		.option(
			"--body-file <path>",
			"the new body, from a file, or - for standard input; needs --expected-revision",
		)
		.option("--title <title>", "set the frontmatter title")
		.option("--type <type>", "set the document's type, such as spec, guide or runbook")
		.option("--status <status>", "set the frontmatter status, such as draft or accepted")
		.option("--owner <name>", "set who looks after the document")
		.option("--date <date>", "set the frontmatter date (2026-12-03 or a timestamp)")
		.option(
			"--superseded-by <id-or-path>",
			"set superseded_by to a record ID or a document path from the project root",
		)
		.option(
			"--clear <key>",
			`clear a frontmatter key: ${CLEARABLE_NAMES}; repeat for more`,
			collect,
			[] as string[],
		)
		.option(
			"--expected-revision <revision>",
			"write only if the document still has this revision: the one you read (default, without --body-file: the one ShipFR reads first)",
		)
		.option(
			"--idempotency-key <key>",
			"run it again safely with the same key: it is applied at most once",
		)
		.option(
			"--actor <name>",
			"who the activity log names as saving it (default: SHIPFR_ACTOR, else your user name)",
		)
		.action(async (path: string, _options: unknown, command: Command) => {
			cli.ran = "doc.update";
			const options = command.optsWithGlobals<UpdateOptions>();
			const fields: {
				title?: string | null;
				status?: string | null;
				date?: string | null;
				superseded_by?: string | null;
				type?: string | null;
				owner?: string | null;
				review?: false;
			} = {};
			if (options.title !== undefined) fields.title = options.title;
			if (options.type !== undefined) fields.type = options.type;
			if (options.owner !== undefined) fields.owner = options.owner;
			if (options.status !== undefined) fields.status = options.status;
			if (options.date !== undefined) fields.date = options.date;
			if (options.supersededBy !== undefined) fields.superseded_by = options.supersededBy;
			for (const key of options.clear) {
				// Only the table's own names: `--clear constructor` is a usage error like any other.
				const field = Object.hasOwn(CLEARABLE, key) ? CLEARABLE[key] : undefined;
				if (field === undefined) {
					return cli.usage(`--clear takes ${CLEARABLE_NAMES}, not ${JSON.stringify(key)}.`);
				}
				if (field in fields) return cli.usage(`--clear ${key} can't go with a value for it.`);
				// A review is cleared with false: both its keys go (ADR 0027).
				(fields as Record<string, null | false>)[field] = field === "review" ? false : null;
			}
			let expected = options.expectedRevision;
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				// A whole body replaces text the caller must have read, so its revision is never filled in here.
				if (expected === undefined) {
					return revisionNeeded(cli, "doc.update", path, options.project);
				}
				const read = await readBody(cli.io, `doc update ${path}`, options.bodyFile);
				if (!read.ok) return cli.fail("doc.update", read.error);
				body = read.body;
			}
			if (Object.keys(fields).length === 0 && body === undefined) {
				return cli.usage(
					"doc update needs a change: --body-file, --title, --type, --status, --owner, --date, --superseded-by or --clear.",
				);
			}
			const scope = scopeOf(cli.io.cwd, options.project);
			if (expected === undefined) {
				// Keys alone: the revision is the one read now, and a change made after this read is still refused.
				const shown = await cli.io.api.showDoc({ scope, path });
				if (!shown.ok) return cli.report("doc.update", shown, () => "");
				expected = shown.value.document.revision;
			}
			const outcome = await cli.io.api.updateDoc({
				scope,
				path,
				expected_revision: expected,
				...fields,
				...(body === undefined ? {} : { body }),
				...keyOf(options),
				...byActor(cli, options),
			});
			cli.report("doc.update", keyedHint(outcome, options), (value, here) =>
				human.docWrite(value, here),
			);
		});

	doc
		.command("append <path>")
		.description(
			"append text at the end of a heading's section of a document, by path or record ID, keeping every other byte",
		)
		.requiredOption(
			"--heading <text>",
			"the heading, by its text (case ignored); ## Notes also fixes the level",
		)
		.option(
			"--heading-line <n>",
			"the heading's line in the file, to pick one of several with the same text",
		)
		.requiredOption(
			"--body-file <path>",
			"the text to append, from a file, or - for standard input",
		)
		.option(
			"--expected-revision <revision>",
			"write only if the document still has this revision (default: the one ShipFR reads first)",
		)
		.option(
			"--idempotency-key <key>",
			"run it again safely with the same key: it is applied at most once",
		)
		.option(
			"--actor <name>",
			"who the activity log names as saving it (default: SHIPFR_ACTOR, else your user name)",
		)
		.action(async (path: string, _options: unknown, command: Command) => {
			cli.ran = "doc.append";
			const options = command.optsWithGlobals<AppendOptions>();
			const line = cli.wholeNumber(options.headingLine, "--heading-line");
			if (line === null) return;
			const read = await readBody(cli.io, `doc append ${path}`, options.bodyFile);
			if (!read.ok) return cli.fail("doc.append", read.error);
			const scope = scopeOf(cli.io.cwd, options.project);
			let expected = options.expectedRevision;
			if (expected === undefined) {
				// Without one, the revision is the one read now: a change made after this read is still refused.
				const shown = await cli.io.api.showDoc({ scope, path });
				if (!shown.ok) return cli.report("doc.append", shown, () => "");
				expected = shown.value.document.revision;
			}
			const outcome = await cli.io.api.appendDoc({
				scope,
				path,
				expected_revision: expected,
				heading: options.heading,
				...(line === undefined ? {} : { heading_line: line }),
				text: read.body,
				...keyOf(options),
				...byActor(cli, options),
			});
			cli.report("doc.append", keyedHint(outcome, options), (value, here) =>
				human.docAppend(value, here),
			);
		});

	doc
		.command("rename <from> <to>")
		.description(
			"move a document, by path or record ID, to a new path and rewrite every link to it, keeping every other byte",
		)
		.option(
			"--dry-run",
			"only plan: every file it touches, its revision and each changed line; nothing is written",
		)
		.option(
			"--plan <digest>",
			"apply only the plan a dry run gave: if any file changed since, nothing is written",
		)
		.option(
			"--allow-broken",
			"rename even though links ShipFR can't update (in a read-only mount) will lead nowhere",
		)
		.option(
			"--actor <name>",
			"who the activity log names as renaming it (default: SHIPFR_ACTOR, else your user name)",
		)
		.action(async (from: string, to: string, _options: unknown, command: Command) => {
			cli.ran = "doc.rename";
			const options = command.optsWithGlobals<RenameOptions>();
			const outcome = await cli.io.api.renameDoc({
				scope: scopeOf(cli.io.cwd, options.project),
				from,
				to,
				...(options.dryRun === true ? { dry_run: true } : {}),
				...(options.plan === undefined ? {} : { plan: options.plan }),
				...(options.allowBroken === true ? { allow_broken: true } : {}),
				...byActor(cli, options),
			});
			cli.report("doc.rename", outcome, (value, here) => human.docRename(value, here));
		});

	// `doc review`, `doc archive` and `doc unarchive` are `doc update` with one lifecycle change (ADR 0027). A review
	// says that its document was read, so it names the revision read, or a person confirms it in a terminal.
	const lifecycleCommand = (
		name: "review" | "archive" | "unarchive",
		description: string,
		change: Pick<UpdateDocInput, "review" | "archived">,
	): void => {
		const ran = `doc.${name}` as const;
		doc
			.command(`${name} <path>`)
			.description(description)
			.option(
				"--expected-revision <revision>",
				name === "review"
					? "the revision you read; needed unless you confirm the review in a terminal"
					: "write only if the document still has this revision (default: the one ShipFR reads first)",
			)
			.option(
				"--idempotency-key <key>",
				"run it again safely with the same key: it is applied at most once",
			)
			.option(
				"--actor <name>",
				"who the activity log names as saving it (default: SHIPFR_ACTOR, else your user name)",
			)
			.action(async (path: string, _options: unknown, command: Command) => {
				cli.ran = ran;
				const options = command.optsWithGlobals<ReviewOptions>();
				const scope = scopeOf(cli.io.cwd, options.project);
				let expected = options.expectedRevision;
				if (expected === undefined) {
					if (name === "review" && !inTerminal(cli)) {
						return revisionNeeded(cli, "doc.review", path, options.project);
					}
					const shown = await cli.io.api.showDoc({ scope, path });
					if (!shown.ok) return cli.report(ran, shown, () => "");
					if (
						name === "review" &&
						!(await confirmed(
							cli,
							ran,
							human.docToReview(human.readable(shown.value.document), cli.ctx),
							"Record that you have read it as it is now?",
						))
					) {
						return;
					}
					expected = shown.value.document.revision;
				}
				const outcome = await cli.io.api.updateDoc({
					scope,
					path,
					expected_revision: expected,
					...change,
					...keyOf(options),
					...byActor(cli, options),
				});
				cli.report(ran, keyedHint(outcome, options), (value, here) => human.docWrite(value, here));
			});
	};
	lifecycleCommand(
		"review",
		"record that you reviewed a document as it is: today's date and its body's revision, in one write",
		{ review: true },
	);
	lifecycleCommand(
		"archive",
		"archive a document: today's date in archived_at, the file staying where it is; doc list then hides it",
		{ archived: true },
	);
	lifecycleCommand("unarchive", "unarchive a document: clear its archived_at", {
		archived: false,
	});

	doc
		.command("mount <path>")
		.description(
			"mount a folder, the project root (.) or a Markdown file, relative to the project root, in .shipfr/project.md",
		)
		.option("--key <key>", "the mount's key (default: from the path, such as docs or readme)")
		.option(
			"--exclude <pattern>",
			"leave out matching paths, relative to the mount (* ? and **); repeat for more",
			collect,
			[] as string[],
		)
		.option("--landing <path>", "the mount's landing page, a document relative to the mount")
		.option(
			"--expected-revision <revision>",
			"write only if the descriptor still has this revision",
		)
		.option(
			"--idempotency-key <key>",
			"run it again safely with the same key: it is applied at most once",
		)
		.action(async (path: string, _options: unknown, command: Command) => {
			cli.ran = "doc.mount";
			const options = command.optsWithGlobals<MountOptions>();
			const outcome = await cli.io.api.mountDocs({
				scope: scopeOf(cli.io.cwd, options.project),
				path,
				...(options.key === undefined ? {} : { key: options.key }),
				...(options.exclude.length === 0 ? {} : { exclude: options.exclude }),
				...(options.landing === undefined ? {} : { landing: options.landing }),
				...(options.expectedRevision === undefined
					? {}
					: { expected_revision: options.expectedRevision }),
				...keyOf(options),
				...byActor(cli),
			});
			cli.report("doc.mount", keyedHint(outcome, options), (value, here) =>
				human.docMount(value, here),
			);
		});

	doc
		.command("unmount <key>")
		.description("remove a mount from .shipfr/project.md; its files are not touched")
		.option(
			"--expected-revision <revision>",
			"write only if the descriptor still has this revision",
		)
		.option(
			"--idempotency-key <key>",
			"run it again safely with the same key: it is applied at most once",
		)
		.action(async (key: string, _options: unknown, command: Command) => {
			cli.ran = "doc.unmount";
			const options = command.optsWithGlobals<Omit<MountOptions, "exclude">>();
			const outcome = await cli.io.api.unmountDocs({
				scope: scopeOf(cli.io.cwd, options.project),
				key,
				...(options.expectedRevision === undefined
					? {}
					: { expected_revision: options.expectedRevision }),
				...keyOf(options),
				...byActor(cli),
			});
			cli.report("doc.unmount", keyedHint(outcome, options), (value, here) =>
				human.docMount(value, here),
			);
		});
}

interface CreateOptions {
	readonly project?: string;
	readonly series?: string;
	readonly title?: string;
	readonly status?: string;
	readonly bodyFile?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

interface UpdateOptions {
	readonly project?: string;
	readonly bodyFile?: string;
	readonly title?: string;
	readonly status?: string;
	readonly date?: string;
	readonly supersededBy?: string;
	readonly type?: string;
	readonly owner?: string;
	readonly clear: string[];
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

interface AppendOptions {
	readonly project?: string;
	readonly heading: string;
	readonly headingLine?: string;
	readonly bodyFile: string;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

interface RenameOptions {
	readonly project?: string;
	readonly dryRun?: boolean;
	readonly plan?: string;
	readonly allowBroken?: boolean;
	readonly actor?: string;
}

interface ReviewOptions {
	readonly project?: string;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

interface MountOptions {
	readonly project?: string;
	readonly key?: string;
	readonly exclude: string[];
	readonly landing?: string;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}
