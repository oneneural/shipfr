# ADR 0037: The published file format, its corpus, schemas and project check

- **Status:** Accepted, 2026-12-09, with the coordinator's go on SHIP-365's plan (calls 1 to 7, as recommended). Each part names the subtask that builds it.
- **Date:** 2026-12-09
- **Task:** SHIP-365.1, the first subtask of M5 slice 6, ready to publish (SHIP-365); the format for SHIP-365.2 to SHIP-365.5 and SHIP-365.7, and catalog item SHIP-199
- **Deciders:** the maintainers
- **Amends:**
  - [ADR 0001](0001-file-format-v1.md): the published specification in `docs/format/` is the format's reference from now on; ADR 0001 and its dated sections stay as its history

## Summary

Another tool can read, write and edit ShipFR's files from a public specification, and check its work against ShipFR. As decided:

- **The spec lives in this repo, in `docs/format/`,** and changes in the same pull request as the code that reads the format. shipfr.dev gets one page that links to it (call 1).
- **It specifies "ShipFR project format 1":** the format every file's `schema_version: 1` names. Changes that keep `schema_version` are dated entries in `docs/format/changes.md`. A change that raises it starts format 2 beside format 1 (call 2).
- **One JSON Schema per file kind,** Draft 2020-12, `$id` `urn:shipfr:format:1:<kind>`, kept as constants in `@shipfr/contracts` and written out to `docs/format/schemas/`. ShipFR checks them with its own checker; no dependency is added (call 2).
- **Every file under `.shipfr/`** and documents' record and lifecycle keys are normative. The import bundle is covered by its existing schema. The export archive's manifest and the backup are described, not specified (call 4).
- **A conformance corpus** in `docs/format/conformance/`: small projects with the result every reader must give, and edit cases with the exact bytes every editor must produce. ShipFR runs it in `pnpm check`.
- **Three conformance classes:** reader, writer and editor. An editor's edits are checked to the byte (call 5).
- **The corpus compares validity, and every error and warning code with its severity and key.** Diagnostic codes become part of the public contract; messages and line numbers stay informative (call 6).
- **`shipfr project check [<folder>]`** reads any folder, registered or not, and reports every file's diagnostics. It writes nothing. CLI only (call 3).
- **The site page has its sidebar line,** added with the page in SHIP-365.7 (call 7).
- **Where the code and the ADRs disagree,** the spec follows the code unless the code is wrong. Of 45 cases, 12 are fixed in the code, 28 follow the code and 5 follow a later ADR; each is [listed below](#where-the-code-and-the-adrs-disagree) with its resolution.
- **Formats.** No project file changes. New lasting formats: the corpus layout, `expected.json`, the edit case, the schema IDs and `project check`'s `--json` answer.

| Part | Built by |
| --- | --- |
| Core's `checkProjectFiles`, the corpus, the conformance and marker tests | SHIP-365.2 |
| `shipfr project check`, its `--json`, its read-only test | SHIP-365.3 |
| The schema constants, `docs/format/schemas/`, the drift and agreement tests, the shared checker | SHIP-365.4 |
| The spec, part 1: `README.md`, `layout.md`, `files.md`, `identity.md`, `links.md`, `versioning.md`, `project.md`, `issues.md`, `workflows.md` | SHIP-365.5 |
| The spec, part 2: `planning.md`, `records.md`, `imports.md`, `documents.md`, `conformance.md`, `changes.md`, the site page and its sidebar line, links from the repo | SHIP-365.7 |
| The 12 code fixes this record names (C1 to C12) | Their own issues, [below](#the-code-is-fixed) |

## Context

M5's slice 6 (doc-1) makes ShipFR ready to publish. Its first item, SHIP-199, is a published file format specification: entity schemas, reserved fields, links, the Markdown profile, the workflow schema, migrations and conformance tests, so other tools can read and write the format.

What exists on main (4d5ddb30):

- **The format is spread over ADRs.** [ADR 0001](0001-file-format-v1.md) is the base, with dated sections that point to ADRs 0010, 0012, 0013, 0014, 0016, 0017, 0018, 0019, 0021, 0026, 0028, 0029, 0030, 0031, 0032 and 0034. Its consequences say the published specification starts from it.
- **The best current description is informative package docs:** `packages/core/docs/validation.md` and the record pages beside it (`milestones.md` to `executions.md`, `documents.md`, `import.md`), and `packages/markdown/docs/editing-profile.md`.
- **Each file kind has one rule table in core.** `upgradeErrors` (`packages/core/src/upgrade-rules.ts`) maps each folder under `.shipfr/` to its `FileRules` (`frontmatter-rules.ts`) or its validator (`validateDescriptor`, `validateIssue`, `validateWorkflow`, the import config reader). The checks are code, not data. The rules that compare files are in `issue-set.ts` and each reader, through `ownsProjectUid` (`forks.ts`).
- **No command checks every file of a folder.** `doctor` judges registered projects, `workflow validate` one workflow, `import check` one bundle, `project upgrade --dry-run` the files it would leave. Nothing reads a folder that isn't registered.
- **A JSON Schema precedent exists.** The import bundle's schema is a constant in `packages/contracts/src/import-bundle-schema.ts`, Draft 2020-12, `$id` `urn:shipfr:import-bundle:1`, a name never fetched, printed by `shipfr import schema` and checked by core's own subset checker (`packages/core/src/bundle-check.ts`), with no dependency.
- **Fixtures exist, but not a corpus.** `packages/markdown/test/fixtures/` holds the format-v1 folders and the editing profile's cases; `apps/shipfr/test/fixtures/` holds `atlas`, `messy`, `invalid`, `malformed`, `newer` and the edit fixtures with their `-expected` twins. ADR 0001's examples are kept byte-equal to fixtures through `<!-- fixture: name.md -->` markers (`packages/markdown/test/format-v1.test.ts`). `.gitattributes` keeps `test/fixtures/` byte-exact.

The plan's rule for what it finds: format 1 is what ShipFR does today, unless that is a bug. Each place where the code and the ADRs disagree is named in this record, and a code fix gets its own issue. The spec never changes a rule silently.

## Decision

### Words

- **The spec:** the pages in `docs/format/`, "ShipFR project format 1".
- **A file kind:** the kind of a file the spec gives keys to: the descriptor, an issue, a workflow, and each record kind below.
- **A case:** one folder of the corpus: a small project and the result a reader must give for it.
- **An edit case:** one file, one edit, and the bytes the edit must produce.
- **Reader, writer, editor:** the three [conformance classes](#conformance-classes-call-5).

### Where the spec lives (call 1)

- **In the product repo, `docs/format/`.** The spec versions with the code that reads the format, and a pull request that changes the format changes the spec in the same diff. It reads on GitHub, which is public from publication day.
- **shipfr.dev gets one page,** `apps/site/src/content/docs/docs/file-format.mdx`: what the format is, who it is for, and links to the spec, the schemas and the corpus on GitHub. The site renders no spec page itself, so it needs no new sync.

### The spec's form (call 2)

| Page | Holds | Part |
| --- | --- | --- |
| `docs/format/README.md` | The entry: scope, conformance classes, what is normative, the version and the contents | 1 |
| `layout.md` | `.shipfr/` and every folder in it, what lives where, reserved names, what a reader skips, what never lives in project files | 1 |
| `files.md` | Encoding, frontmatter, YAML, values, and the Markdown profile: which parts of a body have meaning | 1 |
| `identity.md` | UIDs, readable IDs and record IDs, allocation, duplicates, file names, forks | 1 |
| `links.md` | Every link key, body links and wiki links, and which problems are warnings | 1 |
| `versioning.md` | `schema_version`, a newer file, when a version changes, how a project upgrades | 1 |
| `project.md` | The descriptor | 1 |
| `issues.md` | Issue files | 1 |
| `workflows.md` | Workflow files, the presets, a status against its workflow | 1 |
| `planning.md` | Milestones, epics, cycles, releases and views | 2 |
| `records.md` | Comments, reviews, evidence, Git links, requests and resolutions, controls and acks, executions | 2 |
| `imports.md` | The import config file, and the bundle by reference | 2 |
| `documents.md` | Mounts, documents' record and lifecycle keys, decisions | 2 |
| `conformance.md` | The classes, the corpus, how another tool runs it | 2 |
| `changes.md` | The spec's own dated changes | 2 |

- **Each file kind** gets a section with its key table (key, required, type, allowed values, the diagnostic a bad value gives), its reserved keys, its file name rule and an example byte-equal to a corpus file.
- **Diagnostics:** every code a file can get, with its severity, in the page of the rule that gives it, and in one table in `README.md`.

### Versioning (call 2)

- **The spec has one version, the format's:** "ShipFR project format 1" is what `schema_version: 1` names. There is no second version number for the spec.
- **A change that keeps `schema_version`** is one ADR 0001 allows: a reserved key gets a meaning, or a new optional key a format 1 reader can ignore without misreading or damaging the file. It is a dated entry in `changes.md`, naming the first ShipFR release that reads it, and it changes the spec, the schema and the corpus in the same pull request.
- **A change that raises `schema_version`** starts format 2 in the same folder (`docs/format/2/` or a page per version, chosen then), with format 1 kept beside it, and [ADR 0032](0032-backup-restore-and-format-upgrades.md)'s upgrade path. Its schemas' IDs are `urn:shipfr:format:2:<kind>`.
- **A rename of a diagnostic code or a change of its severity** is a format change ([call 6](#what-the-corpus-compares-call-6)). This record's own rule, beyond the plan's calls: a dated entry at least, and a new `schema_version` if a format 1 reader could then judge a file wrongly.
- **SHIP-365.2 is the last chance to rename a code** without a change entry: the corpus fixes the names it holds when it lands.

### What is normative

| Normative | Informative |
| --- | --- |
| The spec's rules, written with "must", "must not" and "may" | Examples not marked as corpus files |
| The key tables and reserved keys | The ADRs, the history of why |
| The diagnostic codes and their severities | The package docs |
| The JSON Schemas, as a necessary check: a file that fails its schema is invalid, and passing it is not enough | Messages, line and column numbers, the order of diagnostics of one severity |
| The corpus's expected results and edit bytes | Size limits (`limits.document_bytes` and the others), which are settings: a file over one is `file.unreadable`, so the corpus keeps every file under the lowest a setting allows ([S28](#the-spec-follows-the-code)) |
| | The seal's key and its HMAC input |
| | Everything about the runtime store, the index, the registry and the data folder |

A JSON Schema can't say everything: a real calendar date, the rules that compare files, and a status against a custom workflow need the prose. The corpus covers them.

### What the spec covers (call 4)

- **Normative:** every file under `.shipfr/`: the descriptor, issues, workflows, milestones, epics, cycles, releases, views, comments, reviews, evidence, Git links, requests and their resolutions, controls and their acks, executions and import config files; and, for documents in a mount, their record and lifecycle keys and a decision's `status` values. A document's other frontmatter and its body are the person's.
- **By reference:** the import bundle, already published with its schema (`shipfr import schema`, [ADR 0019](0019-importing-from-any-source.md)). The spec links to it and copies nothing.
- **Informative:** the export archive's manifest ([ADR 0025](0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md)) and the backup ([ADR 0032](0032-backup-restore-and-format-upgrades.md)), described and linked. Both stay free to change with an ADR.
- **What the parts hold:**
  - **Files:** UTF-8 with an optional BOM; frontmatter between `---` lines; YAML 1.2 core schema within the editing profile (no custom tags, no duplicate keys, limited aliases); LF, CRLF or mixed newlines kept, no lone CR; a new file LF with a final newline. Omitted equals null, an empty list equals omitted, timestamps are RFC 3339 UTC with `Z`, dates are real calendar days, UIDs are lowercase canonical UUIDs (any version read, v7 written), strings single-line where a key says so.
  - **The Markdown profile:** a body is CommonMark with GFM. The parts with meaning are the `##` sections (Plan, Notes, Summary and their Backlog.md names), the Acceptance criteria and Definition of Done task lists ([ADR 0012](0012-workflows-acceptance-criteria-and-blocks.md)), execution entries, relative links, wiki links ([ADR 0027](0027-connected-documents.md)) and image references. Everything else in a body is the person's.
  - **Seals:** reviews and request resolutions are sealed with a key of one data folder ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md), [ADR 0029](0029-requests-to-people-and-the-agent-delegate.md)). The spec says what a seal covers, and that another tool may write such a file, which ShipFR reads as unverified. The key and the HMAC input stay informative: making them normative would let any tool forge an approval.
  - **Unknown keys and extensions:** ShipFR owns the top-level namespace. An unknown top-level key is kept byte for byte and noted (`metadata.unknown_key`). Third-party data goes under `extensions.<namespace>`, never interpreted; `shipfr` is reserved. A conforming editor keeps both byte for byte.
  - **Versioning and upgrades:** as [ADR 0032](0032-backup-restore-and-format-upgrades.md) says: a dry run with a plan revision, a snapshot first, per-file journaled writes, sealed files never upgraded. No step exists yet: every file is format 1.
  - **What never lives in project files:** claims, leases, the journal, activity, the index, receipts and machine paths.

### The JSON Schemas (call 2)

- **One schema per file kind,** Draft 2020-12, for the frontmatter read as JSON data (YAML's core schema maps onto JSON's types).
- **Their IDs** are `urn:shipfr:format:1:<kind>`, names that are never fetched, as the bundle's is. The kinds are fixed here:

  | Kind | Files |
  | --- | --- |
  | `project` | `.shipfr/project.md` |
  | `issue` | `.shipfr/issues/*.md` |
  | `workflow` | `.shipfr/workflows/*.md` |
  | `milestone`, `epic`, `cycle`, `release`, `view` | Their folders under `.shipfr/` |
  | `comment`, `review`, `evidence`, `git-link` | Their folders under `.shipfr/` |
  | `request`, `request-resolution` | `.shipfr/requests/`, by file name |
  | `control`, `control-ack` | `.shipfr/controls/`, by file name |
  | `execution` | `.shipfr/executions/` |
  | `import` | `.shipfr/imports/*.md`, one schema whose branches follow `source` |
  | `document`, `decision` | A mounted document's record and lifecycle keys; a decision's adds its `status` values |

  A new kind is a change to this record.
- **Where they live:** constants in `@shipfr/contracts` (`packages/contracts/src/format-schemas.ts`), as the bundle's is, written to `docs/format/schemas/<kind>.schema.json` by a script, and kept equal by a drift test.
- **Open where the format is open:** a schema allows unknown top-level keys and anything under `extensions`, because format 1 keeps them; it never uses `additionalProperties: false` at the top level.
- **One checker:** core's subset checker moves from `bundle-check.ts` to a shared module and gains what frontmatter needs (objects open to unknown keys, `minItems`, `maxItems`, `uniqueItems`, `anyOf`). ShipFR checks its own schemas with it, and no dependency is added.
- **Agreement:** every valid corpus file passes its schema; every case marked as a shape error fails it; no file core accepts fails it.

### The corpus

- **Where:** `docs/format/conformance/`, byte-exact through a `.gitattributes` line (`docs/format/conformance/** -text`), and kept out of Biome and the formatter.
- **Layout:**

  | Path | Holds |
  | --- | --- |
  | `cases/<group>/<name>/project/` | A small project: `.shipfr/` and, when the case needs them, mounted documents |
  | `cases/<group>/<name>/expected.json` | The result a reader must give, below |
  | `edits/<name>/before.md` | The file before the edit |
  | `edits/<name>/edit.json` | One edit, as `@shipfr/markdown` takes it: keys to set, clear or insert (a status among them), with the body replaced, body lines edited or a section written |
  | `edits/<name>/after.md` | The exact bytes after it |
  | `README.md` | How another tool runs the corpus, in any language |

- **`expected.json`** lists every file of the case's project, by its path from the project root, with `valid` (true or false) and `diagnostics`: each with `code`, `severity`, and `key` when the diagnostic is about one key. Errors and warnings are complete lists. Notes are listed too; a reader may give notes the list lacks, never an error or a warning.
- **Groups:**

  | Group | Holds | Seeded from |
  | --- | --- | --- |
  | `valid` | One minimal and one full file of every kind; CRLF, a BOM, flow style, unknown keys, extensions, YAML comments | `format-v1*`, `atlas`, `golden` |
  | `invalid` | Each required key missing and each wrong type and bad value per kind; malformed YAML, duplicate keys, no frontmatter, binary | `invalid`, `malformed`, `messy` |
  | `identity` | Duplicate UID, duplicate ID, a file name that differs from its ID, dotted IDs, a file copied from another project, a fork | `messy` |
  | `links` | Unresolved and cyclic `blocked_by` and parents, entries for another project, unresolved milestone, epic, cycle, release and document links, ambiguous wiki links | `messy`, `context` |
  | `versions` | A newer `schema_version` in a record, and in the descriptor, which makes the project read-only | `newer` |
  | `workflows` | The presets, a custom workflow, an invalid one, a status outside its workflow | `format-v1-workflows` |

  Every file kind has at least one valid and one invalid case.
- **Edit cases,** about 15, seeded from the `edits`, `fields` and `lists` fixtures and their `-expected` twins.
- **Examples:** every example in the spec is byte-equal to a corpus file, checked by a test through the `<!-- fixture: path -->` markers ADR 0001 already uses.

### Conformance classes (call 5)

| Class | Must |
| --- | --- |
| Reader | Give every case's expected validity per file, and its error and warning codes, with their severities and keys |
| Writer | Write files that `shipfr project check` passes with no error |
| Editor | Give every edit case's exact bytes, and keep unknown keys, `extensions`, YAML comments and bodies byte for byte |

Source preservation is ShipFR's promise, so a tool that edits the files must keep it: an editor that reformats YAML doesn't conform.

### What the corpus compares (call 6)

- **Validity per file,** and **every error and warning,** each by its code, severity and key.
- **Messages, lines, columns and the order within a severity** are informative.
- **So diagnostic codes are public.** Renaming one, or changing its severity, breaks other tools, and is a [versioning](#versioning-call-2) change.

### ShipFR runs the corpus

- **`packages/core/test/conformance.test.ts`** reads the corpus with Node's fs in the test (core stays pure), runs every case through core's `checkProjectFiles`, the function `project check` uses, and fails on any difference, naming the case and the file.
- **`packages/markdown/test/conformance-edits.test.ts`** runs every edit case through `@shipfr/markdown`, the package that owns editing, and fails on any byte that differs, naming the case.
- **It runs in `pnpm check`,** so "ShipFR passes its own corpus" holds on every pull request.
- **Core's `checkProjectFiles(listing, reader)`** composes each kind's rules (what `upgradeErrors` judges) with the rules that compare files, through ports, so the CLI, the corpus test and a later MCP tool give one answer.

### `shipfr project check` (call 3)

- **`shipfr project check [<folder>]`** reads `.shipfr/` and the mounted documents of a folder (the current project when none is given), registered or not, and reports every file's diagnostics, errors first.
- **Read-only:** no registration, no index, no service, no lock, nothing written. A test hashes every file, and compares its mode and time, before and after.
- **`--json`** gives `{ files: [{ path, kind, state, diagnostics }], counts }` in the usual envelope. Each diagnostic has the fields of `expected.json`, plus the message and line, so a case's answer can be compared with its `expected.json`.
- **Exit codes:** 0 with no error; 5 (`validation.failed`) with any; 3 (`not_found.project`) when the folder has no descriptor.
- **Offline,** as every command is.
- **CLI only** in this slice: no MCP tool and no HTTP route.

### The site page (call 7)

SHIP-365.7 adds `file-format.mdx` and its one sidebar line in `apps/site/astro.config.mjs`. The page is linked from the importing page.

### Where the code and the ADRs disagree

Read on main (4d5ddb30): ADR 0001 and its dated sections, the format ADRs they point to, and the code in `packages/markdown`, `packages/core` and `packages/store` that reads, checks and upgrades the files. The rule is the plan's: format 1 is what ShipFR does today, unless that is a bug. Each case below says which holds. Line numbers are on main.

#### The code is fixed

Each is a code fix in its own issue. Until it lands, the spec states the rule and the corpus leaves that case out.

| # | The ADR | The code | Resolution |
| --- | --- | --- | --- |
| C1 | An empty list means the same as an omitted one (ADR 0001:62); `forked_from` is optional, absent means none (ADR 0034:375) | `forked_from: []` is `validation.wrong_type` (`packages/core/src/forks.ts:40`), so the descriptor is invalid and every write in the project stops; `packages/core/test/validate-descriptor.test.ts:237` pins it | An empty `forked_from` is the same as none |
| C2 | The same rule; `options` is absent for a question (ADR 0029:72) | A question with `options: []` is `validation.bad_value` (`packages/core/src/requests.ts:396`, `:405`) | An empty `options` is the same as none. A decision's stays an error (2 to 10 options) |
| C3 | The same rule; `refused` is required for an override (ADR 0026:71) | An override with `refused: []` is valid (`packages/core/src/reviews.ts:118`, `:278`) | `refused: []` on an override is `validation.missing_key` |
| C4 | A resolution's `issue_uid` is the request's, and a `request_uid` naming another request is `validation.bad_value` (ADR 0029:91, :92) | Another `request_uid` only makes the fault `invalid`, with no diagnostic and no `request.resolution_ignored` note (`packages/core/src/requests.ts:570`, `:617`); `issue_uid` is never compared | Both mismatches are `validation.bad_value` on the key, and the resolution resolves nothing |
| C5 | A mapping naming the issue itself is one rule break (ADR 0013:57) | It gives two `validation.bad_value` errors on `blocked_by`: one from the file (`packages/core/src/issue-view.ts:265`) and one from the set, since the UID is also put among the same project's entries (`issue-view.ts:374`, `packages/core/src/issue-set.ts:56`) | One error. The corpus compares complete lists of errors |
| C6 | A mapping naming the issue's own project means the plain UID (ADR 0013:55); in a fork, a mapping naming another project keeps naming it (ADR 0034:395) | A mapping is same-project when it names the issue's own `project_uid` (`issue-view.ts:372`). In a carried record that is the former UID, so a mapping naming the original resolves in the fork; one naming the fork's new UID is taken as another project's and dropped (`packages/core/src/cross-projects.ts:135`) | A mapping is same-project when it names the descriptor's `uid`; any other UID names another project, `forked_from`'s included |
| C7 | Only the titles `Acceptance criteria` and `Definition of Done`, and the short names Plan, Notes and Summary, have meaning (ADR 0012:170, ADR 0017's 2026-12-03 section) | Lowercased heading text is looked up in plain objects, so `## Constructor` and `## __proto__` match inherited names (`packages/core/src/criteria.ts:57`, `:109`; `packages/core/src/sections.ts:31`, `:68`, `:110`; `packages/contracts/src/issue.ts:344`) | Only the table's own names match |
| C8 | `issues/` reads `*.md` files directly in it; subfolders are reserved and ignored (ADR 0001:48) | A subfolder named `*.md` is listed by its name (`packages/store/src/content-store.ts:1657`), then read as `file.unreadable` (`:1675`), an invalid issue | A subfolder is skipped, whatever its name, in every record folder |
| C9 | A file named for one ID whose `id` is another is `identity.file_name_mismatch` (ADR 0021:72) | Comment files are picked by name ignoring case (`packages/core/src/comments.ts:192`), but compared with `id` only when the name is in canonical case (`:33`, `:152`), so `atl-42-c3.md` with another `id` gets no warning; Git links do the same (`packages/core/src/git-links.ts:437`, `:57`, `:379`) | The warning compares the name's ID ignoring case. Issue files keep their rule: their name's ID is read in canonical case only (`packages/core/src/issue-ids.ts:15`), and a name with no ID so read is the warning already ([S11](#the-spec-follows-the-code)). 2026-12-25: [every other record kind follows it](#2026-12-25-every-record-kind-follows-c9-ship-381) |
| C10 | Execution files get `identity.duplicate_uid` and `identity.duplicate_id` (ADR 0014:286) | Neither is given; a duplicate shows only when a lookup fails, as `not_found.execution` (`packages/core/src/execution-reads.ts:224`) | Both are given, as for issues |
| C11 | `import markdown` uses the import config file unchanged (ADR 0019:544); an upgrade judges a config by the reader its `source` names (ADR 0032:465, written before that reader) | The upgrade judges anything but `csv` and `json` as a bundle's config (`packages/core/src/upgrade-rules.ts:66`), so a `source: markdown` config is invalid there (`packages/core/src/import-config.ts:244`) | Each config is judged by its own reader, `markdown` included |
| C12 | An upgrade leaves a file that breaks one of its kind's rules, and never writes one that fails afterwards (ADR 0032:465, `upgrade-rules.ts:20`, `:37`) | Rules a read judges outside the rule tables are skipped, such as a cycle's `ends` before `starts` (`packages/core/src/cycles.ts:122`), a Git link's target key (`git-links.ts:366`), evidence's `plan_revision` (`packages/core/src/evidence.ts:295`) and its 64 KiB body (`:304`), a decision's `options` and a question's (`requests.ts:397`, `:405`), a review's keys for its decision (`packages/core/src/reviews.ts:274` to `:278`), a self entry (`issue-view.ts:265`) | `checkProjectFiles` judges every rule a read judges of one file, and the upgrade uses the same rules |

#### The spec follows the code

The ADR is imprecise or silent, and the code's rule stands. The spec states it.

| # | The ADR | The code, and so the spec |
| --- | --- | --- |
| S1 | `schema.unsupported` is an error on write (ADR 0001:158) | It is a warning on read (`packages/core/src/frontmatter-rules.ts:66`); a write is refused with it, as ADR 0001:137 says |
| S2 | The descriptor's `workflow` is defined (ADR 0012:12) | The descriptor's checks keep it as reserved (`packages/core/src/validate-descriptor.ts:32`); a bad value is `workflow.invalid` on the project (ADR 0012:261), never a key error |
| S3 | The frontmatter ends at a line that is exactly `---` (ADR 0001:54) | Trailing spaces and tabs are allowed on both delimiter lines (`packages/markdown/src/frontmatter.ts:16` to `:18`), as the editing profile says |
| S4 | Silent on dotfiles (ADR 0001:48, :108) | Names starting with `.` are skipped in every folder, and not counted when a number is allocated (`content-store.ts:1656`) |
| S5 | `estimate` needs `value` and `unit` (ADR 0001:98) | It has exactly those two keys; another is `validation.bad_value` (`packages/core/src/values.ts:217`) |
| S6 | `assignee` is a string (ADR 0001:96) | A non-empty single line (`packages/core/src/validate-issue.ts:64`) |
| S7 | The `shipfr` extensions namespace is reserved (ADR 0001:145) | Using it is `validation.bad_value`, an error (`values.ts:231`) |
| S8 | UIDs are RFC 9562 UUIDs (ADR 0001:66) | Any lowercase 8-4-4-4-12 hex form, with no version or variant check (`values.ts:19`) |
| S9 | Timestamps are RFC 3339 in UTC (ADR 0001:65) | An uppercase `T` and `Z`, and seconds up to 59 (`values.ts:21`, `:70`) |
| S10 | `schema_version` is the integer 1 (ADR 0001:72) | Any YAML number equal to 1, `1.0` included (`frontmatter-rules.ts:48`) |
| S11 | `identity.file_name_mismatch` is a name whose ID prefix differs (ADR 0001:118) | A name with no ID prefix at all gets it too (`packages/core/src/issue-set.ts:43`) |
| S12 | Silent on a fork naming itself (ADR 0034:375) | A `forked_from` that lists the project's own `uid` is `validation.bad_value` (`validate-descriptor.ts:54`) |
| S13 | Other keys in a `forked_from` item are kept as ADR 0001 keeps unknown keys (ADR 0034:780) | Kept, with no note (`forks.ts:47`): `metadata.unknown_key` is for top-level keys |
| S14 | Execution diagnostics leave out `identity.file_name_mismatch` (ADR 0014:286) | It is a warning, as for issues (`packages/core/src/executions.ts:303`) |
| S15 | Handoff fields in the table's order (ADR 0014:139, :144) | Done, Remaining, Files, Decisions, Checks run, Problems, Next step, Open input (`executions.ts:171`), as the ADR's own example |
| S16 | A state's `next` lists other states (ADR 0012:84) | It may name its own state (`packages/core/src/validate-workflow.ts:171`); a move to the current state changes nothing |
| S17 | An item's text is non-empty (ADR 0012:177) | An item may have empty text, and counts (`criteria.ts:54`) |
| S18 | A newer `schema_version` is shown read-only (ADR 0001:137) | An import config with any other `schema_version` is `import.config_invalid` (`import-config.ts:241`): a config is read only to run an import, which writes |
| S19 | `via` takes listed values (ADR 0021:66, ADR 0026:75, ADR 0029's tables) | Any single line on comments, reviews, evidence, Git links and requests (`comments.ts:72`, `reviews.ts:146`, `evidence.ts:189`, `git-links.ts:278`, `requests.ts:261`, `:283`). The listed values are what ShipFR writes; only an approval's `web` or `terminal`, and elicitation, are read |
| S20 | A review's reason is one line of at most 4096 bytes, and an approval refuses one (ADR 0026:580) | That is a write rule; a read needs a non-empty string (`reviews.ts:100`) |
| S21 | A request's or resolution's body is at most 16 KiB (ADR 0029:249); evidence's at most 64 KiB (ADR 0026:170) | The request's limit is a write rule (`packages/core/src/request-writes.ts:927`); evidence's is also judged on read (`evidence.ts:304`). The 64 KiB is a fixed rule, not a setting, so it is normative; a file over `limits.document_bytes` is `file.unreadable` before it ([S28](#the-spec-follows-the-code)), so the corpus has no case over 64 KiB |
| S22 | Blank lines at a plan's ends are empty or only spaces and tabs (ADR 0026:50) | Lines that are empty after JavaScript's `trim` (`packages/markdown/src/plan-revision.ts:36`). Changing it would change existing plans' revisions, and with them their approvals |
| S23 | A commit is 7 to 64 hex digits (ADR 0026:164) | Lowercase only (`evidence.ts:43`) |
| S24 | Git link keys are listed by kind (ADR 0028:49 to :70) | Every key is read on every kind; only the kind's target key is required (`git-links.ts:366`). The column says what ShipFR writes |
| S25 | `repository` is a key of the descriptor's `repositories` (ADR 0028:54, ADR 0031:228) | A read checks its form only (`git-links.ts:191`, `packages/core/src/releases.ts:51`); a write checks it is bound |
| S26 | A view's `query` is a mapping of `IssueQuery` fields, which include `sort` and `direction` (ADR 0031:265, :316) | `sort` and `direction` are the view's own top-level keys, as the ADR's example has them; inside `query` they are `view.unknown_query_key` (`packages/contracts/src/view.ts:18`) |
| S27 | Every diagnostic the markdown package reports is an error (editing profile, line 218) | `document.malformed_frontmatter` is a warning (`packages/markdown/src/parse-document.ts:62`), as the profile's own line 192 says |
| S28 | Silent on what isn't a readable file (ADR 0001:48); size limits are settings ([ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md)) | A listed `*.md` entry in a record folder that is a symbolic link, isn't a regular file, or is over `limits.document_bytes` (1 MiB by default, 4096 bytes at the least) is `file.unreadable`, an error (`packages/store/src/content-store.ts:1662` to `:1676`, `:108`; `packages/core/docs/validation.md:141`). The spec states all three. The limit stays informative: a reader may refuse a file over a size it sets, with this code. So that no verdict depends on a setting, every corpus file is under 4096 bytes, and the corpus holds no link or special file, which Git doesn't carry alike on every system |

#### The spec follows the later ADR

An older ADR's text was overtaken by a later one, and the code follows the later one. No code changes.

| # | The older text | The later rule |
| --- | --- | --- |
| L1 | `status` is `todo`, `in_progress`, `review` or `done`, and any other value is invalid (ADR 0001:91, :123) | A state of the project's workflow ([ADR 0012](0012-workflows-acceptance-criteria-and-blocks.md)), `simple` by default (`validate-issue.ts:84`). ADR 0001 has no dated section for it |
| L2 | `blocked_by` holds UIDs of the same project, and ADR 0013 is proposed (ADR 0001:26, :100, :132) | ADR 0013 is accepted and built: mappings of `project_uid` and `issue_uid` too (`values.ts`'s `linkEntries`). ADR 0012's `blocked_type`, `blocked_owner` and `blocked_next_action` are keys (`validate-issue.ts:59`). Neither has a dated section in ADR 0001 |
| L3 | One import config file per bundle import (ADR 0001:352) | CSV, JSON and Markdown imports have one too ([ADR 0019](0019-importing-from-any-source.md), ADR 0034) |
| L4 | `editable` in a mount is an unknown key (ADR 0010:62, :150) | It is defined ([ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md):24, :170), and known (`packages/core/src/mounts.ts:9`) |
| L5 | No ADR names `request.resolution_ignored` | A note on a resolution that doesn't count (`packages/contracts/src/diagnostic.ts:241`); the spec lists it |

#### Outside the format

Found while reading, and left to their own records, since no file's form depends on them. ADR 0035's `expected_revision` on removing a view and replacing a planning record's body, unbuilt when this record was first written, was built by its write guards (`revisionRequired`, `packages/core/src/view-writes.ts:700`, `milestone-writes.ts:179`, `epic-writes.ts:172`, `cycle-writes.ts:285`, `release-writes.ts:245`).

- `workflow use --map` moves issues' status lines (`packages/core/src/use-workflow.ts:114`, `:268`), and refuses with `workflow.unmapped_status` (`:225`), where ADR 0012:30 says it changes only the descriptor.
- `views.unreadable` is declared (`packages/contracts/src/diagnostic.ts:261`) and never given; a folder that can't be read is `io.failure`.

### Formats at a glance

| Format | Change | Built by |
| --- | --- | --- |
| Project files | None | |
| `docs/format/` | New: the spec's pages | SHIP-365.5, SHIP-365.7 |
| Schema IDs | New: `urn:shipfr:format:1:<kind>`, the kinds above | SHIP-365.4 |
| `docs/format/schemas/<kind>.schema.json` | New | SHIP-365.4 |
| The corpus: `cases/`, `expected.json`, `edits/` | New | SHIP-365.2 |
| `.gitattributes` | `docs/format/conformance/** -text` | SHIP-365.2 |
| `shipfr project check` and its `--json` | New command and answer | SHIP-365.3 |
| Diagnostic codes | Public from SHIP-365.2: renamed only by a format change | SHIP-365.2 |
| HTTP API, MCP tools | None | |

## Amendment to ADR 0001: the published specification

The specification in `docs/format/` (written by SHIP-365.5 and SHIP-365.7), "ShipFR project format 1", is the format's reference from now on. It is written from this record, its dated sections and the records they point to, and where those and the code disagree, it says which holds ([the list](#where-the-code-and-the-adrs-disagree)). ADR 0001 and its dated sections stay as the history of why. A later change to the format changes the spec, its schema and the corpus in one pull request, with an ADR when it is a lasting choice.

## Calls

All seven are the coordinator's, taken as the plan recommends in the go on SHIP-365 (decision-34, decision-63). The plan's other calls are not format calls: 8, 9, 10, 12, 13 and 14 (pilots, contacts, the launch video) are the founder's, answered in decision-77, and 11 (pilot names on the tracker) is the coordinator's, taken in the same go.

| # | Call | Chosen |
| --- | --- | --- |
| 1 | Where the spec lives | A: in this repo, `docs/format/`, with one page on shipfr.dev linking to it. B, the site only, drifts from the code; C, rendered on the site by `sync-reference.ts`, adds site code and watch paths |
| 2 | The spec's form and version | A: Markdown pages for format 1, dated changes in `changes.md`, and a JSON Schema per file kind as constants in contracts, written out to files, with no dependency. B, a semantic version for the spec, adds a second number beside `schema_version`; C, no schemas, gives other tools no machine check of shape |
| 3 | A command to check a folder | A: `shipfr project check [<folder>]`, CLI only, read-only, on any folder. B, an MCP tool and an HTTP route too, adds surface agents rarely need; C, no command, leaves a writer no way to check its output |
| 4 | What the spec covers normatively | A: every file under `.shipfr/` and documents' record keys; the bundle by reference; the archive manifest and backup informative. B, those two normative too, adds two lasting formats now |
| 5 | Conformance classes | A: reader, writer and editor, edit cases checked to the byte. B, reader and writer only, lets an editor that reformats YAML conform |
| 6 | What the corpus compares | A: validity per file, and every error and warning code with its severity and key. B, validity only, leaves "invalid for the right reason" untested |
| 7 | The site page's sidebar line | A: SHIP-365.7 adds the page and its one line in `astro.config.mjs`. B leaves a task for the Mac; C, no sidebar line, makes the page hard to find |

## Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **The spec in the repo, changed with the code** | Reads on GitHub rather than the site | **Chosen** |
| Generate the spec from core's rule tables | One source, but the checks are code, not data, and the prose (why, what a reader may do) can't be generated | Rejected |
| A JSON Schema library (Ajv) | Full Draft 2020-12, but a dependency for what the bundle's checker already does in part | Rejected |
| Schemas closed to unknown keys | Catches typos, but format 1 keeps unknown keys, so a valid file would fail | Rejected |
| Spec the current behaviour as is, bugs included | No code changes, but a bug would become a rule other tools must copy | Rejected: each disagreement is resolved here |

## Consequences

- Another tool can read, write and edit ShipFR's files from the spec, check a folder with `shipfr project check`, and run the corpus in any language.
- Diagnostic codes and severities become a public contract once SHIP-365.2 lands; renaming one is a format change.
- A pull request that changes the format changes the spec, its schema and the corpus together; `CONTRIBUTING.md` says so (SHIP-365.6).
- The schemas are kept in step with core's rules by tests, by hand.
- Each disagreement this record resolves by a code fix is its own issue; until it lands, the spec states the rule and the corpus holds the case once the fix is in.
- No project file, HTTP API or MCP tool changes; the CLI gains one command.

## Sources

- SHIP-365's plan and the coordinator's go, 2026-12-09, in the tracker; decision-77 for the founder's calls, which this record doesn't use.
- The code on main at 4d5ddb30.

## 2026-12-25: every record kind follows C9 (SHIP-381)

C9 fixed comments and Git links only. A review, evidence, request, control or execution file was still compared with its `id` only when its name was in the ID's own case, so `atl-1-r9.md` with `id: "ATL-1-r1"` got nothing.

- **One rule:** every kind named `<id>.md` compares the name's ID with `id` ignoring case, by one check (`packages/core/src/record-names.ts`). A name that differs only in case gets nothing.
- **Unchanged:** issue files, planning records and milestones keep their own rule, and a resolution's or acknowledgement's name must be exactly `<id>.md`.
- **What it affects:** the diagnostic is a warning, so no file becomes invalid, and an upgrade, an import and `project check`'s exit code act on errors only. The spec's [changes](../format/changes.md) list it, since a rule got stricter.
