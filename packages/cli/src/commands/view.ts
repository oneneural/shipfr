import {
	type EditViewInput,
	ISSUE_QUERY_FIELDS,
	type IssueQuery,
	type IssueQueryField,
	type ViewLayout,
} from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import { byActor, collect, keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import { readBody } from "./issue-input.ts";
import { orderOf, type QueryOptions, queryOf, queryOptions } from "./issue-query.ts";

// `view` (ADR 0031, saved views): save an issue query as a file in .shipfr/views/, list, show, edit and remove them.
// `issue list --view <ref>` runs one. A view holds a query, never issues.

const KEY_OPTION = [
	"--idempotency-key <key>",
	"apply this write at most once: running it again with the same key returns the first result",
] as const;

export function registerView(cli: Runner, program: Command): void {
	const view = program
		.command("view")
		.description(
			"save an issue query as a named view, and run it with issue list --view; a view holds a query, never issues",
		);

	view
		.command("list")
		.description("the project's saved views by ID, each with its query and order")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "view.list";
			const { project } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.listViews({ scope: scopeOf(cli.io.cwd, project) });
			cli.report("view.list", outcome, (value, here) => human.viewList(value, here));
		});

	view
		.command("show <ref>")
		.description("one saved view by ID (view-1) or UID: its query, order, layout and description")
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "view.show";
			const { project } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.showView({ scope: scopeOf(cli.io.cwd, project), ref });
			cli.report("view.show", outcome, (value, here) => human.viewShow(value, here));
		});

	queryOptions(
		view
			.command("save")
			.description(
				"save the filters issue list takes as a view with the next ID: .shipfr/views/view-<n>-<slug>.md",
			)
			.option("--name <name>", "the view's name (required)"),
	)
		.option(
			"--sort <field>",
			"its order: priority, created, updated, title or id (default: manual, the project's order)",
		)
		.option("--direction <direction>", "asc or desc (default: the sort's first)")
		.option(
			"--layout <layout>",
			"show it as a list or a board in the web app (default: the person's choice)",
		)
		.option("--body-file <path>", "a description: this file's text, or standard input with -")
		.option(...KEY_OPTION)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "view.save";
			const options = command.optsWithGlobals<
				QueryOptions & {
					project?: string;
					name?: string;
					layout?: string;
					bodyFile?: string;
					idempotencyKey?: string;
				}
			>();
			if (options.name === undefined) {
				return cli.usage(
					'view save needs --name, such as view save --name "Open bugs" --type bug --status todo.',
				);
			}
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, "view save --name N", options.bodyFile);
				if (!read.ok) return cli.fail("view.save", read.error);
				body = read.body;
			}
			const query = queryOf(options);
			const outcome = await cli.io.api.saveView({
				scope: scopeOf(cli.io.cwd, options.project),
				name: options.name,
				...(Object.keys(query).length === 0 ? {} : { query }),
				...orderOf(options),
				...(options.layout === undefined ? {} : { layout: options.layout as ViewLayout }),
				...(body === undefined ? {} : { body }),
				...keyOf(options),
				...byActor(cli),
			});
			cli.report("view.save", keyedHint(outcome, options), (value, here) =>
				human.viewSave(value, here),
			);
		});

	queryOptions(
		view
			.command("edit <ref>")
			.description(
				"change a saved view in one write: each filter given replaces that filter, --drop takes one away, and the rest stay",
			)
			.option("--name <name>", "the new name"),
	)
		.option(
			"--drop <field>",
			`stop filtering by this query field (${ISSUE_QUERY_FIELDS.join(", ")}), or all for every issue; repeat or separate with commas`,
			collect,
			[] as string[],
		)
		.option("--sort <field>", "the order: priority, created, updated, title, id or manual")
		.option("--direction <direction>", "asc or desc")
		.option("--no-direction", "the sort's first direction")
		.option("--layout <layout>", "list or board")
		.option("--no-layout", "leave the layout to each person")
		.option(
			"--body-file <path>",
			"replace the description with this file's text, or standard input with -; needs --expected-revision",
		)
		.option(
			"--expected-revision <revision>",
			"edit only if the file still has this revision (as view show prints it); alone, only check it",
		)
		.option(...KEY_OPTION)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "view.edit";
			const options = command.optsWithGlobals<
				Omit<QueryOptions, "direction"> & {
					project?: string;
					name?: string;
					drop: string[];
					direction?: string | false;
					layout?: string | false;
					bodyFile?: string;
					expectedRevision?: string;
					idempotencyKey?: string;
				}
			>();
			const scope = scopeOf(cli.io.cwd, options.project);
			const drops = options.drop.flatMap((each) => each.split(",")).map((each) => each.trim());
			const unknown = drops.find(
				(each) => each !== "all" && !(ISSUE_QUERY_FIELDS as readonly string[]).includes(each),
			);
			if (unknown !== undefined) {
				return cli.usage(
					`view edit --drop can't drop "${unknown}": give ${ISSUE_QUERY_FIELDS.join(", ")} or all.`,
				);
			}
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, `view edit ${ref}`, options.bodyFile);
				if (!read.ok) return cli.fail("view.edit", read.error);
				body = read.body;
			}
			const given = queryOf(options);
			const changesQuery = drops.length > 0 || Object.keys(given).length > 0;
			let expected = options.expectedRevision;
			let query: IssueQuery | null | undefined;
			if (changesQuery) {
				// The filters given replace theirs; the rest stay as the view has them, so the CLI reads the view and
				// sends the whole query back with the revision it read.
				const shown = await cli.io.api.showView({ scope, ref });
				if (!shown.ok) return cli.report("view.edit", shown, () => "");
				const held: Record<string, unknown> = drops.includes("all")
					? {}
					: { ...(shown.value.view.query ?? {}) };
				for (const field of drops) delete held[field as IssueQueryField];
				const next = { ...held, ...given };
				query = Object.keys(next).length === 0 ? null : (next as IssueQuery);
				expected ??= shown.value.view.revision ?? undefined;
			}
			const none =
				options.name === undefined &&
				query === undefined &&
				options.sort === undefined &&
				options.direction === undefined &&
				options.layout === undefined &&
				body === undefined;
			if (none && expected === undefined) {
				return cli.usage(
					"view edit needs a change: --name, a filter, --drop, --sort, --direction, --layout or --body-file, such as --status todo; or only --expected-revision to check it.",
				);
			}
			const input: EditViewInput = {
				scope,
				ref,
				...(options.name === undefined ? {} : { name: options.name }),
				...(query === undefined ? {} : { query }),
				...orderOf({
					...(options.sort === undefined ? {} : { sort: options.sort }),
					...(typeof options.direction === "string" ? { direction: options.direction } : {}),
				}),
				...(options.direction === false ? { direction: null } : {}),
				...(options.layout === undefined
					? {}
					: { layout: options.layout === false ? null : (options.layout as ViewLayout) }),
				...(body === undefined ? {} : { body }),
				...(expected === undefined ? {} : { expected_revision: expected }),
				...keyOf(options),
				...byActor(cli),
			};
			const outcome = await cli.io.api.editView(input);
			cli.report("view.edit", keyedHint(outcome, options), (value, here) =>
				human.viewEdit(value, here),
			);
		});

	view
		.command("remove <ref>")
		.description("delete a saved view's file, and only it: no issue changes")
		.option(
			"--expected-revision <revision>",
			"the revision you read (as view show prints it), required: remove it only if the file still has it",
		)
		.option(...KEY_OPTION)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "view.remove";
			const options = command.optsWithGlobals<{
				project?: string;
				expectedRevision?: string;
				idempotencyKey?: string;
			}>();
			const outcome = await cli.io.api.removeView({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				...(options.expectedRevision === undefined
					? {}
					: { expected_revision: options.expectedRevision }),
				...keyOf(options),
				...byActor(cli),
			});
			cli.report("view.remove", keyedHint(outcome, options), (value, here) =>
				human.viewRemove(value, here),
			);
		});
}
