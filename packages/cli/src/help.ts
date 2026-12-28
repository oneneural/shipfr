// The examples after `shipfr --help`.
export const HELP_AFTER = `
Start here:
  cd ~/dev/atlas
  shipfr project add                    register the project in this folder
  shipfr project add --init --key ATL   start a new project in this folder
  shipfr project list                   every registered project
  shipfr project show                   the project you are in
  shipfr project relocate               after moving or renaming the project's folder
  shipfr project create ATL --name Atlas   make a project in the home (~/ShipFR/atlas) and register it
  shipfr home                           the home: its path, Git state and projects; home set <path> moves it
  shipfr issue create --title "Add email sign-in" --priority high --labels backend
  shipfr issue list                     the project's issues, by number
  shipfr issue list --status in_progress,review
  shipfr issue list --priority urgent,high --no-claimed --sort priority   unclaimed urgent work first
  shipfr issue bulk ATL-42 ATL-43 --priority high      preview, confirm, then edit each, revision-checked
  shipfr issue bulk --where status=todo --where label=web --add-label launch --yes
  shipfr issue ready                    what you can start: ready issues, in order, with what was left out
  shipfr next --claim --actor agent-1   take the first ready issue and claim it in one step
  shipfr issue show ATL-42              one issue: fields, body and problems
  shipfr issue edit ATL-42 --status in_progress
  shipfr issue edit ATL-42 --priority high --assignee dana --due 2026-12-15
  shipfr issue edit ATL-42 --clear assignee,due
  shipfr issue edit ATL-42 --add-label ux --remove-label backend --estimate "2 days"
  shipfr issue edit ATL-42 --body-file notes.md      or --body-file - < notes.md
  shipfr issue edit ATL-42 --add-doc docs/import/recovery.md   link a document; issue show lists it
  shipfr issue edit ATL-42 --input - < change.json   several fields, criteria and links from JSON, one write
  shipfr issue edit ATL-42 --input change.json --dry-run   show what would change; write nothing
  shipfr issue block ATL-42 --type decision --reason "Which provider?" --next "Dana picks one" --owner dana
  shipfr issue unblock ATL-42
  shipfr issue list --blocked
  shipfr issue dep add ATL-42 ATL-31    ATL-42 waits on ATL-31; issue show lists both ways
  shipfr issue dep remove ATL-42 ATL-31
  shipfr issue relate ATL-42 WEB-7      related, across projects too; issue show lists it on both
  shipfr issue duplicate ATL-42 --of ATL-31   closes it as Canceled; --keep-status keeps it, --clear unmarks
  shipfr issue create --title "Share a trip" --ac "The link opens it" --ac "Revoking works"
  shipfr issue ac check ATL-42 AC-2     check acceptance criterion AC-2 (issue show lists them)
  shipfr issue ac add ATL-42 "A revoked link says so"   also uncheck, remove; issue dod for Definition of Done
  shipfr issue note ATL-42 --body-file - < note.md   append "2026-12-03 dana: ..." to ## Notes
  shipfr issue note ATL-42 --section plan --set --body-file plan.md   replace ## Plan (or summary)
  shipfr issue claim ATL-42 --actor agent-1   claim it for an hour; others get a conflict
  shipfr issue renew ATL-42 --for 2h    renew your claim; release ends it, revoke takes it back
  shipfr claim list --all               who holds what in every project, and how many agents are active
  shipfr execution start ATL-42 --actor agent-1   claim it and open an execution, a record of the work
  shipfr execution progress ATL-42 --phase build --summary "The route works"   renews the claim
  shipfr execution handoff ATL-42 --body-file handoff.md   ### Done, ### Remaining, ### Next step
  shipfr execution show ATL-42          its state, the last handoff and every entry
  shipfr context ATL-42                 the context pack: issue, criteria, completion, handoff, prerequisites, docs
  shipfr context ATL-42 --budget 16384  a smaller pack; what is left out says how to read it
  shipfr issue submit ATL-42 --summary "Shared trips open by link" --revision 4f2a9c1   to review; releases the claim
  shipfr milestone create --title "Email sign-in" --due 2026-12-20   the next ID, m-1 in a new project
  shipfr milestone list                 in your order, each with its status and done out of total
  shipfr milestone rank m-2 --before m-1   the order you'll work them; or --after, --top, --bottom
  shipfr milestone show m-1             one milestone and its issues by state
  shipfr milestone edit m-1 --status done   done is your call, even with open issues
  shipfr issue edit ATL-42 --milestone m-1   or --no-milestone; issue list --milestone m-1 filters
  shipfr epic create --title "Sign in"  the next ID, epic-1 in a new project
  shipfr epic list                      each epic's status and done out of the issues not canceled
  shipfr issue edit ATL-42 --epic epic-1   or --no-epic; a new child takes its parent's epic
  shipfr cycle create --starts 2026-12-01 --ends 2026-12-14   optional; later ones follow the latest
  shipfr cycle list                     upcoming, current or past, with days left and progress
  shipfr issue edit ATL-42 --cycle current   or next, cycle-2, --no-cycle; issue list --cycle current
  shipfr cycle move-unfinished current  the issues not done to the next cycle, reported one by one
  shipfr release create 0.12.0          the next ID, release-1 in a new project
  shipfr release ship 0.12.0            freeze what shipped, when and from which commit; open issues refuse it
  shipfr release rollback 0.12.0 --reason "Sign-in broke"   records why; no issue is touched
  shipfr release notes 0.12.0 --regenerate   rewrite the notes from what shipped, after showing the diff
  shipfr release changelog --output CHANGELOG.md   released and rolled-back releases, newest first
  shipfr issue edit ATL-42 --release 0.12.0   or --no-release; issue list --release 0.12.0 filters
  shipfr view save --name "Open bugs" --type bug --status todo   a saved view, view-1 in a new project
  shipfr issue list --view view-1 --label web   run it; flags narrow it further
  shipfr view edit view-1 --status todo,review --drop type   a filter given replaces it; the rest stay
  shipfr workflow show                  the project's workflow: its states, transitions and gates
  shipfr workflow use software          switch workflow (or simple, or a file in .shipfr/workflows/)
  shipfr workflow use software --map todo=ready   moving issues in states it lacks
  shipfr workflow validate delivery.md  check a workflow file without choosing it
  shipfr doc mount docs                 mount the docs folder where it is (also . or README.md)
  shipfr doc list                       the project's documents, by path
  shipfr doc show docs/guide.md         one document: title, linked issues and body
  shipfr doc create decisions --series decision --title "Use SQLite"   the next decision-<n>, proposed
  shipfr doc update decision-3 --status accepted   a record by its ID
  shipfr doc update docs/spec.md --body-file spec.md --expected-revision "$rev"   a new body, at the revision you read
  shipfr doc append docs/guide.md --heading Notes --body-file -   add text at the end of a section
  shipfr doc rename docs/a.md docs/b.md --dry-run   every link it would rewrite; --plan <digest> applies it
  shipfr doc update docs/spec.md --type spec --owner ada   a lifecycle; a document without frontmatter gets one
  shipfr doc review docs/spec.md        in a terminal, record that you read it; doc show says when it changed since
  shipfr doc archive docs/old.md        archive it where it is; doc list --archived and search still find it
  shipfr import backlog-md backlog --dry-run   what importing a Backlog.md folder would write; writes nothing
  shipfr import backlog-md backlog --apply --source-revision sha256:…   import it, once, all or nothing
  shipfr import backlog-md backlog --verify    check that nothing was lost
  shipfr export bundle > bundle.jsonl   the project as an import bundle other tools read; writes nothing in it
  shipfr export archive                 the project's files in one zip with a manifest, to unpack anywhere
  shipfr inbox                          requests waiting for a person, across projects (--for dana, --resolved)
  shipfr search import recovery         issues and documents with those words (or ATL-42, or a path)
  shipfr search login --all             in every project
  shipfr index status                   how current the search index is; index rebuild builds it again
  shipfr open                           open ShipFR in your browser (starts the service)
  shipfr open --no-browser              print the board's address instead
  shipfr service start                  run the local service; commands then go through it
  shipfr service status                 whether it runs, where, and since when
  shipfr service stop
  shipfr mcp start --actor agent-1      serve MCP on stdio for a coding agent (in its MCP config)
  shipfr doctor                         what is wrong and how to fix it; changes nothing (exit 5 on a problem)
  shipfr diagnostics                    one JSON file to read before you share it; secrets and content left out, nothing sent
  shipfr feedback                       report a bug on GitHub: the form opens with your versions filled in (--idea)

In scripts, every command takes --json and prints one envelope on stdout:
  shipfr project show --project ATL --json | jq -r .data.path
  rev=$(shipfr issue show ATL-42 --json | jq -r .data.issue.revision)
  shipfr issue edit ATL-42 --status done --expected-revision "$rev"
  shipfr issue create --title "Fix login" --idempotency-key "$(uuidgen)"   safe to run again

Exit codes: 0 ok, 1 internal, 2 usage, 3 not found, 4 ambiguous or conflict,
5 validation or newer schema, 6 store or I/O.`;
