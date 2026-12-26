import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, UserRound, X } from "lucide-react";
import { type FormEvent, type ReactElement, useState } from "react";
import { agentsQuery } from "../api.ts";
import { ClaimBadge } from "../components/claim-badge.tsx";
import { EMPTY_LINK, EmptyState } from "../components/empty-state.tsx";
import { PriorityIcon } from "../components/priority-icon.tsx";
import { StatusIcon } from "../components/status-icon.tsx";
import { Button } from "../components/ui/button.tsx";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "../components/ui/popover.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import { issueTarget, useRowSelection, WorkRow, WorkSection } from "../components/work-rows.tsx";
import { myWork, type WorkRow as Row, SECTION_ROWS, WORK_GROUP_LABEL } from "../home.ts";
import { liveClaim } from "../issues.ts";
import { nameSuggestions, setMe, useMe } from "../me.ts";
import { projectName } from "../state.ts";
import { StatesContext } from "../statuses.ts";
import { typedIn, useUnsaved } from "../unsaved.ts";
import { useAcrossProjects } from "../workspace-reads.ts";

/** How many names the picker suggests at once. */
const SUGGESTED = 8;

/**
 * `/my-work` (SHIP-299.4): every issue across projects assigned to or claimed by you, by the names you go by (`me.ts`),
 * grouped by status in the order work goes, with project, priority and claim. Done work shows its latest few. Live
 * through the projects' own queries; a project ShipFR can't read is named as unavailable, never left out silently.
 */
export function MyWork(): ReactElement | null {
	const across = useAcrossProjects();
	const me = useMe();
	const groups = myWork(across.lists, me, across.now);
	const shown = groups.map(({ group, rows }) => ({
		group,
		rows: rows.slice(0, SECTION_ROWS),
		total: rows.length,
	}));
	const keyOf = (row: Row): string => `${row.project.uid} ${row.issue.uid ?? row.issue.file}`;
	const flat = shown.flatMap(({ rows }) => rows);
	const keys = flat.map(keyOf);
	const selection = useRowSelection(
		"my-work",
		keys,
		flat.map((row) => issueTarget(row.project, row.issue)),
	);
	const total = groups.reduce((n, { rows }) => n + rows.length, 0);
	if (across.projects === undefined) return null;
	const settled = across.pending === 0;
	const current = selection.selected !== null && keys.includes(selection.selected);
	const tabbable = (key: string): boolean =>
		current ? key === selection.selected : key === keys[0];

	return (
		<>
			<ViewHeader
				trail={["Workspace", "My work"]}
				title={
					<span data-view-title="">
						My work{" "}
						{settled && me.length > 0 ? (
							<span className="font-normal text-muted-foreground tabular-nums">{total}</span>
						) : null}
					</span>
				}
			>
				<div className="flex-1" />
				<NamesPicker me={me} across={across} />
			</ViewHeader>
			<div className="min-h-0 flex-1 overflow-y-auto pt-2" data-my-work="">
				{across.unavailable.length === 0 ? null : (
					<div
						role="note"
						data-unavailable=""
						className="mx-6 mb-4 flex items-start gap-2 rounded-md border border-destructive/40 px-3 py-2 text-sm"
					>
						<AlertTriangle
							className="mt-0.5 size-4 shrink-0 text-destructive"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
						<div>
							<p>
								{across.unavailable.length === 1
									? "A project is"
									: `${across.unavailable.length} projects are`}{" "}
								unavailable, so any work of yours in{" "}
								{across.unavailable.length === 1 ? "it" : "them"} isn't listed:
							</p>
							<ul className="text-muted-foreground">
								{across.unavailable.map(({ project, message }) => (
									<li key={project.uid} data-unavailable-project={project.key ?? project.uid}>
										{projectName(project)}: {message}
									</li>
								))}
							</ul>
						</div>
					</div>
				)}
				{me.length === 0 ? (
					<div data-my-work-empty="names" className="px-6 py-4 text-sm">
						<p className="text-muted-foreground">
							You haven't said who you are yet, so ShipFR can't tell which work is yours. Choose the
							names you go by: the name issues are assigned to, the name you claim as, and your
							agents'. This browser keeps them; change them later with{" "}
							<span className="text-foreground">You are</span> above.
						</p>
						<NameChoices me={me} names={usedNames(across)} className="mt-4" />
					</div>
				) : settled && total === 0 ? (
					<div className="px-6 py-4">
						<EmptyState
							name="my-work"
							data-my-work-empty="none"
							variant="section"
							title="Nothing is yours yet"
							sentence={`An issue shows here once ${me.join(", ")} is its assignee (A on an issue) or claims it.`}
						>
							<Link to="/" className={EMPTY_LINK}>
								Go to Home
							</Link>
						</EmptyState>
					</div>
				) : (
					shown.map(({ group, rows, total: inGroup }) => (
						<WorkSection
							key={group}
							id={group}
							title={WORK_GROUP_LABEL[group]}
							count={inGroup}
							empty={null}
							more={inGroup > SECTION_ROWS ? `and ${inGroup - SECTION_ROWS} more` : undefined}
						>
							{rows.map((row) => {
								const key = keyOf(row);
								const claim = liveClaim(row.issue, across.now);
								return (
									<StatesContext.Provider key={key} value={row.states}>
										<WorkRow
											{...selection.rowProps(key)}
											tabbable={tabbable(key)}
											now={across.now}
											target={issueTarget(row.project, row.issue)}
											icon={<StatusIcon status={row.issue.status} blocked={row.issue.blocked} />}
											id={row.issue.id}
											title={row.issue.title ?? row.issue.file}
											project={row.project}
											extra={
												<>
													{claim === null ? null : <ClaimBadge claim={claim} />}
													<PriorityIcon priority={row.issue.priority} />
												</>
											}
											time={row.issue.updated_at}
											data={{ "data-work": row.issue.id ?? row.issue.file, "data-mine": row.mine }}
										/>
									</StatesContext.Provider>
								);
							})}
						</WorkSection>
					))
				)}
			</div>
		</>
	);
}

/** What a name typed and not added is called where unsaved text is listed. */
const NAME_FIELD = "A name you go by";

/** You are: the names you go by, to add or remove, with the names the projects use suggested. */
function NamesPicker({
	me,
	across,
}: {
	me: readonly string[];
	across: ReturnType<typeof useAcrossProjects>;
}): ReactElement {
	const [open, setOpen] = useState(false);
	const [typed, setTyped] = useState("");
	useUnsaved(typedIn(NAME_FIELD, typed));
	const add = (name: string): void => setMe([...me, name]);
	const submit = (event: FormEvent): void => {
		event.preventDefault();
		if (typed.trim() === "") return;
		add(typed);
		setTyped("");
	};
	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) setTyped("");
			}}
		>
			<PopoverTrigger
				render={<Button size="sm" variant="outline" data-names-open="" />}
				aria-label={me.length === 0 ? "Choose who you are" : `You are ${me.join(", ")}; change`}
			>
				<UserRound strokeWidth={1.5} aria-hidden="true" />
				<span className="max-w-64 truncate">
					{me.length === 0 ? "You are…" : `You are ${me.join(", ")}`}
				</span>
			</PopoverTrigger>
			<PopoverContent align="end" className="w-80" data-names="">
				<PopoverTitle className="font-medium text-sm">The names you go by</PopoverTitle>
				<p className="mt-1 text-muted-foreground text-xs">
					My work lists issues assigned to or claimed by any of them. This browser keeps them.
				</p>
				{me.length === 0 ? null : (
					<ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Your names">
						{me.map((name) => (
							<li key={name} data-name={name}>
								<span className="inline-flex items-center gap-1 rounded-sm border py-0.5 pr-0.5 pl-1.5 text-xs">
									{name}
									<button
										type="button"
										aria-label={`Remove ${name}`}
										onClick={() => setMe(me.filter((each) => each !== name))}
										className="flex size-4 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
									>
										<X className="size-3" strokeWidth={1.5} aria-hidden="true" />
									</button>
								</span>
							</li>
						))}
					</ul>
				)}
				<form onSubmit={submit} className="mt-3 flex gap-2">
					<input
						name="name"
						value={typed}
						onChange={(event) => setTyped(event.target.value)}
						placeholder="Add a name"
						aria-label="Add a name"
						autoComplete="off"
						className="h-7 min-w-0 flex-1 rounded-sm border border-input bg-background px-2 text-sm outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
					/>
					<Button size="sm" type="submit" disabled={typed.trim() === ""}>
						Add
					</Button>
				</form>
				{open ? <Suggestions me={me} names={usedNames(across)} className="mt-3" /> : null}
			</PopoverContent>
		</Popover>
	);
}

/** The names the projects use: their assignees and live claims' holders. */
function usedNames(across: ReturnType<typeof useAcrossProjects>): readonly (string | null)[] {
	return across.lists.flatMap(({ list }) =>
		list.issues.flatMap((issue) => [issue.assignee, issue.claim?.actor ?? null]),
	);
}

/** The names to pick from, those the projects use and the agent profiles', each adding itself when chosen. */
function Suggestions({
	me,
	names,
	className,
}: {
	me: readonly string[];
	names: readonly (string | null)[];
	className?: string;
}): ReactElement | null {
	const agents = useQuery(agentsQuery);
	const suggested = nameSuggestions(
		[...names, ...(agents.data?.agents ?? []).map((agent) => agent.name)],
		me,
	).slice(0, SUGGESTED);
	if (suggested.length === 0) return null;
	return (
		<div className={className} data-name-suggestions="">
			<p className="text-muted-foreground text-xs">Names in your projects</p>
			<ul className="mt-1.5 flex flex-wrap gap-1.5">
				{suggested.map((name) => (
					<li key={name}>
						<button
							type="button"
							data-suggested-name={name}
							onClick={() => setMe([...me, name])}
							className="rounded-sm border border-dashed px-1.5 py-0.5 text-muted-foreground text-xs outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
						>
							+ {name}
						</button>
					</li>
				))}
			</ul>
		</div>
	);
}

/** With no name chosen: the suggestions in place of the list, and a field for a name no project uses yet. */
function NameChoices({
	me,
	names,
	className,
}: {
	me: readonly string[];
	names: readonly (string | null)[];
	className?: string;
}): ReactElement {
	const [typed, setTyped] = useState("");
	useUnsaved(typedIn(NAME_FIELD, typed));
	const submit = (event: FormEvent): void => {
		event.preventDefault();
		if (typed.trim() === "") return;
		setMe([...me, typed]);
		setTyped("");
	};
	return (
		<div className={className}>
			<Suggestions me={me} names={names} />
			<form onSubmit={submit} className="mt-3 flex max-w-sm gap-2">
				<input
					name="name"
					value={typed}
					onChange={(event) => setTyped(event.target.value)}
					placeholder="Or type a name"
					aria-label="Add a name"
					autoComplete="off"
					className="h-7 min-w-0 flex-1 rounded-sm border border-input bg-background px-2 text-sm outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
				/>
				<Button size="sm" type="submit" disabled={typed.trim() === ""}>
					Add
				</Button>
			</form>
		</div>
	);
}
