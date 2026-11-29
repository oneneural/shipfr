# Descriptor validation

How core checks `.shipfr/project.md` against [file format v1](../../../docs/adr/0001-file-format-v1.md) (ADR 0001). The table is `DESCRIPTOR_KEYS` in `src/validate-descriptor.ts`; the value checks are in `src/values.ts`, ready for the issue keys (SHIP-9.3).

## Rules

| Key | Required | Rule | Code when broken |
| --- | --- | --- | --- |
| `schema_version` | yes | The integer 1 | `validation.missing_key`, `validation.wrong_type` (not an integer), `validation.bad_value` (below 1) |
| `uid` | yes | A UUID in lowercase canonical form; any version | `validation.wrong_type`, `validation.bad_value` |
| `key` | yes | 2 to 10 characters: an uppercase letter, then uppercase letters or digits | `validation.wrong_type`, `validation.bad_value` |
| `name` | yes | A non-empty string without line breaks (CR, LF, NEL, U+2028, U+2029) | `validation.wrong_type`, `validation.bad_value` |
| `description` | no | A string | `validation.wrong_type` |
| `created_at` | no | RFC 3339 in UTC ending in `Z`, a real calendar date and time; fractional seconds allowed | `validation.wrong_type`, `validation.bad_value` |
| `extensions` | no | A mapping of namespaces: lowercase letters, digits, hyphens and dots, starting with a letter; `shipfr` reserved. Values inside a namespace are never checked | `validation.wrong_type`, `validation.bad_value` |

- **Omitted and null** mean the same: a required key that is either is `validation.missing_key`; an optional one is fine.
- **Any YAML string style** is accepted (plain, single- or double-quoted). A value of the wrong type, such as `name: 2026`, is `validation.wrong_type`.
- **Reserved keys** (`workflow`, `path_base`, `repositories`, `documentation`, `aliases`) are kept and not reported.
- **Unknown keys** are a note, `metadata.unknown_key`, so a typo stays visible; the file stays valid.
- **A newer `schema_version`** is a warning, `schema.unsupported`: the project is shown read-only (`state: read_only`) and never written. `project add` registers it read-only, with the warning (registering writes only the registry), unless the keys v1 can read break v1. The v1 checks still run on the keys it shares with v1; unknown-key notes are skipped, since a newer schema is expected to add keys.
- **Files that don't parse** keep the markdown package's `malformed.*` or `refused.no_frontmatter` diagnostic and are `invalid`.

## Severity and order

Errors make the descriptor invalid; warnings and notes are shown and block nothing. Diagnostics come errors first, then warnings, then notes, each in file order. Each names its `key` and, when the key is in the file, its 1-based `line`.

## Registration checks

These compare a registry entry with the disk, in `src/project-view.ts`:

| Code | Severity | When | State |
| --- | --- | --- | --- |
| `registry.project_missing` | error | No `.shipfr/project.md` at the registered path | `missing` |
| `registry.project_unreadable` | error | The descriptor can't be read (permissions, a folder, over 1 MiB) | `missing` |
| `registry.uid_mismatch` | error | The descriptor at the path has another `uid` | `missing` |
| `registry.duplicate_key` | warning | Another registered project uses the same key | unchanged |
