# Retention

How core applies the retention settings a person chooses ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#retention-ship-201-call-9)). The table of defaults and bounds is `RETENTION_SPECS` in `@shipfr/contracts`.

## Where the values come from

- **`Ports.retention`** (`RetentionSource`, `current()`): the store's `createFileRetention` reads `config.json`'s `retention`, so a change is seen at the next call. `retentionOf(ports)` falls back to `DEFAULT_RETENTION`.
- **`Ports.settings`** (`SettingsStore.setRetention`): writes one key under the registry lock, through `setSettings` ([limits](limits.md#settings)).

## Activity

- **Recording:** `records(retention, kind)` is false while `activity_days` is 0, and for a kind outside `activity_kinds`; the sink skips such a change ([activity](activity.md#recording)).
- **Pruning** is the store's, by `activity_days` and `activity_entries`.
- **Reading:** `activityRetention` gives `listActivity`'s `retention`: `days`, `entries`, `recording` and `kinds`.

## Prune

`pruneProject(ports, project, input)` (`prune.ts`) answers `ProjectPrune`: each file with its kind, ID, path, issue, age, reason (`done`, `canceled` or `stale`), SHA-256 and result.

1. **The input:** `older_than_days` from 1 to 36,500, else each kind's setting (`evidence_days`, `executions_days`). A kind asked for without an age, or no age at all, is `invalid_input`. An apply needs `expected`, the dry run's paths and digests, each in `.shipfr/evidence/` or `.shipfr/executions/`, once.
2. **The list:**
   - evidence older than the age whose issue is in a `done` or `canceled` category state, or that is stale for every criterion it covers for a reason other than `reopened` ([evidence](evidence.md));
   - executions whose last entry (`Ended`, or `Submitted`) is older than the age, on such an issue, with no live claim or live attempt in the runtime store. A runtime store that can't be read lists no execution and warns `claims.unavailable`.
3. **A dry run** answers the list with every result `listed`, writing nothing.
4. **An apply,** under the project lock and the write gate, lists again and takes each `expected` file in turn:
   - not on the list now: `gone`, `changed` (`conflict.stale_revision`) or `kept` (the rules no longer name it);
   - on the list at another digest: `changed`;
   - else one journaled write (`evidence.remove` or `execution.remove`, no issue UID) that first clears a blocked removal of the same file, then calls the store's `removeRecordFile` with the listed digest. `removed` publishes `evidence.removed` or `execution.removed` after the entry ends; `changed` names the digest found; `kept` is a step after the move aside that failed, with the listed file put back (`io.failure`); a file left under its temporary name adds a `prune.kept_aside` warning, as does a temporary file of another revision that clearing a blocked removal leaves.
   - A failure is that file's `kept` (or `blocked` for `conflict.write_interrupted`), with its error, and the others go on.
5. `removed` counts the files removed; `skipped` counts `changed`, `kept` and `blocked`.

Settling an interrupted removal is the journal's (`journal.ts`, the table in [the data folder](../../store/docs/data-folder.md#the-write-journal)): forward, back, kept aside (a `prune.kept_aside` warning, kept in an entry of its own until a write's answer carries it, as a rename's warnings are) or blocked. `shipfr diagnostics` names each temporary file left in the two folders under `prune.kept_aside`.

## Transcript references

`isTranscriptReference(text)` finds a path outside the project in every form wherever a path can start in the text: an absolute path (`/…`, `//host/…`, `\\host\…`), a Windows drive with or without a slash (`C:\…`, `C:foo`), a home (`~/`, `~bob/`), a `file:` URL, or a relative path whose `..` segments leave the project root. A path that stays inside (`docs/../README.md`) and an `http:` or `https:` URL never are. Under `transcripts: "refuse"`, `refuseTranscripts(ports, field, items)` answers `retention.transcript_refused` with `details: { field, index }`, never the value, before anything is written:

- `addEvidence`: the `artifact` (field `artifact`), before its own form check;
- `postProgress`: each link, from `links` or the body's `### Links` section (field `links`);
- `postHandoff`: each item of the `Files` list (field `files`).
