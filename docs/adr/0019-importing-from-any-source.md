# ADR 0019: Importing from any source, known or not

- **Status:** Accepted, 2026-12-04 (every recommendation, with the Backlog.md source named `backlog-md`). Amended 2026-12-09 by ADR 0034 ([The markdown reader](#2026-12-09-the-markdown-reader-adr-0034)).
- **Date:** 2026-12-04
- **Task:** SHIP-291; the design behind SHIP-232 (more importers), and the base SHIP-203 (relationship-level audit) builds on
- **Deciders:** the maintainers

## Summary

ShipFR imports issues, milestones, documents and their links from any tracker: the ones named today (Backlog.md, and the brief's Linear, Jira, Asana, GitHub, CSV and JSON) and ones nobody has named yet (the maintainers, 2026-12-04: "We need to think of an architecture where we can import issues from anywhere, some targets are known today like backlog.md - some are unknown").

This record decides (decision-48):

- **One pipeline behind every source:** read, map, plan, apply, verify. Only reading is per source. Mapping, planning, applying and verifying are ShipFR's, shared, and are today's Backlog.md import made general.
- **One interchange form, the import bundle:** a JSON Lines file (`bundle.jsonl`) with one record per line, in the source's own words (its statuses, its people, its keys). Every reader produces it; anything else that produces it is a source too. An unknown tracker needs a converter (a script, an agent's script, or ShipFR's generic CSV mapping), not a ShipFR release.
- **Two ways in:** built-in readers (`shipfr import backlog-md`, then `csv`, then named sources) and the bundle itself (`shipfr import bundle <file>`), checked by `shipfr import check` against a published JSON Schema.
- **One config file per import,** `.shipfr/imports/<name>.md`, kept in the project: how the source's statuses, priorities, types, labels, people, custom fields, IDs and links map onto ShipFR. `--init` writes it pre-filled from what the source holds. `source`, `namespace` and `statuses` are always required; any other mapping is required only when the source holds a value ShipFR can't match by name. The import's origin is recorded in it, so `--verify` can run again at any time.
- **Files first. The import never opens the network.** A live API is read by a separate, explicit fetch step that writes a bundle; the import then reads that file. Tokens never enter the config or the bundle.
- **Identity:** UIDs are name-based on the source's stable ID, readable keys are kept when they fit the project (`ENG-123` into project `ENG`), and every source key stays in `extensions.<namespace>`.
- **Non-empty projects** take an import as additions only: nothing existing is changed, a colliding ID is renumbered, and a repeat run is refused. Import is not sync.
- **Comments** wait for SHIP-75's comment format, which the maintainers want as Markdown files, **attachments** are kept as links, and **history** is not imported beyond creation and update times.

Every choice below lists its options and the one chosen. The maintainers' answers close the record ([decision-48](#the-maintainers-answers-decision-48)).

## Context

### What exists today

`shipfr import backlog <folder> --dry-run | --apply | --verify` (`backlog-md` from now on, [section 3](#3-how-sources-plug-in); [ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#the-backlogmd-import), [core's import docs](../../packages/core/docs/import.md)) is one source wired straight to one pipeline. Its parts, and how general each already is:

| Step | Code today | Backlog.md only | Already general |
| --- | --- | --- | --- |
| Read | `backlog-source.ts`, the store's `backlog-folder.ts`, the `BacklogReader` port | The folder layout, `config.yml`, the record kinds by folder | Read-only, never through a link; a source revision (SHA-256 over each file's path and hash) |
| Map | Inside `backlog-plan.ts` | Status labels, `@` assignees, Backlog.md dates, section markers, `#n` criteria, heading demotion, `references` and `documentation` | Unmapped keys verbatim into `extensions.<namespace>` |
| Plan | `planBacklogImport`, a pure function | The record kinds and their key order | Name-based UIDs (`nameUid`), `formatNewFile`, reading every planned file back through ShipFR's own validation, collisions, unresolved links, a report |
| Apply | `apply-backlog.ts` | The origin's place (`extensions.backlog.import` in the descriptor) | Under the project lock, one journaled write, all or nothing, resumable, a source revision the dry run printed, one `project.edited` event |
| Verify | `verify-backlog.ts` | The map back to Backlog.md form | Comparing every value and body byte, every record, the origin |

It runs once, into an empty project, and proves afterwards that nothing was lost. SHIP's own tracker moved with zero differences (SHIP-283.2). Decision-47 moves two other Backlog.md projects the same way after SHIP-290 widens the Backlog.md reader. SHIP-290's brief keeps that fix inside the Backlog.md reader, because this record designs the general shape it will later sit on.

### The rules any design must keep

- **File format v1** ([ADR 0001](0001-file-format-v1.md)): readable IDs are `KEY-n` (with dotted children, ADR 0017), the project key 2 to 10 uppercase letters and digits starting with a letter. Third-party data goes under `extensions.<namespace>`. ShipFR never writes a file that fails validation. Project files hold no machine paths.
- **Local-first, network off.** No code path of ShipFR reaches beyond the machine: `apps/shipfr/test/no-network.test.ts` loads a guard into every `shipfr` process that refuses any connection, UDP send or DNS lookup that isn't loopback, and `pnpm release:smoke` runs the installed package with outbound network denied ([releasing](../releasing.md)).
- **The brief** (sections 21.1 to 21.3): read the source without modifying it, dry run, detect identity collisions, record origin, create an inspectable mapping, preserve unrecognised fields, report partial failures, say whether a repeat is safe or one-time; "Do not promise lossless migration from every SaaS product before examining its export format and API limitations"; "An API integration and an import/export bridge are different commitments". Section 21.6 puts stable import and export adapters before executable plugins and says "Plugin execution is a security and maintenance commitment".
- **Import is not sync** (SHIP-232, brief 21.3).

### What the named sources offer

From their public documentation, read on 2026-12-04 without signing in ([sources](#sources)). Where a page did not say, the table says so; the task that builds a source confirms it.

| | Linear | Jira Cloud | Asana |
| --- | --- | --- | --- |
| File export | CSV from settings, by a workspace admin, delivered as a link that expires after 12 hours. Columns include ID, Team, Title, Description, Status, Estimate, Priority, Project, Creator, Assignee, Labels, cycle fields, dates, Parent issue, Project Milestone. **No comments, no attachment files**; relations are not among the listed columns [L1] | Site backups include comments and attachments [J1]. The issue CSV export's columns and limits: not confirmed from the public pages read | Not confirmed from the public pages read |
| Readable key | `ENG-123`: the team identifier and a consecutive number. Moving an issue to another team gives it a new ID; the old one still redirects [L2] | `PROJ-123`. Keys: at least two characters, an uppercase letter first, uppercase letters and digits only; old keys keep working after a rename [J2]. A maximum length: not found | None. A task is a `gid`, a string of digits [A1]; an ID custom field can add a prefix [A2] |
| Statuses | Custom per team, in fixed categories: Backlog, Unstarted, Started, Completed, Canceled, plus Triage and the reserved Duplicate [L3] | Custom; defaults include To Do, In Progress, Done [J3] | `completed`, a boolean; sections (`memberships[].section`) and enum custom fields carry the rest [A1, A2] |
| Priorities | No priority, Low, Medium, High, Urgent [L3] | Highest, High, Medium, Low, Lowest, customisable [J3] | None built in; an enum custom field if a team adds one [A2] |
| Hierarchy and links | Sub-issues (parent); blocks and blocked by, related, duplicate; projects, cycles, project milestones (one project each) [L3, L4, L5] | Link types blocks, clones, duplicates, relates to and more, configurable by an admin [J4]; sprints [J5] | `parent` (subtasks), `dependencies` and `dependents`, a task in several `projects` [A1] |
| Text | Markdown [L6] | Rich text in Atlassian Document Format, a JSON tree [J6] | `notes` (plain) and opt-in `html_notes` [A1] |
| Comments | In the API (`issue.comments()`) [L7] | A comments API exists; details not confirmed | Stories of `type` `comment`, plain or HTML text [A3] |
| Attachments | Links by URL; uploaded files are "behind authentication" [L6, L8] | A content endpoint exists [J7]; details not confirmed | `download_url` "may only be valid for two minutes"; `permanent_url` needs a session [A4] |
| API and limits | GraphQL at `api.linear.app/graphql`; `Authorization: <API_KEY>`; Relay cursors, 50 a page by default; 2,500 requests and 3,000,000 complexity points an hour for an API key [L6, L9, L10] | REST with an email and API token (basic auth) or OAuth 2.0 [J8]; `429` with `Retry-After` [J7]; unused personal API tokens revoked after 90 days from 2027-03-01 [J9] | `app.asana.com/api/1.0`, a personal access token as a Bearer header; `limit` 1 to 100 with an offset token that expires; 150 requests a minute on Free and 1,500 on paid plans, `429` with `Retry-After` [A5, A6, A7] |

Three things follow. **Files alone don't carry everything:** Linear's CSV has no comments or relations. **Keys don't always fit:** Asana has none, and a Linear workspace or a Jira site holds several keys where a ShipFR project holds one. **Text isn't always Markdown:** Jira's is a JSON tree and Asana's HTML.

## Decision

### 1. One pipeline, and what is shared

Every import runs the same five steps. Only the first is per source.

```text
 source (folder, export file, bundle)
   │ 1. read      per source: a reader turns the source into bundle records, in the source's own words
   ▼
 bundle records + source revision
   │ 2. map       shared: the config turns source words into ShipFR values (statuses, priorities, people, IDs, links)
   │ 3. plan      shared: UIDs, file bytes, validation, collisions, unresolved links, the report (the dry run stops here)
   │ 4. apply     shared: lock, journal, all or nothing, resume, origin
   │ 5. verify    shared: the project against the bundle; per source, optionally, the bundle against the source
   ▼
 project files + origin in the config file
```

| Option | Trade-off |
| --- | --- |
| **A. One pipeline, readers produce bundle records (chosen)** | One plan, apply and verify to test and trust; a source costs a reader. A reader can't express what the bundle can't hold, so the bundle must be wide enough |
| B. One importer per source, sharing helpers | Each source maps exactly; every source repeats the repeat rules, the journal and the check, and each is a ShipFR release |
| C. Every source writes ShipFR files directly | Nothing to build in ShipFR, but a converter must allocate UIDs and IDs, validate, and can't be dry-run, resumed or verified |

**Decided: A** (decision-48, 1-A). It is what the Backlog.md import already is, with the Backlog.md parts moved behind the reader. `planBacklogImport` becomes the shared planner fed by records instead of Backlog.md files; `applyBacklogImport` keeps its rules with the origin's place made a parameter; `verifyBacklogImport` splits into the shared comparison (the project against the bundle) and Backlog.md's own map back.

**Verify in two levels.** Level 1, shared: every planned record, value, link and body byte in the project equals what the plan makes of the bundle, so zero differences prove the import kept the bundle. Level 2, per reader and optional: the bundle equals the source, which only the reader can judge. Backlog.md keeps today's byte-exact proof as its level 2. A bundle from outside has no level 2: ShipFR proves it kept what it was given, and the converter answers for the rest. The report says which levels ran.

### 2. The interchange form: the import bundle

A bundle is UTF-8 JSON Lines. Line 1 is the header; every other line is one record with a `kind`. Values are in the source's vocabulary: a status is `"In Review"`, not `review`; a person is the source's user ID, not an assignee. The config maps them. Converters then only transcribe, and every mapping choice stays visible, editable and verifiable in one file in the project.

```jsonl
{"shipfr_import":1,"source":{"name":"linear","title":"Linear workspace Acme, team ENG","exported_at":"2026-12-04T09:00:00Z","converter":"linear-csv 1"},"statuses":[{"name":"Todo","category":"unstarted"},{"name":"In Review","category":"started"}]}
{"kind":"person","id":"u-7f2","name":"Asha Rao","handle":"asha"}
{"kind":"milestone","id":"pm-12","title":"Beta","status":"open","due":"2027-01-15"}
{"kind":"issue","id":"0b6e…","key":"ENG-123","title":"Sign in with email","status":"In Review","priority":"High","labels":["auth"],"assignee":"u-7f2","created_at":"2026-10-01T09:00:00Z","updated_at":"2026-12-01T16:20:00Z","estimate":{"value":3,"unit":"points"},"milestone":"pm-12","parent":null,"relations":[{"type":"blocked_by","target":"0b6d…"},{"type":"related","target":"0a11…"}],"body":{"format":"markdown","text":"Users sign in with a link…"},"criteria":[{"text":"A link signs the user in","checked":false}],"fields":{"Customer":"Acme"},"url":"https://linear.app/acme/issue/ENG-123"}
{"kind":"comment","id":"c-91","issue":"0b6e…","author":"u-7f2","created_at":"2026-11-02T10:00:00Z","body":{"format":"markdown","text":"Blocked on the mail provider."}}
{"kind":"attachment","id":"a-3","issue":"0b6e…","title":"Design","url":"https://www.figma.com/file/…"}
{"kind":"document","id":"doc-4","path":"docs/auth-design.md","title":"Auth design","body":{"format":"markdown","text":"# Auth design\n…"}}
```

**Record kinds and keys.** `id` is the record's stable ID in the source, required, unique per kind. Every other key is optional unless named.

| Kind | Keys |
| --- | --- |
| header (line 1) | `shipfr_import` (required, `1`), `source.name` (required: a namespace, lowercase letters, digits, hyphens and dots), `source.title`, `exported_at`, `converter`, `statuses` (each `name`, optional `category` of ADR 0012's categories), `priorities`, `revision` (the source's own, when it has one) |
| `issue` | `title` (required), `status` (required), `key` (the readable ID, `ENG-123`), `priority`, `type`, `labels`, `assignee` (a person `id`), `created_at`, `updated_at`, `due`, `estimate`, `parent`, `milestone`, `relations` (each `type` and `target`, a record `id`), `body` (`format` and `text`), `criteria` and `done_criteria` (each `text` and `checked`), `fields` (anything else, by the source's field name), `url`, `archived` |
| `milestone` | `title` (required), `status`, `due`, `body` |
| `document` | `title` (required), `path` (where in the project, inside a mount), `series_id` (`doc-4`, `decision-9`), `status`, `date`, `body` |
| `person` | `name`, `handle`. No email key: a bundle names people as the source shows them, and the config decides what reaches the project |
| `comment` | `issue` (required), `author`, `created_at`, `body`, `parent` (a comment `id`, for threads) |
| `attachment` | `issue` (required), `title`, `url`, or `file` (a path inside the bundle's folder) with `sha256` |

`body.format` is `markdown` or `text`. A converter turns HTML or Jira's document format into Markdown; ShipFR carries no converter for them in its engine. A key the schema doesn't name goes in `fields`, and an unknown top-level key is refused, so a typo is caught instead of dropped. A bundle may sit in a folder beside a `files/` folder that holds attachment bytes.

**The bundle's revision** is the SHA-256 of `bundle.jsonl` and of each file under `files/`, sorted by path, as the Backlog.md source's revision is today.

| Option | Trade-off |
| --- | --- |
| **A. JSON Lines, source vocabulary, one record per line (chosen)** | Streams for large trackers; any language writes it; a diff shows which record changed; the config does every mapping |
| B. One JSON document | Simpler for small sources; must be read whole; one bad byte loses the whole file's line numbers |
| C. Bundles already in ShipFR's vocabulary (state slugs, assignees) | No config needed, but every converter repeats the mapping, and a person can't see or change it in one place |
| D. ShipFR Markdown files as the bundle | Readable, but needs UIDs and IDs from the converter (option 1-C) and can't hold the source's own words for verify |

**Decided: A** (decision-48, 1-A). ShipFR publishes the schema (`shipfr import schema` prints it, and it ships in `@shipfr/contracts` as constants), and `shipfr import check <bundle>` validates a bundle with line numbers, writing nothing. An agent asked to bring in an unknown tracker gets a precise target and a checker.

### 3. How sources plug in

| Option | What it is | Trade-off |
| --- | --- | --- |
| **A. Built-in readers, plus the bundle file (chosen)** | `shipfr import <reader> <path>` for readers ShipFR ships; `shipfr import bundle <path>` for anything else | No code from outside runs inside ShipFR; a converter is any program the person runs themselves |
| B. Also commands on PATH | `shipfr import foo` runs `shipfr-import-foo`, which writes a bundle to stdout (as `git` runs `git-foo`) | Feels built in; ShipFR then starts code it didn't ship, under its own name, and the no-network guarantee covers less |
| C. Packages loaded in process | npm packages implementing a reader interface | Fast and typed; the plugin commitment the brief says to avoid until it is justified (21.6) |

**Decided: A now** (decision-48, 1-A); **B is considered once two or more converters exist that people share.** B adds little over `my-converter > bundle.jsonl && shipfr import bundle bundle.jsonl`.

**Built-in readers, in the order decided** (decision-48, 7-A: the first two in M3, named sources in M5):

1. `backlog-md`: today's Backlog.md import, moved onto the pipeline (worked example below).
2. `csv` and `json`: generic. The config's `columns` (CSV) or `paths` (JSON) say which column or JSON path is which bundle key. This covers spreadsheets and many trackers' exports with no code.
3. Named sources as pilots need them, each reading that tracker's own export file: `linear` (its CSV), `jira`, `asana`, `github`. A reader is a pure function from files to bundle records, with fixtures from the tracker's documented format.

The maintainers proposed `shipfr import jira|linear|asana|backlogmd`. This design keeps that shape: each built-in source is a subcommand. The Backlog.md source is `backlog-md` (2026-12-04: "keep it backlog-md, only backlog can be confusing"; decision-48, 8-A). `backlog`, the name v0.10.0-pre.1 and pre.2 released, stays as an alias. The rename is of the command and the reader only: the `backlog` extensions namespace and its UID names (`task:<id>`, `milestone:<id>`) stay, so the projects already imported verify unchanged.

**Commands:**

```text
shipfr import <reader> <path> --init [--name <name>]      write .shipfr/imports/<name>.md, pre-filled from the source
shipfr import <reader> <path> --dry-run [--name <name>]   plan and report, write nothing
shipfr import <reader> <path> --apply --source-revision <rev> [--name <name>]
shipfr import <reader> <path> --verify [--name <name>]
shipfr import check <bundle>                              validate a bundle, write nothing
shipfr import schema                                      print the bundle's JSON Schema
```

`<reader>` is `backlog-md` (alias `backlog`), `bundle`, `csv`, `json` or a named source. The path is given every time: it is a machine path, so it stays out of the project's files (ADR 0001).

### 4. The per-import config file

One file per import, `.shipfr/imports/<name>.md`, in the project and committed with it: Markdown with YAML frontmatter, like a workflow file. The frontmatter is the mapping; the body is free notes for people. `<name>` defaults to the reader's namespace (`linear.md`); a second import from the same kind of source takes `--name`.

```yaml
---
schema_version: 1
source: linear              # required: the reader
namespace: linear           # required: the extensions namespace, and the UIDs' salt
statuses:                   # required: every status the source holds, to a state of the project's workflow
  Backlog: backlog
  Todo: todo
  In Progress: in_progress
  In Review: review
  Done: done
  Canceled: canceled
  Duplicate: canceled
priorities:                 # required when the source holds a priority ShipFR can't match by name
  Urgent: urgent
  High: high
  Medium: medium
  Low: low
  No priority: null
ids: keep                   # keep (default): the source key when it fits; renumber: always the next ShipFR number
people:                     # source person to assignee; a person not listed keeps the source's handle
  u-7f2: asha
labels:                     # rename (old: new) or drop (old: null); not listed: kept as is
  needs-design: design
fields:                     # each custom field: a ShipFR key, a label, or kept in the extension (the default)
  Customer: label
  Story points: estimate.points
relations:                  # each relation type: blocked_by, parent, documents, or kept in the extension (the default)
  blocked_by: blocked_by
  related: extension
  duplicate: extension
milestones: milestone       # what the source calls milestones becomes milestones; or label, or extension
comments: wait              # wait (default: until SHIP-75), or skip
attachments: link           # link (default): kept as links; or skip
workflow: existing          # existing (default): map onto the project's workflow; generate: write one from the statuses, as Backlog.md does
origin:                     # written by ShipFR, never by hand
  source_revision: "sha256:…"
  started_at: "2026-12-04T10:00:00Z"
  completed_at: "2026-12-04T10:00:09Z"
---
Imported from Linear's CSV export of team ENG, 2026-12-04.
```

**Required and optional.** `source`, `namespace` and `statuses` are always required. Every other mapping is optional with the default shown, **except** that every value the source actually holds for a mapped field must map somewhere: a status, priority or type the source uses that the config doesn't map, and ShipFR can't match by name ignoring case, refuses the dry run with `import.config_incomplete`, listing each value and how many records hold it. Nothing is guessed silently.

**Pre-filled by `--init`.** ShipFR reads the source, lists every status, priority, type, label, person, custom field and relation type it finds, and writes the config with each value matched by name (`High` to `high`), by category (a Linear `started` status to the workflow's `started` state), or as `"?"` where it can't decide, with a YAML comment giving the record count. The dry run refuses while any `"?"` is left. `--init` never overwrites a config; it says what changed in the source since instead.

**Where it is kept.**

| Option | Trade-off |
| --- | --- |
| **A. In the project, `.shipfr/imports/<name>.md` (chosen)** | Reviewable in Git, travels with the project, `--verify` can run again on any clone with the same source; the origin lives beside the mapping that made it. A new reserved folder becomes a file kind (ADR 0001 reserves every unnamed name under `.shipfr/`) |
| B. In the data folder | Machine-local; lost on another machine, so `--verify` can't run there |
| C. Beside the source | The person's choice of place; the project has no record of how it was made |

**Decided: A** (decision-48, 2-A). The file holds no machine path, no token and no email unless a person writes one into `people`. Backlog.md imports keep working with no config: today's mapping becomes the `backlog-md` reader's defaults, and the origin of an existing Backlog.md import stays in the descriptor's `extensions.backlog.import`, where SHIP's own and two other projects' imports already put it.

### 5. Files and exports first, or live APIs

| Option | Trade-off |
| --- | --- |
| A. Files and exports only, ever | The network guarantee stays absolute; some data is never reachable (Linear's CSV has no comments or relations) |
| B. The import calls the APIs itself | Everything reachable in one command; the import opens the network, its source changes between dry run and apply, and `--source-revision` no longer means anything |
| **C. A separate fetch step writes a bundle; the import reads only files (chosen)** | The import stays offline, repeatable and verifiable; the network is one explicit step that can be run, inspected and kept |

**Decided: C** (decision-48, 3-A). The fetch is the converter's job at first: a script or an agent calls the tracker's API with the person's token and writes `bundle.jsonl`, and the bundle is the snapshot every later step reads. A built-in fetch (`shipfr import linear --fetch`) comes only when the maintainers decide a source earns it, and then:

- **It is the only command that opens a connection,** to the one host it names. The no-network test keeps proving that every other command, the service and MCP never reach out; a separate test proves fetch talks only to its host.
- **Tokens** come from an environment variable named by the source (`LINEAR_API_KEY`) or the OS keychain, never from the config, the bundle, the command line or a log.
- **Paging and limits** follow each API's documented rules: Relay cursors for Linear, offset tokens that expire for Asana, `429` with `Retry-After` for Jira and Asana. A stopped fetch resumes from its last page, writing the bundle only when complete.
- **It writes a bundle and nothing else.** The import then runs from that file like any other.

### 6. Identity and links

**UIDs** are UUIDv5 of `<namespace>:<kind>:<source id>` in the project's UID, so a dry run shows the real UIDs, a second gives the same plan, and a stopped import resumes ([ADR 0017 call 2](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#calls-made-in-this-draft)). The source ID is the record's stable ID (Linear's issue ID, Jira's numeric ID, Asana's `gid`), not its readable key, because keys change when an issue moves (Linear [L2]) or a project is renamed (Jira [J2]). The `backlog-md` reader keeps today's `task:<id>` and `milestone:<id>` names, so the projects already imported verify unchanged.

**Readable IDs.**

| Option | Trade-off |
| --- | --- |
| **A. Keep the source key when it fits, else renumber (chosen)** | `ENG-123` stays `ENG-123` in a project with key `ENG`, and every commit and message naming it still resolves; a key of another prefix, a taken number, or no key (Asana) gets the project's next number |
| B. Always renumber | Simple and uniform; every reference to an old key needs a lookup |
| C. Always keep, refuse what doesn't fit | Nothing renamed, but most imports into a non-empty project fail |

**Decided: A**, with `ids: renumber` for a person who wants B. A key fits when its prefix equals the project key and its form is ADR 0001's (Jira's key rules [J2] and Linear's `ENG-123` match it when the key is 2 to 10 characters). A source with several keys (a Linear workspace's teams, a Jira site's projects) imports into one project per key by default, filtered by the reader's `--team` or `--project`; links between them stay in the extension until cross-project `blocked_by` ([ADR 0013](0013-ready-work-next-cross-project-dependencies-and-archived-projects.md), M4) is built, when a later run of `--verify` can report them as resolvable. Every source key, renumbered or not, stays in `extensions.<namespace>.key`, and the source URL in `extensions.<namespace>.url`. Text in bodies is never rewritten: "see ENG-12" stays as written. Finding an issue by its old key is search's job (`shipfr search ENG-12` finds the extension value once the index covers it, a small follow-up).

**Links.** A relation whose type the config maps to `blocked_by` or `parent` becomes that key, as Backlog.md's `dependencies` and `parent_task_id` do today; `documents` takes paths of documents the import also writes. Any other type (`related`, `duplicate`, `clones`) stays in `extensions.<namespace>.relations` in source order. A target outside the bundle is kept and reported as unresolved, as today. A child keeps its own key: a Linear sub-issue `ENG-124` under `ENG-123` stays `ENG-124` with `parent_uid` set, since ShipFR gives dotted IDs only to children it creates.

### 7. Comments, attachments and history

ShipFR has no comments yet: SHIP-75 adds them in M3 and decides their format.

| Topic | Options | Decided |
| --- | --- | --- |
| Comments | A. Wait for SHIP-75 and write SHIP-75's comments, which the maintainers want as Markdown files (decision-48, 5-A); SHIP-75 decides their layout. B. Append them now to a `## Comments` body section as dated, attributed entries (`2026-11-02 asha: …`), as plans and notes are written. C. Skip them | **A** (decision-48, 5-A). The bundle carries comments from the start, so converters never change; the import keeps them out (`comments: wait`) and reports their count until SHIP-75 lands. B would make a second comment format to migrate later |
| Attachments | A. Keep each as a link (title and URL) in `extensions.<namespace>.attachments`, listed in the report. B. Copy the files into the project (an `attachments` folder), from the bundle's `files/`. C. Skip | **A now** (decision-48, 6-A). Source files are behind authentication (Linear [L6]) or their URLs expire within minutes (Asana [A4]), so copying needs the fetch step, and ShipFR has no design yet for non-Markdown files in a project (brief 21.4's asset references). B follows that design |
| History | A. Keep `created_at`, and `updated_at` as the file's modification time (as ADR 0017 does). B. Also import status changes and edits | **A.** ShipFR has no activity log to put them in (`activity/` is reserved, ADR 0001). The report says how many history entries were left out. An imported Done is never read as verified evidence (brief 21.1): imported states skip the workflow's gates, as today |

### 8. Importing into a non-empty project

| Option | Trade-off |
| --- | --- |
| A. Empty projects only (today) | Nothing to reconcile; a person with a project already in use must import beside it |
| **B. Additions only, once per import (chosen)** | The import adds records and never changes or removes one; colliding readable IDs are renumbered; a second run of the same import is refused |
| C. Re-run to update | Re-importing updates what changed in the source; this is sync, with every conflict and ownership question the brief warns about |

**Decided: B** (decision-48, 4-A). The rules:

- **Nothing existing is touched.** No existing issue, milestone, document or workflow is written. A planned path that exists, or a UID already in the project, refuses the run (as `conflict.project_not_empty` does today, narrowed to the import's own records).
- **IDs:** with `ids: keep`, each key that is free is kept and each taken one gets the next number, both listed in the dry run.
- **Statuses** map onto the project's workflow; `workflow: generate` is refused when the project already has one.
- **Links** resolve inside the import only. Linking an imported issue to an existing one is a normal edit afterwards.
- **One run per config file.** The origin's `completed_at` refuses a second run (`conflict.already_imported`), as today; a stopped run resumes. Importing the source again later means a new config name, which imports only records whose UIDs are not in the project yet: a top-up, never an update. That is a later option, not in the first build.
- **Verify** compares the import's own records only, found by their name-based UIDs in its namespace.

### Worked examples

#### Backlog.md, moved onto the pipeline

| Step | Today | On the pipeline |
| --- | --- | --- |
| Read | `backlog-source.ts` reads the folder | The `backlog-md` reader reads it the same way (with SHIP-290's `backlog.config.yml` beside the folder) and produces bundle records: tasks as issues with their Backlog.md statuses, people as `@`-stripped handles, criteria as `criteria`, bodies with markers removed and headings moved down (Backlog.md-specific, so in the reader) |
| Map | Inside the planner | The `backlog-md` reader's default config: statuses by label or `workflow: generate` (ADR 0017's workflow file), priorities by name plus decision-47's Must, Should, Could, Later, `ids: keep`, every other key into `extensions.backlog` |
| Plan, apply | `planBacklogImport`, `applyBacklogImport` | The shared planner and apply, with the origin in `extensions.backlog.import` for this reader only |
| Verify | `verifyBacklogImport` | Level 1, shared: the project against the bundle. Level 2, the reader's: the bundle mapped back to Backlog.md form against the source, byte for byte, as today |

Nothing changes for a person but the name: `shipfr import backlog-md <folder> --dry-run` (or `backlog`, the alias) works with no config file, and the same source plans the same bytes. The refactor is done when SHIP's own tracker and the two other Backlog.md projects verify with zero differences before and after it, and the ADR 0017 fixtures plan byte for byte.

#### Linear, from its CSV export

1. A workspace admin exports CSV from Linear's settings [L1].
2. `shipfr project create ENG`, then `shipfr import linear export.csv --team ENG --init` reads the rows of team ENG and writes `.shipfr/imports/linear.md`: statuses pre-filled by Linear's categories onto the workflow's ([ADR 0012](0012-workflows-acceptance-criteria-and-blocks.md): Backlog to `backlog`, Unstarted to `unstarted`, Started to `started`, Completed to `done`, Canceled and Duplicate to `canceled`), with any custom status of the same category marked `"?"` when the workflow has several states in that category; priorities by name (Urgent, High, Medium, Low match ShipFR exactly, No priority to null); people as the CSV's assignee names.
3. `--dry-run` plans: `ID` `ENG-123` as the key, kept; `Title`; `Description` as the Markdown body [L6]; `Estimate` as `estimate` in points; `Labels`; `Parent issue` as `parent_uid`; `Project Milestone` as a milestone (`milestones: milestone`); `Project` and the cycle columns into `extensions.linear` (cycles are reserved for M4). It reports what the CSV doesn't carry: comments, relations and attachments [L1].
4. `--apply --source-revision …`, then `--verify`, level 1 only.

**From the API instead** (through a converter, [section 5](#5-files-and-exports-first-or-live-apis)): a script queries `https://api.linear.app/graphql` with the person's API key, pages issues, comments, relations and attachments with Relay cursors, stays inside 2,500 requests an hour [L9, L10], and writes `bundle.jsonl`. `shipfr import bundle bundle.jsonl` then gets relations (blocks to `blocked_by`, related and duplicate to the extension) and comments (kept until SHIP-75) that the CSV can't give.

#### Jira Cloud, through a converter

Jira's CSV export could not be confirmed from its public pages, so this example uses the API through a converter, the path any Jira source has.

1. A script authenticates with the person's email and API token [J8], pages the project's issues, honours `429` and `Retry-After` [J7], converts each description and comment from Atlassian Document Format [J6] to Markdown, and writes `bundle.jsonl`: `key` `PROJ-123`, the numeric ID as `id`, `status` and `priority` as named, `issuetype` as `type`, sub-tasks and epics as `parent`, issue links as `relations` with Jira's type names, sprints and custom fields in `fields`.
2. `shipfr import bundle bundle.jsonl --name jira --init`: statuses `"?"` unless they match the workflow's labels (Jira's are custom [J3]); priorities Highest to `urgent`, High to `high`, Medium to `medium`, Low and Lowest to `low` pre-filled by position, all marked for review since Jira's are customisable [J3]; relations `Blocks` to `blocked_by`, every other type to the extension.
3. The dry run reports `PROJ` keys kept in a project with key `PROJ`, sprints and custom fields kept in `extensions.jira`, "rich text converted to Markdown by the converter" as a lossy item, and comments waiting for SHIP-75.

A built-in `jira` reader of Jira's own export file comes when a pilot needs one and its format is checked.

#### An unknown source: an in-house tracker, through an agent's converter

A team keeps tickets in an in-house tool with a SQLite database: `tickets(id, ref, subject, state, owner, opened, notes)` and `ticket_links(src, dst, kind)`. ShipFR has never heard of it.

1. The person asks their agent: "bring our tickets into ShipFR". The agent runs `shipfr import schema`, reads the tables, and writes a 40-line script that emits a header with `source.name` `tickets`, one `person` per owner, and one `issue` per row: `ref` (`OPS-17`) as `key`, `subject` as `title`, `state` as `status`, `notes` as a `text` body, links of kind `depends` as `blocked_by` relations.
2. `shipfr import check bundle.jsonl` reports line 212's missing `title` and an unknown key `owner_email`. The agent fixes the script (and leaves the email out).
3. `shipfr project create OPS`, `shipfr import bundle bundle.jsonl --init` writes `.shipfr/imports/tickets.md` with the tool's three states, `open`, `waiting` and `closed`: `closed` matched to `done` by category, `open` and `waiting` as `"?"`. The person chooses `todo` and `in_progress`.
4. `--dry-run`, `--apply`, `--verify`: issues `OPS-1` to `OPS-240` with their keys, links resolved, nothing lost against the bundle. No ShipFR release was needed.

A spreadsheet tracker with no API is the same with the `csv` reader: `--init` lists the columns, and the person maps `Ticket` to `key`, `Summary` to `title`, `Stage` to `status` in the config's `columns`.

## Alternatives considered

| Topic | Option | Trade-off | Outcome |
| --- | --- | --- | --- |
| Shape | **One pipeline, readers produce bundle records** | One plan, apply and verify for every source | **Chosen** (section 1, decision-48) |
| | One importer per source | Exact per source; every source repeats the safety rules | Rejected |
| | Converters write ShipFR files | Nothing to build; no dry run, resume or verify | Rejected |
| Interchange form | **JSON Lines in the source's words** | Streams; mapping in one visible place | **Chosen** (section 2, decision-48) |
| | One JSON document | Simpler for small sources; read whole | Rejected |
| | Bundles in ShipFR's words | No config; each converter repeats the mapping | Rejected |
| Plug-in | **Built-in readers and the bundle file** | No outside code inside ShipFR | **Chosen** (section 3, decision-48) |
| | Commands on PATH | Feels built in; ShipFR starts outside code | Later, if converters are shared |
| | In-process packages | Typed; the plugin commitment the brief defers | Rejected for now |
| Config's place | **In the project** | Reviewable, travels, verify runs anywhere | **Chosen** (section 4, decision-48) |
| | Data folder | Lost on another machine | Rejected |
| | Beside the source | No record in the project | Rejected |
| Network | **A fetch step writes a bundle; the import is offline** | Repeatable and verifiable; one explicit network step | **Chosen** (section 5, decision-48) |
| | Files only, ever | Some data unreachable | Rejected |
| | The import calls APIs | One command; revision meaningless, network always on | Rejected |
| Readable IDs | **Keep when it fits, else renumber** | Old keys resolve where they can | **Chosen** (section 6, decision-48) |
| | Always renumber | Uniform; every old reference needs a lookup | An option (`ids: renumber`) |
| Comments | **Wait for SHIP-75** | One comment format | **Chosen** (section 7, decision-48) |
| | A body section now | Available sooner; a second format to migrate | Rejected |
| Attachments | **Links** | Nothing fetched; files stay where they are | **Chosen** (section 7, decision-48) |
| | Copy files | Complete; needs fetch and an attachments design | Later |
| Non-empty projects | **Additions only, once per config** | Usable in a live project; not sync | **Chosen** (section 8, decision-48) |
| | Empty only | Today's rule | Kept for `workflow: generate` |
| | Re-run to update | Sync, with its conflicts | Rejected (import is not sync) |

## Consequences

What a user will notice:

- **Any tracker can come in** without waiting for ShipFR: an agent writes a converter to a published schema, checks it with `shipfr import check`, and imports with the same dry run, apply and verify as Backlog.md.
- **Each import leaves a file in the project** saying how it was mapped and when, reviewable in Git, so `--verify` can run again later.
- **The Backlog.md source is `backlog-md`,** with `backlog` kept as an alias for the released pre-releases.
- **Imports work into projects already in use,** as additions, never as updates.
- **ShipFR itself still never opens the network.** API access is a step the person runs, first through converters.
- **Comments arrive after SHIP-75, as Markdown files in the layout SHIP-75 decides; attachments stay links.**

Format changes this record makes, accepted with decision-48 (under decision-34):

- **`.shipfr/imports/` becomes a file kind:** one Markdown config per import, `schema_version: 1`. An older ShipFR ignores the folder, as ADR 0001 says of every reserved name, so the project's `schema_version` stays 1.
- **The bundle is a new published format,** `shipfr_import: 1`, with its JSON Schema in `@shipfr/contracts`.
- **`extensions.<namespace>`** is written by each import, read back only by that import's verify, as ADR 0001's amendment allows for the `backlog` namespace, which keeps its name.

For the next tasks (written under one M3 slice, decision-48):

1. **Move the Backlog.md import onto the pipeline,** after SHIP-290 is merged: bundle records in `@shipfr/contracts`, the shared planner, apply and level-1 verify, the `backlog-md` reader with its level-2 check, and `backlog-md` as the command with `backlog` as its alias. Done when SHIP's tracker, the two other Backlog.md projects and ADR 0017's fixtures verify and plan exactly as before.
2. **The bundle as a source:** `import bundle`, `import check`, `import schema`, the config file, `--init` and `import.config_incomplete`.
3. **Non-empty projects** (section 8).
4. **The generic `csv` and `json` readers.**
5. **Named sources** in M5, in the order pilots ask (Linear and Jira first otherwise), each from its own export file, with fixtures from its documented format.
6. **Comments** once SHIP-75's format exists; **attachments as files** after an attachments design; **a built-in fetch** only on the maintainers' word.
7. **SHIP-203's relationship audit** builds on level-1 verify: every link the bundle names, resolved or reported.
8. **SHIP-146's JSON export** writes a bundle, so an export imports into another ShipFR with zero differences (decision-48, 9-A).

## Sources

Public pages read on 2026-12-04, without signing in. Pages that returned nothing are not cited.

- [L1] Linear, Exporting data: https://linear.app/docs/exporting-data
- [L2] Linear, Creating issues ("Move an issue to another team", "Old Issue IDs and URLs"): https://linear.app/docs/creating-issues ; Teams: https://linear.app/docs/teams
- [L3] Linear, Issue properties (statuses, priority, relations): https://linear.app/docs/issue-property
- [L4] Linear, Parent and sub-issues: https://linear.app/docs/parent-and-sub-issues
- [L5] Linear, Project milestones: https://linear.app/docs/project-milestones ; Conceptual model: https://linear.app/docs/conceptual-model
- [L6] Linear, GraphQL API (endpoint, authentication, Markdown descriptions, "Accessing Images"): https://linear.app/developers/graphql
- [L7] Linear, SDK, fetching and modifying data (comments): https://linear.app/developers/sdk-fetching-and-modifying-data
- [L8] Linear, Attachments: https://linear.app/developers/attachments
- [L9] Linear, Rate limiting: https://linear.app/developers/rate-limiting
- [L10] Linear, Pagination: https://linear.app/developers/pagination
- [J1] Atlassian, Export issues (site backups): https://support.atlassian.com/jira-cloud-administration/docs/export-issues/
- [J2] Atlassian, Edit a project's details (key rules, old keys): https://support.atlassian.com/jira-cloud-administration/docs/edit-a-projects-details/
- [J3] Atlassian, Issue statuses, priorities and resolutions: https://support.atlassian.com/jira-cloud-administration/docs/what-are-issue-statuses-priorities-and-resolutions/
- [J4] Atlassian, Link issues: https://support.atlassian.com/jira-software-cloud/docs/link-issues/
- [J5] Atlassian, What is a sprint: https://support.atlassian.com/jira-software-cloud/docs/what-is-a-sprint/
- [J6] Atlassian, Atlassian Document Format: https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/
- [J7] Atlassian, Rate limiting: https://developer.atlassian.com/cloud/jira/platform/rate-limiting/
- [J8] Atlassian, Basic auth for REST APIs: https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/
- [J9] Atlassian, Developer changelog (personal API token revocation from 2027-03-01): https://developer.atlassian.com/changelog/
- [A1] Asana, Get a task (task schema): https://developers.asana.com/reference/gettask ; Tasks: https://developers.asana.com/reference/tasks
- [A2] Asana, Custom fields guide: https://developers.asana.com/docs/custom-fields-guide
- [A3] Asana, Stories: https://developers.asana.com/reference/stories
- [A4] Asana, Attachments: https://developers.asana.com/reference/attachments
- [A5] Asana, Personal access token: https://developers.asana.com/docs/personal-access-token
- [A6] Asana, Pagination: https://developers.asana.com/docs/pagination
- [A7] Asana, Rate limits: https://developers.asana.com/docs/rate-limits

Not confirmed from public pages in this draft, left for the task that builds each source: Jira's issue CSV export (columns, limits, comments), its current search endpoint and paging, its custom field IDs and maximum key length; Asana's in-app project export; Linear's numeric priority values and its team identifier's length rules.

## The maintainers' answers (decision-48)

The draft asked nine questions. The maintainers answered on 2026-12-04: "1 - A 2 - A 3 - a 4-a 5-a ... 6-a 7-a 8-a, keep it backlog-md, only backlog can be confusing 9-a" (decision-48).

1. **The shape (1-A):** one pipeline (read, map, plan, apply, verify), with the import bundle (JSON Lines) as the one contract every source produces.
2. **The config's place (2-A):** each import's config lives in the project, `.shipfr/imports/<name>.md`.
3. **The network (3-A):** the import reads only files. A live API is read by a separate fetch step that writes a bundle, first through converters the person runs. Tokens never go in a file.
4. **Non-empty projects (4-A):** additions only, colliding IDs renumbered, once per config. Never sync.
5. **Comments (5-A):** imported once SHIP-75's comment format exists. The maintainers add that comments should be Markdown files ("are comments also markdown files in our system, im hoping it is, since markdown is a first class candidate"). SHIP-75 decides their layout; the bundle's `comment` records don't change with it.
6. **Attachments (6-A):** kept as links for now; copying files waits for an attachments design.
7. **Which sources first (7-A):** M3: the Backlog.md import onto the pipeline, then the bundle with `check`, `schema` and the config file, then non-empty projects and the generic CSV and JSON readers. M5: named readers from export files, in the order pilots ask (Linear and Jira first otherwise).
8. **Command names (8-A, changed):** `shipfr import <source> <path>`. The Backlog.md source is named `backlog-md` ("keep it backlog-md, only backlog can be confusing"), with `backlog` kept as an alias for the released pre-releases.
9. **Export (9-A):** SHIP-146's JSON export writes a bundle, so one format goes both ways.

## 2026-12-05: How comments import (SHIP-300.4)

SHIP-75's comment format is [ADR 0021](0021-comments-are-one-markdown-file-each.md): one Markdown file per comment in `.shipfr/comments/`, named `<issue ID>-c<n>.md`. Section 7's option A writes them so, once the bundle importer exists (none is on main yet):

- A bundle `comment` record becomes a comment file of its imported issue: `issue_uid` the new issue's UID; `actor` the record's `author` through the config's people map (an unmapped author kept as text); `via` `import <source>`; `created_at` the record's; `reply_to` the UID of the comment its `parent` names; and `extensions.import: { source, id }` with the record's `id`.
- The import numbers each issue's comments in the source's time order, writes them with given bytes through its write step, and undoes them with the rest of the run when it fails.
- `comments: wait` becomes `write`, the default, when that importer lands; `skip` stays. The bundle's `comment` records don't change, as section 7 promised.
- SHIP-146's export writes each comment file back as a `comment` record.

## 2026-12-05: Amendment to the bundle, proposed (SHIP-293.1)

**Status:** Proposed, 2026-12-05 (SHIP-293.1, questions 1-A and 2-A). It waits for review, since it extends the bundle this record accepted (decision-48). Moving the Backlog.md import onto the pipeline needed two things section 2's table can't hold:

1. **`updated_at` on `document` records,** RFC 3339, optional: the document's modification time, as an issue's `updated_at` is. A Backlog.md document's or decision's `updated_date` has set the file's modification time since ADR 0017 (call 3).
2. **A `documents` relation may name a path in the project** instead of a record `id`: Backlog.md's `documentation` and `references` entries that are paths link the issue to a document the project already has. Such a path links only when it is a project path: relative, `/`-separated, with no `.` or `..` segment, inside one of the project's mounts, and a document of the project. Any other path links nothing and is listed in the report's `references`, as the Backlog.md import has always listed it.

It also reads section 2's rule "A key the schema doesn't name goes in `fields`" as applying to every kind with other keys, so `milestone` and `document` records carry `fields` too (Backlog.md milestones and documents keep their other keys in `extensions.backlog`). `BUNDLE_RECORD_KEYS` in `@shipfr/contracts` lists the keys with these changes. Nothing is published yet: `shipfr import schema` and `import check` are SHIP-293.2's.

## 2026-12-05: As built (SHIP-293.1)

The Backlog.md import runs on the pipeline. `shipfr import backlog-md <folder>` (alias `backlog`; the `--json` envelope's `command` is `import.backlog-md` for both) plans the same bytes as before.

- **Read:** `backlog-md-reader.ts` turns the folder (`backlog-source.ts`) into a header and bundle records, with `source.name` `backlog-md`, `exported_at` and `converter` nested in `source` as section 2's example shows them. Beside each record the reader gives facts that are not record content: its kind for the report, its source file, the order of `extensions.backlog`'s keys, the field table's rows and lossy items, and its own diagnostics. Tasks' criteria stay in the body text, since rendering `criteria` can't put them back where Backlog.md had them byte for byte; drafts carry `fields.draft`.
- **Map and plan:** `planBundleImport` (`import-plan.ts`) takes the records and an `ImportMapping`, today only the reader's defaults (the config file is SHIP-293.2's): UID names (`task:<id>`, `milestone:<id>`, as section 6 kept them), the key's number under the project key (ADR 0017's rule), priorities with MoSCoW's, relation types to `blocked_by` and `documents`, drafts in the first backlog state, and the workflow file ADR 0017 writes. The planner keeps the source's word under its own name whenever the mapped value doesn't give it back (`id`, `status`, `priority`, a link outside the bundle). A record holding something it can't place yet (`criteria`, `estimate`, `due`, `url`, comments, attachments, persons, another relation type) is refused with a diagnostic naming SHIP-293.2, never dropped.
- **Apply:** `import-apply.ts`, unchanged rules, with the namespace from the plan.
- **Verify:** level 1 (`import-verify.ts`) plans the bundle again against the project as it was before the import and compares each planned file with the project's, so a difference an edit makes is named in ShipFR's terms (2026-12-05, 3-A); level 2 (`checkBacklogBundle`) maps the bundle back to Backlog.md form against the source, byte for byte. `BacklogImportCheck` gains `levels` and each difference `level`.
- **Proof:** SHIP's frozen Backlog.md source (revision `sha256:de38bec…`) imported with v0.11.0-pre.4's importer and with the pipeline into byte-equal empty projects gives 431 files with zero byte differences (the descriptor's `started_at` and `completed_at` aside), the same 238 planned modification times, the same dry-run report, and a check with zero differences at both levels. ADR 0017's fixtures still plan byte for byte. The two other Backlog.md projects are left for their own move (decision-47).

## 2026-12-05: As built (SHIP-293.2)

The bundle's schema and its check are built. Importing a bundle (`import bundle`, the config file `.shipfr/imports/<name>.md`, the planner's mapping) is SHIP-293.5, and importing comments SHIP-293.6. The maintainers' answers to SHIP-293.2's plan (2026-12-05: "1-A 2-A 3-A 4-A 5-B") settle these points:

- **The schema** is `IMPORT_BUNDLE_SCHEMA` in `@shipfr/contracts`: JSON Schema draft 2020-12, `$id` `urn:shipfr:import-bundle:1` (a name, never fetched). It describes **one line**: `oneOf` the header or a record, told apart by its `kind` constant, each with `additionalProperties: false` except `fields`.
  Values are checked by `pattern`, not `format`, so every validator applies the same rule: times RFC 3339 with a zone, `due` and `date` `YYYY-MM-DD`, `source.name` ADR 0001's namespace form, `sha256` 64 lowercase hexadecimal digits, `estimate` ADR 0001's (`value` above 0, `unit` `points`, `hours` or `days`), and every naming string (`id`, `title`, `status`, a label) non-empty.
- **Versioning:** `shipfr_import` stays 1 while the schema only gains optional keys (as the SHIP-293.1 amendment's did); renaming or removing a key, or changing what one means, makes it 2, and ShipFR keeps reading 1. A header above the version ShipFR reads is refused by name (`import.bundle_version`) and nothing after it is checked.
- **The check reads the schema itself (3-A):** core interprets the keywords the constant uses, so `shipfr import check` applies exactly what `shipfr import schema` prints. ajv, a test-only dependency, confirms the schema is valid 2020-12 and accepts and refuses the same lines as core on a corpus.
- **What one line can't say,** the check adds: the first line that isn't blank is the header and no other is, and an `id` is used once per kind. Links that name no record of the bundle are warnings (`import.bundle_unresolved`), since the import keeps them as unresolved; a relation's target that is a path (it holds a `/` or ends in `.md`) is left to the import, as the SHIP-293.1 amendment's `documents` paths are.
- **Lines:** UTF-8, LF or CRLF, blank lines skipped and counted. A byte order mark is reported and read past, so one run shows every other problem too.
- **Commands and surfaces:** `shipfr import schema` prints the constant (no API call); `shipfr import check <bundle>` is `ShipfrApi.checkImportBundle` over the service's HTTP API (not a browser route) and in-process, reads no project and writes nothing. Neither is an MCP tool: import stays on the CLI (section 3).
- **The bundle on disk:** a `.jsonl` file, or a folder holding `bundle.jsonl`; `files/` is the folder beside the bundle file. Its revision is section 2's, the bundle file named by its own name, in the Backlog.md revision's form. `bundle.jsonl` is read whole up to 64 MiB; a larger source is split into several bundles.
- **Problems** are diagnostics with a line: `import.bundle_encoding`, `import.bundle_json`, `import.bundle_header`, `import.bundle_version`, `import.bundle_key_missing`, `import.bundle_key_unknown`, `import.bundle_value`, `import.duplicate_id` and the warning `import.bundle_unresolved`. Any error fails the check with `import.bundle_invalid`.
- **For SHIP-293.5:** only `import bundle` takes `--init` (1-A); `--apply` needs `--source-revision` and `--config-revision`, both printed by the dry run (2-A); the config file takes the keys and values of SHIP-293.2's plan, and any other value section 4 names is refused by name until it is built (4-A); comments stay `wait` until SHIP-293.6 (5-B).

## 2026-12-05: As built (SHIP-293.5)

`shipfr import bundle <bundle>` imports a checked bundle through section 4's config file, on the same planner, apply and check as Backlog.md's; `import backlog-md` plans byte for byte as before. Comments stay `wait` until SHIP-293.6.

- **The file's name** is `--name`, else the header's `source.name` (a bundle's reader is `bundle`, so the source's name is the useful default). **`namespace`** is lowercase letters and digits: a valid extensions namespace (no `_`) that ShipFR also writes as an unquoted key (no `-` or `.`); `--init` writes the source name's letters and digits (`ops-sheet` gives `opssheet`).
- **Keys and values** are SHIP-293.2's plan's: `source: bundle`; `fields` to `extension` or `label`; `relations` to `blocked_by`, `parent`, `documents` or `extension`; `milestones: milestone`; `comments: wait|skip`; `attachments: link|skip`; `workflow: existing|generate`; plus `types` (to a valid type name). A field onto a ShipFR key, `milestones: label|extension` and `comments: write` are refused by name (4-A). An unknown key or a value ShipFR can't use is `import.config_invalid` with its key and line; a `"?"`, or a status, priority or type the bundle holds and the file places nowhere, is `import.config_incomplete`.
- **`--init`** matches statuses by a state's label or slug, else by the header's category when the workflow has exactly one state of it; priorities and types by name; people by handle, name, then ID; labels are listed in comments only (kept unless mapped). It writes under the project lock as one journaled write and never overwrites: when the file is there it answers `unmapped` and `stale` and writes nothing.
- **IDs:** `ids: keep` keeps a source key `<KEY>-<n>` whose number isn't taken; the rest take the next number in bundle order, the source key kept in the extension (lossy `renumbered`). Milestones take the next `m-<n>`. IDs are chosen as against the project before the import (a record carrying this import's UID doesn't count as taken), so a resume and the check plan the same IDs. UIDs are section 6's, named `<namespace>:<kind>:<id>`.
- **What a record keeps:** the source's `key` and `url`, and every source value the mapping changed, under `extensions.<namespace>`; fields as plain keys (lossy `field_key`), a value frontmatter can't hold as its JSON text and a null dropped (lossy `field_value`); relations kept in the extension, and targets outside the bundle, under `relations`; attachments as links under `attachments`. `criteria` and `done_criteria` become the body's sections; `due` and `estimate` are written. An issue without `created_at` takes the import's start time (the origin's `started_at`, so a resume and the check plan the same bytes), counted in the fields table as `created_at (none)`. Person records are used only through `people`.
- **The origin** is the config file's `origin:` (`source_revision`, `started_at`, `completed_at`, and the counts of issues, milestones and documents), added at the start and completed at the end with every other byte kept, each write journaled and undone with the import. Because that changes the file, a killed import resumes from a new dry run: its config revision is the one the import takes. `workflow: generate` also sets the descriptor's `workflow` at the start; once set by the import, the config counts as `existing`.
- **The check** is level 1 only, as section 1 says of a bundle.
- **Commands and surfaces:** `ShipfrApi.importBundle` (`mode` `init`, `dry_run`, `apply` or `verify`), over the service's HTTP API (not a browser route) and in-process; not an MCP tool. Errors: `import.config_missing` (not found), `import.config_invalid` and `import.config_incomplete` (validation), `conflict.config_changed` (conflict).

## 2026-12-05: As built (SHIP-293.6)

A bundle's comments import as ADR 0021's comment files, in the same run as the issues, as the SHIP-300.4 amendment above says.

- **`comments: write|skip`**, `write` the default, and what `--init` writes with the bundle's comment count. `comments: wait`, which SHIP-293.5's `--init` wrote, is refused by name (`import.config_invalid`, "use write or skip"), so the choice is made and not guessed. With `skip` no comment file is written and the dry run keeps the lossy item `comment` with the count.
- **Each comment** is `.shipfr/comments/<issue ID>-c<n>.md`. Its UID is named `<namespace>:comment:<id>`, so a resume and the check plan the same bytes. Comments are numbered per issue from 1 in the source's time order: `created_at` in UTC whole seconds (a bundle's offset or fraction is normalised), the import's start time when missing, then bundle order.
- **Frontmatter:** `actor` is the author through `people` (else the person's handle or name, else the `author` as written; the source's name for a comment without one), `via: "import bundle"`, `reply_to` the UID of the comment `parent` names, and `extensions.import: { source, id }`. A `parent` naming no comment of the bundle is listed as unresolved and kept as `extensions.import.parent`.
- **The body** is normalised as `comment add` writes one: line ends as LF, blank lines trimmed at both ends, a final newline.
- **Refused records:** a comment whose `issue` is no issue of the bundle, one with no text, or one over 64 KiB, each with a diagnostic (`import.records_invalid`). Each planned file is also read back by the comment file's own rules.
- **Writing:** comments come after the issues in the files list and the write order. `createCommentFile` takes the planned bytes, created exclusively and journaled as `comment.add`. A failure undoes them with the rest of the run, and a resume compares them by revision like any other file. The run still publishes one `project.edited`.
- **The check** reads `.shipfr/comments/` for a bundle import only: each planned comment is matched by UID, with every frontmatter value, `extensions.import` and the body compared. A comment file the plan doesn't account for, such as one added after the import, is a difference. The counts gain the kind `comment`.

## 2026-12-05: As built (SHIP-293.3)

Section 8 (decision-48, 4-A) as built, for `import bundle` and `import backlog-md` alike, through the shared planner, apply and check.

- **In use** means the project holds issues, milestones or comments besides the import's own. The import's own are files carrying a UID the plan makes, as on a resume. A project with only documents still counts as empty, as before.
- **IDs** are chosen against the project without the import's own records, so a resume and the check plan the same IDs. They are renumbered around records with a UID only: a file without one (edited by hand, or broken) still clashes, and the run is refused rather than planned around what may be the import's own file.
  - Bundle issues follow `ids: keep|renumber` as before.
  - A Backlog.md task whose number is taken moves with its subtasks to the next free number, the source ID kept in `extensions.backlog.id`, lossy `renumbered`. A taken `m-<n>` takes the next one.
  - A document whose record ID the project has takes the next number of its series, with the same path and the source ID in the extension.
  - A renumbered record whose file the import already wrote keeps the ID that file has, and new numbers count above it (`settledOf`). A resume and the check then plan the same IDs after the project gained records of its own.
  - The report's `ids` lists every record's source ID and ShipFR ID, `kept` or not.
- **Collisions** are narrowed to the import's records: an ID, a planned path (`path` for an issue, milestone or comment file, `document_path`), a workflow file, or a planned UID (`uid`, except on a resume). Any collision refuses the import (`conflict.project_not_empty`).
- **Workflow:**
  - `workflow: generate` is refused in a project in use even with no `workflow` set, since its issues are read with the `simple` preset and a generated workflow would change them.
  - Backlog.md into a project in use writes no workflow. It maps by label onto the project's, and only the statuses its tasks use need a state.
- **A project changed between the dry run and the import.** The import re-plans, and the plan's IDs depend on the project. The report therefore carries `plan_revision` (a SHA-256 over the workflow setting and each planned path, revision and time), and the apply input takes `plan_revision` (`--plan-revision`).
  - The dry run prints it in the import command only for a project in use.
  - An import into a project in use without it is `conflict.project_not_empty`. One whose plan moved is `conflict.target_changed`, nothing written.
  - Empty-project imports and their commands are unchanged.
- **A resume** needs no plan revision. It is refused (`conflict.import_diverged`) when a written file changed, or when a file carrying one of the plan's UIDs sits at a path the plan doesn't write (its IDs moved).
- **The check** compares the import's own records only. It no longer lists project records the plan doesn't account for, in any project.
- **The dry run's text** says `in use: N issues, N milestones, N documents, N comments (the import adds records only)` on the Target line, and lists "IDs (kept, or the project's next)".

## 2026-12-05: As built (SHIP-293.4)

Section 3's second built-in readers: `shipfr import csv <file>` and `shipfr import json <file>`, with section 4's config file and the bundle's pipeline after it. Each reader turns the file into the records of a bundle (`fileBundle`), and from there the planner, apply, the in-use rules (SHIP-293.3) and the level 1 check are the bundle import's.

- **The config keys**, as approved in the plan:
  - `source: csv|json`; `<name>` defaults to the reader, and the `namespace` `--init` writes follows the name, so a second sheet imported with `--name` gets UIDs of its own.
  - `columns` (CSV) or `paths` (JSON): a mapping of every column or path to one target, a bundle key (`id`, `key`, `title`, `status`, `priority`, `type`, `labels`, `assignee`, `created_at`, `updated_at`, `due`, `parent`, `milestone`, `blocked_by`, `body`, `url`), `estimate.points|hours|days`, `field`, `skip` or `"?"`. Each target comes from one column, except `labels`, `blocked_by`, `field` and `skip`. `title` and `status` are required.
  - A JSON path joins keys with `.`, a `.` or `\` inside a key escaped with `\`. A path naming an object covers every path under it, with `field` or `skip` only, and keeps that object as one field.
  - `delimiter` (CSV: `,`, `;`, `"\t"` or `|`), `list_separator` (default `,`), `records` (JSON: the path of the records' array).
  - `comments`, `attachments` and `relations` are refused for a file, as are the other reader's keys and `columns` or `paths` in a bundle's config.
- **Coverage:** a column the file has and the config doesn't list, or a `"?"`, is `import.config_incomplete`; a listed column the file lacks is `import.config_invalid`. `--init` over an existing file writes nothing and answers both (`unmapped`, `stale`).
- **Rows:** the record's ID is the `id` cell, else the `key` cell, else `row-<n>` (CSV, the header being row 1, blank rows counted) or `record-<n>` (JSON), lossy `row_id`. A milestone per distinct `milestone` value (ID and title the value) and a person per distinct `assignee`. Lists split on `list_separator`, or a JSON list. A date-only `created_at` or `updated_at` gets `T00:00:00Z`. Estimates must be numbers. A `parent` or `blocked_by` naming no row's ID but one row's key links to that row (exports with numeric IDs whose links name keys).
- **A refused row:** the rows go through `parseBundle`, and each problem is said of the row and its column (`Row 5, column "Points" (estimate): "two" is not a number.`). Missing `title` or `status` and a repeated ID are worded by the reader. A refused row lands in the report's `invalid` and the plan fails with `import.records_invalid`, nothing written.
- **CSV** is RFC 4180 as spreadsheets write it: a byte order mark read past, CRLF or LF, quoted delimiters, quotes (`""`) and line breaks. A header with an empty or repeated name, a quote that never closes, or extra non-empty cells is `import.source_invalid` with the line.
- **`--init`** guesses the delimiter from the header, or the records path (the shallowest array of objects, four levels down); suggests targets by name (a JSON path by its last key, then the key above it); and answers `columns`, each with its record count and up to three samples, shown and never written.
- **The revision** is a SHA-256 over the file's name and its bytes' hash.
- **Surfaces:** `ShipfrApi.importFile` (`reader`, `file`, then `importBundle`'s mode, name and revisions), over the service's HTTP API (not a browser route) and in-process; not an MCP tool. CLI commands `import.csv` and `import.json`.
- **Also:** a dry run whose plan collides with the project now says why it prints no import line, and that a UID collision means another namespace makes new records.
- **Fixed in SHIP-293.3's plan revision:** it hashed the planned files with the import's start time in them, which a record without `created_at` takes and which is the clock's second until an origin records it. A dry run and an import a second apart into a project in use were refused as `conflict.target_changed`. The start time is now left out of the revision; any change to the project still moves it.

## 2026-12-09: The markdown reader (ADR 0034)

[ADR 0034](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#generic-markdown-import-ship-232-call-9) adds section 3's last generic reader, `shipfr import markdown <path>`: a folder of Markdown files or one file, split into issues by file, by heading or by task-list item (`split`, `heading_level`), with frontmatter or section keys mapped by `keys` onto the CSV reader's targets. It runs on this record's pipeline, config file and level 1 check unchanged. Named sources keep decision-48's rule: built when a pilot asks, each from its own export file.

## 2026-12-29: A bundle's documents go where `doc create` makes one (SHIP-583)

The planner took a document's `path` as given. So a bundle could write a file that `doc create` refuses, such as `.mcp.json` in a project whose root is a mount, and one path the store refuses stopped an import after a clean dry run.

- **One set of rules.** The plan asks for every document what `doc create` asks, through the same functions, before anything is written. Every refused path is a refused record, in the dry run and the import alike.
- **A read-only mount refuses an import too.** `editable: false` is the person's word, and an import has no way past it. The message says how to take it off, or to name another mount.
- **A document without a `path` whose ID can't be a file's name** gets a plain name made from the ID, listed as the lossy item `document_name`, and its ID is kept in the extension. Refusing it was the alternative: every wiki whose IDs are web addresses would need a new converter.
- **An earlier import still verifies.** A document at the path the earlier rule gave it, and a workflow at `<key>.md`, are found there.
- **The dry run names secrets,** as the import does.
- **`import check`** names the paths no project takes, since it knows no project.
