import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { isQuiet } from "../agents.ts";
import { issueExecutionQuery } from "../api.ts";
import type { IssueGate } from "../controls.ts";
import { fullTime, relativeTime } from "../issues.ts";
import { useNow } from "../lib/hooks.ts";
import {
	AgentDot,
	EXECUTION_STATE_LABEL,
	ExecutionMismatches,
	ExecutionOverlaps,
	ExecutionPlace,
	HeartbeatAgo,
	WaitingBadge,
} from "./agent-parts.tsx";
import { AttemptControls } from "./attempt-controls.tsx";

/**
 * An issue's agent work (SHIP-314.1), under its body: the live execution (agent, phase, last heard from, where it
 * works and what runs it, its latest word and what it waits on), else how the latest one ended; then its last handoff's summary, next step and open
 * input; a link to the full record; and the attempt's controls (ADR 0030): Cancel and Retry, the controls asked
 * with their runner's acknowledgements, and the attempts chain. Nothing when the issue has never had an execution.
 * Live under the project's key.
 */
export function AgentWork({
	projectUid,
	project,
	issueRef,
	writable,
	issue,
}: {
	projectUid: string;
	/** The project's ref in URLs. */
	project: string;
	issueRef: string;
	/** Whether the page may cancel or retry (`controlsWritable`). */
	writable: boolean;
	/** What a retry waits on in the issue (ADR 0030), from its read. */
	issue: IssueGate | null;
}): ReactElement | null {
	const { data } = useQuery(issueExecutionQuery(projectUid, issueRef));
	const now = useNow(30_000);
	if (data == null) return null;
	const { execution, last_handoff: handoff } = data;
	const live = execution.state === "running" || execution.state === "waiting";
	return (
		<section
			aria-labelledby="agent-work"
			data-agent-work={execution.state}
			data-toc="Agent work"
			className="flex flex-col gap-2 text-sm"
		>
			<div className="flex min-h-7 items-center gap-2 border-b border-border/60">
				<h2 id="agent-work" className="scroll-mt-4 font-semibold text-[13px] leading-5">
					Agent work
				</h2>
				<Link
					to="/projects/$ref/executions/$execution"
					params={{ ref: project, execution: execution.id }}
					data-agent-work-record=""
					aria-label={`Full record ${execution.id}`}
					title={execution.id}
					className="ml-auto rounded-sm text-muted-foreground text-xs underline underline-offset-4 outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
				>
					Full record
				</Link>
			</div>
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
				<span className="flex items-center gap-1.5 font-medium">
					<AgentDot
						quiet={!live || (execution.state !== "waiting" && isQuiet(execution.last_update, now))}
					/>
					{execution.actor ?? "unknown"}
				</span>
				{execution.agent === null ? null : (
					<span className="text-muted-foreground text-xs">agent {execution.agent}</span>
				)}
				<span className="text-muted-foreground text-xs">
					{execution.phase === null ? null : (
						<>
							<span data-agent-work-phase="">{sentence(execution.phase)}</span>
							{", "}
						</>
					)}
					{live ? (
						<HeartbeatAgo iso={execution.last_update} icon={false} />
					) : (
						<span title={fullTime(execution.ended_at)} data-agent-work-ended="">
							{EXECUTION_STATE_LABEL[execution.state]}
							{execution.ended_at === null ? "" : ` ${relativeTime(execution.ended_at, now)}`}
						</span>
					)}
				</span>
				<ExecutionPlace runner={execution.runner} workspace={execution.workspace} />
			</div>
			<ExecutionOverlaps overlaps={execution.overlaps} />
			<ExecutionMismatches diagnostics={execution.diagnostics} />
			{execution.blocker === null ? null : (
				<div className="flex flex-col items-start gap-1.5" data-agent-work-blocker="">
					<WaitingBadge />
					<p className="font-medium">{execution.blocker}</p>
				</div>
			)}
			{/* The latest word, unless it is the handoff shown in full below. */}
			{execution.latest === null ||
			(execution.latest.kind === "handoff" && handoff !== null) ? null : (
				<p className="text-muted-foreground" data-agent-work-latest="">
					{execution.latest.text}
				</p>
			)}
			{handoff === null ? null : (
				<div className="flex flex-col gap-1 rounded-sm border px-3 py-2" data-agent-work-handoff="">
					<span className="text-muted-foreground text-xs" title={fullTime(handoff.at)}>
						Last handoff{handoff.at === null ? "" : `, ${relativeTime(handoff.at, now)}`}
					</span>
					{handoff.text === "" ? null : <p>{handoff.text}</p>}
					{(["Next step", "Open input"] as const).map((name) => {
						const value = handoff.fields[name];
						return value === undefined || value === "" ? null : (
							<p key={name}>
								<span className="text-muted-foreground">{name}: </span>
								{value}
							</p>
						);
					})}
				</div>
			)}
			<AttemptControls
				projectUid={projectUid}
				project={project}
				show={data}
				writable={writable}
				issue={issue}
				now={now}
			/>
		</section>
	);
}

/** A phase as a sentence starts it: `building` reads "Building". */
function sentence(text: string): string {
	return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}
