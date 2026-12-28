import type {
	BackupLink,
	CheckHealthInput,
	Diagnostic,
	DiagnosticsDataFile,
	DocLink,
	ForkedFrom,
	HealthCheck,
	HealthCheckName,
	HealthCode,
	HealthGroup,
	HealthProject,
	HealthReport,
	HealthStatus,
	Outcome,
	ProjectDetail,
	Scope,
	ServiceStatus,
} from "@shipfr/contracts";
import { API_VERSION, REVIEWS_FOLDER } from "@shipfr/contracts";
import { parseSource, reviewSealMessage } from "@shipfr/markdown";
import { planContent } from "./export-archive.ts";
import { homeProjects, locateHome } from "./home.ts";
import { indexStatus } from "./index-admin.ts";
import { documentBytes } from "./limits.ts";
import { auditLinks } from "./link-audit.ts";
import { LINK_OUT_WAYS_ON, saysLinkOut } from "./link-out.ts";
import { listDocLinks } from "./link-problems.ts";
import { failure, success } from "./outcome.ts";
import { pathsOf } from "./paths.ts";
import { folderProject } from "./placement.ts";
import {
	type ContentReader,
	type DiagnosticsPorts,
	type FolderUnreadable,
	type GitReader,
	type HealthFolder,
	type HealthJournal,
	type HealthPorts,
	type IssueFolderRead,
	type MachinePaths,
	type McpClientRead,
	type McpClientsAsk,
	PortFailure,
	type Ports,
	type RegistryReader,
	type RegistrySnapshot,
	type SealSubject,
	type SearchIndex,
	type ShipfrOnPath,
	type SourceRead,
} from "./ports.ts";
import { DESCRIPTOR_FILE, markDuplicateKeys, viewProject } from "./project-view.ts";
import { bindingsNow } from "./repositories.ts";
import { resolveProject } from "./scope.ts";
import { serviceFit } from "./service-fit.ts";
import { type FixShell, shellWord } from "./shell-words.ts";
import { upgradeNote } from "./upgrade.ts";
import { readWarnings } from "./worktree.ts";

// `shipfr doctor` (ADR 0034, SHIP-357.5): every check of ADR 0034's table, each with its status, code and fix, from
// reads only. It writes no file, starts or stops no service, rebuilds no index, settles no journal and removes no stale
// file: reads never write (SHIP-45).

/** The oldest Node the installed package runs on, and the oldest after Node 25, which it doesn't (ADR 0002). */
const NODE_MIN = "24.16.0";
const NODE_MIN_NEXT = "26.1.0";
/** The Nodes the installed package runs on: its `engines.node`, which a test in apps/shipfr holds this to. */
export const NODE_RANGE = `^${NODE_MIN} || >=${NODE_MIN_NEXT}`;
/** The same in words, as the entry's own line says them. */
export const NODE_WORDS = `Node 24 (${NODE_MIN} or later) or Node ${NODE_MIN_NEXT} or later`;

/** How many of a check's items (links, files) its details list; the count says how many there are. */
const DETAILS_MAX = 20;

export interface HealthDeps {
	readonly health: HealthPorts;
	readonly diagnostics: DiagnosticsPorts;
	readonly content: ContentReader;
	readonly registry: RegistryReader;
	readonly git: GitReader;
	readonly home: Ports["home"];
	readonly index: SearchIndex;
	readonly upgrade?: Ports["upgrade"];
	/** ShipFR's live credentials: the descriptor's view warns of them, as `project show`'s does. */
	readonly credentials: readonly string[];
}

/** The report, or `invalid_input` and the scope's errors when the input names no project it can check. */
export async function checkHealth(
	deps: HealthDeps,
	input: CheckHealthInput,
): Promise<Outcome<HealthReport>> {
	const checked = checkInput(input);
	if (!checked.ok) return checked;
	const { scope, all, links } = checked.value;
	const checks: HealthCheck[] = [];

	// The registry first: the projects come from it, and an invalid one is the `registry` check's finding.
	let snapshot: RegistrySnapshot | null = null;
	let registryError: PortFailure | null = null;
	try {
		snapshot = await deps.registry.read();
	} catch (error) {
		if (!(error instanceof PortFailure)) throw error;
		registryError = error;
	}
	// Without a registry no project can be found or read (every file read takes its limits from config.json): the
	// `registry` check says why, and no project is checked.
	const registered = snapshot === null ? [] : await loadAll(deps, snapshot);
	const chosen =
		registryError === null
			? await chooseProjects(deps, registered, scope, all)
			: success({ projects: [], here: null });
	if (!chosen.ok) return chosen;
	const { projects, here } = chosen.value;

	// Each check catches its own failure (`guard`): a read that throws makes it `skipped`, never the whole report.
	checks.push(
		...(await guard("install", ["node", "path", "mcp"], {}, "The install", () =>
			installChecks(deps, scope.cwd, here),
		)),
	);
	checks.push(
		...(await guard("data", ["folder", "registry", "stores"], {}, "The data folder", () =>
			dataChecks(
				deps,
				snapshot,
				registryError,
				registered.filter((p) => p.state === "invalid" && !projects.some((c) => c.path === p.path)),
			),
		)),
	);
	checks.push(
		...(await guard("service", ["service"], {}, "The service", () => serviceCheck(deps))),
	);
	const journal: HealthJournal = await deps.health.readJournal().catch((error: unknown) => ({
		kind: "unreadable" as const,
		message: messageOf(error),
	}));
	const known = new Set(registered.map((p) => p.uid));
	for (const project of projects) {
		checks.push(...(await projectChecks(deps, project, journal, known)));
	}
	for (const project of projects) {
		checks.push(
			...(await guard(
				"links",
				links ? ["documents", "records"] : ["documents"],
				{ project: projectOf(project) },
				`${shown(project)}'s links`,
				() => linkChecks(deps, project, links),
			)),
		);
	}
	checks.push(
		...(await guard("index", ["index"], {}, "The search index", () => indexChecks(deps, projects))),
	);

	return success({
		checks,
		summary: {
			ok: count(checks, "ok"),
			warn: count(checks, "warn"),
			fail: count(checks, "fail"),
			skipped: count(checks, "skipped"),
		},
		projects: projects.map(projectOf),
		ran_in: deps.health.ranIn,
	});
}

/** The input checked: a scope with a folder, `all` and `links` true or false, never `all` with `--project`. */
function checkInput(input: unknown): Outcome<{
	readonly scope: Scope;
	readonly all: boolean;
	readonly links: boolean;
}> {
	const value = (typeof input === "object" && input !== null ? input : {}) as Record<
		string,
		unknown
	>;
	const scope = value.scope as Scope | undefined;
	if (typeof scope !== "object" || scope === null || typeof scope.cwd !== "string") {
		return failure("invalid_input", "checkHealth needs a scope with the folder it runs in.", {
			details: { field: "scope" },
		});
	}
	for (const field of ["all", "links"] as const) {
		if (value[field] !== undefined && typeof value[field] !== "boolean") {
			return failure("invalid_input", `${field} must be true or false.`, { details: { field } });
		}
	}
	if (value.all === true && scope.project !== undefined) {
		return failure("invalid_input", "Check one project or all of them: --all takes no --project.", {
			details: { field: "all" },
		});
	}
	return success({ scope, all: value.all === true, links: value.links === true });
}

/** Every registered project as `project show` reads it, by key, then path. */
async function loadAll(deps: HealthDeps, snapshot: RegistrySnapshot): Promise<ProjectDetail[]> {
	const projects = await Promise.all(
		snapshot.entries.map((entry) => viewProject(deps.content, entry, false, deps.credentials)),
	);
	return markDuplicateKeys(projects).sort(
		(a, b) =>
			(a.key ?? "\u{10FFFF}").localeCompare(b.key ?? "\u{10FFFF}", "en") ||
			a.path.localeCompare(b.path, "en"),
	);
}

/** Where `install/mcp` looks for Claude Code's entries: the project the folder resolves to, and how. */
type Here = McpClientsAsk["project"];

/**
 * The projects to check: the one `--project` names (its error when it names none), or the one the folder is in; every
 * registered project with `all`, or when the folder is in none, or resolves to none (a copy, say: `copies` finds it).
 */
async function chooseProjects(
	deps: HealthDeps,
	registered: readonly ProjectDetail[],
	scope: Scope,
	all: boolean,
): Promise<Outcome<{ readonly projects: readonly ProjectDetail[]; readonly here: Here }>> {
	const resolved = await resolveProject(scope, registered, deps.content, deps.git);
	const here: Here = resolved.ok ? routeOf(resolved.value, resolved) : null;
	if (scope.project !== undefined) {
		return resolved.ok ? success({ projects: [resolved.value], here }) : resolved;
	}
	if (all || !resolved.ok) return success({ projects: registered, here });
	return success({ projects: [resolved.value], here });
}

/** The work tree a client started in the folder runs in, and where `mcp setup` writes `.mcp.json` (as `mcp doctor`). */
function routeOf(
	project: ProjectDetail,
	reached: { readonly worktree?: string; readonly binding?: { key: string; root: string } },
): Here {
	const bound =
		reached.binding === undefined
			? undefined
			: (project.repositories ?? []).find((r) => r.key === reached.binding?.key)?.local?.path;
	return {
		root: reached.binding?.root ?? reached.worktree ?? project.path,
		written: reached.binding === undefined ? project.path : (bound ?? project.path),
		checkout: reached.binding === undefined ? "registered" : "bound",
	};
}

// install

async function installChecks(deps: HealthDeps, cwd: string, here: Here): Promise<HealthCheck[]> {
	const install = deps.health.install;
	if (install === undefined) {
		// The service's environment isn't the caller's: its Node, PATH and client files say nothing of the terminal's.
		return (["node", "path", "mcp"] as const).map((name) =>
			check("install", name, "skipped", null, notHere(name), "Run `shipfr doctor` in a terminal.", {
				reason: "in_service",
			}),
		);
	}
	const [shipfr, clients] = await Promise.all([
		install.findShipfr(),
		install.readMcpClients({ cwd, project: here }),
	]);
	const shell = fixShell(deps);
	return [nodeCheck(install.node), pathCheck(shipfr, shell), mcpCheck(clients, shell)];
}

function notHere(name: "node" | "path" | "mcp"): string {
	const what = { node: "Node", path: "PATH", mcp: "MCP client files" }[name];
	return `Not checked in the service: its ${what} aren't your terminal's.`;
}

/** `install/node`: the Node this process runs on, against the ones the package supports. */
export function nodeCheck(node: string | null): HealthCheck {
	if (node === null) {
		return check("install", "node", "skipped", null, "Node's version isn't known here.", null, {
			reason: "unknown",
		});
	}
	const version = node.replace(/^v/, "");
	const details = { node: version, minimum: NODE_MIN, range: NODE_RANGE };
	const runs =
		compareVersions(version, NODE_MIN_NEXT) >= 0 ||
		(compareVersions(version, NODE_MIN) >= 0 && compareVersions(version, "25.0.0") < 0);
	if (!runs) {
		return check(
			"install",
			"node",
			"fail",
			"doctor.node_old",
			`ShipFR runs on Node ${version}, which it doesn't support.`,
			`Install ${NODE_WORDS}.`,
			details,
		);
	}
	return check("install", "node", "ok", null, `Node ${version}.`, null, details);
}

/**
 * `install/path` (and `mcp doctor`'s `shipfr` check, ADR 0034): whether a client starting `shipfr` from PATH starts
 * this ShipFR.
 */
export function pathCheck(found: ShipfrOnPath, shell: FixShell = "sh"): HealthCheck {
	const details = { version: found.version, path: found.self, on_path: found.onPath };
	if (found.onPath === null) {
		return check(
			"install",
			"path",
			"fail",
			"mcp.not_on_path",
			"No shipfr is on PATH, so a terminal or an MCP client can't start ShipFR.",
			shell === "powershell"
				? // npm puts shipfr.cmd in its prefix itself on Windows, not in a bin folder under it.
					'Add the folder holding shipfr.cmd to PATH, such as `$env:Path = "$(npm prefix -g);$env:Path"` in your PowerShell profile ($PROFILE), or install ShipFR so it is there (see the README).'
				: 'Add the folder holding the shipfr command to PATH, such as `export PATH="$(npm prefix -g)/bin:$PATH"` in your shell\'s profile, or install ShipFR so it is there (see the README).',
			details,
		);
	}
	if (!found.same) {
		return check(
			"install",
			"path",
			"warn",
			"mcp.path_mismatch",
			`The shipfr on PATH (${found.onPath}) isn't this one (${found.self}), and clients start the one on PATH.`,
			"Put this ShipFR first on PATH, or run the doctor of the one on PATH.",
			details,
		);
	}
	return check(
		"install",
		"path",
		"ok",
		null,
		`shipfr ${found.version} is on PATH at ${found.onPath}.`,
		null,
		details,
	);
}

/**
 * `install/mcp`: Claude Code's and Codex's entries for ShipFR, read only. An entry that runs something else warns; so
 * do an older ShipFR's on Windows, and having none in either client. One configured client is enough: few people use
 * both. On Windows Claude Code's entry is the person's own local one, through `cmd /c` (ADR 0036, call 11), so its fix
 * is Claude Code's command.
 */
function mcpCheck(clients: readonly McpClientRead[], shell: FixShell): HealthCheck {
	const details = {
		clients: clients.map((c) => ({
			client: c.client,
			status: c.status,
			code: c.code,
			...c.details,
		})),
	};
	const differs = clients.find((c) => c.code === "mcp.client_entry_differs");
	if (differs !== undefined) {
		return check(
			"install",
			"mcp",
			"warn",
			"mcp.client_entry_differs",
			differs.message,
			`${differs.hint ?? `Run \`shipfr mcp setup ${differs.client}\` to see it.`} Then run \`shipfr mcp doctor --client ${differs.client}\` to test a live connection.`,
			details,
		);
	}
	const ready = clients.filter((c) => c.status === "ok");
	if (ready.length === 0) {
		return check(
			"install",
			"mcp",
			"warn",
			"mcp.client_not_configured",
			`No MCP client has an entry that starts shipfr mcp start (${clients.map((c) => c.client).join(" and ")} looked at), so your agents don't reach ShipFR.`,
			`${notConfigured(clients, shell)}; then \`shipfr mcp doctor\` to test a live connection.`,
			details,
		);
	}
	return check(
		"install",
		"mcp",
		"ok",
		null,
		`${ready.map((c) => c.client).join(" and ")} ${ready.length === 1 ? "has" : "have"} ShipFR's entry. \`shipfr mcp doctor\` tests a live connection.`,
		null,
		details,
	);
}

/** What `install/mcp` says to run when no client has an entry: each client's setup, Claude Code's own on Windows. */
function notConfigured(clients: readonly McpClientRead[], shell: FixShell): string {
	const local = clients.find((c) => c.client === "claude-code")?.details.local_command;
	if (shell === "powershell" && Array.isArray(local) && local.every((w) => typeof w === "string")) {
		// Its words are plain (`claude`, `--`, flags, cmd's path), as `mcp doctor`'s hint gives them.
		return `Run \`${local.join(" ")}\` in the project, or \`shipfr mcp setup codex --write\``;
	}
	return "Run `shipfr mcp setup claude-code --write` or `shipfr mcp setup codex --write`";
}

// data

async function dataChecks(
	deps: HealthDeps,
	snapshot: RegistrySnapshot | null,
	registryError: PortFailure | null,
	/** The registered projects whose descriptor is invalid and that this report doesn't check. */
	invalid: readonly ProjectDetail[],
): Promise<HealthCheck[]> {
	const [folder, files] = await Promise.all([
		deps.health.inspectFolder(),
		deps.diagnostics.inspectDataFolder(),
	]);
	const checks: HealthCheck[] = [];

	// folder
	checks.push(folderCheck(folder));

	// registry
	const registryPath = deps.registry.location.registryPath;
	if (registryError !== null) {
		checks.push(
			check(
				"data",
				"registry",
				"fail",
				registryError.error.code,
				registryError.error.message,
				`Fix ${registryPath} where the message says (it is JSON), or move it aside to start an empty registry.`,
				{ path: registryPath, ...(registryError.error.details ?? {}) },
			),
		);
	} else if (snapshot !== null) {
		const seen = new Map<string, string[]>();
		for (const entry of snapshot.entries)
			seen.set(entry.uid, [...(seen.get(entry.uid) ?? []), entry.path]);
		const twice = [...seen].filter(([, paths]) => paths.length > 1);
		for (const [uid, paths] of twice) {
			checks.push(
				check(
					"data",
					"registry",
					"fail",
					"doctor.duplicate_uid",
					`${registryPath} registers the project ${uid} ${paths.length} times (${paths.join(", ")}); each command finds only the first.`,
					`Unregister all but one: \`shipfr project unregister ${shellWord(paths.at(-1) ?? "", fixShell(deps))}\`.`,
					{ path: registryPath, uid, paths },
				),
			);
		}
		// The report is about another project, so a descriptor that can't be used is a warning here, naming its file.
		for (const project of invalid) {
			const found = descriptorProblem(project, pathsOf(deps.content));
			checks.push(
				check(
					"data",
					"registry",
					"warn",
					found.code,
					`${registryPath} registers ${shown(project)}, whose descriptor is invalid: ${found.message}`,
					found.fix,
					{ path: registryPath, ...found.details },
				),
			);
		}
		if (twice.length === 0 && invalid.length === 0) {
			checks.push(
				check(
					"data",
					"registry",
					"ok",
					null,
					snapshot.exists
						? `${snapshot.entries.length} ${snapshot.entries.length === 1 ? "project is" : "projects are"} registered in ${registryPath}.`
						: "No project is registered yet.",
					null,
					{ path: registryPath, exists: snapshot.exists, projects: snapshot.entries.length },
				),
			);
		}
	}

	// stores
	const stores = storeProblems(
		files.files,
		files.schemas,
		deps.health.schemas,
		files.path,
		pathsOf(deps.content),
	);
	checks.push(
		...(stores.length > 0
			? stores
			: [
					check(
						"data",
						"stores",
						"ok",
						null,
						"The stores and credentials in the data folder are ShipFR's, yours, and readable by you alone.",
						null,
						{ schemas: files.schemas },
					),
				]),
	);
	return checks;
}

/** The SQLite stores `data/stores` judges; the index is the `index` check's. */
const STORES = [
	{ name: "runtime.sqlite", schema: "runtime" },
	{ name: "activity.sqlite", schema: "activity" },
] as const;

function storeProblems(
	files: readonly DiagnosticsDataFile[],
	found: {
		readonly runtime: number | null;
		readonly index: number | null;
		readonly activity: number | null;
	},
	known: HealthPorts["schemas"],
	dataFolder: string,
	paths: MachinePaths,
): HealthCheck[] {
	const problems: HealthCheck[] = [];
	const pathOf = (name: string): string => paths.join(dataFolder, name.replace(/\/$/, ""));
	const problem = (
		status: HealthStatus,
		file: string,
		kind: string,
		message: string,
		fix: string,
		more: Record<string, unknown> = {},
	): void => {
		problems.push(
			check("data", "stores", status, "doctor.store", message, fix, {
				file: pathOf(file),
				problem: kind,
				...more,
			}),
		);
	};
	for (const store of STORES) {
		const file = files.find((f) => f.name === store.name);
		if (file === undefined || file.kind === null) continue;
		const path = pathOf(store.name);
		if (file.kind !== "file") {
			problem(
				"fail",
				store.name,
				"not_a_file",
				`${path} is ${file.kind === "link" ? "a symbolic link" : "not a regular file"}, so ShipFR won't use it.`,
				`Move ${path} away: ShipFR makes a new one.`,
			);
			continue;
		}
		const version = found[store.schema];
		if (version === null) {
			problem(
				store.schema === "runtime" ? "fail" : "warn",
				store.name,
				"damaged",
				store.schema === "runtime"
					? `${path} isn't a SQLite database ShipFR can read, so claims, receipts and the write journal are lost to it.`
					: `${path} isn't a SQLite database ShipFR can read, so the activity log can't be shown or added to.`,
				store.schema === "runtime"
					? `Restore ${path} from a backup of the data folder, or move it away: ShipFR makes a new one, with no claims.`
					: `Move ${path} away: ShipFR starts a new activity log.`,
			);
			continue;
		}
		if (version > known[store.schema]) {
			problem(
				"fail",
				store.name,
				"newer",
				`${path} has schema version ${version}, newer than this ShipFR understands (${known[store.schema]}): a newer ShipFR wrote it.`,
				"Upgrade ShipFR to the version that wrote it, or a later one.",
				{ schema_version: version, known: known[store.schema] },
			);
		}
	}
	for (const file of files) {
		if (file.kind === null) continue;
		const path = pathOf(file.name);
		if (file.owned === false) {
			problem(
				"fail",
				file.name,
				"not_owned",
				`${path} belongs to another user, so ShipFR may not read or change it.`,
				`Ask its owner, or an administrator, to give it to you: \`sudo chown "$(id -un)" ${shellWord(path, "sh")}\`.`,
			);
			continue;
		}
		if (
			file.credential &&
			file.owned === true &&
			file.mode !== null &&
			(Number.parseInt(file.mode, 8) & 0o077) !== 0
		) {
			const folder = file.kind === "folder";
			problem(
				"warn",
				file.name,
				"mode",
				`${path} holds credentials and is ${file.mode}, so other users on this machine can ${modeReach(file.mode)} it.`,
				`chmod ${folder ? "700" : "600"} ${shellWord(path, "sh")}`,
				{ mode: file.mode },
			);
		}
	}
	return problems;
}

/**
 * `data/folder`: the data folder is a real folder, the user's, and private. Privacy is its mode on macOS and Linux
 * (0700), and its access list on Windows, where `acl` says who it lets in (ADR 0036): only the user, SYSTEM and
 * Administrators, or others too, with the `icacls` command that makes it private.
 */
export function folderCheck(folder: HealthFolder): HealthCheck {
	const at = { path: folder.path };
	const windows = folder.acl !== undefined;
	if (folder.kind === null) {
		return check(
			"data",
			"folder",
			"warn",
			"doctor.data_folder",
			`ShipFR isn't set up on this machine yet: its data folder ${folder.path} is made with your first project.`,
			"Run `shipfr project add` in a folder that holds a project, or `shipfr project add --init --key <KEY>` to start one. If you set SHIPFR_HOME, check it names the folder you meant.",
			{ ...at, problem: "not_set_up" },
		);
	}
	if (folder.kind !== "folder") {
		return check(
			"data",
			"folder",
			"fail",
			"doctor.data_folder",
			`The data folder ${folder.path} is ${folder.kind === "link" ? "a symbolic link" : "not a folder"}; ShipFR keeps its own state only in a real folder.`,
			windows
				? `Move ${folder.path} away (or set SHIPFR_HOME to another folder): ShipFR makes the folder again, private, with your next project.`
				: `Move ${folder.path} away and put a folder there (or set SHIPFR_HOME to one), then \`chmod 700\` it.`,
			{ ...at, problem: folder.kind === "link" ? "link" : "not_a_folder" },
		);
	}
	if (folder.acl?.kind === "open") {
		return check(
			"data",
			"folder",
			"fail",
			"doctor.data_folder",
			`The data folder ${folder.path} lets other accounts on this machine in (${folder.acl.others.join(", ")}); it holds tokens and keys.`,
			folder.acl.fix,
			{ ...at, problem: "acl", others: folder.acl.others },
		);
	}
	if (folder.acl?.kind === "unreadable") {
		return check(
			"data",
			"folder",
			"skipped",
			null,
			`ShipFR can't read the access list of the data folder ${folder.path} (${folder.acl.cause}).`,
			null,
			{ ...at, reason: "unreadable" },
		);
	}
	if (folder.owned === false) {
		return check(
			"data",
			"folder",
			"fail",
			"doctor.data_folder",
			`The data folder ${folder.path} belongs to another user, so ShipFR can't keep its state there safely.`,
			`Ask its owner, or an administrator, to give it to you: \`sudo chown -R "$(id -un)" ${shellWord(folder.path, "sh")}\`.`,
			{ ...at, problem: "not_owned", mode: folder.mode },
		);
	}
	if (
		folder.owned === true &&
		folder.mode !== null &&
		modeBits(folder.mode, 0o077) === 0 &&
		folder.mode !== "0700"
	) {
		// Others can't reach it, but you can't use it all: ShipFR can't write its state there.
		return check(
			"data",
			"folder",
			"fail",
			"doctor.data_folder",
			`The data folder ${folder.path} is ${folder.mode}, so ShipFR can't ${modeBits(folder.mode, 0o200) === 0 ? "write" : "read"} its own state there.`,
			`chmod 700 ${shellWord(folder.path, "sh")}`,
			{ ...at, problem: "mode", mode: folder.mode },
		);
	}
	if (folder.owned === true && folder.mode !== "0700") {
		return check(
			"data",
			"folder",
			"fail",
			"doctor.data_folder",
			`The data folder ${folder.path} is ${folder.mode}, so other users on this machine can ${modeReach(folder.mode)} it; it holds tokens and keys.`,
			`chmod 700 ${shellWord(folder.path, "sh")}`,
			{ ...at, problem: "mode", mode: folder.mode },
		);
	}
	// On Windows the mode says nothing (a folder reads back 0666 or 0777): the access list is what was checked.
	return check(
		"data",
		"folder",
		"ok",
		null,
		`The data folder ${folder.path} is yours alone.`,
		null,
		{
			...at,
			...(windows ? { acl: "private" } : { mode: folder.mode }),
		},
	);
}

/** What other users may do with a file of this mode: read, write or reach. */
function modeBits(mode: string, mask: number): number {
	return Number.parseInt(mode, 8) & mask;
}

function modeReach(mode: string | null): string {
	const bits = mode === null ? 0 : Number.parseInt(mode, 8) & 0o077;
	if ((bits & 0o044) !== 0) return "read";
	if ((bits & 0o022) !== 0) return "write";
	return "reach";
}

// service

async function serviceCheck(deps: HealthDeps): Promise<HealthCheck> {
	const version = deps.diagnostics.shipfr.version;
	let status: ServiceStatus | null;
	try {
		status = await deps.diagnostics.serviceStatus();
	} catch {
		status = null;
	}
	if (status === null) {
		return check(
			"service",
			"service",
			"skipped",
			null,
			"ShipFR can't tell whether its service runs.",
			"Run `shipfr service status`.",
			{ reason: "unreadable" },
		);
	}
	const facts = {
		running: status.running,
		version: status.version,
		address: status.address,
		owner_check: status.owner_check,
	};
	if (!status.running) {
		if (status.stale) {
			return check(
				"service",
				"service",
				"warn",
				"service.unavailable",
				`No service runs, but a stopped one left its files in ${pathsOf(deps.content).join(status.data_folder, "service")}.`,
				"Run `shipfr service stop` to remove them, then `shipfr open` to start it again.",
				{ ...facts, problem: "stale" },
			);
		}
		return check(
			"service",
			"service",
			"ok",
			null,
			"No service runs: commands run in this process. `shipfr open` starts it.",
			null,
			facts,
		);
	}
	const fit = serviceFit(
		{ version, api_version: API_VERSION },
		{ version: status.version ?? "", api_version: status.api_version },
	);
	if (fit === "older" || fit === "incompatible") {
		return check(
			"service",
			"service",
			"warn",
			"service.version_mismatch",
			fit === "older"
				? `The running service is version ${status.version}, older than this shipfr (${version}): it serves what it has until it restarts.`
				: `The running service is version ${status.version} and this shipfr is ${version}, so commands run in-process and MCP calls are refused.`,
			"Run `shipfr service stop`, then `shipfr open`.",
			facts,
		);
	}
	if (status.owner_check === "unavailable") {
		return check(
			"service",
			"service",
			"warn",
			"service.unavailable",
			`The service at ${status.address} can't check that a connection from this machine is yours (owner_check unavailable), so another user here can reach it.`,
			"Keep this machine to yourself while it runs, or stop it with `shipfr service stop` when you're done.",
			{ ...facts, problem: "owner_check" },
		);
	}
	return check(
		"service",
		"service",
		"ok",
		null,
		deps.health.ranIn === "service"
			? `This service answers at ${status.address} (version ${status.version}, owner check ${status.owner_check ?? "unknown"}).`
			: `The service runs at ${status.address} (version ${status.version}${fit === "same" ? "" : `; this shipfr is ${version}`}).`,
		null,
		facts,
	);
}

// project

async function projectChecks(
	deps: HealthDeps,
	project: ProjectDetail,
	journal: HealthJournal,
	registered: ReadonlySet<string>,
): Promise<HealthCheck[]> {
	const about = { project: projectOf(project) };
	const name = shown(project);
	const checks: HealthCheck[] = [stateCheck(project, pathsOf(deps.content))];
	if (project.state === "missing") {
		// Nothing else can be read in a folder that isn't there: `state` already fails.
		for (const each of [
			"format",
			"git",
			"copies",
			"checkouts",
			"journal",
			"bindings",
			"reviews",
			"fork",
		] as const) {
			checks.push(
				check(
					"project",
					each,
					"skipped",
					null,
					`${name}: not checked, its folder can't be read.`,
					null,
					{
						...about,
						reason: "missing",
					},
				),
			);
		}
		return checks;
	}

	const each = (
		which: HealthCheckName,
		run: () => Promise<HealthCheck | readonly HealthCheck[]>,
	): Promise<HealthCheck[]> => guard("project", [which], about, name, run);

	// state: also each record folder ShipFR reads, which a command fails on when it can't be listed.
	const unreadable = project.state === "ok" ? await unreadableFolders(deps.content, project) : [];
	if (unreadable.length > 0) {
		checks[0] = foldersCheck(project, unreadable, pathsOf(deps.content), fixShell(deps));
	}

	// format
	checks.push(...(await each("format", () => formatCheck(deps, project))));

	// git
	checks.push(...(await each("git", () => gitCheck(deps, project))));

	// copies: a folder in the home holding this project's UID, registered elsewhere (ADR 0034).
	checks.push(...(await each("copies", () => copiesCheck(deps, project))));

	// checkouts: each attached folder still holds the project (ADR 0034); one that doesn't is skipped in resolution.
	checks.push(...(await each("checkouts", () => checkoutsCheck(deps, project))));

	// journal
	checks.push(
		...(await each("journal", async () =>
			journalCheck(project, journal, registered, fixShell(deps)),
		)),
	);

	// bindings
	checks.push(...(await each("bindings", () => bindingsCheck(deps, project))));

	// reviews and fork: what a fork carries (ADR 0034)
	checks.push(...(await each("reviews", () => forkReviewsCheck(deps, project))));
	checks.push(...(await each("fork", () => forkAfterChecks(deps, project))));
	return checks;
}

/** The record folders under `.shipfr/` a command lists, with how to list each. */
const RECORD_FOLDERS: readonly (readonly [
	string,
	(c: ContentReader, root: string) => Promise<IssueFolderRead>,
])[] = [
	[".shipfr/issues", (c, root) => c.listIssueFiles(root)],
	[".shipfr/comments", (c, root) => c.listCommentFiles(root)],
	[".shipfr/reviews", (c, root) => c.listReviewFiles(root)],
	[".shipfr/executions", (c, root) => c.listExecutionFiles(root)],
	[".shipfr/evidence", (c, root) => c.listEvidenceFiles(root)],
	[".shipfr/git-links", (c, root) => c.listGitLinkFiles(root)],
	[".shipfr/requests", (c, root) => c.listRequestFiles(root)],
	[".shipfr/controls", (c, root) => c.listControlFiles(root)],
	[".shipfr/milestones", (c, root) => c.listMilestoneFiles(root)],
	[".shipfr/epics", (c, root) => c.listEpicFiles(root)],
	[".shipfr/cycles", (c, root) => c.listCycleFiles(root)],
	[".shipfr/releases", (c, root) => c.listReleaseFiles(root)],
	[".shipfr/views", (c, root) => c.listViewFiles(root)],
	// Nothing lists these two: a file is read by the name the descriptor or an import gives.
	[".shipfr/workflows", async (c, root) => linkOf(await c.readWorkflowFile(root, "default.md"))],
	[".shipfr/imports", async (c, root) => linkOf(await c.readImportConfig(root, "default.md"))],
];

/** Of a file's read, only whether its folder is linked out of the project. */
function linkOf(read: SourceRead): IssueFolderRead {
	return read.kind === "unreadable" && read.link !== undefined
		? { kind: "unreadable", message: read.message, link: read.link }
		: { kind: "read", names: [] };
}

interface UnreadableFolder extends Omit<FolderUnreadable, "kind"> {
	readonly folder: string;
}

/** Each record folder of the project that exists but can't be listed, with why: the commands that read it fail. */
async function unreadableFolders(
	content: ContentReader,
	project: ProjectDetail,
): Promise<UnreadableFolder[]> {
	const found: UnreadableFolder[] = [];
	for (const [folder, list] of RECORD_FOLDERS) {
		const read = await list(content, project.path).catch(
			(error: unknown): FolderUnreadable => ({ kind: "unreadable", message: messageOf(error) }),
		);
		if (read.kind === "unreadable") found.push({ folder, ...read });
	}
	return found;
}

const TOP_UID = /^project_uid:[ \t]*(["']?)([0-9a-f-]{36})\1[ \t]*$/m;
const TOP_CREATED = /^created_at:[ \t]*(["']?)([0-9TZ:.+-]+)\1[ \t]*$/m;

/**
 * Whether a record can be passed over without parsing it (`project/fork` reads every record of a fork): it names no
 * `forked_from` UID at all, or its front matter's top-level `project_uid` and `created_at` lines say it is its own or
 * was made before the fork. Anything else, such as a value written another way, is parsed.
 */
function madeBefore(bytes: Uint8Array, forks: readonly ForkedFrom[]): boolean {
	const text = new TextDecoder().decode(bytes);
	if (!forks.some((fork) => text.includes(fork.uid))) return true;
	const end = text.startsWith("---\n") ? text.indexOf("\n---", 3) : -1;
	if (end === -1) return false;
	const front = text.slice(0, end);
	const uid = TOP_UID.exec(front)?.[2];
	const created = TOP_CREATED.exec(front)?.[2];
	if (uid === undefined || created === undefined) return false;
	const fork = forks.find((f) => f.uid === uid);
	if (fork === undefined) return true;
	const at = Date.parse(created);
	return !Number.isNaN(at) && at <= Date.parse(fork.at);
}

/**
 * `project/state` failing for record folders that can't be listed (an `io.failure` for any command reading them). The
 * fix gives you the folder back: `chmod u+rwx` on macOS and Linux; on Windows, where an access list entry keeps you out,
 * `icacls /reset`, which drops the folder's own entries for those it inherits from the project. No command gives back a
 * folder that is a link out of the project: the fix says what to do.
 */
function foldersCheck(
	project: ProjectDetail,
	unreadable: readonly UnreadableFolder[],
	machine: MachinePaths,
	shell: FixShell,
): HealthCheck {
	const name = shown(project);
	const paths = unreadable
		.filter((u) => u.link === undefined)
		.map((u) => machine.join(project.path, u.folder));
	// A link first: it is the one a person must see, and its reason names it.
	const first = unreadable.find((u) => u.link !== undefined) ?? unreadable[0];
	return check(
		"project",
		"state",
		"fail",
		"io.failure",
		`${name}: ${unreadable.length === 1 ? `${first?.folder} can't be read` : `${unreadable.length} folders can't be read (${unreadable.map((u) => u.folder).join(", ")})`}, so commands that read ${unreadable.length === 1 ? "it" : "them"} fail: ${first?.message ?? ""}`,
		first?.link !== undefined
			? LINK_OUT_WAYS_ON
			: shell === "powershell"
				? paths.map((path) => `icacls ${shellWord(path, shell)} /reset`).join("; ")
				: `chmod u+rwx ${paths.map((path) => shellWord(path, shell)).join(" ")}`,
		{
			project: projectOf(project),
			state: project.state,
			unreadable: unreadable.slice(0, DETAILS_MAX).map((u) => u.folder),
		},
	);
}

/** `project/format`: whether a format upgrade applies to the project's files. */
async function formatCheck(deps: HealthDeps, project: ProjectDetail): Promise<HealthCheck> {
	const about = { project: projectOf(project) };
	const name = shown(project);
	const upgrade = await upgradeNote(deps, project);
	const note = upgrade[0];
	return note === undefined
		? check(
				"project",
				"format",
				"ok",
				null,
				`${name} is at this ShipFR's file format.`,
				null,
				about,
			)
		: check(
				"project",
				"format",
				"warn",
				note.code,
				`${name}: a format upgrade applies to its files.`,
				`shipfr project upgrade --dry-run --project ${ref(project)}`,
				about,
			);
}

/** `project/git`: whether the checkout is on its home branch, and Git runs. */
async function gitCheck(deps: HealthDeps, project: ProjectDetail): Promise<HealthCheck> {
	const about = { project: projectOf(project) };
	const name = shown(project);
	const git = (await readWarnings(deps.git, project))[0];
	if (git === undefined) {
		return check(
			"project",
			"git",
			"ok",
			null,
			project.git === null
				? `${name} records no Git branch: nothing pauses it.`
				: `${name}'s checkout is on its home branch.`,
			null,
			about,
		);
	}
	{
		const home = project.git?.home_branch.replace(/^refs\/heads\//, "") ?? "main";
		return check(
			"project",
			"git",
			"fail",
			git.code,
			git.message,
			git.code === "project.branch_switched"
				? `git -C ${shellWord(project.path, fixShell(deps))} switch ${home}`
				: "Make `git` runnable (install it or fix PATH); if the folder left Git for good, run `shipfr project relocate` in it.",
			{ ...about, home_branch: home },
		);
	}
}

/** `project/copies`: a folder in the home holding this project's UID, registered elsewhere (ADR 0034). */
async function copiesCheck(deps: HealthDeps, project: ProjectDetail): Promise<HealthCheck> {
	const about = { project: projectOf(project) };
	const name = shown(project);
	const copies = await copiesOf(deps, project);
	return copies.length === 0
		? check("project", "copies", "ok", null, `No copy of ${name} is in the home.`, null, about)
		: check(
				"project",
				"copies",
				"warn",
				"project.copy_found",
				`${copies.length === 1 ? `${copies[0]} is a copy` : `${copies.join(", ")} are copies`} of ${name}, registered at ${project.path}; commands there are refused until you say what ${copies.length === 1 ? "it is" : "they are"}.`,
				`In the copy, run \`shipfr project add --attach\` (another checkout of ${name}) or \`shipfr project add --fork\` (a new project).`,
				{ ...about, copies },
			);
}

/** `project/journal`: the project's unfinished writes, and a fork of it a process left part-way (ADR 0034). */
function journalCheck(
	project: ProjectDetail,
	journal: HealthJournal,
	registered: ReadonlySet<string>,
	shell: FixShell,
): HealthCheck {
	const about = { project: projectOf(project) };
	const name = shown(project);
	if (journal.kind === "unreadable") {
		return check(
			"project",
			"journal",
			"skipped",
			null,
			`${name}: the write journal can't be read (${journal.message}).`,
			null,
			{ ...about, reason: "unreadable" },
		);
	}
	{
		const mine = journal.entries.filter((entry) => entry.projectUid === project.uid);
		// A fork of this project left part-way: its entry names a UID no entry registers yet (ADR 0034).
		const forks = journal.entries.filter(
			(entry) =>
				entry.fork !== null &&
				entry.fork.from === project.uid &&
				entry.state === "open" &&
				!registered.has(entry.projectUid),
		);
		const folders = [...new Set(forks.map((entry) => entry.fork?.folder ?? ""))];
		return forks.length > 0
			? check(
					"project",
					"journal",
					"warn",
					"conflict.write_interrupted",
					`A fork of ${name} was left part-way in ${folders.join(", ")}${mine.length > 0 ? `, and ${name} has ${mine.length} unfinished ${mine.length === 1 ? "write" : "writes"}` : ""}.`,
					`Run \`shipfr project add\` in ${folders.map((folder) => shellWord(folder, shell)).join(", ")}: it settles the fork first${mine.length > 0 ? `; then any write in ${name} settles the rest` : ""}.`,
					{
						...about,
						forks: folders.slice(0, DETAILS_MAX),
						writes: mine.length,
						files: [...new Set(mine.map((e) => e.file))].slice(0, DETAILS_MAX),
					},
				)
			: mine.length === 0
				? check("project", "journal", "ok", null, `${name} has no unfinished write.`, null, about)
				: check(
						"project",
						"journal",
						"warn",
						"conflict.write_interrupted",
						`${name} has ${mine.length} unfinished ${mine.length === 1 ? "write" : "writes"} a process left when it stopped (${[...new Set(mine.map((e) => e.file))].slice(0, DETAILS_MAX).join(", ")}).`,
						`Run any write in ${name}, such as \`shipfr issue edit\`: it settles them first. Starting the service settles them too.`,
						{
							...about,
							writes: mine.length,
							files: [...new Set(mine.map((e) => e.file))].slice(0, DETAILS_MAX),
							blocked: mine.filter((e) => e.state === "blocked").length,
						},
					);
	}
}

/** `project/bindings`: each repository binding whose folder is gone or no longer that repository. */
async function bindingsCheck(deps: HealthDeps, project: ProjectDetail): Promise<HealthCheck> {
	const about = { project: projectOf(project) };
	const name = shown(project);
	const { gone, unknown } = await bindingsNow(deps.content, project);
	const stale = [...project.diagnostics.filter((d) => d.code === "project.binding_stale"), ...gone];
	const first = stale[0];
	// Not known to be stale, nor to be current: said as such, with why.
	if (first === undefined && unknown.length > 0) {
		return check(
			"project",
			"bindings",
			"skipped",
			null,
			`${name}'s repository bindings: not checked, a read failed (${unknown.join("; ")})`,
			null,
			{ ...about, reason: "io.failure" },
		);
	}
	return first === undefined
		? check(
				"project",
				"bindings",
				"ok",
				null,
				`${name}'s repository bindings are current.`,
				null,
				about,
			)
		: check(
				"project",
				"bindings",
				"warn",
				"project.binding_stale",
				stale.length === 1
					? first.message
					: `${name} has ${stale.length} stale bindings. ${first.message}`,
				`shipfr project unbind --local ${bindingKey(first) ?? "<key>"} --project ${ref(project)}`,
				{ ...about, stale: stale.length },
			);
}

/** `project/checkouts`: each attached checkout whose folder no longer holds the project's UID (ADR 0034). */
async function checkoutsCheck(deps: HealthDeps, project: ProjectDetail): Promise<HealthCheck> {
	const about = { project: projectOf(project) };
	const name = shown(project);
	const attached = project.checkouts ?? [];
	const gone: string[] = [];
	for (const checkout of attached) {
		const held = await folderProject(deps.content, checkout.path).catch(() => null);
		if (held?.uid !== project.uid) gone.push(checkout.path);
	}
	if (gone.length === 0) {
		return check(
			"project",
			"checkouts",
			"ok",
			null,
			attached.length === 0
				? `${name} has no attached checkout.`
				: `${name}'s ${attached.length} attached ${attached.length === 1 ? "checkout holds" : "checkouts hold"} it.`,
			null,
			{ ...about, checkouts: attached.length },
		);
	}
	return check(
		"project",
		"checkouts",
		"warn",
		"doctor.checkout_gone",
		`${gone.length === 1 ? `${gone[0]}, attached as a checkout of ${name}, no longer holds it` : `${gone.length} checkouts attached to ${name} no longer hold it (${gone.join(", ")})`}: commands there don't reach ${name}.`,
		gone.map((path) => `shipfr project detach ${shellWord(path, fixShell(deps))}`).join("; "),
		{ ...about, gone: gone.slice(0, DETAILS_MAX) },
	);
}

/**
 * `project/reviews`: in a fork, the carried reviews that verify only through a restored (trusted) key, which lists
 * projects by UID, so they don't verify in the fork (ADR 0034).
 */
async function forkReviewsCheck(deps: HealthDeps, project: ProjectDetail): Promise<HealthCheck> {
	const about = { project: projectOf(project) };
	const name = shown(project);
	const forks = project.forked_from ?? [];
	if (forks.length === 0) {
		return check("project", "reviews", "ok", null, `${name} is no fork.`, null, about);
	}
	const folder = await deps.content.listReviewFiles(project.path);
	if (folder.kind === "unreadable") {
		return check(
			"project",
			"reviews",
			"skipped",
			null,
			`${name}: its reviews can't be listed (${folder.message}).`,
			null,
			{ ...about, reason: "unreadable" },
		);
	}
	// Each valid sealed review: whether it verifies here as the fork's, and whether only a key trusting the original
	// verifies it. A lost review stops counting once the fork approves its issue again (a later review that verifies).
	const seen: { path: string; issue: unknown; at: number; here: boolean; lost: boolean }[] = [];
	for (const file of folder.names) {
		const read = await deps.content.readReviewFile(project.path, file);
		if (read.kind !== "read" || !read.source.ok) continue;
		const { data, body, revision } = read.source;
		const from = typeof data.project_uid === "string" ? data.project_uid : null;
		const seal = typeof data.seal === "string" ? data.seal : null;
		if (from === null || seal === null) continue;
		const message = reviewSealMessage(data, body);
		const path = `${REVIEWS_FOLDER}/${file}`;
		const subject = (projectUid: string): SealSubject => ({
			projectUid,
			path,
			sha256: revision.slice("sha256:".length),
		});
		const here = await deps.health.seals.check(message, seal, subject(project.uid));
		const carried = from !== project.uid && forks.some((f) => f.uid === from);
		const lost =
			carried &&
			here === "no_key" &&
			(await deps.health.seals.check(message, seal, subject(from))) === "verified";
		const at = typeof data.created_at === "string" ? Date.parse(data.created_at) : Number.NaN;
		seen.push({ path, issue: data.issue_uid, at, here: here === "verified", lost });
	}
	const lost = seen
		.filter(
			(review) =>
				review.lost &&
				!seen.some((later) => later.here && later.issue === review.issue && later.at > review.at),
		)
		.map((review) => review.path);
	if (lost.length === 0) {
		return check(
			"project",
			"reviews",
			"ok",
			null,
			`${name}'s carried reviews verify here as they did before the fork.`,
			null,
			about,
		);
	}
	return check(
		"project",
		"reviews",
		"warn",
		"doctor.fork_reviews",
		`${lost.length} ${lost.length === 1 ? "review" : "reviews"} ${name} carries from before the fork verified only through a restored key, which trusts the original's UID, so ${lost.length === 1 ? "it doesn't" : "they don't"} count in the fork.`,
		"Approve them again in the fork, if they matter there: a later approval that verifies here replaces each.",
		{ ...about, reviews: lost.slice(0, DETAILS_MAX) },
	);
}

/**
 * `project/fork`: in a fork, each carried record made in the original after the fork (its `created_at` later than its
 * `forked_from` entry's `at`), which reached the fork by a merge or a copy (ADR 0034). Reads every record, so only a
 * fork does it.
 */
async function forkAfterChecks(deps: HealthDeps, project: ProjectDetail): Promise<HealthCheck[]> {
	const about = { project: projectOf(project) };
	const name = shown(project);
	const forks = project.forked_from ?? [];
	if (forks.length === 0) {
		return [check("project", "fork", "ok", null, `${name} is no fork.`, null, about)];
	}
	// Only the records under `.shipfr/` carry a `project_uid`: listed, and each Markdown file read, nothing else.
	const listed = await deps.diagnostics.files.listShipfrFiles(project.path);
	if (listed.kind === "unreadable") {
		return [
			check(
				"project",
				"fork",
				"skipped",
				null,
				`${name}: .shipfr/ can't be listed (${listed.message}).`,
				null,
				{
					...about,
					reason: "unreadable",
				},
			),
		];
	}
	const max = documentBytes(deps.content);
	const after: { path: string; from: string; created_at: string; at: string }[] = [];
	for (const entry of listed.entries) {
		if (entry.kind !== "file" || !entry.path.endsWith(".md") || entry.path === DESCRIPTOR_FILE)
			continue;
		const read = await deps.diagnostics.files.readShipfrFile(project.path, entry.path, max);
		if (read.kind !== "read") continue;
		if (madeBefore(read.bytes, forks)) continue;
		const parsed = parseSource(read.bytes);
		if (!parsed.ok) continue;
		const { project_uid: from, created_at: created } = parsed.data as Record<string, unknown>;
		if (typeof from !== "string" || typeof created !== "string") continue;
		const fork = forks.find((f) => f.uid === from);
		if (fork === undefined || !(Date.parse(created) > Date.parse(fork.at))) continue;
		after.push({ path: entry.path, from, created_at: created, at: fork.at });
	}
	if (after.length === 0) {
		return [
			check(
				"project",
				"fork",
				"ok",
				null,
				`${name} carries no record made in the original after the fork.`,
				null,
				{ ...about, forked_from: forks.map((f) => f.uid) },
			),
		];
	}
	return after.map((record) =>
		check(
			"project",
			"fork",
			"warn",
			"doctor.fork_after",
			`${name}: ${record.path} was made in the original (${record.from}) at ${record.created_at}, after the fork at ${record.at}.`,
			"This came from the original after the fork; remove it or recreate it in the fork.",
			{
				...about,
				file: record.path,
				from: record.from,
				created_at: record.created_at,
				at: record.at,
			},
		),
	);
}

function stateCheck(project: ProjectDetail, paths: MachinePaths): HealthCheck {
	const about = { project: projectOf(project) };
	const name = shown(project);
	const errors = project.diagnostics.filter((d) => d.severity === "error");
	const counts = countCodes(errors);
	if (project.state === "ok") {
		return check(
			"project",
			"state",
			"ok",
			null,
			`${name} at ${project.path} reads cleanly.`,
			null,
			{
				...about,
				state: project.state,
			},
		);
	}
	const first = errors[0];
	const code: HealthCode =
		first?.code ?? (project.state === "missing" ? "project.unavailable" : "validation.failed");
	const details = { ...about, state: project.state, diagnostics: counts };
	if (project.state === "missing") {
		return check(
			"project",
			"state",
			"fail",
			code,
			first?.message ?? `${name}'s folder ${project.path} can't be read.`,
			saysLinkOut(first?.message ?? "")
				? LINK_OUT_WAYS_ON
				: `If you moved it, run \`shipfr project relocate\` in its new folder; if it is gone for good, \`shipfr project unregister ${ref(project)}\`.`,
			details,
		);
	}
	if (project.state === "read_only") {
		return check(
			"project",
			"state",
			"fail",
			code,
			`${name} is in a newer file format than this ShipFR writes, so it is read-only here.`,
			"Upgrade ShipFR to the version that wrote it, or a later one.",
			details,
		);
	}
	const found = descriptorProblem(project, paths);
	return check(
		"project",
		"state",
		"fail",
		found.code,
		`${name}'s descriptor is invalid: ${found.message}`,
		found.fix,
		found.details,
	);
}

/** What is wrong with an invalid project's descriptor: its first error, and the file and line to fix. */
function descriptorProblem(
	project: ProjectDetail,
	paths: MachinePaths,
): Pick<HealthCheck, "message" | "details"> & { readonly code: HealthCode; readonly fix: string } {
	const errors = project.diagnostics.filter((d) => d.severity === "error");
	const first = errors[0];
	const where = first?.line === undefined ? "" : ` line ${first.line}`;
	return {
		code: first?.code ?? "validation.failed",
		message: first?.message ?? "it doesn't parse",
		fix: `Fix ${paths.join(project.path, DESCRIPTOR_FILE)}${where}; \`shipfr project show --project ${ref(project)}\` lists every problem.`,
		details: {
			project: projectOf(project),
			state: project.state,
			diagnostics: countCodes(errors),
		},
	};
}

/** Each folder in the home holding the project's UID, but not its registered folder: a copy (`shipfr home`). */
async function copiesOf(deps: HealthDeps, project: ProjectDetail): Promise<string[]> {
	const located = await locateHome({ registry: deps.registry, home: deps.home }).catch(() => null);
	if (located === null || !located.ok) return [];
	const { listing, snapshot } = located.value;
	if (listing.kind !== "read") return [];
	const found = await homeProjects(deps, listing.real, listing.folders, snapshot.entries);
	const attached = new Set((project.checkouts ?? []).map((c) => c.path));
	return found
		.filter(
			(p) =>
				p.state === "registered_elsewhere" &&
				p.uid === project.uid &&
				p.path !== project.path &&
				!attached.has(p.path),
		)
		.map((p) => p.path);
}

function bindingKey(diagnostic: Diagnostic): string | null {
	return /binding `([^`]+)`/.exec(diagnostic.message)?.[1] ?? null;
}

// links

async function linkChecks(
	deps: HealthDeps,
	project: ProjectDetail,
	links: boolean,
): Promise<HealthCheck[]> {
	const about = { project: projectOf(project) };
	const name = shown(project);
	if (project.state === "missing" || project.state === "invalid") {
		const skipped = (each: "documents" | "records"): HealthCheck =>
			check(
				"links",
				each,
				"skipped",
				null,
				`${name}: links not checked, the project can't be read.`,
				null,
				{
					...about,
					reason: project.state,
				},
			);
		return links ? [skipped("documents"), skipped("records")] : [skipped("documents")];
	}
	const checks: HealthCheck[] = [];
	const read = await listDocLinks({ content: deps.content, index: deps.index }, project, true);
	if (!read.ok) {
		checks.push(
			check("links", "documents", "skipped", null, `${name}: ${read.error.message}`, null, {
				...about,
				reason: read.error.code,
			}),
		);
	} else {
		const { unresolved, ambiguous, links: total } = read.value.checked;
		const listed = read.value.links.slice(0, DETAILS_MAX).map(linkFact);
		// Files whose links could not be read (SHIP-711): the counts below are without them.
		for (const { code, message } of read.warnings) {
			const fix = "Look at the last change of each file; it is read again once it changes.";
			checks.push(check("links", "documents", "warn", code, message, fix, about));
		}
		if (unresolved + ambiguous === 0) {
			checks.push(
				check(
					"links",
					"documents",
					"ok",
					null,
					total === 0
						? `${name} has no document links.`
						: `${name}: all ${total} document ${total === 1 ? "link resolves" : "links resolve"}.`,
					null,
					{
						...about,
						links: total,
					},
				),
			);
		} else {
			const parts = [
				...(unresolved > 0 ? [`${unresolved} unresolved`] : []),
				...(ambiguous > 0 ? [`${ambiguous} ambiguous`] : []),
			];
			checks.push(
				check(
					"links",
					"documents",
					"warn",
					unresolved > 0 ? "link.document_unresolved" : "link.document_ambiguous",
					`${name} has ${parts.join(" and ")} document ${unresolved + ambiguous === 1 ? "link" : "links"} (of ${total}).`,
					`shipfr doc links --problems --project ${ref(project)}`,
					{ ...about, links: total, unresolved, ambiguous, problems: listed },
				),
			);
		}
	}
	if (links) checks.push(...(await recordLinks(deps, project)));
	return checks;
}

function linkFact(link: DocLink): Record<string, unknown> {
	return { file: link.file, line: link.line, target: link.target, state: link.state };
}

/** `links/records`: the backup's link audit, resolved against the project itself; one finding per link nowhere. */
async function recordLinks(deps: HealthDeps, project: ProjectDetail): Promise<HealthCheck[]> {
	const about = { project: projectOf(project) };
	const name = shown(project);
	const planned = await planContent(
		deps.content,
		deps.diagnostics.files,
		deps.diagnostics.shipfr.version,
		project,
		true,
	);
	if (!planned.ok) {
		return [
			check("links", "records", "skipped", null, `${name}: ${planned.error.message}`, null, {
				...about,
				reason: planned.error.code,
			}),
		];
	}
	const plan = planned.value;
	const docLinks = await listDocLinks({ content: deps.content, index: deps.index }, project, false);
	const audit = await auditLinks(
		{ content: deps.content, registry: deps.registry },
		{
			project,
			files: plan.files,
			skipped: plan.skipped,
			images: plan.survey.images,
			docLinks: docLinks.ok ? docLinks.value.links : [],
		},
	);
	const nowhere = audit.links.filter(
		(link) =>
			link.at_source === "unresolved" && link.kind !== "body_link" && link.kind !== "wiki_link",
	);
	if (nowhere.length === 0) {
		return [
			check(
				"links",
				"records",
				"ok",
				null,
				audit.links.length === 0
					? `${name} has no record links.`
					: `${name}: all ${audit.links.length} record ${audit.links.length === 1 ? "link resolves" : "links resolve"}.`,
				null,
				{
					...about,
					links: audit.links.length,
				},
			),
		];
	}
	return nowhere.map((link) =>
		check(
			"links",
			"records",
			"warn",
			"doctor.link_unresolved",
			`${name}: ${link.from}'s ${link.kind} names ${targetOf(link)}, which isn't there.`,
			`Fix ${link.kind} in ${pathsOf(deps.content).join(project.path, link.from)}, or remove it.`,
			{ ...about, from: link.from, key: link.kind, to: link.to },
		),
	);
}

function targetOf(link: BackupLink): string {
	return typeof link.to === "string" ? link.to : `${link.to.project_uid}/${link.to.issue_uid}`;
}

// index

async function indexChecks(
	deps: HealthDeps,
	projects: readonly ProjectDetail[],
): Promise<HealthCheck[]> {
	const status = await indexStatus({ content: deps.content, index: deps.index }, projects);
	if (!status.ok) {
		return [
			check("index", "index", "skipped", null, status.error.message, null, {
				reason: status.error.code,
			}),
		];
	}
	const { file, fts5 } = status.value;
	const facts = { path: file.path, state: file.state, schema_version: file.schema_version, fts5 };
	if (!fts5) {
		return [
			check(
				"index",
				"index",
				"fail",
				"store.index_unavailable",
				"This Node's SQLite has no FTS5, so ShipFR can't search.",
				"Install an official Node.js build from nodejs.org: its SQLite has FTS5.",
				facts,
			),
		];
	}
	const broken: Partial<Record<typeof file.state, string>> = {
		damaged: `${file.path} is damaged, so searches read the files instead, slowly.`,
		foreign: `${file.path} isn't ShipFR's index, so ShipFR won't use or replace it.`,
		not_a_file: `${file.path} isn't a regular file, so ShipFR won't use it.`,
		unreadable: `${file.path} can't be read, so searches read the files instead, slowly.`,
		newer: `${file.path} was built by a newer ShipFR (schema ${file.schema_version}), so searches read the files instead.`,
	};
	const problem = broken[file.state];
	if (problem !== undefined) {
		return [
			check(
				"index",
				"index",
				"fail",
				"store.index_unavailable",
				problem,
				file.state === "foreign" || file.state === "not_a_file"
					? `Move ${file.path} away, then run \`shipfr index rebuild\`.`
					: "shipfr index rebuild",
				facts,
			),
		];
	}
	const stale = status.value.projects.filter((p) => p.state === "stale" || p.state === "empty");
	if (file.state === "missing" && projects.length === 0) {
		return [
			check(
				"index",
				"index",
				"ok",
				null,
				"There is no search index yet, and no project to index: the first search makes it.",
				null,
				facts,
			),
		];
	}
	if (file.state === "missing" || file.state === "older" || stale.length > 0) {
		const why =
			file.state === "missing"
				? "There is no search index yet"
				: file.state === "older"
					? "The search index is from an older ShipFR"
					: `The search index is behind the files of ${stale.map((p) => p.project.key ?? p.project.uid).join(", ")}`;
		return [
			check(
				"index",
				"index",
				"warn",
				"index.bypassed",
				`${why}: the next search catches up first, so it is slower.`,
				"shipfr index rebuild",
				{
					...facts,
					projects: stale.slice(0, DETAILS_MAX).map((p) => ({
						key: p.project.key,
						uid: p.project.uid,
						state: p.state,
						out_of_date: p.out_of_date,
					})),
				},
			),
		];
	}
	return [check("index", "index", "ok", null, "The search index is current.", null, facts)];
}

// helpers

/**
 * Runs checks that may throw: a read that fails makes each named check `skipped`, with why in the message and the
 * failure's code in `details.reason`, so one unreadable file or folder never ends the report.
 */
async function guard(
	group: HealthGroup,
	names: readonly HealthCheckName[],
	about: Record<string, unknown>,
	what: string,
	run: () => Promise<HealthCheck | readonly HealthCheck[]>,
): Promise<HealthCheck[]> {
	try {
		const result = await run();
		return isChecks(result) ? [...result] : [result];
	} catch (error) {
		const reason = error instanceof PortFailure ? error.error.code : "internal";
		return names.map((name) =>
			check(
				group,
				name,
				"skipped",
				null,
				`${what}: not checked, a read failed (${messageOf(error)})`,
				null,
				{ ...about, reason },
			),
		);
	}
}

function isChecks(value: HealthCheck | readonly HealthCheck[]): value is readonly HealthCheck[] {
	return Array.isArray(value);
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function check(
	group: HealthGroup,
	name: HealthCheckName,
	status: HealthStatus,
	code: HealthCode | null,
	message: string,
	fix: string | null,
	details: Readonly<Record<string, unknown>> = {},
): HealthCheck {
	return {
		group,
		name,
		status,
		code: status === "ok" ? null : code,
		message,
		fix: status === "ok" ? null : fix,
		details,
	};
}

function count(checks: readonly HealthCheck[], status: HealthStatus): number {
	return checks.filter((c) => c.status === status).length;
}

function projectOf(project: ProjectDetail): HealthProject {
	return { uid: project.uid, key: project.key, path: project.path };
}

function shown(project: ProjectDetail): string {
	return project.key ?? project.path;
}

/** The project as `--project` takes it: its key when only it has that key, else its UID. */
function ref(project: ProjectDetail): string {
	const duplicated = project.diagnostics.some((d) => d.code === "registry.duplicate_key");
	return project.key !== null && !duplicated ? project.key : project.uid;
}

/** How many of each code; a project's diagnostics are its descriptor's or its registry entry's, so no file is named. */
function countCodes(
	diagnostics: readonly Diagnostic[],
): { readonly code: string; readonly count: number }[] {
	const counts = new Map<string, number>();
	for (const d of diagnostics) counts.set(d.code, (counts.get(d.code) ?? 0) + 1);
	return [...counts].map(([code, n]) => ({ code, count: n }));
}

/** Compares `a.b.c` versions numerically; a pre-release counts as its release. */
function compareVersions(a: string, b: string): number {
	const parts = (v: string): number[] =>
		v
			.split("-")[0]
			?.split(".")
			.map((n) => Number.parseInt(n, 10) || 0) ?? [];
	const [x, y] = [parts(a), parts(b)];
	for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
		const d = (x[i] ?? 0) - (y[i] ?? 0);
		if (d !== 0) return d;
	}
	return 0;
}

/** The shell the fixes are written for: PowerShell on Windows (ADR 0036), sh elsewhere and when none is given. */
function fixShell(deps: HealthDeps): FixShell {
	return deps.health.shell ?? "sh";
}
