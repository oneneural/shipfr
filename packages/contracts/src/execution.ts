import type { Scope } from "./api.ts";
import type { ClaimHolder, ClaimView } from "./claim.ts";
import type { ControlView } from "./control.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { ProjectRef } from "./issue.ts";
import type { RequestView } from "./request.ts";
import type { SecretAllowance } from "./secrets.ts";

/**
 * Where an execution stands (ADR 0014): `running` and `waiting` while its claim is live; then how it ended, recorded
 * in this machine's runtime store or derived from the claim, or in the file of one it has no record of; `orphaned` when this machine's runtime store has no record of an execution
 * the file doesn't say has ended (started on another machine, or before the store was moved aside).
 */
export type ExecutionState =
	| "running"
	| "waiting"
	| "submitted"
	| "released"
	| "revoked"
	| "expired"
	| "reset"
	| "orphaned";

/** How an execution ended: its file's `outcome`. */
export type ExecutionOutcome = "submitted" | "released" | "revoked" | "expired" | "reset";

export const EXECUTION_OUTCOMES: readonly ExecutionOutcome[] = [
	"submitted",
	"released",
	"revoked",
	"expired",
	"reset",
];

/** The folder of execution files, relative to the project root (ADR 0001 reserved it). */
export const EXECUTIONS_FOLDER = ".shipfr/executions";

/** A control a runner can act on (ADR 0030): a request to cancel an attempt, or to retry it. */
export type ExecutionControl = "cancel" | "retry";

export const EXECUTION_CONTROLS: readonly ExecutionControl[] = ["cancel", "retry"];

/**
 * The program that runs an attempt (ADR 0030): a harness, an orchestrator, or the agent session itself. Written in
 * the execution's frontmatter when it starts and never changed.
 */
export interface ExecutionRunner {
	/** In the form of an agent profile name (`herdr`, `claude-code`). */
	readonly name: string;
	/** Which instance of it (a pane, a worker, a job); null when not given. */
	readonly instance: string | null;
	/** The controls it acts on; a control it doesn't list can't reach it. Empty: it can't be controlled. */
	readonly controls: readonly ExecutionControl[];
}

/** A runner as a start names it; `controls` empty when left out. */
export interface ExecutionRunnerInput {
	readonly name: string;
	readonly instance?: string;
	readonly controls?: readonly ExecutionControl[];
}

/** Every line break a one-line value may not hold: CR, LF, NEL, and the Unicode line and paragraph separators. */
const LINE_BREAK = /[\n\r\u0085\u2028\u2029]/;

/** Whether a value is one line with something on it: the rule core applies to every one-line field, here shared. */
export function isSingleLine(value: string): boolean {
	return value.trim() !== "" && !LINE_BREAK.test(value);
}

/**
 * The controls a runner acts on, as one comma-separated text (ADR 0030): `none`, or nothing, for none; else each a
 * known control. The flag `--controls` and `SHIPFR_RUNNER_CONTROLS` read it the same way. Null when a word is
 * neither, or `none` comes with a control.
 */
export function parseControls(text: string): ExecutionControl[] | null {
	const words = text
		.split(",")
		.map((word) => word.trim())
		.filter((word) => word !== "");
	if (words.length === 1 && words[0] === "none") return [];
	const controls: ExecutionControl[] = [];
	for (const word of words) {
		if (!(EXECUTION_CONTROLS as readonly string[]).includes(word)) return null;
		if (!controls.includes(word as ExecutionControl)) controls.push(word as ExecutionControl);
	}
	return controls;
}

/** The runner the environment names, or why it can't be used: the message names the variable. */
export type RunnerFromEnvironment =
	| { readonly ok: true; readonly runner: ExecutionRunnerInput | null }
	| { readonly ok: false; readonly message: string };

/**
 * The runner a harness names in the agent's environment (ADR 0030): `SHIPFR_RUNNER`, with `SHIPFR_RUNNER_INSTANCE`
 * and `SHIPFR_RUNNER_CONTROLS` (`parseControls`). No runner without `SHIPFR_RUNNER`. Each value is checked by the
 * rule the start applies, so every surface that reads the environment refuses the same values, naming the variable.
 */
export function runnerFromEnvironment(
	env: Readonly<Record<string, string | undefined>>,
): RunnerFromEnvironment {
	const name = env.SHIPFR_RUNNER?.trim();
	if (name === undefined || name === "") return { ok: true, runner: null };
	if (!EXECUTION_RUNNER_NAME.test(name)) {
		return {
			ok: false,
			message: `SHIPFR_RUNNER is ${JSON.stringify(name)}, not a runner name: a lowercase letter, then up to ${EXECUTION_RUNNER_NAME_MAX - 1} lowercase letters, digits and hyphens, such as herdr.`,
		};
	}
	const instance = env.SHIPFR_RUNNER_INSTANCE?.trim();
	if (
		instance !== undefined &&
		instance !== "" &&
		(!isSingleLine(instance) || instance.length > EXECUTION_RUNNER_INSTANCE_MAX)
	) {
		return {
			ok: false,
			message: `SHIPFR_RUNNER_INSTANCE is one line of at most ${EXECUTION_RUNNER_INSTANCE_MAX} characters.`,
		};
	}
	const controls = parseControls(env.SHIPFR_RUNNER_CONTROLS ?? "");
	if (controls === null) {
		return {
			ok: false,
			message: `SHIPFR_RUNNER_CONTROLS is ${JSON.stringify(env.SHIPFR_RUNNER_CONTROLS)}: give ${EXECUTION_CONTROLS.join(", ")} or none, comma-separated.`,
		};
	}
	return {
		ok: true,
		runner: {
			name,
			...(instance === undefined || instance === "" ? {} : { instance }),
			controls,
		},
	};
}

/** At most this many characters in a runner's `name`, which has the form of a profile name. */
export const EXECUTION_RUNNER_NAME_MAX = 64;

/** A runner's name (ADR 0030): a lowercase letter, then lowercase letters, digits and `-`, at most 64 in all. */
export const EXECUTION_RUNNER_NAME = /^[a-z][a-z0-9-]{0,63}$/;

/** At most this many characters in a runner's `instance`. */
export const EXECUTION_RUNNER_INSTANCE_MAX = 100;

/**
 * How an attempt is kept apart from other work (ADR 0030). Read from Git: `shared` (the repository's bound checkout
 * itself), `worktree` (another work tree of a bound repository), `clone` (another clone, known by its remote). Only
 * told: `container`, `vm`, `remote`.
 */
export type ExecutionIsolation = "shared" | "worktree" | "clone" | "container" | "vm" | "remote";

export const EXECUTION_ISOLATIONS: readonly ExecutionIsolation[] = [
	"shared",
	"worktree",
	"clone",
	"container",
	"vm",
	"remote",
];

/** The isolations only a runner can tell: Git can't see them. */
export const TOLD_ISOLATIONS: readonly ExecutionIsolation[] = ["container", "vm", "remote"];

/**
 * Where an attempt works (ADR 0030): a `## Workspace <n>` entry of its file. The latest one is the attempt's place.
 * Never a machine path: the worktree is Git's name for it.
 */
export interface ExecutionWorkspace {
	/** The entry's number. */
	readonly n: number | null;
	readonly at: string | null;
	/** A key of the descriptor's `repositories`; null when none matched. */
	readonly repository: string | null;
	readonly branch: string | null;
	/** The branch's commit when recorded. */
	readonly head: string | null;
	/** What `paths` were compared with. */
	readonly base: string | null;
	/** `main` for a repository's main work tree, else Git's name for the linked worktree. */
	readonly worktree: string | null;
	/** As written; null when unknown. */
	readonly isolation: string | null;
	/** `checkout`: read from Git; `told`: given by the runner or agent. */
	readonly source: string | null;
	/** Changed paths since the base, relative to the repository's root. */
	readonly paths: readonly string[];
	/** How many changed paths were left out past `EXECUTION_WORKSPACE_PATHS_MAX`. */
	readonly paths_truncated: number;
}

/**
 * Where an attempt works, as every surface says it (ADR 0030): "on <branch> in worktree <name> of <repository>
 * (<isolation>)", each part only when known, the isolation bare when it is the only one; "-" when nothing is.
 */
export function workspaceText(workspace: ExecutionWorkspace): string {
	const words = [
		...(workspace.branch === null ? [] : [`on ${workspace.branch}`]),
		...(workspace.worktree === null ? [] : [`in worktree ${workspace.worktree}`]),
		...(workspace.repository === null ? [] : [`of ${workspace.repository}`]),
	];
	// The isolation in brackets after the rest, or alone when it is all that is known (a told container).
	if (workspace.isolation !== null) {
		words.push(words.length === 0 ? workspace.isolation : `(${workspace.isolation})`);
	}
	return words.length === 0 ? "-" : words.join(" ");
}

/** What runs an attempt, as every surface says it (ADR 0030): "herdr pane-3, acts on cancel and retry". */
export function runnerText(runner: ExecutionRunner): string {
	const name = runner.instance === null ? runner.name : `${runner.name} ${runner.instance}`;
	if (runner.controls.length === 0) return name;
	return `${name}, acts on ${runner.controls.join(" and ")}`;
}

/**
 * A post's workspace (ADR 0030): with `checkout` the caller's folder (or `folder`) is read and a Workspace entry goes
 * before the posted one; a told `workspace` is written as told.
 */
export interface ExecutionPostPlace extends ExecutionPlaceInput {
	readonly checkout?: boolean;
}

/** At most this many changed paths in one Workspace entry, as for a Git link (ADR 0028). */
export const EXECUTION_WORKSPACE_PATHS_MAX = 500;

/** A workspace as a runner or agent tells it, for a place ShipFR can't read (a container, a remote sandbox). */
export interface ExecutionWorkspaceInput {
	readonly repository?: string;
	readonly branch?: string;
	readonly worktree?: string;
	readonly isolation?: ExecutionIsolation;
	readonly paths?: readonly string[];
}

/**
 * Where a start or a post reads or takes the attempt's workspace (ADR 0030). A start reads its folder's checkout
 * unless a workspace is told; a post reads it only with `checkout`.
 */
export interface ExecutionPlaceInput {
	/** The workspace as told; then nothing is read from Git. */
	readonly workspace?: ExecutionWorkspaceInput;
	/** An absolute folder on this machine to read the checkout in, instead of the caller's own (MCP: where the agent works). Never written. */
	readonly folder?: string;
}

/**
 * What a start may add to the attempt it opens (ADR 0030, SHIP-335.3), written in its frontmatter and never changed.
 */
export interface ExecutionDispatchInput {
	/**
	 * Names the attempt for good, per project: a start with a key an attempt already has returns that attempt, in any
	 * state, and starts nothing (`dispatched: true`). 1 to `DISPATCH_KEY_MAX` characters of `A-Z a-z 0-9 . _ : / -`.
	 */
	readonly dispatch_key?: string;
	/** The attempt this one retries, by ID (`ATL-44-e1`): an execution of the same issue. */
	readonly retry_of?: string;
}

/** At most this many characters in a dispatch key. */
export const DISPATCH_KEY_MAX = 200;

/** A dispatch key's form (ADR 0030): 1 to 200 characters of `A-Z a-z 0-9 . _ : / -`. */
export const DISPATCH_KEY = /^[A-Za-z0-9._:/-]{1,200}$/;

/** An execution as lists show it: its frontmatter, its state now, and no entry text. */
/**
 * What happened to the file of an attempt started on this machine (ADR 0014): `missing` (no file holds it, as after a
 * `git pull` removed it) or `altered` (a file has its name, but can't be read as that attempt).
 */
export type ExecutionFileProblem = "missing" | "altered";

export interface ExecutionSummary {
	/** The execution's UID; null when its file has no valid one. */
	readonly uid: string | null;
	/** `<issue id>-e<n>` (`ATL-44-e1`); from the file name when the frontmatter has no valid one. */
	readonly id: string;
	/** Relative to the project root. */
	readonly file: string;
	/** The issue it is an attempt at; `id` is null when no issue of the project has that UID now. */
	readonly issue: { readonly uid: string | null; readonly id: string | null };
	readonly agent: string | null;
	readonly actor: string | null;
	readonly via: string | null;
	/** The MCP session holding it now (a resume moves it, ADR 0014), else the one that started it; null for the CLI. */
	readonly session: string | null;
	/** The claim generation it started under. */
	readonly generation: number | null;
	readonly started_at: string | null;
	/** When it ended, by this machine's record: null while it runs, whatever its file says, and when it isn't known. */
	readonly ended_at: string | null;
	readonly state: ExecutionState;
	/** The later of the last entry's `At` and the holding session's last call on the issue; null when neither. */
	readonly last_update: string | null;
	/** How many entries it has. */
	readonly entries: number;
	/** The newest progress report's `Phase`; null when none gave one. */
	readonly phase: string | null;
	/** The newest progress report, handoff or submit, its text plain and short; null before the first. */
	readonly latest: ExecutionLatest | null;
	/** While it waits: the question it waits on (the last entry's `Blocker` or `Open input`), plain and short. */
	readonly blocker: string | null;
	/** The runner its frontmatter names (ADR 0030); null without one. */
	readonly runner: ExecutionRunner | null;
	/** Its latest Workspace entry (ADR 0030); null before the first. */
	readonly workspace: ExecutionWorkspace | null;
	/** The dispatch key its frontmatter names (ADR 0030); null without one. */
	readonly dispatch_key: string | null;
	/** The attempt it retries, by ID, as its frontmatter names it (ADR 0030); null without one. */
	readonly retry_of: string | null;
	/**
	 * The absolute path of the work tree this machine last read its place from (ADR 0030): from the runtime store,
	 * never a file; null when told, never read, or started on another machine.
	 */
	readonly worktree_path: string | null;
	/**
	 * The folder of `worktree_path` to start in: the binding's `path_base`, or the project's own folder in its repository;
	 * null when it isn't on the disk now, the disk doesn't say in time, or the work tree is in no repository of the
	 * project (SHIP-418). Only on the live rows of `listExecutions` for one issue: a longer list looks at no folder.
	 */
	readonly work_folder?: string | null;
	/** The other live attempts it overlaps (ADR 0030), derived on read; empty for an ended one. Advisory only. */
	readonly overlaps: readonly ExecutionOverlap[];
	/** The SHA-256 of the file's bytes; empty when no file holds it (`missing`). */
	readonly revision: string;
	/**
	 * Only when its file is gone or altered: the attempt is shown from this machine's record, without its entries, and
	 * with a warning (`execution.missing`) while it runs.
	 */
	readonly missing?: ExecutionFileProblem;
	/** The file's problems (ADR 0001's and ADR 0014's diagnostics); an error makes it invalid, never written. */
	readonly diagnostics: readonly Diagnostic[];
}

/**
 * Where the work is, for lists (SHIP-314.1): the newest entry that says so, its text as plain text on one line, cut
 * at a word to at most `EXECUTION_SUMMARY_CHARS` characters with `…`.
 */
export interface ExecutionLatest {
	readonly kind: "progress" | "handoff" | "submitted";
	/** The number after Progress or Handoff; null for Submitted. */
	readonly n: number | null;
	/** Its `At` fact; null when missing. */
	readonly at: string | null;
	readonly text: string;
}

/** At most this many characters in a summary's `latest.text` and `blocker`, the `…` aside. */
export const EXECUTION_SUMMARY_CHARS = 280;

/** An issue's live execution, as `issue show` gives it. */
export interface ExecutionView {
	readonly uid: string;
	readonly id: string;
	readonly state: "running" | "waiting";
	readonly agent: string | null;
	readonly actor: string;
	readonly session: string | null;
	readonly last_update: string;
	/** The runner (ADR 0030); null without one. */
	readonly runner: ExecutionRunner | null;
	/** Where it works: its latest Workspace entry (ADR 0030); null before the first. */
	readonly workspace: ExecutionWorkspace | null;
	/** The other live attempts it overlaps (ADR 0030). */
	readonly overlaps: readonly ExecutionOverlap[];
	/** Only when its file is gone or altered, as in a summary. */
	readonly missing?: ExecutionFileProblem;
}

/** At most this many shared paths are named in an overlap; `count` counts them all. */
export const EXECUTION_OVERLAP_PATHS_MAX = 20;

/**
 * Another live attempt this one overlaps (ADR 0030), derived on read and never stored. `overlap`: the same project
 * and repository, sharing a known path (its latest Workspace paths, its latest Handoff's Files, and its issue's Git
 * link paths for its branch). `shared_worktree`: the same work tree on this machine, whatever the paths. Overlap never
 * says work is free of conflicts.
 */
export interface ExecutionOverlap {
	readonly kind: "overlap" | "shared_worktree";
	/** The other attempt. */
	readonly execution: { readonly uid: string; readonly id: string };
	readonly issue: { readonly uid: string | null; readonly id: string | null };
	/** The shared paths, sorted, the first `EXECUTION_OVERLAP_PATHS_MAX`. */
	readonly paths: readonly string[];
	/** How many paths they share. */
	readonly count: number;
}

/** How an overlap reads: "shares src/auth.ts and 2 more paths with ATL-43-e1 (ATL-43)". */
export function overlapText(overlap: ExecutionOverlap): string {
	const other = `${overlap.execution.id}${overlap.issue.id === null ? "" : ` (${overlap.issue.id})`}`;
	const shared =
		overlap.count === 0
			? ""
			: `${overlap.paths[0]}${overlap.count > 1 ? ` and ${overlap.count - 1} more path${overlap.count === 2 ? "" : "s"}` : ""}`;
	if (overlap.kind === "shared_worktree") {
		return `works in the same worktree as ${other}${shared === "" ? "" : `, sharing ${shared}`}`;
	}
	return `shares ${shared} with ${other}`;
}

/** One entry as read: its kind and number, the facts, the text and the fields, as written. */
export interface ExecutionEntry {
	readonly kind: "progress" | "handoff" | "workspace" | "resumed" | "submitted" | "ended";
	/** The number after Progress, Handoff, Workspace or Resumed; null for Submitted and Ended. */
	readonly n: number | null;
	/** The `At` fact; null when it is missing. */
	readonly at: string | null;
	/** Each `- Label: value` line, by label, in file order. */
	readonly facts: Readonly<Record<string, string>>;
	readonly text: string;
	/** Each level-3 field, by name, in file order. */
	readonly fields: Readonly<Record<string, string>>;
	/**
	 * True on a `submitted` or `ended` entry that isn't how the execution ended by this machine's record (ADR 0014), as
	 * one that came with a `git pull`: only the file says it. Absent on every other entry, and without a record here.
	 */
	readonly unrecorded?: true;
}

/** An execution a claim call opened, returned as it was, or ended (ADR 0014). */
export interface ExecutionChange {
	/**
	 * `started`: opened now; `unchanged`: the caller's live one, or the attempt the dispatch key names (`dispatched`);
	 * `ended`: a release or revoke ended it.
	 */
	readonly change: "started" | "unchanged" | "ended";
	/** The attempt the start's dispatch key already names, returned in any state with nothing written (ADR 0030). */
	readonly dispatched?: true;
	readonly execution: ExecutionSummary;
}

/** Starts work: claims the issue (or renews the caller's live claim) and opens an execution under it. */
export interface StartExecutionInput
	extends ExecutionPlaceInput,
		ExecutionDispatchInput,
		SecretAllowance {
	readonly scope: Scope;
	/** The issue: a readable ID (`ATL-42`, any case) or a UID. */
	readonly ref: string;
	readonly holder: ClaimHolder;
	/** How long the lease lasts from now: 1 to 1440 minutes; 60 when left out. */
	readonly lease_minutes?: number;
	/** The runner of the attempt (ADR 0030), written in its frontmatter; none when left out. */
	readonly runner?: ExecutionRunnerInput;
	/**
	 * A key that makes the call safe to send again: a second call with the same key and input returns the first call's
	 * claim and execution; with other input it fails with `conflict.idempotency_reused`.
	 */
	readonly idempotency_key?: string;
}

/** What `execution start` (and a claim with `start`) did. */
export interface ExecutionStart {
	readonly project: ProjectRef;
	readonly issue: {
		readonly uid: string;
		readonly id: string | null;
		readonly title: string | null;
		/** Relative to the project root. */
		readonly file: string;
	};
	/**
	 * `started`: a new execution; `unchanged`: the caller's live one, returned as it is, or the attempt the dispatch
	 * key names (`dispatched`).
	 */
	readonly change: "started" | "unchanged";
	/** The attempt the dispatch key already names, returned in any state with nothing claimed or written (ADR 0030). */
	readonly dispatched?: true;
	/** The caller's claim now; null only for a dispatched attempt whose issue the caller holds no live claim on. */
	readonly claim: ClaimView | null;
	readonly execution: ExecutionSummary;
}

export interface ListExecutionsInput {
	readonly scope: Scope;
	/** Only this issue's executions: a readable ID or a UID. */
	readonly issue?: string;
	/** Only executions started under this profile. */
	readonly agent?: string;
	/** True: only running or waiting ones; false: only the others. */
	readonly live?: boolean;
	/** 1 to `EXECUTION_LIST_MAX` rows; `EXECUTION_LIST_DEFAULT` when left out. */
	readonly limit?: number;
	readonly cursor?: string;
}

export const EXECUTION_LIST_DEFAULT = 20;
export const EXECUTION_LIST_MAX = 100;

/** A project's executions, newest first. */
export interface ExecutionList {
	readonly project: ProjectRef;
	readonly executions: readonly ExecutionSummary[];
	/** How many executions match the filters. */
	readonly total: number;
	readonly next_cursor: string | null;
}

export interface ShowExecutionInput {
	readonly scope: Scope;
	/**
	 * The execution's ID (`ATL-44-e1`, any case) or UID; or an issue (readable ID or UID): then its live execution, else
	 * its latest one.
	 */
	readonly ref: string;
	/** Entries per page, newest first: 1 to `EXECUTION_ENTRIES_MAX`; `EXECUTION_ENTRIES_DEFAULT` when left out. */
	readonly limit?: number;
	readonly cursor?: string;
}

export const EXECUTION_ENTRIES_DEFAULT = 10;
export const EXECUTION_ENTRIES_MAX = 50;

/** One execution: its summary, the last handoff in full, and a page of its entries, newest first. */
export interface ExecutionShow {
	readonly project: ProjectRef;
	readonly execution: ExecutionSummary;
	/** Text before the first entry, kept and meaning nothing; empty when there is none. */
	readonly preamble: string;
	readonly last_handoff: ExecutionEntry | null;
	readonly entries: readonly ExecutionEntry[];
	readonly next_cursor: string | null;
	/**
	 * The attempts chain it belongs to (ADR 0030): its issue's executions joined to it by `retry_of`, itself included,
	 * oldest first. Just itself when nothing retries it and it retries nothing.
	 */
	readonly attempts: readonly ExecutionAttempt[];
	/**
	 * Its issue's requests to people (ADR 0029), newest first: every pending one, and those resolved since this
	 * execution started, with their answers. Absent from a service older than v0.12, and when `.shipfr/requests/` can't
	 * be read (with a `requests.unreadable` warning).
	 */
	readonly requests?: readonly RequestView[];
	/**
	 * Its controls (ADR 0030), newest first, with their states and acknowledgements. Absent when none names it, and
	 * from a service older than v0.12.
	 */
	readonly controls?: readonly ControlView[];
}

/** One attempt of a chain (ADR 0030). */
export interface ExecutionAttempt {
	readonly id: string;
	readonly state: ExecutionState;
	readonly started_at: string | null;
	readonly ended_at: string | null;
	/** The attempt it retries, by ID; null for the first. */
	readonly retry_of: string | null;
}

/**
 * Resumes an execution in a new session after a restart (ADR 0014, the reconnect handle): the caller takes its claim
 * at the next generation, so the session that held it before is fenced out.
 */
export interface ResumeExecutionInput extends SecretAllowance {
	readonly scope: Scope;
	/** The handle: the execution's ID (`ATL-44-e1`, any case) or UID. Not a secret. */
	readonly ref: string;
	/** The new session: its own token (never shown), actor, `via`, and the profile and session ID it runs under. */
	readonly holder: ClaimHolder;
}

/** What `execution resume` did: execution_show's answer, with the claim the caller holds now. */
export interface ExecutionResume extends ExecutionShow {
	/** `resumed`: the claim moved to the caller at the next generation; `unchanged`: the caller already held it. */
	readonly change: "resumed" | "unchanged";
	readonly issue: {
		readonly uid: string;
		readonly id: string | null;
		readonly title: string | null;
		/** Relative to the project root. */
		readonly file: string;
	};
	/** The caller's claim now. */
	readonly claim: ClaimView;
}

/** At most this many characters in a fact (`Phase`, `Branch`, `Revision`) of an entry an agent posts (ADR 0014). */
export const EXECUTION_FACT_MAX = 200;
/** At most this many characters in one item of a list field (`Links`, `Files`, `Checks run`). */
export const EXECUTION_ITEM_MAX = 500;
/** At most this many items in one list field. */
export const EXECUTION_ITEMS_MAX = 100;
/** At most this many bytes of UTF-8 in one entry's facts, text and fields together. */
export const EXECUTION_ENTRY_MAX_BYTES = 64 * 1024;

/**
 * Posts a progress report on the caller's live execution (ADR 0014): `## Progress <n>`. Needs the caller's live claim
 * on the issue, renews its lease, and opens an execution first when none is live under it. Give the summary as
 * `summary`, or `body`: Markdown in the entry's own shape (the summary, then `### Links` and `### Blocker`).
 */
export interface PostProgressInput extends ExecutionPostPlace, SecretAllowance {
	readonly scope: Scope;
	/** The execution's ID (`ATL-44-e1`, any case) or UID; or an issue (readable ID or UID), for its live execution. */
	readonly ref: string;
	readonly holder: ClaimHolder;
	/** What stage the work is at (`plan`, `build`, `test`): one line. */
	readonly phase?: string;
	/** What happened: Markdown, required unless `body` carries it. */
	readonly summary?: string;
	/** URLs, issue IDs or paths relative to the project root, one line each. */
	readonly links?: readonly string[];
	/** A question or obstacle the agent waits on: Markdown. The execution is then `waiting`. */
	readonly blocker?: string;
	/** The summary and fields in the entry's own shape, in place of `summary`, `links` and `blocker`. */
	readonly body?: string;
	/** A resend with the same key and input returns the first call's answer and appends nothing more. */
	readonly idempotency_key?: string;
}

/**
 * Posts a handoff on the caller's live execution (ADR 0014): `## Handoff <n>`, what the next session needs. As for
 * progress, it needs the live claim, renews it, and opens an execution when none is live. `done`, `remaining` and
 * `next_step` are required. Give the parts as fields, or `body`: Markdown in the entry's own shape (the summary, then
 * `### Done`, `### Remaining`, `### Files`, `### Decisions`, `### Checks run`, `### Problems`, `### Next step` and
 * `### Open input`).
 */
export interface PostHandoffInput extends ExecutionPostPlace, SecretAllowance {
	readonly scope: Scope;
	/** The execution's ID or UID, or an issue, as for progress. */
	readonly ref: string;
	readonly holder: ClaimHolder;
	/** The branch the work is on: one line. */
	readonly branch?: string;
	/** The source revision it reached (a commit): one line. */
	readonly revision?: string;
	/** Why it hands off, or anything else: Markdown, optional. */
	readonly summary?: string;
	readonly done?: string;
	readonly remaining?: string;
	/** Paths relative to the project root, one line each. */
	readonly files?: readonly string[];
	readonly decisions?: string;
	/** Checks run and their results, one line each; self-reported. */
	readonly checks_run?: readonly string[];
	readonly problems?: string;
	readonly next_step?: string;
	/** A question the next session or a person must answer. The execution is then `waiting`. */
	readonly open_input?: string;
	/** The summary and fields in the entry's own shape, in place of the Markdown fields above. */
	readonly body?: string;
	readonly idempotency_key?: string;
}

/** What a progress report or a handoff did. */
export interface ExecutionPost {
	readonly project: ProjectRef;
	readonly issue: {
		readonly uid: string;
		readonly id: string | null;
		readonly title: string | null;
		/** Relative to the project root. */
		readonly file: string;
	};
	/** True when no execution was live under the claim, so this call opened one first (ADR 0014, call 9). */
	readonly opened: boolean;
	/** The caller's claim, its lease renewed. */
	readonly claim: ClaimView;
	/** The execution after the entry. */
	readonly execution: ExecutionSummary;
	/** The entry as written. */
	readonly entry: ExecutionEntry;
}

/**
 * Submits an issue for review (ADR 0014, SHIP-93): the agent's last step. Under the caller's live claim, in every
 * workflow, it moves the issue to a state of the `review` category by the workflow's rule (ADR 0012: the transition and
 * the target's gates), then records the summary and the changed source revision on the execution, which ends as
 * `submitted`, and releases the claim unless `keep_claim`. Give the summary as `summary`, or `body` (Markdown).
 */
export interface SubmitIssueInput extends Pick<ExecutionPlaceInput, "folder">, SecretAllowance {
	readonly scope: Scope;
	/** The issue: a readable ID (`ATL-42`, any case) or a UID. */
	readonly ref: string;
	readonly holder: ClaimHolder;
	/** What was done, for the reviewer: Markdown without headings of level 1 to 3. Required unless `body` gives it. */
	readonly summary?: string;
	/** The summary read from a file or standard input; the same as `summary`, which it replaces. */
	readonly body?: string;
	/** The changed source revision: a commit, a tag, or whatever names the change. One line; a warning without it. */
	readonly revision?: string;
	/** The branch the change is on: one line. */
	readonly branch?: string;
	/** The state to submit to, by slug or label: one of the `review` category. Left out: the first one the issue may move to. */
	readonly to?: string;
	/** Keeps the claim for review fixes; later work under it opens a new execution. */
	readonly keep_claim?: boolean;
	/** Only checks: the same answer or refusal, and nothing written. Not with `idempotency_key`. */
	readonly check?: boolean;
	/** The issue's revision as last read; a stale one is `conflict.stale_revision` and nothing is written. */
	readonly expected_revision?: string;
	/** A resend with the same key and input returns the first call's answer. */
	readonly idempotency_key?: string;
}

/** What a submit for review did (or, with `check`, would do). */
export interface IssueSubmit {
	readonly project: ProjectRef;
	readonly issue: {
		readonly uid: string;
		readonly id: string | null;
		readonly title: string | null;
		/** Relative to the project root. */
		readonly file: string;
		/** Its state's slug now (with `check`, still the one it had). */
		readonly status: string;
	};
	/** The move to review; null when the issue was in that state already (a resend after the move landed). */
	readonly move: { readonly from: string; readonly to: string } | null;
	/** True when only checked: the submit would be allowed, and nothing was written. */
	readonly check: boolean;
	/** True when no execution was live under the claim, so this call opened one first (ADR 0014, call 9). */
	readonly opened: boolean;
	/** The execution after its `Submitted` entry, ended as `submitted`; null with `check`. */
	readonly execution: ExecutionSummary | null;
	/** The `Submitted` entry as written; null with `check`. */
	readonly entry: ExecutionEntry | null;
	/** The caller's claim when kept (`keep_claim`, or with `check`); null once released. */
	readonly claim: ClaimView | null;
	/** The issue's revision before the submit. */
	readonly previous_revision: string;
	/** The issue's revision after it. */
	readonly revision: string;
}
