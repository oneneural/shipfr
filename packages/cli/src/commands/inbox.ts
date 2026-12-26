import {
	byInboxTime,
	EXECUTION_LIST_MAX,
	type ExecutionSummary,
	INBOX_RESOLVED_DAYS,
	type Inbox,
	type InboxExecution,
	type InboxItem,
	type Outcome,
	type ProjectRef,
	requestIsFor,
	resolvedRecently,
	type Scope,
} from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import { type Runner, scopeOf } from "../runner.ts";

// `inbox` (ADR 0029, call 9): the requests to people across the registered projects, with who asked, about what and
// since when, and the asker's execution now. Reads only; the answers go through `request answer` and `request withdraw`.
export function registerInbox(cli: Runner, program: Command): void {
	program
		.command("inbox")
		.description(
			"requests waiting for a person across every registered project, newest first (--project for one)",
		)
		.option("--for <name>", "only requests addressed to this name (their `to`, ignoring case)")
		.option("--resolved", `requests answered or withdrawn in the last ${INBOX_RESOLVED_DAYS} days`)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "inbox";
			const options = command.optsWithGlobals<{
				project?: string;
				for?: string;
				resolved?: true;
			}>();
			const name = options.for?.trim();
			if (name === "") return cli.usage("Give --for a name, such as --for dana.");
			const outcome = await readInbox(
				cli,
				options.project,
				name ?? null,
				options.resolved === true,
			);
			cli.report("inbox", outcome, (value, here) => human.inbox(human.readable(value), here));
		});
}

/** A project to read, and how the registry names it (null for the one `--project` names). */
interface Read {
	readonly scope: { cwd: string; project?: string };
	readonly ref: ProjectRef | null;
}

/** The project scopes to read: the one `--project` names, else every registered project but the archived ones. */
async function scopes(
	cli: Runner,
	project: string | undefined,
): Promise<Outcome<{ scopes: Read[]; skipped: Inbox["unavailable"] }>> {
	if (project !== undefined) {
		const scopes = [{ scope: scopeOf(cli.io.cwd, project), ref: null }];
		return { ok: true, value: { scopes, skipped: [] }, warnings: [] };
	}
	const listed = await cli.io.api.listProjects();
	if (!listed.ok) return listed;
	const skipped: { project: ProjectRef; message: string }[] = [];
	const found: Read[] = [];
	for (const each of listed.value.projects) {
		if ((each.archived_at ?? null) !== null) continue;
		const ref: ProjectRef = {
			uid: each.uid,
			key: each.key,
			name: each.name,
			path: each.path,
			state: each.state,
		};
		if (each.state !== "ok" && each.state !== "read_only") {
			skipped.push({ project: ref, message: `ShipFR can't read it (${each.state}).` });
			continue;
		}
		found.push({ scope: { cwd: cli.io.cwd, project: each.uid }, ref });
	}
	return { ok: true, value: { scopes: found, skipped }, warnings: [] };
}

async function readInbox(
	cli: Runner,
	project: string | undefined,
	name: string | null,
	resolved: boolean,
): Promise<Outcome<Inbox>> {
	const listed = await scopes(cli, project);
	if (!listed.ok) return listed;
	const now = (cli.io.clock?.now() ?? new Date()).getTime();
	const unavailable = [...listed.value.skipped];
	const warnings = [...listed.warnings];
	const items: InboxItem[] = [];
	const reads = await Promise.all(
		listed.value.scopes.map(async ({ scope, ref }) => {
			const requests = await cli.io.api.listRequests({
				scope,
				state: resolved ? ["answered", "withdrawn"] : ["pending"],
			});
			// The asker's execution matters only while the request waits.
			const live =
				requests.ok && !resolved && requests.value.requests.some((r) => r.execution !== null)
					? await liveExecutions(cli, scope)
					: null;
			return { ref, requests, live };
		}),
	);
	for (const { ref, requests, live } of reads) {
		if (!requests.ok) {
			// The project `--project` names failing is the command's failure; one of many is named and the rest shown.
			if (ref === null) return requests;
			unavailable.push({ project: ref, message: requests.error.message });
			continue;
		}
		const states = new Map<string, InboxExecution>();
		if (live?.ok === true) {
			for (const execution of live.value.executions) {
				if (execution.state === "running" || execution.state === "waiting")
					states.set(execution.id, execution.state);
			}
		}
		for (const request of requests.value.requests) {
			if (resolved && !resolvedRecently(request, now)) continue;
			if (name !== null && !requestIsFor(request, [name])) continue;
			const execution: InboxExecution | null =
				resolved || request.execution === null || live?.ok !== true
					? null
					: (states.get(request.execution) ?? "ended");
			items.push({ project: requests.value.project, request, execution });
		}
		warnings.push(...requests.warnings);
	}
	items.sort(byInboxTime);
	return {
		ok: true,
		value: { items, resolved, for: name, unavailable },
		warnings,
	};
}

/**
 * A project's live executions, every page: an asker past the first page would otherwise read as ended while it still
 * works. A failed page fails the read, and the inbox then shows no execution state rather than a wrong one.
 */
async function liveExecutions(
	cli: Runner,
	scope: Scope,
): Promise<Outcome<{ readonly executions: readonly ExecutionSummary[] }>> {
	const executions: ExecutionSummary[] = [];
	let cursor: string | undefined;
	do {
		const page = await cli.io.api.listExecutions({
			scope,
			live: true,
			limit: EXECUTION_LIST_MAX,
			...(cursor === undefined ? {} : { cursor }),
		});
		if (!page.ok) return page;
		executions.push(...page.value.executions);
		cursor = page.value.next_cursor ?? undefined;
	} while (cursor !== undefined);
	return { ok: true, value: { executions }, warnings: [] };
}
