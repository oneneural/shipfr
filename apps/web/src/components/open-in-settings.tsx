import { useRouterState } from "@tanstack/react-router";
import { type ReactElement, useEffect, useId, useRef, useState } from "react";
import {
	DEFAULT_WORDING,
	mcpPrompt,
	PLACEHOLDERS,
	PROMPT_TARGETS,
	type PromptIssue,
	WORDING_MAX_BYTES,
	wordingBytes,
	wordingLosses,
	wordingProblem,
} from "../issue-prompt.ts";
import { hasLink, promptProblem, TOOLS } from "../open-links.ts";
import { changeTools, showTool, type Tool, useTools } from "../open-tools.ts";
import { usePrivateMode } from "../private-cookies.ts";
import { OPEN_IN_SETTINGS } from "../settings.ts";
import { everywhere, holdUnsaved, typedIn } from "../unsaved.ts";
import { keepWording, useKeptWording, wordingDraft } from "../wording.ts";
import { Row, Rows, Section } from "./settings-section.tsx";
import { Button } from "./ui/button.tsx";

/** The person's tools and prompt for the Open in menu and O (SHIP-420), in this browser only: no file, no service. */
export function OpenInSection(): ReactElement {
	// The menu's link comes here: the section is the last, below reads that are still out.
	const asked = useRouterState({ select: (state) => state.location.hash === OPEN_IN_SETTINGS });
	useEffect(() => {
		if (!asked) return;
		const heading = document.getElementById("settings-open-in");
		const pane = heading?.closest("[data-settings-pane]") ?? null;
		if (heading === null || pane === null) return;
		heading.tabIndex = -1;
		heading.focus({ preventScroll: true });
		// Only the pane: `scrollIntoView` would scroll the app's frame too.
		pane.scrollTop += heading.getBoundingClientRect().top - pane.getBoundingClientRect().top - 24;
	}, [asked]);
	return (
		<Section
			id="open-in"
			title="Open in"
			description="The tools an issue opens in and the prompt they open with. Kept in this browser's cookies."
		>
			<Rows>
				<ToolRows />
				<PromptRow />
			</Rows>
		</Section>
	);
}

const PICK = "flex min-h-7 items-center gap-2 text-sm";
const PICK_INPUT =
	"size-3.5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

function ToolRows(): ReactElement {
	const choices = useTools();
	const defaults: readonly (Tool | null)[] = [null, ...choices.shown];
	return (
		<>
			<Row
				label="Tools"
				data="open-in-tools"
				help="The ones the menu shows. The prompt can always be copied."
			>
				<fieldset className="flex flex-col">
					<legend className="sr-only">Tools the menu shows</legend>
					{TOOLS.map((tool) => (
						<label key={tool} className={PICK}>
							<input
								type="checkbox"
								data-show-tool={tool}
								checked={choices.shown.includes(tool)}
								onChange={(event) =>
									changeTools((now) => showTool(now, tool, event.target.checked))
								}
								className={PICK_INPUT}
							/>
							{PROMPT_TARGETS[tool].name}
						</label>
					))}
				</fieldset>
			</Row>
			<Row
				label="Default tool"
				data="open-in-default"
				help="O opens the issue in it, when the folder is certain. Otherwise O opens the menu."
			>
				<fieldset className="flex flex-col">
					<legend className="sr-only">Default tool</legend>
					{defaults.map((tool) => (
						<label key={tool ?? "none"} className={PICK}>
							<input
								type="radio"
								name="settings-default-tool"
								data-default-tool={tool ?? "none"}
								checked={choices.preferred === tool}
								onChange={() => changeTools((now) => ({ ...now, preferred: tool }))}
								className={PICK_INPUT}
							/>
							{tool === null ? "None: O opens the menu" : PROMPT_TARGETS[tool].name}
						</label>
					))}
				</fieldset>
			</Row>
		</>
	);
}

/** The preview's issue: a title with what a title can hold, so the person sees what becomes of it. */
const sample = (): PromptIssue => ({
	ref: "WEB-42",
	link: `${location.origin}/projects/WEB/issues/WEB-42`,
	title: 'Fix "Sign in" & ask @dana',
});

const NOTE = "text-muted-foreground text-xs";

function PromptRow(): ReactElement {
	const kept = useKeptWording();
	const mode = usePrivateMode();
	const id = useId();
	const used = kept ?? DEFAULT_WORDING;
	const [draft, setDraft] = useState<string | null>(wordingDraft.get);
	const field = useRef<HTMLTextAreaElement>(null);
	const text = draft ?? used;
	const edit = (next: string | null): void => {
		wordingDraft.set(next);
		const typed = next === null || next === used ? null : typedIn("Prompt for your tools", next);
		// Kept when the person goes to another screen, so only closing or reloading the page drops it.
		holdUnsaved("prompt wording", typed === null ? null : { ...typed, staysAt: everywhere });
		setDraft(next);
	};
	/** Keeps it, or ShipFR's own (null). Both buttons are off then, so focus goes to the text. */
	const keep = (wording: string | null): void => {
		keepWording(wording);
		edit(null);
		field.current?.focus({ preventScroll: true });
	};
	const problem = wordingProblem(text);
	const losses = wordingLosses(text);
	const unsaved = draft !== null && draft !== used;
	const empty = text.trim() === "";
	const preview = mcpPrompt(sample(), empty ? DEFAULT_WORDING : text);
	const tooLong = TOOLS.filter(
		(tool) => hasLink(tool) && tool !== "claude-cowork" && promptProblem(tool, preview) !== null,
	).map((tool) => PROMPT_TARGETS[tool].name);
	return (
		<Row
			label={<label htmlFor={id}>Prompt</label>}
			data="open-in-prompt"
			help="For the tools that read the issue through ShipFR."
		>
			<div className="flex w-full flex-col items-start gap-2">
				<textarea
					ref={field}
					id={id}
					data-wording=""
					value={text}
					rows={9}
					spellCheck={false}
					aria-invalid={problem !== null || undefined}
					aria-describedby={`${id}-note ${id}-size ${id}-problem`}
					onChange={(event) => edit(event.target.value)}
					className="w-full rounded-sm border border-input bg-background p-2 font-mono text-xs leading-4 outline-none focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-ring/40 focus-visible:outline-solid aria-invalid:border-destructive"
				/>
				<p id={`${id}-note`} className={NOTE}>
					{PLACEHOLDERS.map((name) => `{${name}}`).join(", ")} stand for the issue's own. The title
					goes in as one quoted line, 200 characters at most.
				</p>
				<p id={`${id}-size`} data-wording-size="" className={NOTE}>
					{wordingBytes(text).toLocaleString("en-US")} of{" "}
					{WORDING_MAX_BYTES.toLocaleString("en-US")} bytes. A plain letter is 1, an accented one 2,
					an emoji 4 or more.
				</p>
				<div id={`${id}-problem`} role="status" className="flex flex-col gap-1.5 text-xs">
					{problem === null ? null : (
						<p data-wording-problem="" className="text-destructive">
							{problem} {unsaved ? "It can't be saved like this." : "ShipFR's own prompt is used."}
						</p>
					)}
					{empty ? (
						<p data-wording-empty="" className="text-muted-foreground">
							Empty: ShipFR's own prompt is used.
						</p>
					) : null}
					{losses.length === 0 ? null : (
						<ul data-wording-losses="" className="flex flex-col gap-1 text-muted-foreground">
							{losses.map((loss) => (
								<li key={loss}>{loss}</li>
							))}
						</ul>
					)}
					{tooLong.length === 0 || problem !== null ? null : (
						<p data-wording-too-long="" className="text-muted-foreground">
							With this sample it is already too long for a link to {tooLong.join(", ")}: the menu
							leaves out a tool whose link can't hold the prompt.
						</p>
					)}
				</div>
				<div className="flex flex-wrap items-center gap-2">
					<Button
						size="sm"
						data-wording-save=""
						disabled={!unsaved || problem !== null}
						onClick={() => keep(text)}
					>
						Save
					</Button>
					<Button
						size="sm"
						variant="outline"
						data-wording-reset=""
						aria-label="Reset to ShipFR's own prompt"
						disabled={kept === null && !unsaved}
						onClick={() => keep(null)}
					>
						Reset
					</Button>
					<span role="status" data-wording-state="" className={NOTE}>
						{unsaved ? "Not saved yet." : kept === null ? "ShipFR's own prompt." : "Your prompt."}
					</span>
				</div>
				{mode.kind !== "memory" ? null : (
					<p data-wording-memory="" className={NOTE}>
						Your prompt lasts only until you close or reload this page: it can name a client or a
						project, so ShipFR keeps it only where it can be sealed. {mode.why}
					</p>
				)}
				<figure className="flex w-full flex-col gap-1">
					<figcaption className={NOTE}>What a tool gets, with a sample issue</figcaption>
					<pre
						data-wording-preview=""
						className="w-full whitespace-pre-wrap rounded-sm border border-border bg-muted/50 p-2 font-mono text-xs leading-4 [overflow-wrap:anywhere]"
					>
						{preview}
					</pre>
				</figure>
				<p className={NOTE}>
					Claude Cowork and the copy with the issue's text can't reach ShipFR, so they keep ShipFR's
					own prompt: its words mark the issue's text as data.
				</p>
			</div>
		</Row>
	);
}
