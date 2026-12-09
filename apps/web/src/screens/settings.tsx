import type {
	HealthCheck,
	HealthProject,
	HealthReport,
	ProjectListItem,
	SettingEntry,
	WorkflowView,
} from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
	Archive,
	ArchiveRestore,
	CircleCheck,
	CircleMinus,
	CircleX,
	RotateCw,
	TriangleAlert,
} from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";
import {
	agentsQuery,
	healthQuery,
	homeQuery,
	projectQuery,
	projectsQuery,
	serviceStatusQuery,
	settingsQuery,
	workflowQuery,
	workspaceQuery,
} from "../api.ts";
import { SETTINGS_HREF } from "../commands.ts";
import { InlineCommand } from "../components/copy-command.tsx";
import { EmptyState } from "../components/empty-state.tsx";
import { MachinePath } from "../components/machine-path.tsx";
import { Problems } from "../components/problems.tsx";
import { ArchiveStatus, IDLE, useArchive } from "../components/project-actions.tsx";
import { Mounts, Repositories } from "../components/project-setup.tsx";
import { Button } from "../components/ui/button.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import { chooseIssueView, type IssueView, useIssueView } from "../issue-view.ts";
import { fullTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useDelayed } from "../lib/hooks.ts";
import { isLocalOnly } from "../local.ts";
import { archiveAction } from "../projects.ts";
import {
	AGENT_ADD_COMMAND,
	DOCTOR_COMMAND,
	detachCommand,
	fixOf,
	HEALTH_STATUS_LABEL,
	HOME_COMMAND,
	networkCommand,
	portCommand,
	problemsOf,
	projectCommands,
	projectSettingsHref,
	SETTING_HELP,
	setSettingCommand,
	settingText,
	UNSET_COMMAND,
} from "../settings.ts";
import {
	ApiError,
	findProject,
	isArchived,
	isHiddenPath,
	LOCATION_LABEL,
	projectName,
	projectRef,
} from "../state.ts";
import { THEMES, type Theme, useTheme } from "../theme.ts";

/**
 * One settings screen (ADR 0034, call 5): `/settings`, the workspace, and `/settings/projects/$ref`, a project, with a
 * list of the sections beside them: Workspace, then each registered project. It reads only: the browser's own
 * preferences, a project's archive and its doc mounts are what a page changes; every other setting shows the command
 * that changes it, with a copy button. Live: the limits and retention on `settings.changed`, the rest on the project
 * events that touch them (`invalidationsFor`).
 */
export function SettingsView({ projectRef: ref }: { projectRef: string | null }): ReactElement {
	const { data } = useQuery(projectsQuery);
	const projects = data?.projects ?? [];
	const project = ref === null ? undefined : findProject(projects, ref);
	const title =
		ref === null ? "Workspace" : project === undefined ? "No such project" : projectName(project);
	return (
		<div
			className="flex min-h-0 flex-1 flex-col"
			data-settings={ref === null ? "workspace" : "project"}
		>
			<ViewHeader trail={["Settings", title]} title="Settings" />
			<div className="@container/settings flex min-h-0 flex-1">
				<SectionList projects={projects} current={ref === null ? null : (project?.uid ?? ref)} />
				<div className="@container/content min-h-0 min-w-0 flex-1 overflow-y-auto">
					<div className="mx-auto flex max-w-[880px] flex-col gap-8 px-8 pt-6 pb-12 @max-[560px]/content:px-4">
						{ref === null ? (
							<WorkspaceSettings />
						) : project === undefined ? (
							<p className="text-muted-foreground text-sm">
								No registered project is called {ref}.{" "}
								<Link to={SETTINGS_HREF} className="text-foreground underline underline-offset-4">
									Go to the workspace's settings
								</Link>
							</p>
						) : (
							<ProjectSettings key={project.uid} project={project} />
						)}
					</div>
				</div>
			</div>
		</div>
	);
}

/** The list of what can be set: the workspace, then each registered project, archived ones marked. */
function SectionList({
	projects,
	current,
}: {
	projects: readonly ProjectListItem[];
	/** The project in view by UID, null for the workspace. */
	current: string | null;
}): ReactElement {
	return (
		<nav
			aria-label="Settings sections"
			className="flex w-56 shrink-0 flex-col gap-px overflow-y-auto border-r px-2 py-3 @max-[720px]/settings:w-40"
		>
			<SectionLink href={SETTINGS_HREF} active={current === null} data="workspace">
				Workspace
			</SectionLink>
			<p className="px-2 pt-4 pb-1 font-medium text-muted-foreground text-xs">Projects</p>
			{projects.length === 0 ? (
				<p className="px-2 text-muted-foreground text-xs">None registered yet.</p>
			) : (
				projects.map((project) => (
					<SectionLink
						key={project.uid}
						href={projectSettingsHref(projectRef(project))}
						active={current === project.uid}
						data={project.uid}
					>
						<span className="truncate">{projectName(project)}</span>
						{project.key === null ? null : (
							<span className="ml-auto font-mono text-[12px] text-muted-foreground">
								{project.key}
							</span>
						)}
						{isArchived(project) ? <span className="sr-only">(archived)</span> : null}
					</SectionLink>
				))
			)}
		</nav>
	);
}

function SectionLink({
	href,
	active,
	data,
	children,
}: {
	href: string;
	active: boolean;
	data: string;
	children: ReactNode;
}): ReactElement {
	return (
		<Link
			to={href}
			data-settings-link={data}
			aria-current={active ? "page" : undefined}
			className={cn(
				"flex h-8 min-w-0 items-center gap-2 rounded-sm px-2 text-foreground/85 text-sm outline-none transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
				active && "bg-muted font-medium text-foreground",
			)}
		>
			{children}
		</Link>
	);
}

/** A section with its heading, as the overview's: a hairline under the title, then its rows. */
function Section({
	id,
	title,
	description,
	action,
	children,
}: {
	id: string;
	title: string;
	description?: ReactNode;
	/** A control at the heading's end. */
	action?: ReactNode;
	children: ReactNode;
}): ReactElement {
	const heading = `settings-${id}`;
	return (
		<section aria-labelledby={heading} data-settings-section={id} className="flex flex-col gap-3">
			<div className="flex items-end gap-3 border-b pb-2">
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<h2 id={heading} className="font-semibold text-sm">
						{title}
					</h2>
					{description === undefined ? null : (
						<p className="text-muted-foreground text-xs">{description}</p>
					)}
				</div>
				{action}
			</div>
			{children}
		</section>
	);
}

/** Rows of a section: a name on the left, its value and how to change it on the right. */
function Rows({ children }: { children: ReactNode }): ReactElement {
	return <dl className="flex flex-col">{children}</dl>;
}

function Row({
	label,
	help,
	data,
	command,
	children,
}: {
	label: ReactNode;
	help?: string;
	data?: string;
	/** The command that changes it, when the web can't. */
	command?: string | undefined;
	children: ReactNode;
}): ReactElement {
	return (
		<div
			data-setting={data}
			className="grid grid-cols-[180px_minmax(0,1fr)] gap-x-6 gap-y-1 border-b border-border/60 py-2.5 text-sm last:border-b-0 @max-[560px]/content:grid-cols-1"
		>
			<dt className="flex min-w-0 flex-col gap-0.5">
				<span className="text-muted-foreground">{label}</span>
				{help === undefined ? null : (
					<span className="text-muted-foreground/90 text-xs">{help}</span>
				)}
			</dt>
			<dd className="flex min-w-0 flex-col items-start gap-1.5">
				<div className="min-w-0 max-w-full break-words">{children}</div>
				{command === undefined ? null : <InlineCommand command={command} />}
			</dd>
		</div>
	);
}

/** A path or an ID: Geist Mono, broken anywhere. */
function Mono({ children }: { children: ReactNode }): ReactElement {
	return <span className="break-all font-mono text-[13px]">{children}</span>;
}

/** What a section shows while its read is out: nothing for the first 150 ms, then two quiet lines. */
function Waiting(): ReactElement | null {
	const slow = useDelayed(true, 150);
	if (!slow) return null;
	return (
		<div className="flex flex-col gap-2" aria-hidden="true">
			<span className="h-3 w-3/4 rounded-sm bg-muted" />
			<span className="h-3 w-1/2 rounded-sm bg-muted" />
		</div>
	);
}

/**
 * A read that failed: "Shown on this machine only" for a page elsewhere (`local_only`, ADR 0034), else what went wrong.
 * `command` shows the same in a terminal.
 */
function ReadFailed({
	error,
	what,
	command,
	announce = true,
}: {
	error: Error;
	what: string;
	command: string;
	/** False for a read another section on the screen already announces failed. */
	announce?: boolean;
}): ReactElement {
	const local = error instanceof ApiError && isLocalOnly(error.error);
	return (
		<div
			role={local || !announce ? undefined : "alert"}
			data-settings-unread={local ? "local_only" : "error"}
			className="flex flex-col items-start gap-1.5 text-sm"
		>
			{local ? (
				<p className="text-muted-foreground">
					Shown on this machine only: {what} names its paths. Open ShipFR on the machine it runs on,
					or run:
				</p>
			) : (
				<>
					<p className="font-medium">ShipFR couldn't read {what}.</p>
					<p className="text-muted-foreground">{error.message}</p>
				</>
			)}
			<InlineCommand command={command} />
		</div>
	);
}

// The workspace.

function WorkspaceSettings(): ReactElement {
	return (
		<>
			<HealthSection />
			<ServiceSection />
			<MachineSection />
			<SettingsSections />
			<AgentsSection />
			<BrowserSection />
		</>
	);
}

/** Health (ADR 0034): `checkHealth` across every project, its failures and warnings each with its fix. */
function HealthSection(): ReactElement {
	const health = useQuery(healthQuery);
	return (
		<Section
			id="health"
			title="Health"
			description="What shipfr doctor checks here: the data folder, the stores, the service, the index and each project."
			action={
				<Button
					variant="ghost"
					size="sm"
					data-health-refresh=""
					disabled={health.isFetching}
					onClick={() => void health.refetch()}
				>
					<RotateCw
						strokeWidth={1.5}
						aria-hidden="true"
						className={cn(health.isFetching && "animate-spin")}
					/>
					Check again
				</Button>
			}
		>
			{health.isError ? (
				<ReadFailed error={health.error} what="this machine's health" command={DOCTOR_COMMAND} />
			) : health.data === undefined ? (
				<Waiting />
			) : (
				<HealthReportView report={health.data} />
			)}
		</Section>
	);
}

function HealthReportView({ report }: { report: HealthReport }): ReactElement {
	const problems = problemsOf(report.checks);
	const { summary } = report;
	const counts = [
		`${summary.ok} OK`,
		...(summary.warn === 0
			? []
			: [`${summary.warn} ${summary.warn === 1 ? "warning" : "warnings"}`]),
		...(summary.fail === 0 ? [] : [`${summary.fail} failed`]),
		...(summary.skipped === 0 ? [] : [`${summary.skipped} skipped`]),
	];
	return (
		<div className="flex flex-col gap-3">
			<p data-health-summary="" className="text-sm">
				{problems.length === 0 ? (
					<span className="flex items-center gap-2">
						<CircleCheck className="size-4 text-status-done" strokeWidth={1.5} aria-hidden="true" />
						Everything ShipFR checks here is OK.
					</span>
				) : (
					`${problems.length === 1 ? "1 problem" : `${problems.length} problems`} to fix.`
				)}{" "}
				<span className="text-muted-foreground tabular-nums">{counts.join(", ")}.</span>
			</p>
			{problems.length === 0 ? null : (
				<ul data-health-problems="" className="flex flex-col">
					{problems.map((check) => (
						<Finding
							key={`${check.group}/${check.name}/${projectOf(check)?.uid ?? ""}`}
							check={check}
						/>
					))}
				</ul>
			)}
			<p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
				Your terminal's Node, PATH and MCP setup are checked where they run:
				<InlineCommand command={DOCTOR_COMMAND} />
			</p>
		</div>
	);
}

const STATUS_ICON: Readonly<Record<HealthCheck["status"], ReactElement>> = {
	ok: (
		<CircleCheck
			className="size-4 shrink-0 text-status-done"
			strokeWidth={1.5}
			aria-hidden="true"
		/>
	),
	warn: (
		<TriangleAlert
			className="size-4 shrink-0 text-status-progress"
			strokeWidth={1.5}
			aria-hidden="true"
		/>
	),
	fail: (
		<CircleX className="size-4 shrink-0 text-destructive" strokeWidth={1.5} aria-hidden="true" />
	),
	skipped: (
		<CircleMinus
			className="size-4 shrink-0 text-muted-foreground"
			strokeWidth={1.5}
			aria-hidden="true"
		/>
	),
};

/** The project a finding is about, as its details name it (`HealthProject`); null for a machine's check. */
function projectOf(check: HealthCheck): HealthProject | null {
	const project = check.details.project;
	return typeof project === "object" && project !== null && "uid" in project
		? (project as HealthProject)
		: null;
}

/** One failure or warning: what is wrong, where (the project), and its fix. */
function Finding({ check }: { check: HealthCheck }): ReactElement {
	const project = projectOf(check);
	const fix = check.fix === null ? null : fixOf(check.fix);
	return (
		<li
			data-health-finding={check.status}
			data-health-check={`${check.group}/${check.name}`}
			className="flex gap-3 border-b border-border/60 py-2.5 text-sm last:border-b-0"
		>
			<span className="mt-0.5" title={HEALTH_STATUS_LABEL[check.status]}>
				{STATUS_ICON[check.status]}
				<span className="sr-only">{HEALTH_STATUS_LABEL[check.status]}:</span>
			</span>
			<div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
				<p className="break-words">
					{check.message}
					{project === null ? null : (
						<span className="ml-2 font-mono text-[12px] text-muted-foreground">
							{project.key ?? project.path}
						</span>
					)}
				</p>
				{fix === null ? null : fix.kind === "command" ? (
					<span data-health-fix="" className="flex max-w-full items-center gap-2">
						<span className="text-muted-foreground text-xs">Fix:</span>
						<InlineCommand command={fix.command} />
					</span>
				) : (
					<p data-health-fix="" className="text-muted-foreground text-xs">
						<span>Fix: </span>
						{fix.parts.map((part, index) =>
							part.kind === "code" ? (
								<code
									// The parts never move: their place is who they are.
									// biome-ignore lint/suspicious/noArrayIndexKey: the fix's text, split once.
									key={index}
									className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[12px] text-foreground/90"
								>
									{part.text}
								</code>
							) : (
								// biome-ignore lint/suspicious/noArrayIndexKey: the fix's text, split once.
								<span key={index}>{part.text}</span>
							),
						)}
					</p>
				)}
			</div>
		</li>
	);
}

/** The local service (`GET /v1/service`): where it answers, the network setting and the owner check. */
function ServiceSection(): ReactElement {
	// Read afresh here: the network and port settings change with `shipfr service set`, which tells no page.
	const status = useQuery({ ...serviceStatusQuery, staleTime: 0 });
	return (
		<Section
			id="service"
			title="Service"
			description="The local service this page talks to. A change takes effect at its next start."
		>
			{status.isError ? (
				<ReadFailed
					error={status.error}
					what="the service's status"
					command="shipfr service status"
				/>
			) : status.data === undefined ? (
				<Waiting />
			) : (
				<Rows>
					<Row label="Address" data="address">
						<Mono>{status.data.address ?? "Not running"}</Mono>
						{status.data.version === null ? null : (
							<span className="ml-2 text-muted-foreground text-xs">
								ShipFR {status.data.version}
							</span>
						)}
					</Row>
					<Row label="Port" data="port" command={portCommand(status.data.settings.port)}>
						{status.data.settings.port === null
							? "Chosen at each start"
							: `Always ${status.data.settings.port}`}
					</Row>
					<Row
						label="Network"
						data="network"
						command={networkCommand(status.data.settings.network)}
					>
						{status.data.settings.network
							? `Also on your local network${status.data.network !== null && status.data.network.length > 0 ? `: ${status.data.network.join(", ")}` : ""}`
							: "127.0.0.1 only"}
					</Row>
					<Row label="Owner check" data="owner-check">
						{status.data.owner_check === "enforced"
							? `Enforced: each connection from this machine is checked, and another user on it is refused.${status.data.settings.network ? " Other machines on your network still reach the board, as the network setting allows." : ""}`
							: status.data.owner_check === "unavailable"
								? "Not available here: another user on this machine can reach it."
								: "Not known"}
					</Row>
				</Rows>
			)}
		</Section>
	);
}

/** The data folder and the home (`workspace`, `home`): this machine's paths, on this machine only. */
function MachineSection(): ReactElement {
	const workspace = useQuery(workspaceQuery);
	const home = useQuery(homeQuery);
	return (
		<Section id="machine" title="Data folder and home">
			{workspace.isError ? (
				<ReadFailed error={workspace.error} what="the data folder" command="shipfr workspace" />
			) : home.isError ? (
				<ReadFailed error={home.error} what="the home" command="shipfr home" />
			) : workspace.data === undefined || home.data === undefined ? (
				<Waiting />
			) : (
				<Rows>
					<Row
						label="Data folder"
						data="data-folder"
						help="The registry, settings, stores and logs."
					>
						<Mono>{workspace.data.data_folder}</Mono>
						<p className="text-muted-foreground text-xs">
							{workspace.data.project_count === 1
								? "1 project registered"
								: `${workspace.data.project_count} projects registered`}
							{workspace.data.registry_exists ? "" : "; no registry yet"}. Set with SHIPFR_HOME.
						</p>
					</Row>
					<Row
						label="Home"
						data="home"
						help="Where New project makes projects."
						command={HOME_COMMAND}
					>
						<Mono>{home.data.path}</Mono>
						<p className="text-muted-foreground text-xs">
							{home.data.exists ? "" : "Not made yet. "}
							{home.data.git.state === "repository"
								? `A Git repository${home.data.git.branch === null ? "" : ` on ${home.data.git.branch}`}.`
								: "Not in Git."}
						</p>
					</Row>
				</Rows>
			)}
		</Section>
	);
}

/** Limits and retention (`showSettings`, ADR 0033): each value with the command that sets it. */
function SettingsSections(): ReactElement {
	const settings = useQuery(settingsQuery);
	const failed = settings.isError ? (
		<ReadFailed error={settings.error} what="the settings" command="shipfr settings show" />
	) : null;
	const entries = settings.data?.entries;
	const of = (prefix: string): readonly SettingEntry[] =>
		(entries ?? []).filter((entry) => entry.name.startsWith(prefix));
	return (
		<>
			<Section
				id="limits"
				title="Limits"
				description="The largest sizes and counts ShipFR takes, for every project on this machine."
			>
				{failed ?? (entries === undefined ? <Waiting /> : <SettingRows entries={of("limits.")} />)}
			</Section>
			<Section
				id="retention"
				title="Retention"
				description="How long activity, evidence and finished executions are kept."
			>
				{failed ??
					(entries === undefined ? (
						<Waiting />
					) : (
						<>
							<SettingRows entries={of("retention.")} />
							<p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
								A setting goes back to its default with
								<InlineCommand command={UNSET_COMMAND} />
							</p>
						</>
					))}
			</Section>
		</>
	);
}

function SettingRows({ entries }: { entries: readonly SettingEntry[] }): ReactElement {
	return (
		<Rows>
			{entries.map((entry) => (
				<Row
					key={entry.name}
					data={entry.name}
					label={<span className="font-mono text-[12px] text-foreground/85">{entry.name}</span>}
					help={SETTING_HELP[entry.name]}
					command={setSettingCommand(entry)}
				>
					<span data-setting-value="">{settingText(entry)}</span>
					{entry.is_default ? (
						<span className="ml-2 text-muted-foreground text-xs">default</span>
					) : (
						<span className="ml-2 text-muted-foreground text-xs">
							set; default {settingText({ ...entry, value: entry.default })}
						</span>
					)}
				</Row>
			))}
		</Rows>
	);
}

/** The agent profiles (`listAgents`, ADR 0014). */
function AgentsSection(): ReactElement {
	const agents = useQuery(agentsQuery);
	return (
		<Section
			id="agents"
			title="Agent profiles"
			description="The names agents claim work as on this machine."
		>
			{agents.isError ? (
				<ReadFailed error={agents.error} what="the agent profiles" command="shipfr agent list" />
			) : agents.data === undefined ? (
				<Waiting />
			) : agents.data.agents.length === 0 ? (
				<EmptyState
					name="settings-agents"
					variant="section"
					sentence="No agent profiles yet; add one so its claims and runs carry its name."
				>
					<InlineCommand command={AGENT_ADD_COMMAND} />
				</EmptyState>
			) : (
				<>
					<Rows>
						{agents.data.agents.map((agent) => (
							<Row key={agent.name} data={`agent:${agent.name}`} label={<Mono>{agent.name}</Mono>}>
								{agent.client ?? <span className="text-muted-foreground">No client named</span>}
								{agent.notes === null ? null : (
									<p className="text-muted-foreground text-xs">{agent.notes}</p>
								)}
							</Row>
						))}
					</Rows>
					<p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
						Add another with
						<InlineCommand command={AGENT_ADD_COMMAND} />
					</p>
				</>
			)}
		</Section>
	);
}

const THEME_LABEL: Readonly<Record<Theme, string>> = {
	light: "Light",
	dark: "Dark",
	system: "System",
};

const ISSUE_VIEW_LABEL: Readonly<Record<IssueView, string>> = {
	page: "Full page",
	pane: "Pane",
};

/** This browser's own preferences, kept in its cookies: changed here, as the sidebar and the palette change them. */
function BrowserSection(): ReactElement {
	const [theme, setTheme] = useTheme();
	const view = useIssueView();
	return (
		<Section
			id="browser"
			title="This browser"
			description="Kept in this browser's cookies, for every port ShipFR uses."
		>
			<Rows>
				<Row label="Theme" data="theme">
					<Choice
						name="theme"
						label="Theme"
						options={THEMES.map((value) => ({ value, label: THEME_LABEL[value] }))}
						value={theme}
						onChange={setTheme}
					/>
				</Row>
				<Row label="Open issues" data="issue-view">
					<Choice
						name="issue-view"
						label="Open issues"
						options={(["page", "pane"] as const).map((value) => ({
							value,
							label: ISSUE_VIEW_LABEL[value],
						}))}
						value={view}
						onChange={chooseIssueView}
					/>
				</Row>
			</Rows>
		</Section>
	);
}

/** A choice of a few, as native radios drawn as one segmented control: the arrows move it, as a radio group's do. */
function Choice<T extends string>({
	name,
	label,
	options,
	value,
	onChange,
}: {
	name: string;
	label: string;
	options: readonly { readonly value: T; readonly label: string }[];
	value: T;
	onChange: (value: T) => void;
}): ReactElement {
	return (
		<fieldset data-choice={name} className="inline-flex rounded-sm border border-input p-0.5">
			<legend className="sr-only">{label}</legend>
			{options.map((option) => (
				<label
					key={option.value}
					className="relative flex h-7 cursor-default items-center rounded-[4px] px-3 text-muted-foreground text-sm has-checked:bg-muted has-checked:text-foreground has-focus-visible:outline-2 has-focus-visible:outline-ring has-focus-visible:outline-solid"
				>
					<input
						type="radio"
						name={`settings-${name}`}
						value={option.value}
						checked={value === option.value}
						onChange={() => onChange(option.value)}
						className="sr-only"
					/>
					{option.label}
				</label>
			))}
		</fieldset>
	);
}

// A project.

const TEMPLATES_LINE =
	"Templates and custom fields have no file format yet, so a project has none to set.";

function ProjectSettings({ project }: { project: ProjectListItem }): ReactElement {
	const ref = projectRef(project);
	const commands = projectCommands(ref);
	const detail = useQuery(projectQuery(project.uid));
	return (
		<>
			<div className="flex flex-col gap-1">
				<h2 className="flex items-center gap-3 font-semibold text-[15px]">
					{projectName(project)}
					{project.key === null ? null : (
						<span className="font-mono font-normal text-muted-foreground text-sm">
							{project.key}
						</span>
					)}
					{isArchived(project) ? (
						<span className="font-normal text-muted-foreground text-xs">Archived</span>
					) : null}
				</h2>
				<p className="text-muted-foreground text-xs">
					Its settings are in{" "}
					<span className="font-mono">{detail.data?.descriptor.file ?? ".shipfr/project.md"}</span>,
					in its folder: they travel with the project, and an edit there shows here at once.
				</p>
			</div>
			<Problems diagnostics={project.diagnostics} />
			<Section id="project" title="Project">
				{detail.isError ? (
					<ReadFailed
						error={detail.error}
						what={`${projectName(project)}'s descriptor`}
						command={`shipfr project show ${ref}`}
					/>
				) : detail.data === undefined ? (
					<Waiting />
				) : (
					<Rows>
						<Row label="Name" data="name">
							{detail.data.name ?? <span className="text-muted-foreground">None</span>}
						</Row>
						<Row label="Key" data="key">
							{detail.data.key === null ? (
								<span className="text-muted-foreground">None</span>
							) : (
								<Mono>{detail.data.key}</Mono>
							)}
						</Row>
						<Row label="UID" data="uid">
							<Mono>{detail.data.uid}</Mono>
						</Row>
						<Row label="Description" data="description">
							{detail.data.description ?? <span className="text-muted-foreground">None</span>}
						</Row>
						<Row
							label="Descriptor"
							data="descriptor"
							help="Edit it in your editor to change the name or the description."
						>
							<Mono>
								{isHiddenPath(project.path)
									? detail.data.descriptor.file
									: `${project.path}/${detail.data.descriptor.file}`}
							</Mono>
						</Row>
					</Rows>
				)}
			</Section>
			<Section id="location" title="Where it lives">
				<Rows>
					<Row
						label="Folder"
						data="folder"
						help="After moving it, point ShipFR at the new folder."
						command={commands.relocate}
					>
						<Mono>
							<MachinePath path={project.path} />
						</Mono>
						<p className="text-muted-foreground text-xs">{LOCATION_LABEL[project.location]}</p>
					</Row>
					<Row label="Home branch" data="branch">
						{project.git === null ? (
							<span className="text-muted-foreground">Not in Git</span>
						) : (
							<Mono>{project.git.home_branch.replace(/^refs\/heads\//, "")}</Mono>
						)}
					</Row>
					<Row
						label="Other checkouts"
						data="checkouts"
						help="Folders that share this project's queue."
					>
						{(project.checkouts ?? []).length === 0 ? (
							<span className="text-muted-foreground">None attached</span>
						) : (
							<ul className="flex flex-col gap-2">
								{(project.checkouts ?? []).map((checkout) => (
									<li
										// A page off loopback is told no checkout's path (ADR 0034): each is "" there.
										key={`${checkout.added_at} ${checkout.path}`}
										data-checkout={checkout.path}
										className="flex flex-col items-start gap-1"
									>
										<Mono>
											<MachinePath path={checkout.path} />
										</Mono>
										<InlineCommand command={detachCommand(checkout.path)} />
									</li>
								))}
							</ul>
						)}
					</Row>
					<Row label="Forked from" data="forked-from">
						{detail.data?.forked_from === undefined || detail.data.forked_from.length === 0 ? (
							<span className="text-muted-foreground">Not a fork</span>
						) : (
							<ul className="flex flex-col gap-1">
								{detail.data.forked_from.map((fork) => (
									<li key={fork.uid}>
										<Mono>{fork.uid}</Mono>
										<span className="ml-2 text-muted-foreground text-xs">
											<time dateTime={fork.at}>{fullTime(fork.at)}</time>
										</span>
									</li>
								))}
							</ul>
						)}
					</Row>
				</Rows>
			</Section>
			<WorkflowSection project={project} command={commands.workflow} />
			<Section id="mounts" title="Doc mounts" description="Folders whose Markdown shows in Docs.">
				{detail.isError ? (
					<ReadFailed
						error={detail.error}
						what={`${projectName(project)}'s mounts`}
						command={`shipfr project show ${ref}`}
						announce={false}
					/>
				) : detail.data === undefined ? (
					<Waiting />
				) : (
					<Mounts mounts={detail.data.documentation} project={project} />
				)}
			</Section>
			<Section
				id="repositories"
				title="Repositories"
				description="The code repositories bound to it, and this machine's checkout of each."
			>
				{detail.isError ? (
					<ReadFailed
						error={detail.error}
						what={`${projectName(project)}'s repositories`}
						command={`shipfr project show ${ref}`}
						announce={false}
					/>
				) : detail.data === undefined ? (
					<Waiting />
				) : (
					<>
						<Repositories repositories={detail.data.repositories ?? []} projectRef={ref} />
						{(detail.data.repositories ?? []).length === 0 ? null : (
							<p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
								Bind another from inside its checkout:
								<InlineCommand command={commands.bind} />
							</p>
						)}
					</>
				)}
			</Section>
			<ArchiveSection project={project} unregister={commands.unregister} />
			<p data-settings-templates="" className="text-muted-foreground text-xs">
				{TEMPLATES_LINE}
			</p>
		</>
	);
}

/** The workflow's states and categories (`showWorkflow`, ADR 0012), with the command that chooses another. */
function WorkflowSection({
	project,
	command,
}: {
	project: ProjectListItem;
	command: string;
}): ReactElement {
	const workflow = useQuery(workflowQuery(project.uid));
	return (
		<Section id="workflow" title="Workflow" description="The states an issue moves through.">
			{workflow.isError ? (
				<ReadFailed
					error={workflow.error}
					what="the workflow"
					command={`shipfr workflow show --project ${projectRef(project)}`}
				/>
			) : workflow.data === undefined ? (
				<Waiting />
			) : (
				<WorkflowRows workflow={workflow.data} command={command} />
			)}
		</Section>
	);
}

function WorkflowRows({
	workflow,
	command,
}: {
	workflow: WorkflowView;
	command: string;
}): ReactElement {
	return (
		<Rows>
			<Row label="Workflow" data="workflow" command={command}>
				{workflow.name ?? workflow.workflow ?? "None"}
				<span className="ml-2 text-muted-foreground text-xs">
					{workflow.source === "preset"
						? "built in"
						: workflow.source === "file"
							? (workflow.file ?? "a file")
							: ""}
					{workflow.valid ? "" : " (invalid)"}
				</span>
			</Row>
			<Row label="States" data="states">
				<ol data-workflow-states="" className="flex flex-col gap-1">
					{workflow.states.map((state) => (
						<li key={state.slug} className="flex items-baseline gap-2">
							<span>{state.label}</span>
							<span className="font-mono text-[12px] text-muted-foreground">{state.slug}</span>
							<span className="text-muted-foreground text-xs">
								{state.category.replace("_", " ")}
							</span>
						</li>
					))}
				</ol>
			</Row>
		</Rows>
	);
}

/** Archive or unarchive on this machine, as the projects page does (SHIP-301), and the command that forgets it. */
function ArchiveSection({
	project,
	unregister,
}: {
	project: ProjectListItem;
	unregister: string;
}): ReactElement {
	const [state, setState] = useState(IDLE);
	const action = archiveAction(project);
	const run = useArchive(project, state, setState);
	return (
		<Section id="archive" title="On this machine">
			<Rows>
				<Row label={action.label} data="archive" help={action.description}>
					<Button
						variant="outline"
						size="sm"
						data-settings-archive={action.change}
						disabled={state.pending !== null}
						onClick={() => void run()}
					>
						{action.change === "archive" ? (
							<Archive strokeWidth={1.5} aria-hidden="true" />
						) : (
							<ArchiveRestore strokeWidth={1.5} aria-hidden="true" />
						)}
						{action.label}
					</Button>
					<ArchiveStatus state={state} onDismiss={() => setState(IDLE)} inset="pt-2" />
				</Row>
				<Row
					label="Unregister"
					data="unregister"
					help="Forget it on this machine; no file is deleted."
					command={unregister}
				>
					<span className="text-muted-foreground">From a terminal only.</span>
				</Row>
			</Rows>
		</Section>
	);
}
