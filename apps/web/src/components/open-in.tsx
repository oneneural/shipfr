import type { ExecutionSummary, ProjectDetail, ProjectListItem } from "@shipfr/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { ClipboardCopy, ExternalLink, FolderOpen, SlidersHorizontal, X } from "lucide-react";
import {
	type ReactElement,
	type ReactNode,
	useEffect,
	useId,
	useLayoutEffect,
	useState,
} from "react";
import { openInQuery, projectsQuery, promptQuery } from "../api.ts";
import { SETTINGS_HREF } from "../commands.ts";
import { PROMPT_TARGETS, type PromptPlace } from "../issue-prompt.ts";
import { copyText } from "../lib/copy.ts";
import { useDelayed } from "../lib/hooks.ts";
import {
	type FolderFacts,
	type FolderPlan,
	folderPlan,
	keptFolderNow,
	setKeptFolder,
	useKeptFolder,
} from "../open-folder.ts";
import {
	type CommandTool,
	folderCommand,
	hasLink,
	promptProblem,
	repositoryLink,
	toolLink,
} from "../open-links.ts";
import { type DefaultStep, defaultStep, type Tool, useTools } from "../open-tools.ts";
import { refreshPrivate } from "../private-cookies.ts";
import { OPEN_IN_SETTINGS } from "../settings.ts";
import { openIn } from "../shortcuts.ts";
import { findProject, projectRef } from "../state.ts";
import { usedWording } from "../wording.ts";
import { CopyCommand } from "./copy-command.tsx";
import { Button, buttonVariants } from "./ui/button.tsx";
import { FormDialog } from "./ui/form-dialog.tsx";
import {
	Menu,
	MenuContent,
	MenuItem,
	MenuLabel,
	MenuLinkItem,
	MenuRadioGroup,
	MenuRadioItem,
	MenuSeparator,
} from "./ui/menu.tsx";

type Asked = NonNullable<ReturnType<typeof openIn.get>>;

/** What a dialog is open for: a tool that takes more than one click to open rightly. */
type Step =
	/** A chat or cloud tool: what leaves the machine is said first, and only then is there a link. */
	| { readonly kind: "cowork"; readonly folder: string }
	| { readonly kind: "text" }
	/** No link to offer: the command that opens the folder, then the prompt, each to copy. */
	| {
			readonly kind: "command";
			readonly tool: CommandTool;
			readonly folder: string;
			readonly prompt: string;
	  };

/** What the page asked for last. It can't tell whether a tool opened, so it says what was asked and what to do if not. */
type Said =
	| {
			readonly kind: "opened";
			readonly tool: string;
			readonly where: string;
			readonly prompt: string;
	  }
	| { readonly kind: "copied"; readonly folder: string | null }
	| { readonly kind: "not-copied" };

/**
 * The Open in menu (SHIP-418), one for the whole page: the folder first, in full, then each tool as a link, then the
 * prompt to copy. ShipFR starts no program, and nothing is sent before the person sends it in the tool.
 */
export function OpenIn(): ReactElement {
	const asked = openIn.use();
	// What the menu shows while it closes, and what its dialog is of.
	const [last, setLast] = useState<Asked | null>(null);
	const [opening, setOpening] = useState(0);
	if (asked !== null && asked !== last) {
		setLast(asked);
		setOpening(opening + 1);
	}
	const [step, setStep] = useState<Step | null>(null);
	const [said, setSaid] = useState<Said | null>(null);
	const projects = useQuery(projectsQuery).data?.projects;
	const project = last === null ? undefined : findProject(projects ?? [], last.project);

	const pathname = useRouterState({ select: (state) => state.location.pathname });
	// biome-ignore lint/correctness/useExhaustiveDependencies: another page is no longer about what was asked here.
	useEffect(() => setSaid(null), [pathname]);

	const anchor = asked === null || asked.byDefault === "tool" ? null : asked.anchor;
	useLayoutEffect(() => {
		if (anchor === null) return;
		anchor.setAttribute("aria-expanded", "true");
		anchor.setAttribute("data-popup-open", "");
		return () => {
			anchor.removeAttribute("aria-expanded");
			anchor.removeAttribute("data-popup-open");
		};
	}, [anchor]);

	const name = last?.issue ?? "";
	return (
		<>
			<Menu
				open={asked !== null && asked.byDefault !== "tool" && project !== undefined}
				onOpenChange={(open) => {
					if (!open) openIn.set(null);
				}}
			>
				<MenuContent
					align="end"
					anchor={last?.anchor ?? null}
					// A dialog the menu opens takes focus, and gives it back itself.
					finalFocus={() => (step === null ? (last === null ? null : focusOf(last)) : false)}
					aria-label={`Open ${name} in a tool`}
					data-open-in-menu=""
					className="w-80 max-w-[calc(100vw-1rem)]"
				>
					{last === null || project === undefined ? null : (
						<Choices
							// Each opening reads afresh, with nothing picked.
							key={opening}
							asked={last}
							project={project}
							onStep={(next) => {
								setSaid(null);
								setStep(next);
							}}
							onSaid={setSaid}
						/>
					)}
				</MenuContent>
			</Menu>
			{asked?.byDefault !== "tool" || project === undefined ? null : (
				<OpenDefault
					key={opening}
					asked={asked}
					project={project}
					onStart={() => setSaid(null)}
					onStep={setStep}
					onSaid={setSaid}
				/>
			)}
			{last === null || project === undefined ? null : (
				<FormDialog
					open={step !== null}
					onOpenChange={(open) => {
						if (open) return;
						setStep(null);
						focusOf(last).focus({ preventScroll: true });
					}}
					title={step === null ? name : stepTitle(step, name)}
					marker="open-in-dialog"
				>
					{step === null ? null : step.kind === "command" ? (
						<CommandSteps {...step} />
					) : (
						<TextPrompt
							asked={last}
							project={project}
							step={step}
							onDone={(next) => {
								setStep(null);
								setSaid(next);
							}}
						/>
					)}
				</FormDialog>
			)}
			{said === null ? null : <Asking said={said} onDismiss={() => setSaid(null)} />}
		</>
	);
}

/** What gets focus back: where a key was pressed while that is still on the page, else the button. */
function focusOf({ anchor, from }: Asked): HTMLElement {
	return from?.isConnected === true ? from : anchor;
}

/**
 * The person's default tool, asked for with O (SHIP-420): reads the folder and the prompt afresh, as the menu does, then
 * opens the tool, its own dialog, or the menu (`defaultStep`). It draws nothing but that it is looking, if that is slow.
 */
function OpenDefault({
	asked,
	project,
	onStart,
	onStep,
	onSaid,
}: {
	asked: Asked;
	project: ProjectListItem;
	onStart: () => void;
	onStep: (step: Step) => void;
	onSaid: (said: Said) => void;
}): ReactElement | null {
	const client = useQueryClient();
	const { preferred } = useTools();
	const slow = useDelayed(true, 150);
	// biome-ignore lint/correctness/useExhaustiveDependencies: one press is looked at once, as things were when it came.
	useEffect(() => {
		let gone = false;
		const page = location.pathname;
		const look = async (): Promise<{ step: DefaultStep; prompt: string }> => {
			const menu = { step: { kind: "menu" }, prompt: "" } as const;
			// Another tab, open beside this one, may have saved a wording or picked a folder since.
			await refreshPrivate();
			const { wording, problem } = usedWording();
			// The menu says why the kept wording isn't used.
			if (preferred === null || problem !== null) return menu;
			try {
				const [read, prompt] = await Promise.all([
					client.fetchQuery(openInQuery(project.uid, asked.issue)),
					client.fetchQuery(
						promptQuery(project.uid, asked.issue, "copy", placeOf(project), wording),
					),
				]);
				const facts = factsOf(project, read.project, read.attempt);
				const plan = folderPlan(facts, keptFolderNow(project.uid));
				const step = defaultStep(preferred, facts, plan, prompt.text, navigator.platform);
				return { step, prompt: prompt.text };
			} catch {
				// The menu reads again, and says what is wrong.
				return menu;
			}
		};
		onStart();
		void look().then(({ step, prompt }) => {
			// Another issue was asked for meanwhile, or another page opened.
			if (gone || openIn.get() !== asked) return;
			if (location.pathname !== page) {
				openIn.set(null);
				return;
			}
			// A browser opens another program only soon after a key press or a click. Too late, the menu has the link.
			if (step.kind === "menu" || (step.kind === "link" && !mayOpen())) {
				openIn.set({ ...asked, byDefault: "menu" });
				return;
			}
			openIn.set(null);
			if (step.kind === "link") {
				follow(step.href);
				onSaid({
					kind: "opened",
					tool: PROMPT_TARGETS[step.tool].name,
					where: step.folder,
					prompt,
				});
			} else onStep(step.kind === "command" ? { ...step, prompt } : step);
		});
		return () => {
			gone = true;
		};
	}, []);
	return slow ? (
		<Notice said="looking">
			<p>Finding the folder…</p>
		</Notice>
	) : null;
}

/** Whether the person's key press still counts for the browser; a browser that doesn't say is taken to allow it. */
function mayOpen(): boolean {
	return (navigator as { userActivation?: UserActivation }).userActivation?.isActive !== false;
}

/** Follows a tool's link as a click on it does, so the page stays where it is. */
function follow(href: string): void {
	const link = document.createElement("a");
	link.href = href;
	link.hidden = true;
	document.body.append(link);
	link.click();
	link.remove();
}

function stepTitle(step: Step, name: string): string {
	if (step.kind === "text") return `Copy ${name} with its text`;
	return `Open ${name} in ${PROMPT_TARGETS[step.kind === "cowork" ? "claude-cowork" : step.tool].name}`;
}

const placeOf = (project: ProjectListItem): PromptPlace => ({
	origin: location.origin,
	project: projectRef(project),
});

function factsOf(
	project: ProjectListItem,
	detail: ProjectDetail,
	attempt: ExecutionSummary | null,
): FolderFacts {
	return {
		project: {
			uid: project.uid,
			key: project.key,
			path: project.path,
			location: project.location,
			present: project.state !== "missing",
		},
		repositories: (detail.repositories ?? []).map(({ key, remote, local }) => ({
			key,
			remote,
			checkout: local?.path ?? null,
			folder: local?.folder ?? null,
		})),
		attempt:
			attempt === null || attempt.worktree_path === null
				? null
				: {
						id: attempt.id,
						repository: attempt.workspace?.repository ?? null,
						worktree: attempt.worktree_path,
						folder: attempt.work_folder ?? null,
					},
	};
}

/** The menu's items, once the folder and the prompt are read. */
function Choices({
	asked,
	project,
	onStep,
	onSaid,
}: {
	asked: Asked;
	project: ProjectListItem;
	onStep: (step: Step) => void;
	onSaid: (said: Said) => void;
}): ReactElement {
	const read = useQuery(openInQuery(project.uid, asked.issue));
	// The person's wording as the menu opens, one saved in another tab included; a later change is for the next opening.
	const [used, setUsed] = useState<ReturnType<typeof usedWording> | null>(null);
	useEffect(() => {
		void refreshPrivate().then(() => setUsed(usedWording()));
	}, []);
	const { shown, preferred } = useTools();
	const navigate = useNavigate();
	// Every tool with ShipFR's MCP gets the same short prompt.
	const prompt = useQuery({
		...promptQuery(project.uid, asked.issue, "copy", placeOf(project), used?.wording ?? null),
		enabled: used !== null,
	});
	const kept = useKeptFolder(project.uid);
	const whereId = useId();
	/**
	 * Whether this opening's own reads are in. Every change in the project reads again, an agent's report included: the
	 * items stay as they are meanwhile, and what comes replaces what they say, so none goes away under the pointer.
	 */
	const [ready, setReady] = useState(false);
	/** The folder's id: the plan's own choice as the menu opened, else what the person picked. No later read changes it. */
	const [picked, setPicked] = useState<string | null>(null);

	const failure = read.error ?? prompt.error;
	if (!ready && failure !== null) {
		return (
			<p role="alert" className="px-2 py-1.5 text-sm">
				ShipFR couldn't read {asked.issue}.{" "}
				<span className="text-muted-foreground">{failure.message}</span>
			</p>
		);
	}
	const fresh = read.isFetchedAfterMount && prompt.isFetchedAfterMount;
	if (read.data === undefined || prompt.data === undefined || (!ready && !fresh)) {
		return (
			<p role="status" className="px-2 py-1.5 text-muted-foreground text-sm">
				Finding the folder…
			</p>
		);
	}
	const { text } = prompt.data;
	const plan = folderPlan(factsOf(project, read.data.project, read.data.attempt), kept);
	if (!ready) {
		setReady(true);
		if (plan.kind === "folders") setPicked(plan.chosen);
	}
	const chosen =
		plan.kind === "folders" ? (plan.folders.find(({ id }) => id === picked) ?? null) : null;
	const copyPrompt = async (): Promise<void> => {
		onSaid(
			(await copyText(text))
				? { kind: "copied", folder: chosen?.path ?? null }
				: { kind: "not-copied" },
		);
	};
	// Another machine's page has one link, Claude Code's by repository; with nothing bound there is none.
	const tools = plan.kind === "elsewhere" ? shown.filter((tool) => tool === "claude-code") : shown;
	return (
		<>
			{asked.byDefault === "menu" && preferred === null ? (
				<p data-open-in-no-default="" className={NOTE}>
					You have no default tool yet. “Choose tools and prompt…” below sets the one O opens.
				</p>
			) : null}
			{used === null || used.problem === null ? null : (
				<p data-open-in-wording-problem="" className={NOTE}>
					Your own prompt isn't used, so this is ShipFR's. {used.problem}
				</p>
			)}
			<Where
				plan={plan}
				chosen={chosen?.id ?? null}
				id={whereId}
				onPick={(id) => {
					setPicked(id);
					setKeptFolder(project.uid, id);
				}}
			/>
			{tools.length === 0 ? null : plan.kind === "folders" ? (
				<Tools
					tools={tools}
					folder={chosen?.path ?? null}
					prompt={text}
					whereId={whereId}
					onStep={onStep}
					onSaid={onSaid}
				/>
			) : plan.kind === "elsewhere" ? (
				<RepositoryTools plan={plan} prompt={text} onSaid={onSaid} />
			) : null}
			{plan.kind === "folders" && tools.length === 0 ? null : <MenuSeparator />}
			<MenuItem data-open-in-tool="copy" onClick={() => void copyPrompt()}>
				<ClipboardCopy className={ICON} strokeWidth={1.5} aria-hidden="true" />
				Copy prompt
			</MenuItem>
			<MenuItem data-open-in-tool="copy-text" onClick={() => onStep({ kind: "text" })}>
				<ClipboardCopy className={ICON} strokeWidth={1.5} aria-hidden="true" />
				Copy prompt with the issue's text…
			</MenuItem>
			<MenuSeparator />
			<MenuItem
				data-open-in-settings=""
				onClick={() => void navigate({ to: SETTINGS_HREF, hash: OPEN_IN_SETTINGS })}
			>
				<SlidersHorizontal className={ICON} strokeWidth={1.5} aria-hidden="true" />
				Choose tools and prompt…
			</MenuItem>
		</>
	);
}

const ICON = "size-4 shrink-0 text-muted-foreground";
const NOTE = "px-2 py-1 text-muted-foreground text-xs leading-4";
const PATH = "block font-mono text-foreground text-xs leading-4 [overflow-wrap:anywhere]";

/** The folder the tools open in, in full; or the folders to pick from; or why there is none and how to tell ShipFR. */
function Where({
	plan,
	chosen,
	id,
	onPick,
}: {
	plan: FolderPlan;
	chosen: string | null;
	id: string;
	onPick: (id: string) => void;
}): ReactElement {
	if (plan.kind === "elsewhere") {
		return (
			<p data-open-in-where="elsewhere" className={NOTE}>
				This page is open on another machine than ShipFR runs on, so it can't name a folder.
			</p>
		);
	}
	const gone =
		plan.gone.length === 0 ? null : (
			<p data-open-in-gone="" className={NOTE}>
				Not found on this machine now:
				{plan.gone.map((path) => (
					<span key={path} className={PATH}>
						{path}
					</span>
				))}
			</p>
		);
	if (plan.kind === "none") {
		return (
			<>
				<p data-open-in-where="none" className={NOTE}>
					ShipFR doesn't know where this project's code is on this machine. In the code's folder,
					run:
					<span className={PATH}>{plan.bind}</span>
				</p>
				{gone}
				<MenuItem
					data-open-in-tool="bind"
					data-command={plan.bind}
					onClick={() => void copyText(plan.bind)}
				>
					<ClipboardCopy className={ICON} strokeWidth={1.5} aria-hidden="true" />
					Copy the command
				</MenuItem>
			</>
		);
	}
	const [only] = plan.folders;
	return (
		<>
			{only !== undefined && !plan.pick && only.id === chosen ? (
				<p id={id} data-open-in-where="folder" className={NOTE}>
					Opens in
					<span className={PATH}>{only.path}</span>
				</p>
			) : (
				<MenuRadioGroup value={chosen} onValueChange={onPick} aria-label="Folder to open in">
					<MenuLabel>{chosen === null ? "Pick the folder to open in" : "Opens in"}</MenuLabel>
					{plan.folders.map((folder) => (
						<MenuRadioItem
							key={folder.id}
							value={folder.id}
							closeOnClick={false}
							data-open-in-folder={folder.id}
							className="h-auto min-h-8 py-1.5"
						>
							<span className="min-w-0">
								{folder.label}
								<span id={folder.id === chosen ? id : undefined} className={PATH}>
									{folder.path}
								</span>
							</span>
						</MenuRadioItem>
					))}
				</MenuRadioGroup>
			)}
			{gone}
			<MenuSeparator />
		</>
	);
}

/** Each tool the person shows, for a folder on this machine; dimmed until one is picked. */
function Tools({
	tools,
	folder,
	prompt,
	whereId,
	onStep,
	onSaid,
}: {
	tools: readonly Tool[];
	folder: string | null;
	prompt: string;
	whereId: string;
	onStep: (step: Step) => void;
	onSaid: (said: Said) => void;
}): ReactElement {
	const items = tools.map((tool) => ({
		tool,
		name: PROMPT_TARGETS[tool].name,
		link:
			folder !== null && hasLink(tool)
				? // Cowork's own prompt is made with its notice: here only the folder is asked about.
					toolLink(tool, folder, tool === "claude-cowork" ? "" : prompt, navigator.platform)
				: null,
	}));
	// The folder decides for every link alike and is said once; a prompt can be too long for one tool and not another.
	const reasons = [
		...new Set(items.flatMap(({ link }) => (link?.ok === false ? link.reason : []))),
	];
	return (
		<>
			{reasons.length === 0 ? null : (
				<p data-open-in-refused="" className={NOTE}>
					{reasons.join(" ")} Open the folder in your tool and paste the prompt there.
				</p>
			)}
			{items.map(({ tool, name, link }) => {
				const steps = !hasLink(tool) || tool === "claude-cowork";
				const Icon = hasLink(tool) ? ExternalLink : FolderOpen;
				const label = (
					<>
						<Icon className={ICON} strokeWidth={1.5} aria-hidden="true" />
						{steps ? `${name}…` : name}
					</>
				);
				if (folder === null) {
					return (
						<MenuItem
							key={tool}
							disabled
							data-open-in-tool={tool}
							className="data-disabled:opacity-50"
						>
							{label}
						</MenuItem>
					);
				}
				if (!hasLink(tool)) {
					if (folderCommand(tool, folder) === null) return null;
					return (
						<MenuItem
							key={tool}
							data-open-in-tool={tool}
							aria-describedby={whereId}
							onClick={() => onStep({ kind: "command", tool, folder, prompt })}
						>
							{label}
						</MenuItem>
					);
				}
				if (link?.ok !== true) return null;
				if (tool === "claude-cowork") {
					return (
						<MenuItem
							key={tool}
							data-open-in-tool={tool}
							aria-describedby={whereId}
							onClick={() => onStep({ kind: "cowork", folder })}
						>
							{label}
						</MenuItem>
					);
				}
				return (
					<MenuLinkItem
						key={tool}
						href={link.href}
						data-open-in-tool={tool}
						aria-describedby={whereId}
						closeOnClick
						onClick={() => onSaid({ kind: "opened", tool: name, where: folder, prompt })}
					>
						{label}
					</MenuLinkItem>
				);
			})}
		</>
	);
}

/** On another machine's page: Claude Code by repository, for each one on GitHub. */
function RepositoryTools({
	plan,
	prompt,
	onSaid,
}: {
	plan: Extract<FolderPlan, { kind: "elsewhere" }>;
	prompt: string;
	onSaid: (said: Said) => void;
}): ReactElement | null {
	const links = plan.repositories.flatMap(({ key, remote }) => {
		const href = repositoryLink(remote, prompt);
		return href === null ? [] : [{ key, name: remote.replace(/^github\.com\//, ""), href }];
	});
	if (links.length === 0) return null;
	const tooLong = promptProblem("claude-code", prompt);
	if (tooLong !== null) {
		return (
			<p data-open-in-refused="" className={NOTE}>
				{tooLong} Paste the prompt there instead.
			</p>
		);
	}
	return (
		<>
			<p className={NOTE}>
				Claude Code can open its own clone of the repository on your machine. Without one, it opens
				in your home folder.
			</p>
			{links.map(({ key, name, href }) => (
				<MenuLinkItem
					key={key}
					href={href}
					data-open-in-tool="claude-code"
					closeOnClick
					onClick={() =>
						onSaid({ kind: "opened", tool: "Claude Code", where: `your clone of ${name}`, prompt })
					}
					className="h-auto min-h-8 py-1"
				>
					<ExternalLink className={ICON} strokeWidth={1.5} aria-hidden="true" />
					<span className="min-w-0 [overflow-wrap:anywhere]">Claude Code in {name}</span>
				</MenuLinkItem>
			))}
		</>
	);
}

/** The command that opens the folder in the tool, then the prompt to paste there. */
function CommandSteps({
	tool,
	folder,
	prompt,
}: Omit<Extract<Step, { kind: "command" }>, "kind">): ReactElement {
	const command = folderCommand(tool, folder);
	const { name } = PROMPT_TARGETS[tool];
	return (
		<ol className="flex flex-col gap-4">
			<li className="flex flex-col gap-1.5">
				<p>
					1. Open the folder. In {command?.shell ?? "a terminal"}, run this
					{tool === "cursor" ? ", or choose File, Open Folder in Cursor" : ""}.
				</p>
				{command === null ? null : <CopyCommand command={command.command} />}
				<span className={PATH}>{folder}</span>
			</li>
			<li className="flex flex-col items-start gap-1.5">
				<p>2. Paste the prompt in {name}, and send it when you're ready.</p>
				<CopyPrompt text={prompt} />
			</li>
		</ol>
	);
}

/** Copies a prompt and says so; or, when the browser won't, shows it to copy by hand. */
function CopyPrompt({ text, onCopied }: { text: string; onCopied?: () => void }): ReactElement {
	const [state, setState] = useState<"ready" | "copied" | "refused">("ready");
	return (
		<>
			<Button
				data-open-in-copy=""
				onClick={() =>
					void copyText(text).then((copied) => {
						setState(copied ? "copied" : "refused");
						if (copied) onCopied?.();
					})
				}
			>
				{state === "copied" ? "Copied" : "Copy prompt"}
			</Button>
			<span role="status" className="sr-only">
				{state === "copied" ? "Copied" : ""}
			</span>
			{state === "refused" ? (
				<>
					<p role="alert">Your browser didn't copy it. Select the prompt and copy it.</p>
					<textarea
						readOnly
						aria-label="Prompt"
						value={text}
						rows={6}
						className="w-full rounded-sm border border-input bg-background p-2 font-mono text-xs"
					/>
				</>
			) : null}
		</>
	);
}

/** A prompt with the issue's text: what leaves the machine and what was left out, then the link or the copy. */
function TextPrompt({
	asked,
	project,
	step,
	onDone,
}: {
	asked: Asked;
	project: ProjectListItem;
	step: Extract<Step, { kind: "cowork" | "text" }>;
	onDone: (said: Said) => void;
}): ReactElement {
	const target = step.kind === "cowork" ? "claude-cowork" : "copy-text";
	// ShipFR's own words, whatever the person's wording is: its markers make the issue's text data.
	const { data, error } = useQuery(
		promptQuery(project.uid, asked.issue, target, placeOf(project), null),
	);
	if (error !== null) {
		return (
			<div role="alert">
				<p className="font-medium">ShipFR couldn't read {asked.issue}.</p>
				<p className="text-muted-foreground">{error.message}</p>
			</div>
		);
	}
	if (data === undefined) {
		return (
			<p role="status" className="text-muted-foreground">
				Making the prompt…
			</p>
		);
	}
	const link =
		step.kind === "cowork"
			? toolLink("claude-cowork", step.folder, data.text, navigator.platform)
			: null;
	return (
		<div className="flex flex-col items-start gap-3">
			<p data-open-in-notice="">{data.notice}</p>
			{data.left_out.length === 0 ? null : (
				<p data-open-in-left-out="" className="text-muted-foreground">
					Left out or cut to fit: {data.left_out.join(", ")}.
				</p>
			)}
			{step.kind === "cowork" ? (
				<p className="text-muted-foreground">
					Opens in
					<span className={PATH}>{step.folder}</span>
				</p>
			) : null}
			{link === null ? (
				<CopyPrompt text={data.text} />
			) : link.ok ? (
				<a
					href={link.href}
					data-open-in-link=""
					className={buttonVariants({})}
					onClick={() =>
						// After the click has done its own work: the link goes with the dialog.
						setTimeout(() => {
							if (step.kind !== "cowork") return;
							onDone({
								kind: "opened",
								tool: PROMPT_TARGETS["claude-cowork"].name,
								where: step.folder,
								prompt: data.text,
							});
						})
					}
				>
					Open Claude Cowork
				</a>
			) : (
				<p role="alert">{link.reason}</p>
			)}
		</div>
	);
}

/** What was asked of the browser, and what to do when nothing came of it: the page can't tell. */
function Asking({ said, onDismiss }: { said: Said; onDismiss: () => void }): ReactElement {
	let words: ReactNode;
	if (said.kind === "opened") {
		words = (
			<>
				<p>
					Asked your browser to open {said.tool} in{" "}
					<span className="font-mono text-xs [overflow-wrap:anywhere]">{said.where}</span>. Check
					the folder there, then send the prompt.
				</p>
				<p className="text-muted-foreground">
					Nothing opened? {said.tool} may not be installed, or its links may be off. Copy the prompt
					and paste it there instead.
				</p>
				<div className="flex flex-col items-start gap-1.5">
					<CopyPrompt text={said.prompt} />
				</div>
			</>
		);
	} else if (said.kind === "copied") {
		words = (
			<p>
				Prompt copied. Paste it in your tool
				{said.folder === null ? (
					", opened in the code's folder"
				) : (
					<>
						, opened in{" "}
						<span className="font-mono text-xs [overflow-wrap:anywhere]">{said.folder}</span>
					</>
				)}
				.
			</p>
		);
	} else {
		words = (
			<p>
				Your browser didn't let ShipFR copy the prompt. Allow the clipboard for this page and try
				again.
			</p>
		);
	}
	return (
		<Notice said={said.kind} onDismiss={onDismiss}>
			{words}
		</Notice>
	);
}

/** The one floating notice, 48 px above the bottom. */
function Notice({
	said,
	onDismiss,
	children,
}: {
	said: string;
	onDismiss?: () => void;
	children: ReactNode;
}): ReactElement {
	return (
		<div className="pointer-events-none fixed inset-x-0 bottom-12 z-40 flex justify-center px-4">
			<div
				role="status"
				data-open-in-said={said}
				className="pointer-events-auto flex w-full max-w-md items-start gap-2 rounded-md border border-border bg-popover p-3 text-popover-foreground text-sm shadow-popover animate-in fade-in slide-in-from-bottom-1 [animation-duration:150ms]"
			>
				<div className="flex min-w-0 flex-1 flex-col gap-1.5">{children}</div>
				{onDismiss === undefined ? null : (
					<button
						type="button"
						onClick={onDismiss}
						aria-label="Dismiss"
						className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
					>
						<X className="size-4" strokeWidth={1.5} aria-hidden="true" />
					</button>
				)}
			</div>
		</div>
	);
}
