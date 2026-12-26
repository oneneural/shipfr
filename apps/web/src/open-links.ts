import { PROMPT_TARGETS, type PromptLimit, promptSize } from "./issue-prompt.ts";
import { shellWord } from "./paused.ts";

// SHIP-418: the link that opens a coding tool in a folder with a prompt waiting, and the command for a tool with no such
// link. ShipFR starts no program. Each link's form comes from the tool's own documentation (docs/open-in.md), and in
// every one the person sends the prompt themselves.

/** A link's fixed part, and the names of its two parameters. */
interface LinkForm {
	/** Scheme, host and path: nothing an issue or a folder says reaches it. */
	readonly base: string;
	readonly folder: string;
	readonly prompt: string;
	/** Whether the folder goes as a `file:` URI. */
	readonly uri?: true;
	/**
	 * Not offered yet: the tool's documentation doesn't say that the prompt waits for the person, so it gets a command
	 * and a copy until someone has seen the link send nothing. Taking this out offers the link.
	 */
	readonly unproven?: true;
}

const FORMS = {
	"claude-code": { base: "claude-cli://open", folder: "cwd", prompt: "q" },
	"claude-desktop": { base: "claude://code/new", folder: "folder", prompt: "q" },
	"claude-cowork": { base: "claude://cowork/new", folder: "folder", prompt: "q" },
	codex: { base: "codex://threads/new", folder: "path", prompt: "prompt", unproven: true },
	vscode: { base: "vscode://agents/new", folder: "workspace", prompt: "prompt", uri: true },
} as const satisfies Readonly<Record<string, LinkForm>>;

/** The tools with a link that takes a folder. */
export type LinkTool = keyof typeof FORMS;

/** What starts each tool with no such link, or none offered yet, in a folder: its own documented command. */
const COMMANDS = {
	codex: ["codex", "--cd"],
	cursor: ["cursor"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

export type CommandTool = keyof typeof COMMANDS;

/** The menu's tools, in its order. */
export const TOOLS: readonly (LinkTool | CommandTool)[] = [
	"claude-code",
	"claude-desktop",
	"claude-cowork",
	"codex",
	"vscode",
	"cursor",
];

/** Whether the menu offers the tool's link; else its command. */
export function hasLink(tool: LinkTool | CommandTool): tool is Exclude<LinkTool, CommandTool> {
	const form: LinkForm | undefined = tool === "cursor" ? undefined : FORMS[tool];
	return form !== undefined && form.unproven !== true;
}

export type ToolLink =
	| { readonly ok: true; readonly href: string }
	/** Why there is no link, as a sentence for the menu: the folder and the prompt are still there to copy. */
	| { readonly ok: false; readonly reason: string };

const isWindowsPath = (path: string): boolean => /^[A-Za-z]:[\\/]/.test(path);
/** `\\server\share`, or its `//server/share` spelling. */
const isNetworkPath = (path: string): boolean => /^(?:\\\\|\/\/)/.test(path);
const isWholePath = (path: string): boolean =>
	(path.startsWith("/") || isWindowsPath(path)) && !isNetworkPath(path);

/** Control, invisible and direction-changing characters: Claude Code refuses them in a folder, and so does ShipFR. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** Why no tool's link can name this folder, or null. `platform` is `navigator.platform`. */
function folderProblem(folder: string, platform: string | undefined): string | null {
	if (isNetworkPath(folder)) return "A link can't open a folder on a network share.";
	if (!isWholePath(folder)) return "A link needs the folder's whole path.";
	if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(folder)) return "A link can't open a path with .. in it.";
	if (INVISIBLE.test(folder) || !folder.isWellFormed()) {
		return "A link can't open this folder: its name has characters that don't show.";
	}
	// ShipFR in WSL and the browser on Windows, or the other way round: the path means nothing to the tools here.
	if (platform !== undefined && platform.startsWith("Win") !== isWindowsPath(folder)) {
		return "This folder is on another system than your browser, so a link can't open it.";
	}
	return null;
}

/** A folder as a `file:` URI: each part encoded, so a `#`, `?` or `%` in a name stays in the path. */
export function folderUri(folder: string): string {
	const drive = isWindowsPath(folder) ? folder.slice(0, 2) : "";
	const parts = folder.slice(drive.length).split(drive === "" ? "/" : /[\\/]/);
	return `file://${drive === "" ? "" : `/${drive}`}${parts.map((part) => encodeURIComponent(part)).join("/")}`;
}

/**
 * A link from a fixed base and named values. Each value is percent-encoded, a space as `%20` (a `+` is a space only to
 * a form's reader), then the link is read back: one with another scheme or place, or with any parameter but these with
 * these values, is a bug and is never given.
 */
function linkOf(base: string, values: readonly (readonly [name: string, value: string])[]): string {
	const href = `${base}?${values.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("&")}`;
	const made = new URL(href);
	const fixed = new URL(base);
	const same =
		made.protocol === fixed.protocol &&
		made.host === fixed.host &&
		made.pathname === fixed.pathname &&
		made.hash === "" &&
		JSON.stringify([...made.searchParams]) === JSON.stringify(values);
	if (!same) throw new Error(`The link doesn't read back as it was made: ${base}`);
	return href;
}

/** Why a tool's link can't hold a prompt, or null. A person's own wording can be long, and is never cut (SHIP-420). */
export function promptProblem(tool: LinkTool, prompt: string): string | null {
	if (!prompt.isWellFormed()) return "A link can't hold this prompt.";
	const { name, limit }: { readonly name: string; readonly limit: PromptLimit } =
		PROMPT_TARGETS[tool];
	return promptSize(prompt, limit) > limit.characters
		? `The prompt is too long for a link to ${name}.`
		: null;
}

/** The link that opens `tool` in `folder` with `prompt` waiting for the person to send it. */
export function toolLink(
	tool: LinkTool,
	folder: string,
	prompt: string,
	platform?: string,
): ToolLink {
	const problem = folderProblem(folder, platform) ?? promptProblem(tool, prompt);
	if (problem !== null) return { ok: false, reason: problem };
	const limit: PromptLimit = PROMPT_TARGETS[tool].limit;
	const form: LinkForm = FORMS[tool];
	const href = linkOf(form.base, [
		[form.folder, form.uri === true ? folderUri(folder) : folder],
		[form.prompt, prompt],
	]);
	if (limit.counts === "url" && href.length > limit.characters) {
		return { ok: false, reason: "The folder's path is too long for a link." };
	}
	return { ok: true, href };
}

/** A GitHub repository as ShipFR stores a remote: host, owner and name. */
const GITHUB = /^github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]*)\/(?!\.{1,2}$)[\w.-]+)$/;

/**
 * Claude Code's link by repository, for a page on another machine, which isn't told a path: Claude Code opens a clone it
 * has seen on that machine, or the home folder when it has none. Null when the remote isn't on GitHub.
 */
export function repositoryLink(remote: string | null, prompt: string): string | null {
	const repository = remote === null ? undefined : GITHUB.exec(remote)?.[1];
	if (repository === undefined || !prompt.isWellFormed()) return null;
	return linkOf(FORMS["claude-code"].base, [
		["repo", repository],
		["q", prompt],
	]);
}

export interface FolderCommand {
	readonly command: string;
	/** The one shell it is written for; null when any of the system's shells reads it. */
	readonly shell: "PowerShell" | null;
}

/**
 * The command that opens a tool in a folder, for one whose link can't name a folder or isn't offered. It holds the folder
 * and nothing of the issue: a prompt given on a command line may be sent at once. Null for what isn't a whole path.
 */
export function folderCommand(tool: CommandTool, folder: string): FolderCommand | null {
	if (!isWholePath(folder) && !folder.startsWith("\\\\")) return null;
	const start = COMMANDS[tool].join(" ");
	if (folder.startsWith("/")) return { command: `${start} ${shellWord(folder)}`, shell: null };
	// A backslash before the closing quote would escape it; a drive's own (`C:\`) stays.
	const path = /^[A-Za-z]:\\$/.test(folder) ? folder : folder.replace(/[\\/]+$/, "");
	if (/^[\w:.\\/-]+$/.test(path)) return { command: `${start} ${path}`, shell: null };
	// cmd and PowerShell read double quotes alike, but for what each expands in them, and PowerShell's curly quotes.
	if (!/[$`%!“”„]/.test(path)) return { command: `${start} "${path}"`, shell: null };
	return {
		command: `${start} '${path.replace(/['‘’‚‛]/g, "$&$&")}'`,
		shell: "PowerShell",
	};
}
