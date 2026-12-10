# The JSON Schemas

One JSON Schema per file kind of [ShipFR project format 1](../README.md), for a file's frontmatter read as JSON data.
Another tool can check the frontmatter it writes with any Draft 2020-12 validator.

| Schema | Files |
| --- | --- |
| [`project`](project.schema.json) | `.shipfr/project.md` |
| [`issue`](issue.schema.json) | `.shipfr/issues/*.md` |
| [`workflow`](workflow.schema.json) | `.shipfr/workflows/*.md` |
| [`milestone`](milestone.schema.json), [`epic`](epic.schema.json), [`cycle`](cycle.schema.json), [`release`](release.schema.json), [`view`](view.schema.json) | Their folders under `.shipfr/` |
| [`comment`](comment.schema.json), [`review`](review.schema.json), [`evidence`](evidence.schema.json), [`git-link`](git-link.schema.json) | Their folders under `.shipfr/` |
| [`request`](request.schema.json), [`request-resolution`](request-resolution.schema.json) | `.shipfr/requests/`, a resolution named `<request id>-resolution.md` |
| [`control`](control.schema.json), [`control-ack`](control-ack.schema.json) | `.shipfr/controls/`, an acknowledgement named `<control id>-ack.md` |
| [`execution`](execution.schema.json) | `.shipfr/executions/` |
| [`import`](import.schema.json) | `.shipfr/imports/*.md`, with branches by `source` |
| [`document`](document.schema.json), [`decision`](decision.schema.json) | A mounted document's frontmatter; a decision is one whose `id` is `decision-<n>` |

Each schema's `$id` is `urn:shipfr:format:1:<kind>`: a name, never fetched.

## A necessary check, not a sufficient one

- **A file that fails its schema is invalid.** ShipFR gives it an error.
- **A file that passes may still be invalid.** A schema can't say the rules that compare files (identity, links, `project_uid` against the descriptor, a resolution against its request), an issue's `status` against the project's workflow, a cycle's `ends` against its `starts`, unique values inside a list (a workflow's slugs and labels, a request's option keys, evidence's criteria), an import config mapping one column to `title` and one to `status`, or a body's rules. The spec's pages and the [corpus](../conformance/README.md) give those.

## How the frontmatter maps to JSON

- The frontmatter is YAML 1.2's core schema, so every value is a string, a number, a boolean, null, a list (an array) or a mapping (an object).
- **Timestamps and dates are strings**, with patterns that also check the calendar: a date is `YYYY-MM-DD`, a real day; a timestamp is RFC 3339 in UTC ending in `Z`.
- **Null is the same as leaving a key out:** every optional key also takes null. A required key doesn't, since a null required key is missing.
- **An empty list is the same as leaving a list out**, so list keys take `[]` unless a rule needs items.
- **`schema_version` is an integer** of at least 1. JSON Schema's integer is a number with no fraction, so `1.0` passes, as ShipFR reads it. A later version passes too: ShipFR reads such a file as far as format 1 reads it, and never writes it.
- **YAML's `.inf`, `-.inf` and `.nan` have no JSON form.** ShipFR refuses them as an estimate's `value`, which the schema bounds by `maximum` for a validator that sees them, and takes them as any other number in a view's `query`.
- Patterns are ECMA-262 regular expressions with Unicode, as JSON Schema says.
  Some use lookaheads (`(?!...)`), which validators built on RE2, such as Go's, can't compile: the `branch`, `path`, `slug` and `extensions` definitions, evidence's `artifact`, a Git link's `remote`, and an import config's `namespace`.

## Keys a schema describes but doesn't constrain

One rule holds everywhere: **a key whose every problem is only a warning has a description of the shape a writer gives it, and no constraint.**
ShipFR reads such a file, and gives the key a warning or ignores it, so the file must pass its schema.
They are a descriptor's `documentation` and `repositories`, an issue's `rank`, an execution's `runner`, `dispatch_key` and `retry_of`, and every record and lifecycle key of a document or a decision (`document.bad_value`).
A writer should still give them the shape described.

Reserved keys are listed with a description too, and unknown keys are allowed: format 1 keeps them as written.
The import config is the one closed schema: ShipFR refuses a key it doesn't know there.

## Where they come from

The schemas are constants in `@shipfr/contracts` (`packages/contracts/src/format-schemas.ts`), and `pnpm docs:schemas` writes them here.
Tests keep them in step with ShipFR:

- the files here equal the constants (`packages/contracts/test/format-schemas.test.ts`);
- each schema names every key ShipFR's rules name, and requires the keys they require;
- every corpus file passes its schema unless it has a shape error, and fails it when it has one;
- the date and timestamp patterns take exactly the values ShipFR takes: 28 to 30 February of every year from 0000 to 9999, and every month and day from 0 to 32 in years of each kind;
- each pattern of the shared definitions has edge values on both sides of it;
- every key ShipFR's rules name for a kind (read from its rules, not the schema) is held by a valid corpus file, so each is mutated from a real value; [`valid/optional-keys`](../conformance/cases/valid/optional-keys/) holds the optional ones no other case does;
- a valid corpus file with one value dropped, changed or added fails its schema exactly when ShipFR gives it an error. That is each key and list item it has, at any depth; each key the schema names that one of its mappings lacks (set first to the least value that holds what the schema names inside it); and one more item at the end of each list. The values are of every type, every edge value, the values the schema lists, every value a corpus file holds at that path, every word of each constant table (such as the outcomes) holding one of those, whole numbers at common bounds and next to the old number, and near copies of the old string;
- the rules that compare one value with another (a cycle's `ends` before its `starts`, a workflow's `next` naming no state, two states with one slug or label, an issue linking itself, a fork of itself, two options with one key, two criteria with one ID, an import mapping two sources to one target or none to `title` or `status`) are listed in the test, each with an example ShipFR refuses and the schema passes;
- ajv agrees with ShipFR's own checker on each, wherever the data is JSON (`packages/core/test/format-schemas.test.ts`).

A change to the format changes the spec, its schema and the corpus in one pull request ([ADR 0037](../../adr/0037-the-published-file-format-its-corpus-schemas-and-project-check.md)).
