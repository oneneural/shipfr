import type {
	CommandName,
	IssuePage,
	Outcome,
	ProjectPage,
	Scope,
	ShipfrApi,
} from "@shipfr/contracts";
import type { z } from "zod";
import { pageOf } from "./page.ts";
import {
	type IssueCreateArgs,
	type IssueEditArgs,
	type IssueListArgs,
	type IssueShowArgs,
	issueCreateSchema,
	issueEditSchema,
	issueListSchema,
	issueShowSchema,
	type ProjectListArgs,
	type ProjectShowArgs,
	projectListSchema,
	projectShowSchema,
} from "./schemas.ts";

/** One MCP tool: its name and schema, the CLI command whose envelope it answers with, and the `ShipfrApi` call. */
export interface Tool {
	readonly name: string;
	readonly title: string;
	readonly description: string;
	readonly schema: z.ZodType;
	readonly command: CommandName;
	readonly readOnly: boolean;
	/** Runs the call with arguments the schema has checked; `cwd` is the server's working folder. */
	call(api: ShipfrApi, args: unknown, cwd: string): Promise<Outcome<unknown>>;
}

function tool<A>(definition: {
	name: string;
	title: string;
	description: string;
	schema: z.ZodType<A>;
	command: CommandName;
	readOnly: boolean;
	call(api: ShipfrApi, args: A, cwd: string): Promise<Outcome<unknown>>;
}): Tool {
	return definition as unknown as Tool;
}

function scopeOf(cwd: string, project: string | undefined): Scope {
	return project === undefined ? { cwd } : { cwd, project };
}

/** The arguments without `project`, `limit` and `cursor`, which aren't the API's. */
function rest<
	A extends { readonly project?: string; readonly limit?: number; readonly cursor?: string },
>(args: A): Omit<A, "project" | "limit" | "cursor"> {
	const { project: _p, limit: _l, cursor: _c, ...others } = args;
	return others;
}

export const TOOLS: readonly Tool[] = [
	tool<ProjectListArgs>({
		name: "project_list",
		title: "List projects",
		description:
			"Every registered ShipFR project: key, name, path, state and issue count (as `shipfr project list --json`). Paged: pass next_cursor back as cursor.",
		schema: projectListSchema,
		command: "project.list",
		readOnly: true,
		async call(api, args) {
			const listed = await api.listProjects();
			if (!listed.ok) return listed;
			const page = pageOf(listed.value.projects, "project_list", args.limit, args.cursor);
			if (!page.ok) return page;
			const value: ProjectPage = {
				projects: page.value.rows,
				total: listed.value.projects.length,
				next_cursor: page.value.next_cursor,
			};
			return { ok: true, value, warnings: listed.warnings };
		},
	}),
	tool<ProjectShowArgs>({
		name: "project_show",
		title: "Show a project",
		description:
			"One project: its descriptor, overview, issue count and the descriptor's revision (as `shipfr project show --json`).",
		schema: projectShowSchema,
		command: "project.show",
		readOnly: true,
		call: (api, args, cwd) => api.showProject(scopeOf(cwd, args.project)),
	}),
	tool<IssueListArgs>({
		name: "issue_list",
		title: "List issues",
		description:
			"A project's issues by readable number, each with its status, priority, assignee, labels, problems and revision (as `shipfr issue list --json`). Filter by status. Paged: pass next_cursor back as cursor; total counts every issue file.",
		schema: issueListSchema,
		command: "issue.list",
		readOnly: true,
		async call(api, args, cwd) {
			const listed = await api.listIssues({ scope: scopeOf(cwd, args.project), ...rest(args) });
			if (!listed.ok) return listed;
			const list = JSON.stringify(["issue_list", args.project ?? null, args.status ?? null]);
			const page = pageOf(listed.value.issues, list, args.limit, args.cursor);
			if (!page.ok) return page;
			const value: IssuePage = {
				...listed.value,
				issues: page.value.rows,
				next_cursor: page.value.next_cursor,
			};
			return { ok: true, value, warnings: listed.warnings };
		},
	}),
	tool<IssueShowArgs>({
		name: "issue_show",
		title: "Show an issue",
		description:
			"One issue by readable ID or UID: every field, the body, blockers, problems and the revision to pass to issue_edit (as `shipfr issue show --json`).",
		schema: issueShowSchema,
		command: "issue.show",
		readOnly: true,
		call: (api, args, cwd) => api.showIssue({ scope: scopeOf(cwd, args.project), ref: args.ref }),
	}),
	tool<IssueCreateArgs>({
		name: "issue_create",
		title: "Create an issue",
		description:
			"Creates an issue with the next readable ID in .shipfr/issues/ (as `shipfr issue create --json`); status todo unless given. Answers the new issue with its revision. Pass a new idempotency_key (a UUID) so the call can be sent again safely if its answer is lost.",
		schema: issueCreateSchema,
		command: "issue.create",
		readOnly: false,
		call: (api, args, cwd) => api.createIssue({ scope: scopeOf(cwd, args.project), ...rest(args) }),
	}),
	tool<IssueEditArgs>({
		name: "issue_edit",
		title: "Edit an issue",
		description:
			"Changes one issue's fields in one write, rewriting only those values in the file (as `shipfr issue edit --json`). expected_revision is required: the revision from issue_show or issue_list. A field left out is not touched; null clears priority, assignee, labels, estimate or due. A stale revision is conflict.stale_revision with details.current_revision: show the issue again before retrying. Pass a new idempotency_key (a UUID) so the call can be sent again safely if its answer is lost.",
		schema: issueEditSchema,
		command: "issue.edit",
		readOnly: false,
		call: (api, args, cwd) => api.editIssue({ scope: scopeOf(cwd, args.project), ...rest(args) }),
	}),
];
