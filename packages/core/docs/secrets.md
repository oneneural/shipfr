# Secrets

How core keeps a secret out of project files and search ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#secrets-stay-out-ship-104-calls-4-5)).

## The detector

`findSecrets(text, credentials?)` (`secrets.ts`, no `node:*`) answers each match's pattern, line, column and offsets, never the value.

- **The patterns** are ADR 0033's table, high-confidence formats only, named in `SECRET_PATTERNS` (contracts): `private_key`, `aws_access_key`, `github_token`, `gitlab_token`, `slack_token`, `stripe_key`, `anthropic_key`, `openai_key`, `npm_token`, `google_api_key`, `jwt` and `shipfr_credential`.
- **`shipfr_credential`** is one of ShipFR's own live credentials, passed in: the running service's token and read token (the `credentials` port, `CredentialSource.live()`, [ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md)), and a holder token a request carries. It is found wherever it appears, run into other text too (`id_<token>`): 16 or more random characters are never an ordinary word. A value under 16 characters is never looked for.
  Each form a body's plain text can leave of it is looked for too: `plainText` reads a `_` run at a token's edge, or beside a `-`, as an emphasis mark and drops it, so the search index would otherwise hold a token that starts or ends with `_` unmasked.
- **A pattern's match stands alone:** not preceded or followed by a character of its own set, so a longer word holding a prefix doesn't match. A private key matches from its `BEGIN` line through its `END` line (looked for within 16 KiB and before the next `BEGIN`), or the `BEGIN` line alone.
- **Linear:** a key's `END` is found with `indexOf`, never by backtracking, so a text of many `BEGIN` lines costs about one pass (a test holds 1 MiB of them to 5 times a plain pass).
- **No guessing:** no entropy rule, so hashes, UUIDs and commit IDs never match, nor a placeholder such as `ghp_<token>`.
- `maskSecrets(text, credentials?)` replaces every match by `•` repeated to its length, keeping line breaks, so places in the text stay true.
- `redactSecrets(text, credentials)` replaces every match by `[redacted:<pattern>]`, and a key's `BEGIN` line with no `END` after it to the end of the text. Log lines, diagnostics and [a context pack to share](context.md#a-pack-to-share) use it; `redactValue` does it to every string of a value.

## Log lines

`logLine(code, message, { credentials, error })` (`log-line.ts`, no `node:*`) is the line every log gets, through the app's one funnel ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#private-logs-ship-105-call-6)): `<code>: <message>`.

- **Masked** with `[redacted:<pattern>]` for each match of the detector and of `credentials`. A key's `BEGIN` line with no `END` after it is masked to the end of the message: what follows is the key.
- **One line:** newlines, tabs, other control characters and U+2028/U+2029 are written as escapes (`\n`, `\u001b`).
- **Bounded:** at most 500 characters (code points) of message, then `…`, cut after masking, so a secret past the cut is never half shown. Only the first MiB of a message is read.
- **An error** (`errorText`) is said as its message, then its class and code (`EACCES: … (Error, EACCES)`, a `PortFailure` by its ShipFR code). A parser's error (`SyntaxError`, `YAML…`, any `…ParseError` or `…SyntaxError`) or a schema check's (`ZodError`) loses its message, which can quote what it read: `BAD_INDENT (YAMLParseError)`. So does an error with one in its `cause` chain, such as the store's `store.registry_invalid` and `store.agents_invalid`, which put the parser's words in their own message for the person: `(PortFailure, store.registry_invalid; SyntaxError)`. Settling at the service's start says a project's failure the same way. A thrown value that isn't an error is said only when it is a string, number or boolean.
- **A crash** (`crashText`): `uncaught exception` or `unhandled rejection`, the stack's first 5 frames as `file:line` (the file's last path part, never read from the message), then the error as `errorText` says it.

The repository's Markdown, its test fixtures and the 19.7 bench workspace give no match (`apps/shipfr/test/secret-scan.test.ts`); a new pattern must keep that so.

## Writes

Every write of a project file goes through the write journal's `begin` with the file's text before and after (`WritePlan.text`), and every other file the same write makes (`WritePlan.also`, such as the review an override or a reopen writes with its move); `journal.ts` checks each there, so no write path can miss the check. A new writer of project files (a restore, say) gets the check by going through `begin`, or, for a file it makes outside the journal, by calling `checkNewFile` before it writes.

- **Read, then searched** (`secretsOfFile`, `secret-writes.ts`): the text as written, and each key and value of the frontmatter as it is read. In a quoted YAML value a tab or a line break is written `\t` or `\n`, so the letter before a token would hide it from the detector, which wants it to stand alone.
  A secret found both ways is one, at the line of its value. Frontmatter with no backslash, or that can't be read, is searched as written only. Imports, `export site` and `content.secret_suspected` search the same way.
- **Only a new secret refuses.** `addedSecrets` keeps the matches whose value the file didn't hold before, however it was written there. One left refuses the write with `content.secret` (`validation_failed`): the file is not touched, its revision stays, no event is published.
- **What it says:** `details` is `SecretDetails` (`path` relative to the project root, `field`, `pattern`, `line`), never the value; `field` is the frontmatter key the line is in, `body`, or `frontmatter`. The message names the issue when the file is one (`ATL-42's body would hold a secret (github_token, line 12), so nothing was written.`), else the path.
- **The hint** offers `allow_secret` only to a write that takes it; any other (ShipFR's own, `mountDocs`, `bindRepository`, `useWorkflow`, `nextIssue` with `start`) says to remove the secret.
- **`allow_secret`:** each input in `SECRET_WRITE_METHODS` (contracts) takes it. `createShipfr` takes it off the input and runs the call under a `SecretPolicy` (`secret-writes.ts`): with it, the write goes ahead and its result warns `content.secret_allowed` (the same details) once per file and line, and every change it publishes carries `allow_secret: true`, which the activity sink records ([activity](activity.md)). A value that isn't a boolean is `invalid_input`.
- **No refusal quotes one.** When a write is refused for another reason, its error is masked (`redactRefusal`) of every secret the input holds, as written and as JSON escapes it: `"Key\t[redacted:github_token]" is not a valid title`. A bulk edit's failed items and the change it tells back are masked too.
- **A dry run answers as the write** (`checkDryRun`, `journal.ts`): `editIssue` and `createIssue` with `dry_run` make the bytes they would write, a move's review included, and check their size, then their secrets. A bulk edit's dry run says it per issue. With `allow_secret` the warning says the file would hold the secret. `renameDoc`'s dry run checks the moved document's size.
- **Writes outside the journal** check their text themselves: `createProject` and `addProject` with `init` before they make the descriptor (`checkNewFile`), and an import (`import-apply.ts`) every file it would write before writing any, refusing the whole import with `details.files` listing each one.
- **A write that changes one file before another** checks the later text first: `submitIssue` checks its summary against the live execution's file (`newSecretIn`, so a secret the file already holds is not new) before it moves the issue, so a refusal leaves the status and the activity log as they were; with `check` the secret is the move reason `secret` instead.

## Reads

- **`content.secret_suspected`** (warning) marks a project file that holds a match, by whatever wrote it: an issue, the descriptor, a comment, a mounted document, an execution, a review, a request or a resolution, in the `diagnostics` of its view (`suspectedInSource`, `suspectedInText`), so a client that reads the file again after the watcher's change sees it. The details are `SecretDetails`, never the value, and the file is never changed.
- **ShipFR's live credentials** only a call that has them can look for: `issue show` and `project show` pass them into the views of the files they read (`viewIssue`, `viewProject`), with no second read, so a service token pasted in outside ShipFR is warned too.
- **No `key`:** a warning names its part in `details.field` only, so it never makes a field count as unreadable to a filter.
- **A key is never the secret's name:** a frontmatter key that is itself a match is `field: "frontmatter"`, in a refusal and a warning alike.
- **The search index** stores masked text only: the store masks each entry before writing it ([data folder](../../store/docs/data-folder.md#the-search-index-indexsqlite)), so a search for a secret finds nothing and no snippet or title shows one.
