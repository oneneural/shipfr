# Changes

The spec's own changes, newest first. Format 1 has no version but `schema_version: 1`, so this page is how another tool learns what changed and when ShipFR started reading it.

## What gets an entry

- **A change that keeps `schema_version: 1`:** a reserved key gets a meaning, or a new optional key that a format 1 reader can ignore without misreading or damaging a file ([versioning](versioning.md#when-the-version-changes)).
- **A diagnostic code renamed, or its severity changed,** since other tools compare them ([conformance](conformance.md)).
- **A rule made stricter or looser,** when a file one reader accepts would be judged otherwise.

Each entry is dated, names the first ShipFR release that reads the change, and lands in the pull request that changes the spec, its schema and the [corpus](conformance.md#the-corpus) together.
A change that raises `schema_version` starts format 2 beside this one instead.
Wording, examples and new corpus cases that pin what the spec already says get no entry.

## Entries

### 2026-12-27: a control and its acknowledgement carry a seal

- **First read by:** ShipFR 0.13.0-beta.10.
- **What:** `seal` is a new optional key of a [control and an acknowledgement](records.md#controls-and-acknowledgements), as a review's and a resolution's. A valid control whose seal a reader can't verify gets `control.unverified`, a new note, and an acknowledgement whose seal it can't verify gets `control.ack_ignored`. A sealed one stays at its `schema_version` ([versioning](versioning.md)).
- **An older reader** gives the note `metadata.unknown_key` for `seal`, and takes a control and an acknowledgement without one at their word. The files are valid either way.

### 2026-12-27: a reader may limit how deep frontmatter nests

- **First read by:** ShipFR 0.13.0-beta.10.
- **What:** a rule made stricter. ShipFR reads frontmatter whose mappings and lists are inside each other up to 100 levels; beyond them it is `malformed.yaml`, and in a document `document.malformed_frontmatter` ([files](files.md#yaml)).
- **An older reader** has no limit, and may take very long over such a file. No file ShipFR writes nests past a few levels.

### 2026-12-27: line endings alone don't change an answered request

- **First read by:** ShipFR 0.13.0-beta.8.
- **What:** a rule made looser. A request whose bytes have the resolution's `request_revision` once every line ending is LF, or every one is CRLF, no longer gives `request.changed_since_answer` ([records](records.md#requests-and-resolutions)).
- **An older reader** gives that warning for such a file. The files are valid and the answer counts either way.

### 2026-12-25: every record's file name is compared with its ID in any case

- **First read by:** ShipFR 0.13.0-beta.3.
- **What:** a rule made stricter. A review, evidence, request, control or execution file named for another ID in another case, such as `atl-1-r9.md` with `id: "ATL-1-r1"`, is `identity.file_name_mismatch`, a warning, as a comment's or Git link's was already ([records](records.md#what-they-share)).
- **An older reader** gives such a file no diagnostic. The file is valid either way.

### 2026-12-25: a milestone keeps its place in a manual order

- **First read by:** ShipFR 0.13.0-beta.3.
- **What:** `rank` is a new optional key of a [milestone](planning.md#milestones), by the rule of an issue's `rank`, and milestones sort by it. A bad value is `rank.invalid`, a warning.
- **An older reader** gives the note `metadata.unknown_key`, keeps the key when it edits the file, and lists milestones by number.

### 2026-12-10: format 1 is published

- **First read by:** ShipFR 0.12.0-pre.2, the first release whose changelog lists `shipfr project check`.
- **What:** this specification, its JSON Schemas and its conformance corpus describe format 1 from then on. Every file ShipFR has written is format 1.
- **Before it,** format 1 was described by [ADR 0001](../adr/0001-file-format-v1.md) and its dated amendments.
  Where ShipFR's reading of a file changed so that the spec could follow the ADRs, [ADR 0037](../adr/0037-the-published-file-format-its-corpus-schemas-and-project-check.md#the-code-is-fixed) lists each change; where the spec follows the code, it says so too.
