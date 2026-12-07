import {
	type IssueDeps,
	type IssueShow,
	LIST_PAGE_MAX,
	type ListIssuesInput,
	type Outcome,
	READY_PAGE_DEFAULT,
	READY_PAGE_MAX,
} from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import { collect, keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import {
	type CreateOptions,
	type EditOptions,
	editFields,
	labelList,
	type MoveOptions,
	moveOptionsOf,
	parseEstimate,
	readBody,
} from "./issue-input.ts";
import {
	bothWays,
	CREATE_FLAGS,
	type CreateJson,
	type EditJson,
	readCreateJson,
	readEditJson,
} from "./issue-json.ts";

/** Standard input is read once: one of `--input -` and `--body-file -`. */
const STDIN_TWICE =
	'Standard input can be read only once: give the body in the input\'s "body" key, or --input a file.';

interface RankOptions {
	readonly project?: string;
	readonly top?: boolean;
	readonly bottom?: boolean;
	readonly before?: string;
	readonly after?: string;
	readonly clear?: boolean;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

// `issue`: the group, and list, ready, show, create, edit, move and rank.
export function registerIssue(cli: Runner, program: Command): Command {
	const issue = program
		.command("issue")
		.description("create, list, read and edit a project's issues");

	issue
		.command("list")
		.description(
			"the project's issues in its manual order (issue rank; an issue never ranked sorts at its number), with their problems",
		)
		.option(
			"--status <status>",
			"keep these statuses, states of the project's workflow (todo, in_progress, review, done, canceled unless it has another; or their labels); repeat or separate with commas",
			(value: string, previous: string[]) => [...previous, value],
			[] as string[],
		)
		.option("--blocked", "keep only blocked issues")
		.option("--claimed", "keep only issues with a live claim")
		.option("--no-claimed", "keep only issues without a live claim")
		.option(
			"--parent <ref>",
			"keep only these issues' children (readable IDs or UIDs), or none for top-level issues; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--milestone <ref>",
			"keep only the issues filed under these milestones (m-1, or a UID), or none for the issues in none; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--epic <ref>",
			"keep only the issues in these epics (epic-1, or a UID), or none for the issues in no epic; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--cycle <ref>",
			"keep only the issues in these cycles (cycle-1, a UID, current or next), or none for the issues in no cycle; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--release <ref>",
			"keep only the issues planned for these releases (release-1, a UID or a version), or none for the issues in no release; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--priority <priority>",
			"keep issues with any of these priorities: urgent, high, medium, low or none; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--label <label>",
			"keep issues with any of these labels, any case; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--assignee <name>",
			"keep issues assigned to any of these people or agents, any case; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--delegate <profile>",
			"keep issues delegated to any of these agent profiles, any case; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--type <type>",
			"keep issues of any of these types (feature, bug); repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--sort <field>",
			"sort by priority, created, updated, title or id (default: manual, the project's order); issues without the value go last",
		)
		.option(
			"--direction <direction>",
			"asc or desc (default: each sort's first: priority, created and updated newest or highest first)",
		)
		.option("--limit <n>", `show at most this many issues (1 to ${LIST_PAGE_MAX}); default all`)
		.option("--cursor <c>", "go on from an earlier page: its next cursor, with the same filters")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "issue.list";
			const {
				project: chosen,
				status,
				blocked,
				claimed,
				parent,
				milestone,
				epic,
				cycle,
				release,
				priority,
				sort,
				direction,
				label,
				assignee,
				delegate,
				type,
				...paging
			} = command.optsWithGlobals<{
				project?: string;
				status: string[];
				blocked?: true;
				claimed?: boolean;
				parent: string[];
				milestone: string[];
				epic: string[];
				cycle: string[];
				release: string[];
				priority: string[];
				sort?: string;
				direction?: string;
				label: string[];
				assignee: string[];
				delegate: string[];
				type: string[];
				limit?: string;
				cursor?: string;
			}>();
			const page = cli.pageOf(paging);
			if (page === null) return;
			const outcome = await cli.io.api.listIssues({
				scope: scopeOf(cli.io.cwd, chosen),
				...(status.length === 0 ? {} : { status }),
				...(blocked === true ? { blocked: true } : {}),
				...(claimed === undefined ? {} : { claimed }),
				...(parent.length === 0 ? {} : { parent }),
				...(milestone.length === 0 ? {} : { milestone }),
				...(epic.length === 0 ? {} : { epic }),
				...(cycle.length === 0 ? {} : { cycle }),
				...(release.length === 0 ? {} : { release }),
				...(priority.length === 0 ? {} : { priority }),
				// The values are core's to check, so every client gets the same answer for a wrong one.
				...(sort === undefined ? {} : { sort: sort as ListIssuesInput["sort"] & string }),
				...(direction === undefined
					? {}
					: { direction: direction as ListIssuesInput["direction"] & string }),
				...(label.length === 0 ? {} : { label }),
				...(assignee.length === 0 ? {} : { assignee }),
				...(delegate.length === 0 ? {} : { delegate }),
				...(type.length === 0 ? {} : { type }),
				...page,
			});
			cli.report("issue.list", outcome, (value, here) => human.issueList(value, here));
		});

	issue
		.command("ready")
		.description(
			"the issues free to take, in order: valid, in an unstarted state (todo, or ready), not blocked, no prerequisite left and no live claim",
		)
		.option(
			"--limit <n>",
			`show at most this many issues (1 to ${READY_PAGE_MAX}); default ${READY_PAGE_DEFAULT}`,
		)
		.option("--cursor <c>", "go on from an earlier page: its next cursor")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "issue.ready";
			const { project: chosen, ...paging } = command.optsWithGlobals<{
				project?: string;
				limit?: string;
				cursor?: string;
			}>();
			const page = cli.pageOf(paging);
			if (page === null) return;
			const outcome = await cli.io.api.readyIssues({ scope: scopeOf(cli.io.cwd, chosen), ...page });
			cli.report("issue.ready", outcome, (value, here) => human.readyList(value, here));
		});

	issue
		.command("show <ref>")
		.description(
			"one issue by readable ID (ATL-42) or UID: its fields, body, revision and problems",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "issue.show";
			const { project: chosen } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.showIssue({ scope: scopeOf(cli.io.cwd, chosen), ref });
			cli.report("issue.show", outcome, (value, here) => human.issueShow(value, here));
		});

	issue
		.command("deps <ref>")
		.description(
			"what one issue waits on and what it blocks, here and in the other registered projects, with why any can't be read",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "issue.deps";
			const { project: chosen } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.showIssue({ scope: scopeOf(cli.io.cwd, chosen), ref });
			const deps: Outcome<IssueDeps> = outcome.ok
				? { ...outcome, value: depsOf(outcome.value) }
				: outcome;
			cli.report("issue.deps", deps, (value, here) => human.issueDeps(value, here));
		});

	issue
		.command("create")
		.description(
			"create an issue with the next readable ID: .shipfr/issues/<id>-<slug>.md, in the workflow's first state (todo) unless given",
		)
		.option("--title <title>", "the title (required)")
		.option(
			"--parent <ref>",
			"create it as a child of this issue (readable ID or UID): its ID is the parent's, a dot and the next number (ATL-42.3)",
		)
		.option(
			"--epic <ref>",
			"put it in this epic (epic-1, or its UID); a child is in its parent's epic unless given",
		)
		.option("--no-epic", "put it in no epic, even as the child of an issue in one")
		.option(
			"--cycle <ref>",
			"put it in this cycle (cycle-1, its UID, current or next); a child doesn't take its parent's",
		)
		.option("--no-cycle", "put it in no cycle (the default)")
		.option(
			"--release <ref>",
			"plan it for this planned release (release-1, its UID or version); a child never takes its parent's",
		)
		.option("--type <type>", "a type slug, such as feature, bug, chore or docs")
		.option(
			"--status <status>",
			"a state of the project's workflow (shipfr workflow show), by slug or label; its first state by default",
		)
		.option("--priority <priority>", "urgent, high, medium or low")
		.option("--assignee <name>", "the person or agent the issue is assigned to")
		.option(
			"--delegate <profile>",
			"hand the work to this agent profile (shipfr agent list); the assignee stays accountable",
		)
		.option("--labels <labels>", "labels, separated with commas")
		.option(
			"--estimate <estimate>",
			'a number and a unit: points, hours or days, such as "3 points"',
		)
		.option("--due <date>", "the due date, YYYY-MM-DD")
		.option(
			"--add-doc <path>",
			"link a document by its path from the project root (shipfr doc list); repeat for more",
			collect,
			[] as string[],
		)
		.option("--body-file <path>", "the body: this file's text, or standard input with -")
		.option(
			"--ac <text>",
			"an acceptance criterion, one line; repeat for more (written as AC-1, AC-2, ...)",
			collect,
			[] as string[],
		)
		.option(
			"--input <path>",
			"the issue as one JSON object, from this file or standard input with -, in the API's field names (title, status, labels, acceptance_criteria, ...); a key given here and in a flag is refused",
		)
		.option(
			"--dry-run",
			"make every check and show the issue it would create, with the ID it would take now; write nothing",
		)
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result (a dry run neither records nor replays it)",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "issue.create";
			const options = command.optsWithGlobals<CreateOptions>();
			let json: CreateJson = {};
			if (options.input !== undefined) {
				if (options.input === "-" && options.bodyFile === "-") return cli.usage(STDIN_TWICE);
				const read = await readCreateJson(cli.io, "issue create", options.input);
				if (!read.ok) return cli.fail("issue.create", read.error);
				json = read.value;
				const both = bothWays(json, createFlagged(options), options.input, CREATE_FLAGS);
				if (both !== null) return cli.usage(both);
			}
			const title = options.title ?? json.title;
			if (title === undefined) {
				return cli.usage(
					options.input === undefined
						? 'issue create needs --title, such as --title "Add email sign-in".'
						: 'issue create needs a title: "title" in the input, or --title.',
				);
			}
			let labels: string[] | undefined;
			if (options.labels !== undefined) {
				if (options.labels.trim() === "") {
					return cli.usage("Give at least one label with --labels, or leave it out.");
				}
				const list = labelList([options.labels], "--labels");
				if (typeof list === "string") return cli.usage(list);
				labels = list;
			}
			let estimate: { value: number; unit: string } | undefined;
			if (options.estimate !== undefined) {
				const parsed = parseEstimate(options.estimate);
				if (typeof parsed === "string") return cli.usage(parsed);
				estimate = parsed;
			}
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, "issue create --title T", options.bodyFile);
				if (!read.ok) return cli.fail("issue.create", read.error);
				body = read.body;
			}
			const actor = cli.actorOf({});
			const outcome = await cli.io.api.createIssue({
				scope: scopeOf(cli.io.cwd, options.project),
				...json,
				title,
				// Who creates, for the change and the activity log (ADR 0024); never written to the file.
				...(actor === null ? {} : { actor }),
				...(options.parent === undefined ? {} : { parent: options.parent }),
				// `--no-epic` puts it in no epic; left out, a child takes its parent's (ADR 0031).
				...(options.epic === undefined
					? {}
					: { epic: options.epic === false ? null : options.epic }),
				...(options.cycle === undefined
					? {}
					: { cycle: options.cycle === false ? null : options.cycle }),
				...(options.release === undefined || options.release === false
					? {}
					: { release: options.release }),
				...(options.type === undefined ? {} : { type: options.type }),
				...(options.status === undefined ? {} : { status: options.status }),
				...(options.priority === undefined ? {} : { priority: options.priority }),
				...(options.assignee === undefined ? {} : { assignee: options.assignee }),
				...(options.delegate === undefined ? {} : { delegate: options.delegate }),
				...(labels === undefined ? {} : { labels }),
				...(estimate === undefined ? {} : { estimate }),
				...(options.due === undefined ? {} : { due: options.due }),
				// Paths are passed as given (a file name may hold a comma); core checks each.
				...(options.addDoc.length === 0 ? {} : { documents: options.addDoc }),
				...(body === undefined ? {} : { body }),
				...(options.ac.length === 0 ? {} : { acceptance_criteria: options.ac }),
				...(options.dryRun === true ? { dry_run: true } : {}),
				...keyOf(options),
			});
			cli.report("issue.create", keyedHint(outcome, options), (value, here) =>
				human.issueCreate(value, here),
			);
		});

	issue
		.command("edit <ref>")
		.description(
			"change an issue by readable ID or UID, several fields in one write; only the changed values' bytes are written",
		)
		.option("--title <title>", "the new title")
		.option("--type <type>", "the new type slug, such as feature or bug")
		.option("--no-type", "clear the type")
		.option(
			"--parent <ref>",
			"move it under this issue (readable ID or UID); only the parent changes, the ID stays",
		)
		.option("--no-parent", "make it a top-level issue; the ID stays")
		.option("--milestone <ref>", "file it under this milestone (m-1, or its UID), open or done")
		.option("--no-milestone", "take it out of its milestone")
		.option("--epic <ref>", "put it in this epic (epic-1, or its UID), open, done or canceled")
		.option("--no-epic", "take it out of its epic")
		.option("--cycle <ref>", "put it in this cycle (cycle-1, its UID, current or next)")
		.option("--no-cycle", "take it out of its cycle")
		.option(
			"--release <ref>",
			"plan it for this planned release (release-1, its UID or version); a release that shipped it keeps it",
		)
		.option("--no-release", "take it out of its release; a release that shipped it keeps it")
		.option(
			"--status <status>",
			"the new status: a state of the project's workflow (shipfr workflow show), by slug or label",
		)
		.option("--priority <priority>", "the new priority: urgent, high, medium or low")
		.option("--assignee <name>", "the person or agent the issue is assigned to")
		.option(
			"--delegate <profile>",
			"hand the work to this agent profile (shipfr agent list); the assignee stays accountable",
		)
		.option("--no-delegate", "take the work back from the agent profile")
		.option(
			"--add-label <labels>",
			"add labels at the end; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--remove-label <labels>",
			"remove labels; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option("--labels <labels>", "replace the whole list of labels, separated with commas")
		.option(
			"--add-doc <path>",
			"link a document by its path from doc list (relative to the project root); repeat for more",
			collect,
			[] as string[],
		)
		.option(
			"--remove-doc <path>",
			"remove a link to a document, even one that no longer resolves; repeat for more",
			collect,
			[] as string[],
		)
		.option(
			"--estimate <estimate>",
			'a number and a unit: points, hours or days, such as "3 points"',
		)
		.option("--due <date>", "the due date, YYYY-MM-DD")
		.option(
			"--body-file <path>",
			"replace the body with this file's text, or standard input with -",
		)
		.option(
			"--clear <fields>",
			"clear priority, assignee, delegate, labels, documents, estimate or due (the file gets null); repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--input <path>",
			"the change as one JSON object, from this file or standard input with -: several fields, criteria and links in one write, in the API's field names (status, add_labels, criteria, ...); a key given here and in a flag is refused",
		)
		.option(
			"--dry-run",
			"make every check and show what would change; write nothing (an idempotency key is neither recorded nor replayed)",
		)
		.option(
			"--expected-revision <revision>",
			"edit only if the file still has this revision (as issue show prints it); alone, only check it",
		)
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.option(
			"--actor <name>",
			"whose claim the edit is made under (default: SHIPFR_ACTOR, else your user name); on a claimed issue only the holder may change the status",
		)
		.option(
			"--check",
			"with --status, only check the move against the workflow and write nothing (as issue move --check)",
		)
		.option(
			"--override",
			"with --status and --reason, skip the workflow's transition and gates (never the claim, the revision or the file's checks)",
		)
		.option(
			"--reason <text>",
			"why you override, or why a move out of Done reopens the issue; one line, recorded in its review",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "issue.edit";
			const options = command.optsWithGlobals<EditOptions>();
			const flags = editFields(options);
			if (typeof flags === "string") return cli.usage(flags);
			let json: EditJson = {};
			if (options.input !== undefined) {
				if (options.input === "-" && options.bodyFile === "-") return cli.usage(STDIN_TWICE);
				const read = await readEditJson(cli.io, `issue edit ${ref}`, options.input);
				if (!read.ok) return cli.fail("issue.edit", read.error);
				json = read.value;
				const flagged = [
					...Object.keys(flags),
					...(options.bodyFile === undefined ? [] : ["body"]),
				];
				const both = bothWays(json, flagged, options.input);
				if (both !== null) return cli.usage(both);
			}
			// The input's keys and the flags' are apart (a key given both ways is refused), so this is one edit.
			const fields: EditJson = { ...json, ...flags };
			const moveOptions = moveOptionsOf(
				options,
				"issue edit ATL-42 --status review",
				personAt(cli),
				fields.status !== undefined,
			);
			if (typeof moveOptions === "string") return cli.usage(moveOptions);
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, `issue edit ${ref}`, options.bodyFile);
				if (!read.ok) return cli.fail("issue.edit", read.error);
				body = read.body;
			}
			// With only --expected-revision it checks the revision and changes nothing (which also clears an
			// interrupted write's block, SHIP-67).
			const none = Object.keys(fields).length === 0 && body === undefined;
			if (none && options.expectedRevision === undefined) {
				return cli.usage(
					options.input === undefined
						? "issue edit needs a change: --title, --milestone, --no-milestone, --epic, --no-epic, --cycle, --no-cycle, --release, --no-release, --status, --priority, --assignee, --delegate, --no-delegate, --add-label, --remove-label, --labels, --add-doc, --remove-doc, --estimate, --due, --body-file, --clear or --input, such as --status in_progress; or only --expected-revision to check it."
						: 'The input has no change: give at least one key, such as {"status": "in_progress"}; or only --expected-revision to check it.',
				);
			}
			// A new body, or a criteria check, may check or uncheck a criterion, which the holder's claim protects
			// (ADR 0012).
			const checks = fields.criteria?.action === "check" || fields.criteria?.action === "uncheck";
			const holder = await cli.editHolder(
				fields,
				options,
				body !== undefined || fields.body !== undefined || checks,
			);
			if (holder !== null && !holder.ok) return cli.fail("issue.edit", holder.error);
			const outcome = await cli.io.api.editIssue({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				...(holder === null ? {} : holder.value),
				...fields,
				...(body === undefined ? {} : { body }),
				...moveOptions,
				...(options.dryRun === true ? { dry_run: true } : {}),
				...(options.expectedRevision === undefined
					? {}
					: { expected_revision: options.expectedRevision }),
				...keyOf(options),
			});
			cli.report("issue.edit", keyedHint(outcome, options), (value, here) =>
				// A plain status change, or a dry run, prints as any edit; a check or an override says what it did.
				value.dry_run === true ||
				value.move === undefined ||
				(!value.move.check && value.move.override === null && value.reopen === undefined)
					? human.issueEdit(value, here)
					: human.issueMove(value, here),
			);
		});

	// Moves (SHIP-82, ADR 0012 Moves and gates): the status only, through the same edit and the same rule.
	issue
		.command("move <ref>")
		.description(
			"move an issue to another state of its workflow; a refused move lists every reason and writes nothing",
		)
		.option(
			"--to <state>",
			"the state to move to, by slug or label (shipfr workflow show lists them)",
		)
		.option(
			"--check",
			"only check the move and write nothing: the same reasons, or that it can move",
		)
		.option(
			"--override",
			"with --reason, skip the workflow's transition and gates (never the claim, the revision or the file's checks)",
		)
		.option(
			"--reason <text>",
			"why you override, or why a move out of Done reopens the issue; one line, recorded in its review",
		)
		.option(
			"--expected-revision <revision>",
			"move only if the file still has this revision (as issue show prints it)",
		)
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.option(
			"--actor <name>",
			"whose claim the move is made under (default: SHIPFR_ACTOR, else your user name); a gate may need your live claim",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "issue.move";
			const options = command.optsWithGlobals<MoveOptions>();
			if (options.to === undefined) {
				return cli.usage("issue move needs --to, such as --to in_progress.");
			}
			const moveOptions = moveOptionsOf(options, "issue move ATL-42 --to review", personAt(cli));
			if (typeof moveOptions === "string") return cli.usage(moveOptions);
			const holder = await cli.editHolder({ status: options.to }, options);
			if (holder !== null && !holder.ok) return cli.fail("issue.move", holder.error);
			const outcome = await cli.io.api.editIssue({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				...(holder === null ? {} : holder.value),
				status: options.to,
				...moveOptions,
				...(options.expectedRevision === undefined
					? {}
					: { expected_revision: options.expectedRevision }),
				...keyOf(options),
			});
			cli.report("issue.move", keyedHint(outcome, options), (value, here) =>
				human.issueMove(value, here),
			);
		});

	// The manual order (ADR 0018): one rank per issue, written only by this command.
	issue
		.command("rank <ref>")
		.description(
			"put an issue in the project's order: at the top or bottom, or before or after another issue; writes only its rank",
		)
		.option("--top", "first in the order")
		.option("--bottom", "last in the order (new issues still arrive after it)")
		.option("--before <ref>", "just before this issue")
		.option("--after <ref>", "just after this issue")
		.option("--clear", "out of the manual order: the issue sorts at its readable number again")
		.option(
			"--expected-revision <revision>",
			"rank only if the file still has this revision (as issue show prints it)",
		)
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.option(
			"--actor <name>",
			"who moves it, named in the change event (default: SHIPFR_ACTOR, else your user name)",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "issue.rank";
			const options = command.optsWithGlobals<RankOptions>();
			const places = [
				options.top === true ? { to: "top" as const } : null,
				options.bottom === true ? { to: "bottom" as const } : null,
				options.before === undefined ? null : { to: "before" as const, anchor: options.before },
				options.after === undefined ? null : { to: "after" as const, anchor: options.after },
				options.clear === true ? { to: "none" as const } : null,
			].filter((place) => place !== null);
			const place = places[0];
			if (place === undefined || places.length > 1) {
				return cli.usage(
					"issue rank needs one of --top, --bottom, --before <ref>, --after <ref> or --clear, such as issue rank ATL-42 --top.",
				);
			}
			const actor = cli.actorOf(options);
			const outcome = await cli.io.api.rankIssue({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				...place,
				...(actor === null ? {} : { actor }),
				...(options.expectedRevision === undefined
					? {}
					: { expected_revision: options.expectedRevision }),
				...keyOf(options),
			});
			cli.report("issue.rank", keyedHint(outcome, options), (value, here) =>
				human.issueRank(value, here),
			);
		});
	return issue;
}

/** The keys of `issue create --input` its flags set, to refuse one given both ways. */
function createFlagged(options: CreateOptions): string[] {
	const set: [string, boolean][] = [
		["title", options.title !== undefined],
		["parent", options.parent !== undefined],
		["epic", options.epic !== undefined],
		["cycle", options.cycle !== undefined],
		["release", options.release !== undefined],
		["type", options.type !== undefined],
		["status", options.status !== undefined],
		["priority", options.priority !== undefined],
		["assignee", options.assignee !== undefined],
		["delegate", options.delegate !== undefined],
		["labels", options.labels !== undefined],
		["estimate", options.estimate !== undefined],
		["due", options.due !== undefined],
		["documents", options.addDoc.length > 0],
		["body", options.bodyFile !== undefined],
		["acceptance_criteria", options.ac.length > 0],
	];
	return set.filter(([, given]) => given).map(([key]) => key);
}

/** Whether a person runs this command (ADR 0026): a terminal on standard input and output, and no `--json`. */
function personAt(cli: Runner): boolean {
	return !cli.json && cli.io.stdin.isTTY === true && cli.io.stdout.isTTY === true;
}

/** `issue deps`: the part of `issue show` about dependencies (ADR 0013). */
function depsOf(shown: IssueShow): IssueDeps {
	const { uid, id, title, status, revision } = shown.issue;
	return {
		project: shown.project,
		issue: { uid, id, title, status, revision },
		blockers: shown.blockers,
		blocks: shown.blocks,
		...(shown.unread === undefined ? {} : { unread: shown.unread }),
	};
}
