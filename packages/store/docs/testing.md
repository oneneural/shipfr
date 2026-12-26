# How the store is tested

`pnpm exec vitest run --project store` from the repo root.
Tests work in new temporary folders and compare every path's bytes, mode and mtime before and after reads; the write tests fail each step of a replace or a create and check the old file, that no new file appears and that no temporary file is left.
`linked-folders.test.ts` has a scenario for every method of the content store that writes, run in real folders and through folder links out of the project, into a Git folder and inside the project. A method, or a file of the store that changes files, that it doesn't know fails it.
`excluded-links.test.ts` runs a table of links through the walk (`listMount`) and through finding one document (`locateDocument`): nothing excluded is listed, and the two agree on every path.
The watch tests use real folders and `fs.watch`; they run after the rest of the suite, one file at a time, as `pnpm exec vitest run --project store-watch`.
The runtime store tests make unusable files (not a database, newer, foreign, damaged, unreadable, a link) and check they are left byte for byte, race two processes for one key, and bring a schema 1 file up to the current one.
The claim tests check that only the token's hash is stored, that reading a claim never creates or migrates the file, that two processes racing for 20 issues give one owner each, and that holder token files are private and never replaced.
The journal tests check the plan is recorded before anything is written, and that settling never touches a name that isn't the writer's own temporary file.
The search index tests make each state of `index.sqlite` (missing, empty, older, newer, damaged, another program's, a link, a folder, busy, deleted while open) and check what is rebuilt and what is left byte for byte, that FTS5 is there,
that hostile query terms are plain text and that a change applies only over the stamp it expected.
The activity log tests record and read pages with each filter, prune by age and count, make unusable files (not a database, another program's, newer, a link, moved aside, emptied, an unwritable folder) and check they are left as they were, and write from two processes at once and find every entry once.
The crash tests that kill a real process are in `apps/shipfr` (`test/crash.test.ts`).
