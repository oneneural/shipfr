# Diagnostics

How core assembles `collectDiagnostics`, the bundle `shipfr diagnostics` writes ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#diagnostics-on-request-ship-105-ship-201-call-7)).

## The ports

`DiagnosticsPorts` (optional on `Ports`; the service's and the CLI's ShipFR have it, and without it the call is `internal`):

- `shipfr`: the version, Node, platform, architecture and install kind, which the app passes in.
- `homes`: the home as given and as its real path, both written `~`.
- `inspectDataFolder()`, `readSettings()` and `readLog(lines)`: the store's `createDiagnosticsFiles`, which looks and never writes.
- `serviceStatus()`: the service as `shipfr service status` finds it, asked the same way in-process and inside the service, so the two give the same bundle.
- `files`: the `.shipfr/` lister `export archive` uses, for the count of each record kind. Files in a folder ShipFR doesn't know are counted together as `<folder>`.

## What it reads of a project

Only what can be shown: the registry entry, the descriptor's diagnostics and `schema_version`, the mounts' warnings, each issue's diagnostics (from `listIssues`, with a claim reader that reads none, so the runtime store isn't opened), the `.shipfr/` file listing, the documents the index would hold (`currentFiles`, listed, not opened) and `index status`.
A diagnostic is kept as its code, severity, count and files; its message is dropped, since it can quote a path or a value. Issues that can't be read are the error's code on `.shipfr/issues`, and a `.shipfr/` that can't be listed `io.failure` on `.shipfr`.
A registry that can't be read gives no project, and `settings.readable` false.

## Masking, paths and the last pass

- **The log:** each line of `service.log` goes through `logLine` again (`<time> <code>: <message>` keeps its time and code; any other line is masked, escaped and bounded as a message is).
  A line that says what replaced the service (`replaced shipfr <version> (pid <pid>), asked for by …`) keeps what follows only when it is one of `SERVICE_STARTERS` (`service-starter.ts`), such as `shipfr mcp start`; anything after it, or anything else, is dropped or `another shipfr command`. An older ShipFR wrote the agent's or person's name there.
- **Every string and key** of the bundle is then masked with `[redacted:<pattern>]` (the detector and the live credentials), and `redactions` is counted before any path is rebuilt. Then every string is bounded to `DIAGNOSTICS_STRING_MAX` (4,096) characters.
- **Paths** (`diagnostics-paths.ts`, `pathCleaner`): each path is found by where it starts (after any mark that can't be in a name: an absolute path, `C:\` or `C:/`, a UNC path, `~/`, `~\` and the home's variables of each shell, another user's `~bob/`, `./` and `../`, a `file://` URL in any case (a Windows one from its drive, `file://C:\…` or `file:///C:/…`), and in log lines and a diagnostic's files a project-relative one in any script or a document's name alone) and ends only at a line's end, a colon and a space, the next path, or the closing mark of the quote or bracket it was opened in that no word's character follows (escaped in JSON's text too); what it takes past its end is hidden with it. One pass: a run of spaces is crossed in one step, and each `://` is found once.
  It is rebuilt from what ShipFR knows: a project's folder is `<KEY>`, then only `.shipfr/`, its folders, a record's ID (`ATL-42-….md`; an issue's with a registered key and its own suffix in its folder, `ATL-7-c1`, `ATL-7-q1-resolution`; a milestone's, epic's or request's in its folder's series) and fixed names (`project.md`, a preset workflow's, `AGENTS.md`, `CHANGELOG.md`, `README.md`) stay, and every other part is `<folder>`, `<file>.<ext>` or `<file>`, the extension, lower-cased, only when it is the last one and a kind of file (`EXTENSIONS`). A path under the home is `~/<path>` (one written from `~` or `$HOME` is read as under the home, and a Windows path's doubled `\\`, as in JSON's text, reads as one), the data folder keeps its place and its own files' names, any other is `<path>`. A web address keeps its scheme and host only (`https://github.com/<path>`); an API route (`/v1/…`) stays. Cleaning twice changes nothing.
- **`redactions`** counts each `[redacted:<pattern>]` in the bundle's text (masked here or by the funnel when the line was written) and each `content.secret_suspected` in the projects, by pattern.
- **The last pass** runs the detector over the pretty-printed text the file will hold; a match left is `internal`, and nothing is answered.
