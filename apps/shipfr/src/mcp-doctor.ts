import { constants } from "node:fs";
import { access, readFile, realpath, stat } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
import { kill } from "node:process";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	Diagnostic,
	DiagnosticCode,
	McpCheck,
	McpCheckName,
	McpClientName,
	McpDoctor,
	McpDoctorInput,
	McpEntry,
	McpProject,
	McpTools,
	Outcome,
	ServerInfo,
	ServiceControl,
	ShipfrApi,
	ShipfrError,
} from "@shipfr/contracts";
import { MCP_ENTRY_NAME } from "@shipfr/contracts";
import { MCP_PROTOCOL_VERSIONS } from "@shipfr/mcp";
import {
	type ClientConfigFormat,
	entryOf,
	isProcessAlive,
	readClientConfig,
	serversAt,
} from "@shipfr/store";
import { codexConfigPath } from "./mcp-setup.ts";

export interface McpDoctorDeps {
	/** The folder the client will start the server in. */
	readonly cwd: string;
	/** The environment the server is started with, as a client started from this shell would. */
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly home: string;
	readonly version: string;
	/** This `shipfr`'s script, to compare with the one on `PATH`; unknown in-process. */
	readonly entry?: string;
	readonly api: ShipfrApi;
	readonly service: ServiceControl;
	/** How long the handshake may take, and how long a closed server has to exit. */
	readonly handshakeMs?: number;
	readonly exitMs?: number;
}

const STDERR_TAIL = 2048;

/** A check's outcome while the doctor runs: its line, and the error it failed with or the warning it gave. */
interface Ran {
	readonly check: McpCheck;
	readonly error?: ShipfrError;
	readonly warning?: Diagnostic;
}

/**
 * `shipfr mcp doctor`: the checks a client depends on, in order (ADR 0015). A check that needs an earlier one that
 * failed is skipped; the first failed check is the command's error, with every check in `details.checks`.
 */
export async function mcpDoctor(
	deps: McpDoctorDeps,
	input: McpDoctorInput,
): Promise<Outcome<McpDoctor>> {
	const ran: Ran[] = [];
	const failed = (name: McpCheckName): boolean =>
		ran.some(
			(r) => r.check.name === name && (r.check.status === "fail" || r.check.status === "skipped"),
		);
	const skip = (name: McpCheckName, needs: McpCheckName): void => {
		ran.push({ check: check(name, "skipped", `Skipped: the ${needs} check failed.`) });
	};

	// shipfr: the program the client's entry names, found on PATH as the client finds it (call 10).
	const found = await onPath("shipfr", deps.env.PATH ?? "");
	ran.push(await shipfrCheck(deps, found));

	// project: the folder resolves to one registered project with a valid descriptor.
	const project = await projectCheck(deps);
	ran.push(project.ran);

	// agent: only with --agent or SHIPFR_AGENT.
	const agent = input.agent ?? nonEmpty(deps.env.SHIPFR_AGENT);
	if (agent !== undefined) {
		const profile = await deps.api.showAgent({ name: agent });
		ran.push(
			profile.ok
				? {
						check: check(
							"agent",
							"ok",
							`Agent profile ${agent} exists and is passed to mcp start.`,
							null,
							{
								agent,
							},
						),
					}
				: failure(
						"agent",
						profile.error.code === "not_found.agent"
							? {
									code: "invalid_input",
									message: `${agent} names no agent profile, so mcp start would refuse it.`,
									hint: `Run \`shipfr agent add ${agent}\`, or pick one from \`shipfr agent list\`.`,
									details: {
										field: "agent",
										value: agent,
										agents: profile.error.details?.agents ?? [],
									},
								}
							: profile.error,
					),
		);
	}

	// service: running, or started now, at this ShipFR's version.
	const service = await deps.service.start({});
	ran.push(
		service.ok
			? {
					check: check(
						"service",
						"ok",
						`The ShipFR service ${service.value.outcome === "started" ? "was started" : "runs"} at ${service.value.status.address} (version ${service.value.status.version}).`,
						null,
						{
							outcome: service.value.outcome,
							address: service.value.status.address,
							pid: service.value.status.pid,
							version: service.value.status.version,
						},
					),
				}
			: failure("service", service.error),
	);

	// mcp: `shipfr mcp start` from PATH in this folder, as the client starts it.
	let handshake: Handshake | null = null;
	const needs = (["shipfr", "project", "agent", "service"] as const).find((name) => failed(name));
	if (found === null || needs !== undefined || project.value === null) {
		skip("mcp", needs ?? "shipfr");
	} else {
		const result = await handshakeWith(deps, found, agent);
		if (!result.ok) ran.push(failure("mcp", result.error));
		else if (result.value.tools.count === 0) {
			ran.push(
				failure("mcp", {
					code: "mcp.no_tools",
					message: "ShipFR's MCP server started and listed no tools. This is a bug in ShipFR.",
					hint: "Run `shipfr diagnostics` and include the file in a report; nothing is sent.",
				}),
			);
		} else if (result.value.info?.project?.uid !== project.value.uid) {
			const problem = result.value.info?.project_problem;
			ran.push(
				failure("mcp", {
					code: "mcp.handshake_failed",
					message: `The MCP server started in ${deps.cwd} resolved ${result.value.info?.project?.key ?? problem?.code ?? "no project"}, not ${project.value.key ?? project.value.uid}.`,
					hint: "Check that the client's environment has the same SHIPFR_HOME as this shell.",
					details: { reason: "project", server_info: result.value.info },
				}),
			);
		} else {
			handshake = result.value;
			ran.push({
				check: check(
					"mcp",
					"ok",
					`mcp start answered over protocol ${result.value.protocol_version} with ${result.value.tools.count} tools, for ${project.value.key ?? project.value.uid}.`,
					null,
					{
						protocol_version: result.value.protocol_version,
						protocol_versions: [...MCP_PROTOCOL_VERSIONS],
						tools: result.value.tools,
					},
				),
			});
		}
	}

	// client: only with --client; read-only.
	if (input.client === "codex") ran.push(await clientCheck(deps, "codex", null));
	else if (input.client === "claude-code") {
		if (project.value === null) skip("client", "project");
		else {
			const folders = claudeCodeFolders(deps.cwd, project.value, project.bound);
			ran.push(await clientCheck(deps, "claude-code", folders));
		}
	}

	const checks = ran.map((r) => r.check);
	const warnings = ran.flatMap((r) => (r.warning === undefined ? [] : [r.warning]));
	const first = ran.find((r) => r.error !== undefined)?.error;
	if (first !== undefined) {
		return {
			ok: false,
			error: { ...first, details: { ...(first.details ?? {}), checks } },
		};
	}
	return {
		ok: true,
		value: {
			checks,
			project: project.value,
			protocol_version: handshake?.protocol_version ?? null,
			protocol_versions: [...MCP_PROTOCOL_VERSIONS],
			tools: handshake?.tools ?? { count: 0, names: [] },
		},
		warnings,
	};
}

function check(
	name: McpCheckName,
	status: McpCheck["status"],
	message: string,
	hint: string | null = null,
	details: Readonly<Record<string, unknown>> = {},
): McpCheck {
	return { name, status, message, hint, details };
}

function failure(name: McpCheckName, error: ShipfrError): Ran {
	return {
		check: check(name, "fail", error.message, error.hint ?? null, {
			code: error.code,
			...(error.details ?? {}),
		}),
		error,
	};
}

function warned(
	name: McpCheckName,
	code: DiagnosticCode,
	message: string,
	hint: string,
	details: Record<string, unknown>,
): Ran {
	return {
		check: check(name, "warn", message, hint, { code, ...details }),
		warning: { code, severity: "warning", message: `${message} ${hint}` },
	};
}

async function shipfrCheck(deps: McpDoctorDeps, found: string | null): Promise<Ran> {
	const self =
		deps.entry === undefined || deps.entry === ""
			? null
			: await realpath(deps.entry).catch(() => deps.entry ?? null);
	const details = { version: deps.version, path: self, on_path: found };
	if (found === null) {
		return failure("shipfr", {
			code: "mcp.not_on_path",
			message: "No shipfr is on PATH, so a client can't start ShipFR's MCP server.",
			hint: "Install ShipFR so the shipfr command is on PATH (see the README), then run `shipfr mcp doctor` again.",
			details,
		});
	}
	const real = await realpath(found).catch(() => found);
	if (self !== null && real !== self && !(await wraps(found, self))) {
		return warned(
			"shipfr",
			"mcp.path_mismatch",
			`The shipfr on PATH (${found}) isn't this one (${self}), and clients start the one on PATH.`,
			"Put this ShipFR first on PATH, or run the doctor of the one on PATH.",
			details,
		);
	}
	return {
		check: check("shipfr", "ok", `shipfr ${deps.version} is on PATH at ${found}.`, null, details),
	};
}

async function projectCheck(
	deps: McpDoctorDeps,
): Promise<{ ran: Ran; value: McpProject | null; bound?: string }> {
	const scope = { cwd: deps.cwd };
	const [shown, workflow] = await Promise.all([
		deps.api.showProject(scope),
		deps.api.showWorkflow({ scope }),
	]);
	if (!shown.ok) {
		// The doctor takes no --project: a client's server has only its folder to go on.
		const error =
			shown.error.code === "scope.no_project"
				? {
						...shown.error,
						hint: "Run the doctor in the folder your client starts the server in, inside a project, or register this folder with `shipfr project add`.",
					}
				: shown.error;
		return { ran: failure("project", error), value: null };
	}
	const p = shown.value;
	if (p.state === "invalid") {
		return {
			ran: failure("project", {
				code: "validation.failed",
				message: `${p.key ?? p.path}'s descriptor (.shipfr/project.md) is invalid, so MCP calls in it fail.`,
				hint: "Run `shipfr project show` for its diagnostics, and fix the file.",
				details: { path: p.path, diagnostics: p.diagnostics },
			}),
			value: null,
		};
	}
	const value: McpProject = {
		uid: p.uid,
		key: p.key,
		name: p.name,
		path: p.path,
		state: p.state,
		workflow: workflow.ok ? (workflow.value.workflow ?? "simple") : null,
		worktree: shown.worktree ?? null,
		route:
			shown.worktree !== undefined
				? "worktree"
				: shown.binding !== undefined
					? "binding"
					: "descriptor",
		binding: shown.binding ?? null,
	};
	const bound = (p.repositories ?? []).find((r) => r.key === shown.binding?.key)?.local?.path;
	const where =
		value.worktree !== null
			? ` (from the worktree ${value.worktree})`
			: shown.binding !== undefined
				? ` (through the bound repository ${shown.binding.key}, ${shown.binding.path_base ?? "whole repository"}, bound at ${bound ?? shown.binding.root})`
				: "";
	return {
		ran: {
			check: check(
				"project",
				"ok",
				`${deps.cwd} resolves to ${p.key ?? p.uid} (${p.name ?? "unnamed"}) at ${p.path}${where}.`,
				null,
				value as unknown as Record<string, unknown>,
			),
		},
		value,
		...(bound === undefined ? {} : { bound }),
	};
}

interface Handshake {
	readonly protocol_version: string;
	readonly tools: McpTools;
	readonly info: ServerInfo | null;
}

/**
 * Starts `shipfr mcp start` as a client does, with the MCP SDK's client: the handshake within the deadline, every
 * page of `tools/list`, then `server_info`. Then it closes the server's input, and kills a server that hasn't exited.
 */
async function handshakeWith(
	deps: McpDoctorDeps,
	command: string,
	agent: string | undefined,
): Promise<Outcome<Handshake>> {
	const transport = new StdioClientTransport({
		command,
		args: ["mcp", "start", ...(agent === undefined ? [] : ["--agent", agent])],
		cwd: deps.cwd,
		env: definedOnly(deps.env),
		stderr: "pipe",
	});
	let stderr = "";
	transport.stderr?.on("data", (chunk: Buffer) => {
		stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_TAIL);
	});
	let exited = false;
	transport.onclose = () => {
		exited = true;
	};
	const client = new Client({ name: "shipfr-doctor", version: deps.version });
	const failed = (reason: "exited" | "timeout" | "protocol", message: string): Outcome<never> => ({
		ok: false,
		error: {
			code: "mcp.handshake_failed",
			message,
			hint:
				reason === "timeout"
					? "Run `shipfr mcp start` in this folder yourself to see what it waits on."
					: "Run `shipfr mcp start` in this folder yourself and read what it prints on stderr.",
			details: { reason, stderr },
		},
	});
	const deadline = deps.handshakeMs ?? 10_000;
	let timer: NodeJS.Timeout | undefined;
	try {
		const timeout = new Promise<"timeout">((resolve) => {
			timer = setTimeout(() => resolve("timeout"), deadline);
		});
		const run = (async (): Promise<Handshake> => {
			await client.connect(transport);
			const names: string[] = [];
			let cursor: string | undefined;
			do {
				const page = await client.listTools(cursor === undefined ? {} : { cursor });
				names.push(...page.tools.map((t) => t.name));
				cursor = page.nextCursor;
			} while (cursor !== undefined);
			let info: ServerInfo | null = null;
			if (names.includes("server_info")) {
				const result = await client.callTool({ name: "server_info", arguments: {} });
				const envelope = result.structuredContent as
					| { ok?: boolean; data?: ServerInfo }
					| undefined;
				info = envelope?.ok === true && envelope.data !== undefined ? envelope.data : null;
			}
			return {
				protocol_version: client.getNegotiatedProtocolVersion() ?? "",
				tools: { count: names.length, names },
				info,
			};
		})();
		const outcome = await Promise.race([run, timeout]);
		if (outcome === "timeout") {
			run.catch(() => undefined);
			return failed(
				"timeout",
				`shipfr mcp start didn't finish its handshake within ${deadline / 1000} s.`,
			);
		}
		return { ok: true, value: outcome, warnings: [] };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return exited
			? failed("exited", `shipfr mcp start exited before its handshake finished: ${message}`)
			: failed("protocol", `shipfr mcp start spoke no protocol the doctor agrees with: ${message}`);
	} finally {
		clearTimeout(timer);
		await closeServer(client, transport, deps.exitMs ?? 5_000);
	}
}

/** Closes the server's input; a server still running after `ms` is killed. */
async function closeServer(
	client: Client,
	transport: StdioClientTransport,
	ms: number,
): Promise<void> {
	const pid = transport.pid;
	let timer: NodeJS.Timeout | undefined;
	await Promise.race([
		client.close().catch(() => undefined),
		new Promise((resolve) => {
			timer = setTimeout(resolve, ms);
		}),
	]);
	clearTimeout(timer);
	if (pid !== null && isProcessAlive(pid)) {
		try {
			kill(pid, "SIGKILL");
		} catch {
			// It exited meanwhile.
		}
	}
}

/**
 * Where Claude Code started in `cwd` looks for its entry (SHIP-284): `.mcp.json` in each folder from `cwd` up to the
 * root of the work tree it runs in (a binding's root, another worktree's root, or the project folder). `written` is
 * where `mcp setup` writes it, the bound or registered checkout, which another worktree gets only through Git.
 */
interface ClaudeCodeFolders {
	readonly reads: readonly string[];
	readonly written: string;
	readonly checkout: "bound" | "registered";
}

function claudeCodeFolders(
	cwd: string,
	project: McpProject,
	bound: string | undefined,
): ClaudeCodeFolders {
	const root = project.binding?.root ?? project.worktree ?? project.path;
	return {
		reads: foldersUp(cwd, root),
		written: project.binding === null ? project.path : (bound ?? project.path),
		checkout: project.binding === null ? "registered" : "bound",
	};
}

/** `from` and each folder above it up to `root`, nearest first; only `root` when `from` isn't inside it. */
function foldersUp(from: string, root: string): string[] {
	const top = resolve(root);
	const out: string[] = [];
	for (let at = resolve(from); ; at = dirname(at)) {
		out.push(at);
		if (at === top) return out;
		if (dirname(at) === at) return [top];
	}
}

interface Place {
	readonly path: string;
	readonly format: ClientConfigFormat;
	readonly at: string[];
}

interface Found {
	readonly runs: boolean;
	readonly place: Place;
	readonly name: string;
	readonly entry: McpEntry;
}

/**
 * ShipFR's entry in these files: the first that runs `shipfr mcp start`, else the first other entry that is ShipFR's.
 * An entry is ShipFR's only when its command is `shipfr` or its name is the one setup writes (SHIP-287): another
 * tool's server, such as `backlog mcp start`, is never ShipFR's, whatever its args.
 */
async function findEntry(places: readonly Place[]): Promise<Found | null> {
	let other: Found | null = null;
	for (const place of places) {
		const read = await readClientConfig(place.path, place.format);
		// A missing or broken file holds no entry; it is the client's, and the doctor only reads it.
		if (!read.ok) continue;
		const servers = serversAt(read.value.value, place.at) ?? {};
		for (const [name, value] of Object.entries(servers)) {
			const entry = entryOf(value);
			if (entry === null || !(runsShipfr(entry.command) || name === MCP_ENTRY_NAME)) continue;
			if (runsShipfr(entry.command) && startsMcp(entry.args)) {
				return { runs: true, place, name, entry };
			}
			other ??= { runs: false, place, name, entry };
		}
	}
	return other;
}

/** Read-only: does the client's file hold ShipFR's entry, running `shipfr mcp start`? */
async function clientCheck(
	deps: McpDoctorDeps,
	client: McpClientName,
	folders: ClaudeCodeFolders | null,
): Promise<Ran> {
	const claude = join(deps.home, ".claude.json");
	const places: Place[] =
		folders === null
			? [{ path: codexConfigPath(deps.env, deps.home), format: "toml", at: ["mcp_servers"] }]
			: [
					...folders.reads.map((folder) => ({
						path: join(folder, ".mcp.json"),
						format: "json" as const,
						at: ["mcpServers"],
					})),
					// Claude Code's own file, read only: its local scope, under the folder it starts in, and its user scope.
					...folders.reads.map((folder) => ({
						path: claude,
						format: "json" as const,
						at: ["projects", folder, "mcpServers"],
					})),
					{ path: claude, format: "json", at: ["mcpServers"] },
				];
	const found = await findEntry(places);
	if (found?.runs === true) {
		return {
			check: check(
				"client",
				"ok",
				`${client} has the entry ${found.name} in ${found.place.path}.`,
				null,
				{ client, path: found.place.path, name: found.name, entry: found.entry },
			),
		};
	}
	if (found !== null) {
		const runs = [found.entry.command, ...found.entry.args].join(" ");
		return warned(
			"client",
			"mcp.client_entry_differs",
			`${client}'s entry ${found.name} in ${found.place.path} runs \`${runs}\`, not \`shipfr mcp start\`.`,
			`Run \`shipfr mcp setup ${client} --write --replace --name ${found.name}\` to point it at shipfr.`,
			{ client, path: found.place.path, name: found.name, command: found.entry.command },
		);
	}
	const paths = places.map((p) => p.path).filter((p, i, all) => all.indexOf(p) === i);
	// The file setup wrote, in a checkout this worktree gets it from only through Git.
	if (folders !== null && !folders.reads.includes(resolve(folders.written))) {
		const written: Place = {
			path: join(folders.written, ".mcp.json"),
			format: "json",
			at: ["mcpServers"],
		};
		const there = await findEntry([written]);
		if (there?.runs === true) {
			const here = join(folders.reads.at(-1) ?? deps.cwd, ".mcp.json");
			return warned(
				"client",
				"mcp.client_not_configured",
				`${client} has the entry ${there.name} in ${written.path}, the ${folders.checkout} checkout's, but started here it reads ${here}, which has none.`,
				`Commit ${written.path} and bring that commit into this worktree: a worktree gets .mcp.json only through Git.`,
				{ client, paths, written: written.path },
			);
		}
	}
	return warned(
		"client",
		"mcp.client_not_configured",
		`${client} has no entry that starts shipfr mcp start (looked in ${paths.join(", ")}).`,
		`Run \`shipfr mcp setup ${client} --write\`.`,
		{ client, paths },
	);
}

/** The command of ShipFR's entry: `shipfr`, or a path to it. */
function runsShipfr(command: string): boolean {
	return command === "shipfr" || /[/\\]shipfr$/.test(command);
}

/** `mcp` followed by `start` among the args. */
function startsMcp(args: readonly string[]): boolean {
	return args.some((arg, i) => arg === "mcp" && args[i + 1] === "start");
}

/** The most of a wrapper script `wraps` reads: shims are a few hundred bytes. */
const WRAPPER_BYTES = 64 * 1024;

/**
 * Whether `script` is a wrapper that runs `entry`: a text file starting with `#!` that names it, by an absolute path
 * or one relative to the script's folder (`$basedir/...`, as pnpm's and npm's shims write it), symlinks resolved.
 * Version managers and package managers put such a script on PATH, and it runs this same ShipFR.
 */
async function wraps(script: string, entry: string): Promise<boolean> {
	let text: string;
	try {
		if ((await stat(script)).size > WRAPPER_BYTES) return false;
		text = await readFile(script, "utf8");
	} catch {
		return false;
	}
	if (!text.startsWith("#!")) return false;
	const folder = dirname(script);
	const named = new Set<string>();
	for (const [, base, path] of text.matchAll(
		/(\$\{?basedir\}?|\$\(dirname "\$0"\))?(\/[^\s"'`;|&<>()$]+)/g,
	)) {
		if (path === undefined) continue;
		named.add(base === undefined ? path : resolve(folder, `.${path}`));
	}
	for (const path of named) {
		if ((await realpath(path).catch(() => null)) === entry) return true;
	}
	return false;
}

/** The first executable `name` on a PATH, as a shell finds it; null when there is none. */
async function onPath(name: string, path: string): Promise<string | null> {
	for (const folder of path.split(delimiter)) {
		if (folder === "") continue;
		const candidate = join(folder, name);
		try {
			if (!(await stat(candidate)).isFile()) continue;
			await access(candidate, constants.X_OK);
			return candidate;
		} catch {
			// Not here.
		}
	}
	return null;
}

function definedOnly(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) if (value !== undefined) out[key] = value;
	return out;
}

function nonEmpty(value: string | undefined): string | undefined {
	return value === undefined || value === "" ? undefined : value;
}
