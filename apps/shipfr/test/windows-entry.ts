import type { McpEntry } from "@shipfr/contracts";
import { windowsTool } from "@shipfr/store";

// The entry a client starts ShipFR's MCP server by on Windows, as `mcp setup` gives it, written out here rather than
// taken from the code under test: cmd by its full path, and the variable that has it look only on the PATH (SHIP-518).

/** cmd in the system folder, the runner's own. */
export const CMD = windowsTool("cmd", {});
export const ONLY_PATH = "NoDefaultCurrentDirectoryInExePath";
export const CMD_ENV = { [ONLY_PATH]: "1" } as const;

/** `cmd /c <command> mcp start <flags>`, as the new entry. */
export function throughCmd(command: string, ...flags: string[]): McpEntry {
	return { command: CMD, args: ["/c", command, "mcp", "start", ...flags], env: CMD_ENV };
}

/** Claude Code's command that adds an entry of the person's own, up to its name. */
export const CLAUDE_ADD = ["claude", "mcp", "add", "--env", `${ONLY_PATH}=1`, "--scope", "local"];

/** Claude Code's whole command for the entry named `shipfr`. */
export const CLAUDE_LOCAL = [...CLAUDE_ADD, "shipfr", "--", CMD, "/c", "shipfr", "mcp", "start"];
