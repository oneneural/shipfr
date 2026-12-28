import {
	type ExecutionEntry,
	type ExecutionShow,
	type ProjectListItem,
	runnerText,
	workspaceText,
} from "@shipfr/contracts";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactElement, ReactNode } from "react";
import { executionQuery } from "../api.ts";
import {
	EXECUTION_STATE_LABEL,
	ExecutionMismatches,
	HeartbeatAgo,
	WaitingBadge,
} from "../components/agent-parts.tsx";
import { AttemptControls } from "../components/attempt-controls.tsx";
import { Markdown } from "../components/markdown.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import { fullTime } from "../issues.ts";
import { useDelayed, useNow } from "../lib/hooks.ts";
import { projectName, projectRef } from "../state.ts";

/** An entry's heading in words: `Progress 3`, `Handoff 1`, `Submitted`. */
const ENTRY_LABEL: Readonly<Record<ExecutionEntry["kind"], string>> = {
	progress: "Progress",
	handoff: "Handoff",
	workspace: "Workspace",
	resumed: "Resumed",
	submitted: "Submitted",
	ended: "Ended",
};

/** The handoff's fields in the order ADR 0014 writes them, as the page shows them. */
const HANDOFF_FIELDS = [
	"Done",
	"Remaining",
	"Next step",
	"Open input",
	"Decisions",
	"Problems",
	"Files",
	"Checks run",
] as const;

/**
 * `/projects/$ref/executions/$execution` (SHIP-314.1): one execution's full record, read-only. Its facts, what it waits
 * on, its last handoff in full, its controls and attempts chain (ADR 0030; Cancel and Retry are asked from the issue's
 * Agent work), then every entry, newest first, a page at a time. Live under the project's key.
 */
export function ExecutionPage({
	project,
	execution: ref,
}: {
	project: ProjectListItem;
	execution: string;
}): ReactElement {
	const query = useInfiniteQuery(executionQuery(project.uid, ref));
	const loading = useDelayed(query.isPending, 150);
	const first = query.data?.pages[0];
	const now = useNow(30_000);
	const trail = [projectName(project), "Agents"];
	if (query.isError) {
		return (
			<>
				<ViewHeader trail={trail} title="No such execution" />
				<div role="alert" className="px-6 py-6 text-muted-foreground" data-execution-error="">
					{query.error.message}{" "}
					<Link
						to="/projects/$ref/agents"
						params={{ ref: projectRef(project) }}
						className="text-foreground underline underline-offset-4"
					>
						Go to the project's agents
					</Link>
				</div>
			</>
		);
	}
	if (first === undefined) {
		return (
			<>
				<ViewHeader trail={trail} title={ref} />
				{loading ? (
					<div className="flex flex-col gap-2 px-6 py-6" aria-hidden="true">
						<span className="h-3 w-1/2 rounded-sm bg-muted" />
						<span className="h-3 w-1/3 rounded-sm bg-muted" />
					</div>
				) : null}
			</>
		);
	}
	const entries = (query.data?.pages ?? []).flatMap((page) => page.entries);
	return (
		<>
			<ViewHeader
				trail={trail}
				title={
					<span data-view-title="" className="font-mono">
						{first.execution.id}
					</span>
				}
			/>
			<div className="min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-10" data-execution-page="">
				<div className="flex max-w-3xl flex-col gap-6">
					<Facts shown={first} project={project} />
					<ExecutionMismatches diagnostics={first.execution.diagnostics} />
					{first.execution.blocker === null ? null : (
						<section className="flex flex-col items-start gap-2" data-execution-blocker="">
							<WaitingBadge />
							<p className="font-medium">{first.execution.blocker}</p>
						</section>
					)}
					{first.last_handoff === null ? null : (
						<section aria-labelledby="last-handoff" data-execution-handoff="">
							<h2 id="last-handoff" className="font-medium text-sm">
								Last handoff
								<span
									className="ml-2 font-normal text-muted-foreground text-xs"
									title={fullTime(first.last_handoff.at)}
								>
									{fullTime(first.last_handoff.at)}
								</span>
							</h2>
							<Handoff entry={first.last_handoff} />
						</section>
					)}
					{(first.controls?.length ?? 0) === 0 && first.attempts.length < 2 ? null : (
						<section aria-labelledby="controls" data-execution-controls="">
							<h2 id="controls" className="mb-2 font-medium text-sm">
								Controls and attempts
							</h2>
							<AttemptControls
								projectUid={project.uid}
								project={projectRef(project)}
								show={first}
								writable={false}
								issue={null}
								now={now}
							/>
						</section>
					)}
					<section aria-labelledby="entries">
						<h2 id="entries" className="font-medium text-sm">
							Entries{" "}
							<span className="font-normal text-muted-foreground tabular-nums">
								{first.execution.entries}
							</span>
						</h2>
						{entries.length === 0 ? (
							<p className="mt-2 text-muted-foreground text-sm">Nothing reported yet.</p>
						) : (
							<ol className="mt-2 flex flex-col border-t">
								{entries.map((entry) => (
									<li
										key={`${entry.kind} ${entry.n ?? ""} ${entry.at ?? ""}`}
										data-entry={`${entry.kind}${entry.n ?? ""}`}
										className="border-b py-3"
									>
										<EntryView entry={entry} />
									</li>
								))}
							</ol>
						)}
						{query.hasNextPage ? (
							<button
								type="button"
								data-entries-more=""
								disabled={query.isFetchingNextPage}
								onClick={() => void query.fetchNextPage()}
								className="mt-3 h-7 rounded-sm border px-2.5 text-sm outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid disabled:opacity-50"
							>
								{query.isFetchingNextPage ? "Reading…" : "Show older entries"}
							</button>
						) : null}
					</section>
				</div>
			</div>
		</>
	);
}

function Facts({
	shown,
	project,
}: {
	shown: ExecutionShow;
	project: ProjectListItem;
}): ReactElement {
	const { execution } = shown;
	const via = [execution.agent === null ? null : `agent ${execution.agent}`, execution.via]
		.filter((part) => part !== null)
		.join(", ");
	return (
		<dl
			className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm"
			data-execution-facts=""
		>
			<Fact label="Issue">
				{execution.issue.id === null ? (
					<span className="text-muted-foreground">gone</span>
				) : (
					<Link
						to="/projects/$ref/issues/$issue"
						params={{ ref: projectRef(project), issue: execution.issue.id }}
						data-execution-issue=""
						className="rounded-sm font-mono outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
					>
						{execution.issue.id}
					</Link>
				)}
			</Fact>
			<Fact label="Agent">
				<span className="font-mono">{execution.actor ?? "unknown"}</span>
				{via === "" ? null : <span className="text-muted-foreground">, {via}</span>}
			</Fact>
			<Fact label="State">
				<span data-execution-state={execution.state}>{EXECUTION_STATE_LABEL[execution.state]}</span>
			</Fact>
			<Fact label="Phase">
				{execution.phase ?? <span className="text-muted-foreground">none given</span>}
			</Fact>
			<Fact label="Last heard">
				<HeartbeatAgo iso={execution.last_update} className="text-foreground" />
			</Fact>
			{execution.runner === null ? null : (
				<Fact label="Run by">
					<span data-execution-runner="">{runnerText(execution.runner)}</span>
				</Fact>
			)}
			{execution.workspace === null ? null : <Workspace workspace={execution.workspace} />}
			<Fact label="Started">{fullTime(execution.started_at)}</Fact>
			{execution.ended_at === null ? null : (
				<Fact label="Ended">{fullTime(execution.ended_at)}</Fact>
			)}
			<Fact label="File">
				<span className="break-all font-mono text-xs">{execution.file}</span>
			</Fact>
		</dl>
	);
}

/** Where the execution works (ADR 0030): its latest Workspace entry, and the paths it changed. */
function Workspace({
	workspace,
}: {
	workspace: NonNullable<ExecutionShow["execution"]["workspace"]>;
}): ReactElement {
	const changed = workspace.paths.length + workspace.paths_truncated;
	return (
		<>
			<Fact label="Workspace">
				<span className="font-mono" data-execution-workspace="">
					{workspaceText(workspace)}
				</span>
				<span className="text-muted-foreground">
					{workspace.source === "told" ? ", as told" : ", read from Git"}
				</span>
			</Fact>
			{changed === 0 ? null : (
				<Fact label="Changed paths">
					<details data-execution-paths="">
						<summary className="cursor-pointer rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid">
							{changed} {changed === 1 ? "path" : "paths"}
							{workspace.base === null ? "" : ` since ${workspace.base}`}
						</summary>
						<ul className="mt-1 flex flex-col gap-0.5 font-mono text-xs">
							{workspace.paths.map((path) => (
								<li key={path} className="break-all">
									{path}
								</li>
							))}
							{workspace.paths_truncated === 0 ? null : (
								<li className="text-muted-foreground">and {workspace.paths_truncated} more</li>
							)}
						</ul>
					</details>
				</Fact>
			)}
		</>
	);
}

function Fact({ label, children }: { label: string; children: ReactNode }): ReactElement {
	return (
		<div className="contents">
			<dt className="text-muted-foreground">{label}</dt>
			<dd className="min-w-0">{children}</dd>
		</div>
	);
}

function Handoff({ entry }: { entry: ExecutionEntry }): ReactElement {
	return (
		<div className="mt-2 flex flex-col gap-3 text-sm">
			{entry.text === "" ? null : <Markdown text={entry.text} />}
			{HANDOFF_FIELDS.map((name) => {
				const value = entry.fields[name];
				if (value === undefined || value === "") return null;
				return (
					<div key={name} data-handoff-field={name}>
						<h3 className="font-medium text-muted-foreground text-xs">{name}</h3>
						<Markdown text={value} />
					</div>
				);
			})}
		</div>
	);
}

function EntryView({ entry }: { entry: ExecutionEntry }): ReactElement {
	const facts = Object.entries(entry.facts).filter(([label]) => label !== "At");
	return (
		<div className="flex flex-col gap-1.5 text-sm">
			<div className="flex flex-wrap items-baseline gap-x-2">
				<span className="font-medium">
					{ENTRY_LABEL[entry.kind]}
					{entry.n === null ? "" : ` ${entry.n}`}
				</span>
				{facts.map(([label, value]) => (
					<span key={label} className="text-muted-foreground text-xs">
						{label}: <span className="font-mono">{value}</span>
					</span>
				))}
				<span className="ml-auto text-muted-foreground text-xs tabular-nums">
					{fullTime(entry.at)}
				</span>
			</div>
			{entry.unrecorded === true ? (
				<p className="text-muted-foreground text-xs" data-entry-unrecorded="">
					Only the file says this: it isn't how the attempt ended on this computer.
				</p>
			) : null}
			{entry.text === "" ? null : <Markdown text={entry.text} />}
			{Object.entries(entry.fields).map(([name, value]) =>
				value === "" ? null : (
					<div key={name}>
						<h3 className="font-medium text-muted-foreground text-xs">{name}</h3>
						<Markdown text={value} />
					</div>
				),
			)}
		</div>
	);
}
