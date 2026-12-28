import { execFile } from "node:child_process";
import { platform as osPlatform } from "node:os";
import { kill } from "node:process";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
	type Diagnostic,
	type DiagnosticCode,
	MCP_ENTRY_NAME,
	type McpCheck,
	type McpCheckName,
	type McpClientName,
	type McpDoctor,
	type McpDoctorInput,
	type McpProject,
	type McpTools,
	type Outcome,
	type ServerInfo,
	type ServiceControl,
	type ShipfrApi,
	type ShipfrError,
} from "@shipfr/contracts";
import { pathCheck } from "@shipfr/core";
import { MCP_PROTOCOL_VERSIONS } from "@shipfr/mcp";
import { findShipfr, isProcessAlive, windowsTool } from "@shipfr/store";
import {
	type ClaudeCodeFolders,
	claudeCodeFolders,
	type McpEntryRead,
	readMcpEntries,
	sentence,
	severity,
} from "./mcp-clients.ts";
import { windowsEntry } from "./mcp-entry.ts";
import type { EntryAgent } from "./mcp-entry-agent.ts";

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
	/** The folder of the machine's own Codex files; the system's when left out. */
	readonly codexSystem?: string;
	/** The system the client runs on; this one's when left out. Windows starts the entry through `cmd /c` (ADR 0036). */
	readonly platform?: NodeJS.Platform;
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
	const shipfr = await shipfrCheck(deps);
	const found = shipfr.found;
	ran.push(shipfr.ran);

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

	// service: running, or started now, at this ShipFR's version (read-only, a control that sends the read token).
	const service = await deps.service.start({ keep_older: true });
	ran.push(
		service.ok
			? {
					check: check(
						"service",
						"ok",
						`The ShipFR service ${service.value.outcome === "started" ? "was started" : "runs"} at ${service.value.status.address} (version ${service.value.status.version}${service.value.status.version === deps.version ? "" : `; this shipfr is ${deps.version}`}).`,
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
		const result = await handshakeWith(deps, found, agent, input.read_only === true);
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

	// access: only with --read-only (ADR 0035): the server says every write is refused.
	if (input.read_only === true) {
		if (handshake === null) skip("access", "mcp");
		else if (handshake.info?.access === "read") {
			ran.push({
				check: check(
					"access",
					"ok",
					"mcp start --read-only is read-only: the service refuses every write it sends with access.read_only.",
					null,
					{ access: "read" },
				),
			});
		} else {
			ran.push(
				failure("access", {
					code: "mcp.handshake_failed",
					message: `mcp start --read-only reported access ${handshake.info?.access ?? "unknown"}, not read, so its writes would not be refused.`,
					hint: "Check that the shipfr on PATH is this version: run `shipfr --version` and `shipfr doctor`.",
					details: { reason: "access", access: handshake.info?.access ?? null },
				}),
			);
		}
	}

	// client: only with --client; read-only.
	if (input.client === "codex") ran.push(...(await clientChecks(deps, "codex", null, input)));
	else if (input.client === "claude-code") {
		if (project.value === null) skip("client", "project");
		else {
			const root = project.value.binding?.root ?? project.value.worktree ?? project.value.path;
			const folders = claudeCodeFolders(deps.cwd, {
				root,
				written:
					project.value.binding === null
						? project.value.path
						: (project.bound ?? project.value.path),
				checkout: project.value.binding === null ? "registered" : "bound",
			});
			ran.push(...(await clientChecks(deps, "claude-code", folders, input)));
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

/** `shipfr`: core's `install/path` judgement (ADR 0034), as this check's line. */
async function shipfrCheck(deps: McpDoctorDeps): Promise<{ ran: Ran; found: string | null }> {
	const located = await findShipfr({
		path: deps.env.PATH ?? "",
		entry: deps.entry,
		version: deps.version,
		platform: deps.platform ?? osPlatform(),
		...(deps.env.PATHEXT === undefined ? {} : { pathext: deps.env.PATHEXT }),
	});
	const judged = pathCheck(located);
	const details = judged.details as Record<string, unknown>;
	if (judged.status === "fail") {
		return {
			ran: failure("shipfr", {
				code: "mcp.not_on_path",
				message: "No shipfr is on PATH, so a client can't start ShipFR's MCP server.",
				hint: "Install ShipFR so the shipfr command is on PATH (see the README), then run `shipfr mcp doctor` again.",
				details,
			}),
			found: null,
		};
	}
	if (judged.status === "warn") {
		return {
			ran: warned("shipfr", "mcp.path_mismatch", judged.message, judged.fix ?? "", details),
			found: located.onPath,
		};
	}
	return {
		ran: { check: check("shipfr", "ok", judged.message, null, details) },
		found: located.onPath,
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
 * What the doctor starts: the `shipfr` found on PATH with `mcp start`, or on Windows the entry `mcp setup` gives there,
 * `cmd /c shipfr mcp start`, which finds npm's `shipfr.cmd` on PATH as a client's entry does (ADR 0036, call 11). cmd
 * itself is the system folder's, never one from the PATH or the project's folder (SHIP-364.28).
 */
export function doctorCommand(
	platform: NodeJS.Platform,
	found: string,
	agent: string | undefined,
	readOnly: boolean,
	env: McpDoctorDeps["env"],
): { readonly command: string; readonly args: string[]; readonly env: Record<string, string> } {
	const args = [
		"mcp",
		"start",
		...(readOnly ? ["--read-only"] : []),
		...(agent === undefined ? [] : ["--agent", agent]),
	];
	if (platform !== "win32") return { command: found, args, env: {} };
	const entry = windowsEntry({ command: "shipfr", args }, env);
	return { command: entry.command, args: [...entry.args], env: { ...entry.env } };
}

/**
 * Starts `shipfr mcp start` as a client does, with the MCP SDK's client: the handshake within the deadline, every
 * page of `tools/list`, then `server_info`. Then it closes the server's input, and kills a server that hasn't exited.
 */
async function handshakeWith(
	deps: McpDoctorDeps,
	found: string,
	agent: string | undefined,
	readOnly: boolean,
): Promise<Outcome<Handshake>> {
	const os = deps.platform ?? osPlatform();
	const start = doctorCommand(os, found, agent, readOnly, deps.env);
	const transport = new StdioClientTransport({
		command: start.command,
		args: start.args,
		cwd: deps.cwd,
		env: { ...definedOnly(deps.env), ...start.env },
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
		await closeServer(client, transport, deps.exitMs ?? 5_000, os, deps.env);
	}
}

/**
 * Closes the server's input; a server still running after `ms` is killed. On Windows the process is cmd, so its
 * tree goes with it (`taskkill /T`): ending cmd alone would leave the server running.
 */
async function closeServer(
	client: Client,
	transport: StdioClientTransport,
	ms: number,
	os: NodeJS.Platform,
	env: McpDoctorDeps["env"],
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
	if (pid === null || !isProcessAlive(pid)) return;
	if (os === "win32") {
		await new Promise((resolve) => {
			const taskkill = windowsTool("taskkill", env);
			execFile(taskkill, ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, resolve);
		});
		return;
	}
	try {
		kill(pid, "SIGKILL");
	} catch {
		// It exited meanwhile.
	}
}

/**
 * Read-only: every entry for ShipFR that the client starts (SHIP-680), each its own `client` check, judged by the one
 * reader `shipfr doctor` uses too (ADR 0034). The worst comes first, so whoever reads one check reads that one.
 */
async function clientChecks(
	deps: McpDoctorDeps,
	client: McpClientName,
	folders: ClaudeCodeFolders | null,
	input: McpDoctorInput,
): Promise<Ran[]> {
	const reads = await readMcpEntries(
		{
			home: deps.home,
			env: deps.env,
			platform: deps.platform ?? osPlatform(),
			cwd: deps.cwd,
			...(deps.entry === undefined ? {} : { entry: deps.entry }),
			...(deps.codexSystem === undefined ? {} : { codexSystem: deps.codexSystem }),
		},
		client,
		folders,
	);
	const ran = await Promise.all(reads.map((read) => clientCheck(deps, read, input)));
	const rank = ({ check }: Ran): number => severity(check.status, check.details);
	return ran.sort((a, b) => rank(a) - rank(b));
}

/**
 * One entry's check. An entry whose agent profile doesn't exist fails, as `mcp start` refuses it (SHIP-402). With
 * `--read-only`, an entry that starts the server without it warns (ADR 0035), and with `--agent`, one that names
 * another agent.
 */
async function clientCheck(
	deps: McpDoctorDeps,
	read: McpEntryRead,
	input: McpDoctorInput,
): Promise<Ran> {
	const { client } = read;
	const { name, path } = read.details as { name?: string; path?: string };
	const subject =
		read.subject ?? `${client}'s entry ${name ?? MCP_ENTRY_NAME} in ${path ?? "its file"}`;
	const { agent } = read;
	if (agent !== undefined) {
		const refused = await agentRefused(deps, read, agent);
		if (refused !== null) return refused;
	}
	if (input.read_only === true && read.access === "refused") {
		return warned(
			"client",
			"mcp.client_entry_differs",
			sentence(
				`${subject} has --read-only as another option's value or after --, where mcp start refuses it, so it doesn't start.`,
			),
			read.repair?.({ read_only: true }) ?? `Change it in ${path ?? "its file"}.`,
			{ ...read.details, starts: false },
		);
	}
	if (input.read_only === true && read.access === "write") {
		const without = "starts shipfr mcp start without --read-only, so its agent can write.";
		return warned(
			"client",
			"mcp.client_entry_differs",
			read.status === "ok" ? sentence(`${subject} ${without}`) : `${read.message} It ${without}`,
			read.repair?.({ read_only: true }) ?? `Add --read-only to it in ${path ?? "its file"}.`,
			{ ...read.details, read_only: false },
		);
	}
	// The entry's own agent, not one it inherits: that one is this shell's, which `--agent` stood in for.
	if (
		agent !== undefined &&
		agent.from !== "client" &&
		input.agent !== undefined &&
		agent.name !== input.agent
	) {
		return warned(
			"client",
			"mcp.client_entry_differs",
			`${startsWith(read, agent)}, not the ${input.agent} this doctor checked.`,
			`Run the doctor without --agent, or change it in ${read.agentFile ?? path ?? "its file"}.`,
			{ ...read.details, agent: agent.text },
		);
	}
	if (read.status === "ok")
		return { check: check("client", "ok", read.message, null, read.details) };
	return warned(
		"client",
		read.code ?? "mcp.client_not_configured",
		read.message,
		read.hint ?? `Run \`shipfr mcp setup ${client} --write\`.`,
		{ ...read.details },
	);
}

/** The failure of an entry whose agent profile `mcp start` would refuse, looked up as it looks it up; null when it's fine. */
async function agentRefused(
	deps: McpDoctorDeps,
	read: McpEntryRead,
	agent: EntryAgent,
): Promise<Ran | null> {
	const profile = await deps.api.showAgent({ name: agent.name });
	if (profile.ok) return null;
	const { code, details } = profile.error;
	// The lookup's own words can repeat the name, which can hold the value of a variable of the shell (SHIP-681).
	const written = agent.text === agent.name;
	// `invalid_input`: a name no profile can have, which `agent add` refuses too.
	const unknown = code === "not_found.agent";
	if (!unknown && code !== "invalid_input") {
		if (written) return failure("client", profile.error);
		return failure("client", {
			code,
			message: `${startsWith(read, agent)}, and ShipFR couldn't look that agent profile up.`,
			hint: "Run `shipfr agent list` to see why.",
		});
	}
	const change = `${agent.from === "client" ? "set SHIPFR_AGENT" : `change it in ${read.agentFile ?? read.details.path}`} to one from \`shipfr agent list\`.`;
	return failure("client", {
		code: "invalid_input",
		message: `${startsWith(read, agent)}, which names no agent profile, so mcp start would refuse it.`,
		hint:
			unknown && written
				? `Run \`shipfr agent add ${agent.name}\`, or ${change}`
				: `${change.charAt(0).toUpperCase()}${change.slice(1)}`,
		details: { ...read.details, field: "agent", value: agent.text, agents: details?.agents ?? [] },
	});
}

/** The entry and its agent, as the person finds them in the file: the flag, or the variable and where it is set. */
function startsWith(
	{ client, details, subject }: McpEntryRead,
	{ text, from }: EntryAgent,
): string {
	const agent =
		from === "args"
			? `--agent ${text}`
			: `SHIPFR_AGENT=${text} ${from === "env" ? "in its env" : "from this shell"}`;
	const entry = subject ?? `${client}'s entry ${details.name} in ${details.path}`;
	return sentence(`${entry} starts the server with ${agent}`);
}

function definedOnly(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) if (value !== undefined) out[key] = value;
	return out;
}

function nonEmpty(value: string | undefined): string | undefined {
	return value === undefined || value === "" ? undefined : value;
}
