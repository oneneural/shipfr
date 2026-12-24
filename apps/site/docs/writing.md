# Write the docs

The user docs are the pages in `src/content/docs/docs/`, Markdown or MDX, one per sidebar entry.

- **Commands run on the released CLI.** Check each against `shipfr <group> help <command>`.
- **A section for a feature on `main` that no release has yet** starts with `<ComingSoon />` (`src/components/docs/ComingSoon.astro`); the release that ships it removes it ([releasing](../../../docs/releasing.md)).
- **A released section that changes at the next release** says so inline, in a sentence that reads as the new behaviour once the words "from the next release" are deleted. What the current release does instead goes in an aside that starts "until the next release", which the release deletes whole. The release step finds both with `git grep -nE "<ComingSoon|next release" apps/site/src/content`.
- **Screenshots** come from `docs/assets/` through `<Screenshot name="board" alt="..." />`, never a copy; `pnpm docs:images` makes them again.
- **Code blocks:** `sh` for commands, one per line, shown with a `$` prompt and a copy button; `console` or `text` for output.
- **Tables** need nothing extra: each becomes a focusable region named after the heading above it, so put a table under a heading that says what it holds.
