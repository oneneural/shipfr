# Size limits

How core applies the six size limits a person sets ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#size-limits-ship-107-calls-1-8)). The table of defaults and bounds is `LIMIT_SPECS` in `@shipfr/contracts`.

## Where the values come from

- **`Ports.limits`** (`LimitsSource`, `current()`): the store's `createFileLimits` reads `config.json`'s `limits`, so a change is seen at the next call. `limitsOf(ports)` falls back to the content reader's source, then to `DEFAULT_LIMITS` (the memory ports of the tests).
- **`Ports.settings`** (`SettingsStore`): reads and writes `limits` under the registry lock.
- **`Ports.runningService`:** the `request_bytes` a running service read when it started, or null when none runs; only `setSettings` asks it.

## The refusal

`limitExceededError(limit, max, size, subject, path?)` (`limits.ts`) builds every `limit.exceeded`: category `validation_failed`, `details: { limit, max, size, path? }`, a message such as `ATL-42's body would be 1,310,720 bytes, more than document_bytes (1,048,576), so nothing was written.` and the hint `Raise it with shipfr settings set limits.<name> <size>.` (`<count>` for `bulk_items`).

| Limit | Refused where |
| --- | --- |
| `document_bytes` | the content store, at any write whose file would be larger (thrown as a `PortFailure`); a document's create, update and append, before the write; a rename that would grow a linking document |
| `bulk_items` | `bulkEditIssues`, before any item |
| `document_bytes`, a document of an import | a planned document larger is a refused record (`limit.exceeded` in the report's `invalid`), in the dry run and the import, so nothing is written |
| `document_bytes`, in `import markdown` | each source file larger is a refused record (`limit.exceeded` in the report's `invalid`), so the plan fails (ADR 0034) |
| `document_bytes`, in `project upgrade` | the plan leaves a file over it `invalid` and one a step would take past it `refused`, so the apply never meets the store's refusal unless the limit was lowered since |
| `import_bytes` | `checkImportBundle`, `importBundle` and `importFile`, from the file's size before it is read (for `markdown`, the files' sizes together, while listing) |
| `request_bytes` | the service, as a 413, before any method runs |

`execution.full` stays its own code: an execution file that progress would take past `document_bytes` (start another execution), its details naming the limit and `max`.

## Skips keep their reason

A file over a limit that a read, serve or archive meets is skipped as before, and names the limit:

- **Records** (issues, comments, executions, evidence, reviews, requests, Git links, controls, milestones and planning files): `file.unreadable`, `it is larger than document_bytes (1,048,576 bytes)`, with `limit`, `max`, `size` and `path` in the diagnostic's details (`unreadableDiagnostic`).
- **Documents:** `too_large`, with `limit: "document_bytes"` and `max` on the skipped entry and the refusal's details.
- **Images:** `not_found.image` with `reason: "too_large"`, `limit: "image_bytes"`, `max` and `size`.
- **An archive:** a skipped entry `too_large` with `limit` (`image_bytes` or `asset_bytes`) and `max`.

A backup's check and restore read up to each limit's highest value, so a backup made with raised limits restores anywhere.

## Settings

`showSettings` answers every limit, then every retention setting ([retention](retention.md)), with its value, default and bounds (a word's `choices` instead). `setSettings` checks the name against `SETTING_NAMES` and parses the value with `settingValue` (a whole number, or a size in `B`, `KiB`, `MiB` or `GiB`), refusing anything else as `invalid_input` before a write; a `retention.*` name goes to `retentionValue` (a whole number, a word, or kinds as a list or separated by commas). `restart_needed` is true only for `limits.request_bytes` when a running service read another value.
