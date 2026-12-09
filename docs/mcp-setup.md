# Connect a coding agent

Set up Claude Code or Codex to start ShipFR's MCP server in one step, then check the connection. The rules are in [ADR 0015](adr/0015-the-context-pack-and-mcp-setup-and-preflight.md).

## Set up

From the project's folder:

```bash
shipfr mcp setup claude-code          # prints the command and the entry; writes nothing
shipfr mcp setup claude-code --write  # adds the entry to the project's .mcp.json
shipfr mcp setup codex --write        # adds the entry to Codex's config.toml
```

Without `--write`, setup prints the client's own command (run that instead if you prefer), the file `--write` would edit, what that file holds now, and the text it would add. It never runs the client.

| Client | The client's own command | The file `--write` edits | For |
| --- | --- | --- | --- |
| Claude Code | `claude mcp add --scope project shipfr -- shipfr mcp start` | `.mcp.json` in the project root | This project, shared through its repository |
| Codex | `codex mcp add shipfr -- shipfr mcp start` | `$CODEX_HOME/config.toml`, else `~/.codex/config.toml` | Every folder you run Codex in |

- **The entry** runs `shipfr mcp start` and holds no path, token or environment. The server finds its project from the folder the client starts it in.
- **`--write` adds one entry and keeps every other byte** of the file: comments, order, indentation and the other servers. A second run changes nothing. A missing file is created (mode 0600, its folder 0700). ShipFR never removes an entry; `claude mcp remove` and `codex mcp remove` do.
- **An entry of the same name that runs something else** is refused (`setup.entry_exists`, exit 4). `--replace` gives it ShipFR's `command` and `args` and keeps its other keys. `--name <name>` picks another name.
- **A file ShipFR can't parse** is left as it is (`setup.config_invalid`, exit 5). So is an entry it can't add or change as a whole (`setup.config_unsupported`, exit 5): use the client's own command then.
- **Claude Code** asks you to approve a project's servers the first time it starts there. ShipFR never writes `~/.claude.json`, which Claude Code rewrites while it runs. From another Git worktree, setup writes `.mcp.json` in the registered checkout; commit it for worktrees to have it.
- **Codex** starts the server in its working folder (where you run it, or `-C <folder>`), so one entry serves every project.
- **`--agent <name>`** adds `--agent <name>` to the entry's `args`; the profile must exist (`shipfr agent add`).
  In Claude Code's shared `.mcp.json` setup warns (`setup.agent_shared`): another person may have no such profile.
  Set `SHIPFR_AGENT` in your own launcher instead: `mcp start` reads it when the entry names no `--agent`.

`--json` prints the setup envelope (`mcp.setup`): the entry, the client's command, the file and its state (`absent`, `missing_entry`, `same` or `differs`), the snippet and, with `--write`, the change (`added`, `replaced` or `unchanged`), the file's revisions and the lines added.

## Check

Run `shipfr doctor` first: it checks your install, data folder, service and projects, changes nothing, and names the fix for each problem ([guide](guide.md#check-your-setup)).
Then run the preflight in the folder the client starts the server in:

```bash
shipfr mcp doctor                      # shipfr on PATH, the project, the service, mcp start and its tools
shipfr mcp doctor --client claude-code # also checks Claude Code has the entry
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/mcp-doctor-dark.webp">
  <img src="assets/mcp-doctor-light.webp" width="720" alt="shipfr mcp doctor in a terminal: every check passes">
</picture>

<details>
<summary>The same output as text</summary>

```text
ok    shipfr   shipfr 0.9.0 is on PATH at /usr/local/bin/shipfr.
ok    project  ~/dev/atlas resolves to ATL (Atlas) at ~/dev/atlas.
ok    service  The ShipFR service runs at http://127.0.0.1:52817 (version 0.9.0).
ok    mcp      mcp start answered over protocol 2025-11-25 with 77 tools, for ATL.
ok    client   claude-code has the entry shipfr in ~/dev/atlas/.mcp.json.
Ready: a client started here gets ShipFR's 77 tools for ATL over MCP 2025-11-25.
```

</details>

The doctor starts `shipfr mcp start` from `PATH`, as the client would, and talks to it with the MCP SDK's client. The first failed check is the command's error, with its fix:

| Fails with | When | Fix |
| --- | --- | --- |
| `mcp.not_on_path` (exit 3) | No `shipfr` on `PATH` | Install ShipFR so `shipfr` is on `PATH` |
| `scope.no_project` (exit 3), `scope.ambiguous` (exit 4) | The folder is in no registered project, or in more than one | Run it in the project's folder, or `shipfr project add` |
| `validation.failed` (exit 5) | The project's descriptor is invalid | `shipfr project show` lists why |
| `service.start_failed`, `service.version_mismatch` (exit 6) | The local service doesn't start, or runs another version | `shipfr service stop`, then run the doctor again |
| `mcp.handshake_failed` (exit 6) | `mcp start` exited, timed out (10 s) or resolved another project; `details.stderr` has its last 2 KiB | Run `shipfr mcp start` there yourself and read its stderr |
| `mcp.no_tools` (exit 1) | The server listed no tools | A bug: report it |

Warnings don't fail the doctor:

- A `shipfr` on `PATH` that isn't the one you ran (`mcp.path_mismatch`). A wrapper script that runs this one, as some package and version managers install, counts as this one.
- With `--client`, no entry for ShipFR (`mcp.client_not_configured`), or ShipFR's entry running something other than `shipfr mcp start` (`mcp.client_entry_differs`).

- **ShipFR's entry** is one whose command is `shipfr` (or a path to it) or whose name is `shipfr`. Other servers, such as another tool's `backlog mcp start`, are left alone: the doctor never suggests replacing them.
- **For Claude Code** the doctor reads `.mcp.json` in the folder it runs in and each folder above it up to the root of its work tree: the project folder, the Git worktree, or the bound repository's checkout or worktree when the project lives in the ShipFR home.
  It also reads, never writes, `~/.claude.json` for entries added with `claude mcp add` without `--scope project`.
  In a worktree whose `.mcp.json` is missing while the checkout setup wrote it in has the entry, the warning says so: commit the file and bring it into the worktree.

The doctor can't see the `PATH` and environment of a client started some other way (from the Dock, or by another launcher).
Inside a session an agent calls the MCP tool `server_info` to see the same from its side: ShipFR's version, the protocol agreed, its session, the folder, the project its calls use (or `project_problem` with the fix) and the tools.

## Waiting for an answer

An agent that asks a person with `issue_ask` waits for the answer with `request_show` and `wait_seconds`, at most 50 seconds a call; it calls again to wait longer.
The cap sits under the 60-second request timeout of the MCP SDK's client, which several clients keep for tool calls, and progress notifications don't extend every client's limit.
If your client gives up on tool calls sooner, raise its limit above 50 seconds:

- **Claude Code:** the `MCP_TOOL_TIMEOUT` environment variable, in milliseconds, in the environment Claude Code starts in.
- **Codex:** `tool_timeout_sec` under ShipFR's `[mcp_servers.shipfr]` entry in `config.toml`.

A cancelled call, or a client that disconnects, ends the wait at once.

## Tested clients

Checked on 2026-12-03 under a temporary `HOME` and `CODEX_HOME`, with no model called:

| Client | Version | What was checked |
| --- | --- | --- |
| Claude Code | 2.1.335 | `claude mcp add --scope project` writes the `.mcp.json` shape ShipFR reads and writes (its `type` and `env` keys kept); `claude mcp list` reads the entry `--write` added and, once the project's server is approved, starts `shipfr mcp start` and reports it connected |
| Codex | 0.172.0 | `codex mcp add` writes the same bytes `--write` adds to its `config.toml`; `codex mcp list` reads the entry; `codex exec` starts the server in its working folder (where it runs, or `-C`) |

Codex asks you to trust the repository root when you start it in a linked worktree of a repository it doesn't trust yet.
