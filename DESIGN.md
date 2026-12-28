---
version: alpha
name: ShipFR
description: A calm, dense, keyboard-first interface for Markdown issues and docs, shared by a solo developer and their coding agents. Light and dark themes, one lime-green accent.
colors:
  primary: "#3D650F"
  lime: "#C9F663"
  charcoal: "#141810"
  ink: "#20271A"
  white: "#FFFFFF"
  light:
    background: "oklch(0.99 0.003 120)"
    surface: "oklch(1 0 0)"
    sidebar: "oklch(0.975 0.005 120)"
    muted: "oklch(0.96 0.006 120)"
    border: "oklch(0 0 0 / 8%)"
    input: "oklch(0 0 0 / 12%)"
    field: "oklch(0.6 0.012 128)"
    on-surface: "oklch(0.261 0.025 131)"
    on-surface-muted: "oklch(0.5 0.015 128)"
    primary: "oklch(0.46 0.12 132)"
    on-primary: "oklch(1 0 0)"
    destructive: "oklch(0.55 0.21 25)"
  dark:
    background: "oklch(0.17 0.01 128)"
    surface: "oklch(0.202 0.017 129)"
    sidebar: "oklch(0.155 0.01 128)"
    muted: "oklch(0.24 0.012 128)"
    border: "oklch(1 0 0 / 8%)"
    input: "oklch(1 0 0 / 12%)"
    field: "oklch(0.53 0.012 128)"
    on-surface: "oklch(0.97 0.015 123)"
    on-surface-muted: "oklch(0.7 0.015 125)"
    primary: "oklch(0.913 0.18 124)"
    on-primary: "oklch(0.202 0.017 129)"
    destructive: "oklch(0.65 0.2 25)"
  status:
    light:
      in-progress: "oklch(0.54 0.13 70)"
      review: "oklch(0.52 0.17 290)"
      done: "oklch(0.52 0.13 150)"
    dark:
      in-progress: "oklch(0.8 0.15 80)"
      review: "oklch(0.7 0.15 290)"
      done: "oklch(0.72 0.15 150)"
typography:
  meta:
    fontFamily: Inter
    fontSize: 12px
    fontWeight: 450
    lineHeight: 16px
  body:
    fontFamily: Inter
    fontSize: 13px
    fontWeight: 450
    lineHeight: 20px
  page-heading:
    fontFamily: Inter
    fontSize: 15px
    fontWeight: 600
    lineHeight: 22px
  issue-title:
    fontFamily: Inter
    fontSize: 20px
    fontWeight: 600
    lineHeight: 28px
  document:
    fontFamily: Inter
    fontSize: 15px
    fontWeight: 400
    lineHeight: 26px
  mono:
    fontFamily: Geist Mono
    fontSize: 13px
    fontWeight: 400
    lineHeight: 20px
    fontFeature: '"tnum" 1'
  mono-meta:
    fontFamily: Geist Mono
    fontSize: 12px
    fontWeight: 450
    lineHeight: 16px
    fontFeature: '"tnum" 1'
  kbd:
    fontFamily: Geist Mono
    fontSize: 11px
    fontWeight: 400
rounded:
  sm: 6px
  md: 8px
  lg: 12px
spacing:
  unit: 4px
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
  row: 36px
  row-id: 80px
  view-header: 48px
  control: 28px
  control-default: 32px
  hit-target: 24px
  sidebar: 240px
  sidebar-rail: 56px
motion:
  hover:
    duration: 100ms
    timingFunction: ease-out
  popover-in:
    duration: 150ms
    timingFunction: cubic-bezier(0.16, 1, 0.3, 1)
  popover-out:
    duration: 100ms
    timingFunction: ease-in
  dialog-in:
    duration: 150ms
    timingFunction: cubic-bezier(0.16, 1, 0.3, 1)
  dialog-out:
    duration: 100ms
    timingFunction: ease-in
  panel:
    duration: 200ms
    timingFunction: cubic-bezier(0.16, 1, 0.3, 1)
  confirm:
    duration: 200ms
    timingFunction: ease-out
  agent-pulse:
    duration: 2000ms
    timingFunction: ease-in-out
components:
  button-primary:
    backgroundColor: "{colors.light.primary}"
    textColor: "{colors.light.on-primary}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    height: 32px
    padding: 12px
  button-primary-dark:
    backgroundColor: "{colors.dark.primary}"
    textColor: "{colors.dark.on-primary}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    height: 32px
    padding: 12px
  issue-row:
    backgroundColor: "{colors.light.background}"
    textColor: "{colors.light.on-surface}"
    typography: "{typography.body}"
    height: "{spacing.row}"
    padding: 16px
  issue-row-hover:
    backgroundColor: "{colors.light.muted}"
  issue-row-dark:
    backgroundColor: "{colors.dark.background}"
    textColor: "{colors.dark.on-surface}"
    typography: "{typography.body}"
    height: "{spacing.row}"
    padding: 16px
  issue-row-dark-hover:
    backgroundColor: "{colors.dark.muted}"
  issue-id:
    textColor: "{colors.light.on-surface-muted}"
    typography: "{typography.mono-meta}"
  menu:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.on-surface}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: 4px
  menu-dark:
    backgroundColor: "{colors.dark.surface}"
    textColor: "{colors.dark.on-surface}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: 4px
  dialog:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.on-surface}"
    rounded: "{rounded.lg}"
    padding: 16px
  dialog-dark:
    backgroundColor: "{colors.dark.surface}"
    textColor: "{colors.dark.on-surface}"
    rounded: "{rounded.lg}"
    padding: 16px
  kbd:
    backgroundColor: "{colors.light.background}"
    textColor: "{colors.light.on-surface-muted}"
    typography: "{typography.kbd}"
    rounded: 4px
    height: 20px
    padding: 4px
  kbd-dark:
    backgroundColor: "{colors.dark.background}"
    textColor: "{colors.dark.on-surface-muted}"
    typography: "{typography.kbd}"
    rounded: 4px
    height: 20px
    padding: 4px
  sidebar:
    backgroundColor: "{colors.light.sidebar}"
    textColor: "{colors.light.on-surface}"
    width: "{spacing.sidebar}"
  sidebar-dark:
    backgroundColor: "{colors.dark.sidebar}"
    textColor: "{colors.dark.on-surface}"
    width: "{spacing.sidebar}"
  brand-mark:
    backgroundColor: "{colors.charcoal}"
    textColor: "{colors.lime}"
  brand-mark-light:
    backgroundColor: "{colors.white}"
    textColor: "{colors.primary}"
---

# ShipFR design

How ShipFR looks, moves and speaks, for people and coding agents changing the web app. The tokens above are the normative values. The code's source of truth is `apps/web/src/styles.css` (OKLCH CSS variables with shadcn's names); change both in the same pull request. The logo files are in [docs/assets/brand](docs/assets/brand/README.md).

- [Overview](#overview)
- [Colors](#colors)
- [Typography](#typography)
- [Layout](#layout)
- [Elevation & Depth](#elevation--depth)
- [Shapes](#shapes)
- [Motion & Micro-interactions](#motion--micro-interactions)
- [Voice & Content Strategy](#voice--content-strategy)
- [Components](#components)
- [Accessibility](#accessibility)
- [Do's and Don'ts](#dos-and-donts)

## Overview

ShipFR is a local-first way to plan, document and ship with your coding agents: issues, docs and decisions in one place, a powerful agent harness for solo developers building complex software.
The issues, docs and decisions are Markdown files, with one local web app, a CLI and an MCP server over the same files.
The interface should feel effortless: the important information is in view, a common action takes one keystroke, and the screen stays quiet until something needs attention. ShipFR has its own identity, layout and brand.

Principles:

1. **Information first, chrome last.** Thin borders, few backgrounds, no decorative cards.
2. **Fast by default.** Optimistic updates, instant navigation, nothing shown for waits under 150 ms. A common action is one shortcut away and never more than two clicks.
3. **Keyboard-first, mouse-friendly.** Every action is in the command palette with a visible shortcut; pointer users get the same actions through hover controls and menus.
4. **Show the truth about state.** Save, sync, index, conflict and offline states are always visible. An agent's heartbeat is shown as recency, never as proof of progress.
5. **Calm motion.** Motion explains a change and never delays the user.
6. **One system.** Tokens and the shared components only: no one-off colours, sizes or shadows.

Stack: Tailwind CSS 4 configured in CSS (`@theme`), shadcn/ui components on Base UI primitives, owned in `apps/web/src/components/ui/`, Lucide icons, `tw-animate-css` for enter and exit, Inter and Geist Mono self-hosted.

## Colors

One accent and near-grey neutrals with a faint green tint taken from the brand charcoal.

- **Brand:** lime (`#C9F663`) on charcoal (`#141810`) in dark contexts; green (`#3D650F`, the `primary` token) and ink (`#20271A`) on light. These are for the logo and brand surfaces.
- **UI roles** come in `light` and `dark` groups with the same names: `background`, `surface` (panels, menus, dialogs), `sidebar` (a step below the background), `muted` (hover rows, subtle fills), `border` (hairlines), `input` (the border of outline buttons, menu triggers and segmented controls), `field` (the border of a text field), `on-surface` and `on-surface-muted` (text), `primary` and `on-primary` (the accent and text on it), `destructive` (delete, failed, conflict). In CSS they are `--background`, `--card`/`--popover`, `--sidebar`, `--muted`, `--border`, `--input`, `--field`, `--foreground`, `--muted-foreground`, `--primary`, `--primary-foreground` and `--destructive`.
- **The accent is rare:** the primary action, the focus ring, the selection and the highlight bar. Never a background for large areas.
- **The highlight** says where you are: the item the arrows reach in a menu, a picker, the command palette or search's results, a list's selected row, and the current entry of the sidebar, the docs tree and the settings' sections. It is the `muted` fill and a 2 px `primary` bar at its start (`--highlight`, the `item-highlight` utility). The fill alone is 1.1:1 on `surface`; the bar is 6.8:1 in light and 14.4:1 in dark, and on the fill itself 6.1:1 and 13.2:1, so the state meets 3:1 (WCAG 1.4.11).
- **A text field's border** is `field`, 3.8:1 in light and 3.6:1 in dark on `background`, since the border is what shows where to type (WCAG 1.4.11). `input` is about 1.3:1: a button or a menu trigger has its label to show it.
- **The current item** in an order (the first open milestone) has a filled icon in `primary`, a heavier title and an outlined `Current` badge (1 px `primary` border at 60%, the `sm` radius, the label in `foreground`), never the colour alone.
- **Status colours** always come with an icon and a label: Backlog is a dashed circle and To Do an empty one, both in muted text; In Progress a half-filled circle in amber (`status.in-progress`); Review a circle with a dot in violet (`status.review`); Done a filled circle with a check in green (`status.done`); Canceled a circle with a slash in muted text. Blocked is a flag, not a status: a small red badge on the status icon.
- Code highlighting and GitHub-style callouts have their own token sets in `styles.css` (`--code-*`, `--callout-*`), tuned per theme. The document editor colours fenced code with the `--code-*` tokens, and its conflict view marks lines with `--diff-theirs` and `--diff-mine`, translucent tints of `destructive` and green under `foreground` text. The issue page's Plan review uses the same tints for what changed since the approval: removed lines `--diff-theirs`, added lines `--diff-mine`, in Geist Mono at 12 px.
- Every text and icon pair meets WCAG 2.2 AA in both themes: 4.5:1 for text, 3:1 for icons and borders that carry meaning. On-primary text is 6.8:1 in light and 14.4:1 in dark. The status colours are darker in light than in dark, so each is at least 4.5:1 on `muted` in both, as text or icon (`apps/web/test/contrast.test.ts` checks the text tokens on every surface, the highlight bar at 3:1 on `surface`, `muted`, `background` and `sidebar`, and `field` at 3:1 on `background` and `surface`).

## Typography

The app is dense: 13 px is the base, as in most professional tools.

| Token | Use | Size / line height | Weight |
| --- | --- | --- | --- |
| `meta` | Metadata, badges, shortcuts | 12 / 16 | 450 |
| `body` | Rows, inputs, menus, body text | 13 / 20 | 450 |
| `page-heading` | Page headings | 15 / 22 | 600 |
| `issue-title` | An issue's title on its page | 20 / 28 | 600 |
| `document` | Rendered documents, at most 72 characters wide; their first two heading levels are 24 / 32 and 18 / 28 at 600 | 15 / 26 | 400 |
| `mono` | Paths, branches, code | 13 / 20 | 400 |
| `mono-meta` | Issue IDs and times in rows | 12 / 16 | 450 |

Inter sets the UI (and the wordmark); Geist Mono sets IDs (`ATL-12`), file paths, branches and code. Use tabular numbers for IDs, counts and dates. Both fonts are under the SIL Open Font License.

## Layout

The app shell is a sidebar, a main view and a status bar.

- **Sidebar** (240 px): the project switcher, search, the workspace's views (Home, Inbox, My work, Agents, Activity), the project list with the current project filled and its views under it, and Settings, Help, the theme menu and the collapse button at its foot. It collapses to a 56 px icon rail by hand (`[`, or the button at its foot), remembered in the browser like the theme; below 768 px it is always the rail. A project's pages come first under it, then its saved views. One entry has the highlight, the page you are on, and it is scrolled into view when you go there. The rail shows a project's key (Geist Mono, 11 px) in place of its folder and, under the current one, its pages as icons, each with a tooltip.
- **Main view:** a header of one line, 48 px, then the issue list, the board, the document tree or a page.
- **The header** says where the page is, then its name in semibold, then a count: `Atlas / Issues 12 issues`. A project's page starts with the project's name, any other with Workspace. The controls (the list or board switch, filters, display options) follow the name, and the page's one action, such as New issue, is at the right end.
- **Opening an issue shows it as a full page** over the list, which keeps its place: Esc, the breadcrumb or the browser's Back return with the issue selected and the scroll where it was. The page's properties rail stays pinned while the body scrolls; under 840 px, and in the pane, the status, the priority and the assignee are under the title and the rest open from Properties.
- **The detail panel** beside the list is the alternative view: it opens at 44% of the main view, can be dragged or moved 16 px with the arrow keys on its edge, and keeps the list at least 480 px and itself at least 360 px. Under 840 px it covers the whole list, which stays mounted under it; Esc returns.
- **The status bar** is the home of "is everything OK?": local mode, active agents, index state and save state, and an amber notice when the browser's private preferences can only be kept for the page.
- **Spacing** is a 4 px grid (Tailwind's scale only). An issue's row is 36 px wherever issues are listed, with 16 px at the sides; the planning tables' rows are 40 px; toolbar controls are 28 px, and default buttons, fields and menu items 32 px; hit targets are at least 24 × 24 px even when the icon is 14 px.

### Smaller windows

Every screen works from a 640 px window (half a laptop screen, a window beside the editor): nothing clips, overlaps or scrolls the page sideways, and the important information stays in view. Phones are not a target, except the milestones page, which works from 390 px. Below 640 px the status bar keeps the connection, the agents and the saves.

- **Inside the main view, size by the box, not the window:** lists and tables use container queries, so the same rules hold beside the pane, with the sidebar open or collapsed.
- **An issue's row folds below 560 px of list width:** the title (up to two lines) and the time first, then the ID, the priority, the badges and, on a milestone's, epic's, cycle's or release's page, the assignee under it. A one-line title makes a 55 px row. The column headings go. This holds on every page that lists issues, beside the pane too.
- **Columns go before the title truncates,** in a fixed order. The issue list drops Labels below 800 px of list width, then Assignee below 640 px; status, ID, title, priority and the updated time always show, folded or not. The projects table drops Updated below 740 px, then Location below 630 px.
- **The header stays on one line while it fits.** The project's name is cut first, then the count, the page's name last. Below 900 px of header, a page with both controls and an action puts the controls on a second line; below 500 px that line scrolls sideways in itself. The issue list keeps one line at every width: under 560 px of header it shows Filter, a `…` button and New issue (its icon alone under 440 px), and the `…` menu holds the rest; a filter that is on, and a refusal, take a line of their own.
- **Controls never shrink into each other.** A header's controls keep their size; below 640 px of header their key chips go. A long saved view's name with several filters can still wrap the controls, and so do Save changes and a refusal, which must be seen; under 560 px an amber dot on `…` stands for Save changes.
- **The list's shortcut bar stays on one line.** Each hint is one unbreakable unit. When room runs short the hints worth least go first (Select, Reorder, Change status, New issue, Filter, Move); Open issue, Close and Shortcuts stay, and keys show without labels only when even those don't fit. Below 768 px the bar is hidden.
- **A rail beside the content goes when the content would get too narrow:** the issue page's, under 840 px of main view, becomes three chips under the title and a Properties button, so the text starts on the first screen.
- **A document's rail stacks above it when the text would get too narrow,** under 720 px of its area. A stacked document rail lists the first three of what links to it and the first five entries of the table of contents, each with a button for the rest, and its properties go below the text, so the text stays in view.
- **Only the board scrolls sideways,** inside its own columns.

What each surface shows without a click:

| Surface | Always visible |
| --- | --- |
| Issue row | Status icon, ID, title, priority icon, up to two labels then `+n`, assignee, the claiming agent's name beside the title, why it is blocked, criteria progress, linked-doc indicator, updated time (`now`, `18 m`, `3 h`, `2 d`, then a date; the full time on hover) |
| Issue page | In this order: the title; a question that waits for the person, whole, with its answers; the description; the acceptance criteria with what stands for each; the sub-issues; the agent work; the records (plan, notes, summary, questions, Git links, evidence) on one line each; the comments. Beside it the properties that are set, On this page, and the file. A section with nothing in it is only its action, or isn't drawn |
| Board card | Status icon, ID, priority, title (two lines at most), why it is blocked, claim owner, criteria progress, labels, assignee |
| Document page | The file's path, revision, Edit (or Read-only and why), what links to it (Linked from: documents, then issues), its lifecycle at the top of its properties (type, status, owner, superseded by, whether it is archived and since when, and the review with "changed since" marked by an amber warning icon); while editing, the save state and a conflict banner when needed |
| Agents view | Each agent with a live claim: what it works on, its last heartbeat as `12 s ago`, Waiting for you with the question, its phase and latest word, the claim's end; then recent handoffs and submits |

Secondary detail (raw history, settings) lives one level down. Never turn an issue into a long form.

## Elevation & Depth

Mostly flat. Borders (`border`, 8% black or white) separate regions; backgrounds step by one level (`sidebar` below `background`, `surface` above it). Shadows are only for floating layers (menus, the command palette, dialogs, drag previews), one soft shadow per level: `0 8px 24px -8px` at 18% black plus `0 2px 6px -2px` at 10% black (`--shadow-popover`).

## Shapes

Three radii: `sm` 6 px for controls, rows and chips; `md` 8 px for menus and popovers; `lg` 12 px for dialogs and sheets. Icons are Lucide at 16 px with a 1.5 stroke, 14 px inside dense rows. The logo's clear space is at least the height of one of its panels.

## Motion & Micro-interactions

Motion is subtle, fast and purposeful: it shows where something came from and where it went.

| Element | Animation | Token |
| --- | --- | --- |
| Hover and press on rows and buttons | Background and colour fade | `hover` |
| Menus, popovers | Fade, 4 px slide and 0.98 to 1 scale from the trigger | `popover-in`, `popover-out` |
| Tooltips | Fade and 0.98 to 1 scale from the trigger | `popover-in`, `popover-out` |
| Command palette, dialogs | Fade and 0.98 to 1 scale | `dialog-in`, `dialog-out` |
| Detail panel, sheets | Slide from the edge with a fade | `panel` |
| Status change | None: the status icon and label change in place | |
| Save check, copy confirmation | The check fades in (a copy's check zooms in too), then goes after 1 s | `confirm` |
| Live agent dot | Slow pulse while the heartbeat is fresh; static grey once stale | `agent-pulse` |

- Nothing but the agent pulse runs longer than 300 ms, and the user never waits for an animation before acting.
- Animate `opacity` and `transform` only; never layout properties on long lists.
- Data refreshed in the background updates in place, without motion.
- Under `prefers-reduced-motion`, motion is off: every animation and transition ends at once (0.01 ms, so end events still come), the agent pulse rests static, and nothing scrolls smoothly. A browser test checks it (`web-accessibility`).

## Voice & Content Strategy

- Use short sentences and familiar verbs. Use sentence case for headings, buttons and menus. Call the same thing an issue, a doc, a claim or a milestone in the web app, CLI and MCP.
- Say what happened, what was saved and what the person can do next. Say a draft is safe only when it was kept: "Couldn't update ATL-12. Your draft is safe. Review the newer version and try again."
- ShipFR describes itself in the website's words everywhere (`apps/site/src/data/site.ts`), shortened only to fit a place, such as the package description or `shipfr --help`.
  The headline: "Plan, document and ship with your coding agents." The line: "Issues, docs and decisions in one place. A powerful agent harness for solo developers building complex software." The tagline: "Ship. For real."
- ShipFR is never called "project management". Only the brand statement names project management, as what ShipFR is not.
- Satire belongs in brand lines, the brand statement and launch posts, and never names another product. The brand line, "Plans are cheap. This ship is for real.", sits under the headline of the README and the website; the sign-off, "Ship. For real.", closes the README and the website's footer.
- Every screen of the app stays literal: the web app, empty states, help, CLI and MCP output, errors, recovery steps and accessibility text.
- An empty state gives one short sentence and the next action. An empty project says "No issues yet" and how to create the first issue; a filtered list with no matches offers to clear the filters. Keep any illustration smaller than the text.
- Use relative time in rows, such as `18 m`, with the full time on hover. Use ISO dates (`2026-12-05`) in data and exports.

## Components

Use the shared components in `apps/web/src/components/ui/`; change a component there when the system needs it, never with a one-off override in a feature. Each component token above has a `-dark` twin with the dark group's values; hover states are separate entries (`issue-row-hover`).

- **Buttons:** one primary button per view at most (`button-primary`); the rest are quiet (ghost or outline). Icon-only buttons have an accessible name and a tooltip.
- **Issue rows and lists:** `issue-row`, one component on every page that lists issues: 36 px high, 16 px at the sides, the status icon (24 px in on the issue list, clear of the checkbox), the ID in 80 px (`issue-id`, Geist Mono, muted), the title with its badges, the priority, then the page's own columns. Hover fills with `muted`; the selected row has the highlight. An issue that waits on others says so beside its title: an hourglass and "Waits on ATL-2", or their number, in `muted-foreground` with a hairline border, quieter than Blocked. No assignee is an empty cell, named "Unassigned" for a screen reader only. In search, the snippet is a second line under the title. A board's card still says Unassigned.
- **Picking issues for a bulk edit:** a 14 px checkbox in the accent (`accent-color: primary`) in a row's left gutter, or over a card's status icon, shown on hover and focus and whenever anything is picked. A picked row, and the row open beside the list, has the selected row's `muted` fill without the bar, never a `primary` tint, so `destructive` and `muted-foreground` text on it keep 4.5:1 in dark; a picked card has the accent's border. The selection bar floats 48 px above the list's bottom, centred: `background` with a 1 px `border`, the `md` radius and the popover shadow; `N selected` in medium weight, then ghost buttons with an icon and a name (icons alone under 760 px of list), and Clear with its `Esc` chip. A bulk edit's result is a notice above the list, like a refused move's: its failures listed with their reasons, an outline Retry failed and a dismiss button.
- **Undoing a move:** Undo and Redo (`Undo2`, `Redo2`) are ghost icon buttons in the issues view's header, there once this page has moved an issue, so a drag never shifts the board; each names the move it takes, and one with nothing to do is dimmed and stays. What an undo did is one line above the list, where a bulk edit's result shows, with the opposite action as an underlined link while it acts on those same moves, and a dismiss button. It goes after 5 s, unless it lists what the undo couldn't bring back. A refused undo is a refused move: the same notice, in the same place.
- **A question on an issue:** a card under the title with a 1 px `status.in-progress` border, the `md` radius and the `surface` fill. Its answers are outline buttons with their number as a `kbd`; the one chosen has Send beside it, which names the choice ("Send: After 30 days").
- **A record's line:** 36 px, a chevron, a 14 px icon, the name in 64 px, then what it holds in `muted-foreground`: facts parted by commas, and a text's own words, without their last stop, parted from a fact by ` · `. What needs the person (a failed check, a stale approval) follows a warning sign in `status.in-progress`, in `foreground`: folding never hides it. A button at its end only opens the record; what decides something is under the record's text.
- **A property's line:** 28 px, the name in 76 px at 12 px `muted-foreground`, then the value, which is the link or the picker. One that isn't set has no line and waits under Add property. One still being read is a `muted` bar, never words that may turn out false.
- **A picker that finds:** the search field, then the matches: status icon, ID in Geist Mono 12 px, title, and a `muted-foreground` detail at the end. The arrows move the highlight while focus stays in the field; nothing is highlighted until something is typed, so Enter alone changes nothing. 320 px wide. Beside a value that is a link its trigger is a 24 px button: `ChevronsUpDown` to change it, `Plus` to add one more.
- **A property's form** (due date, estimate, block): a popover of 256 px, 320 px for a block, 12 px padding, with labelled fields, then Save, a quiet Cancel, and a quiet Clear at the end when there is a value. It keeps what is typed when the press is elsewhere. A refusal that may pass, or an answer that never came, keeps the value in the notice under the line (Yours, then the value) with an outline Try again.
- **Next and previous:** two 28 px ghost icon buttons in an open issue's bar, after the place in the list ("31 of 48", 12 px, `muted-foreground`). At an end the button is dimmed and keeps focus.
- **Wiki links:** a wiki link that opens a document looks like any document link (`foreground` text, a `muted-foreground` underline that turns `foreground` on hover). One that names no document, or more than one, is `muted-foreground` text with a dotted `destructive` underline and a help cursor; its tooltip says why. No new tokens.
- **Table of contents:** a long document's rail shows "On this page", its headings nested by level (12 px a level) on a 1 px line, each a link to its section. The current section has a 2 px `primary` bar over the line and its text in `foreground` at medium weight; the rest are `muted-foreground`. Choosing one scrolls there at once, with no smooth scroll, and the URL names the section. An issue's lists its sections, 28 px each, with what each counts at the end and the highlight on the current one.
- **Menus and popovers:** `menu`, `surface` background, `md` radius, the popover shadow. The item the arrows or pointer reach shows the highlight: the `muted` fill and a 2 px `primary` bar at its start, inset 6 px top and bottom, like the table of contents' current section. The same marks the palette's and search's active result, a list's selected row and the sidebar's current entry.
- **Open in:** an outline button with the `ExternalLink` icon and its `O` in an open issue's bar; the icon alone under 640 px. On an issue row or card it is a 28 px icon button (`ExternalLink`) on `muted`, at the row's end or the card's top right corner, there on hover, on focus and while its menu is open. The menu (320 px) names the folder first, in full in Geist Mono 12 px, or lists the folders as a radio choice with the tools dimmed until one is picked; then the tools; then the prompt to copy. A tool that needs a step first ends in `…` and opens a form dialog. What was asked shows in one floating notice, 48 px above the bottom, with a dismiss button; it stays until dismissed or another page opens, and never says a tool opened. The menu's last item, after a separator, goes to the choices in the settings.
- **Row actions:** a quiet `…` icon button at a table row's end (the projects page), 28 px, `muted-foreground` until hovered, in the selected row's tab order. Its menu holds the row's actions; a refusal shows under the row in `destructive`, with the hint in `muted-foreground` and a dismiss button, never a modal.
- **Dialogs and the command palette:** `dialog`, `lg` radius. A form dialog is 480 px wide, 14% down the window, over a 20% black backdrop; an alert dialog is 448 px unless its entry here says otherwise, centred, over 30%. Creating an issue needs no dialog: `C` opens a row at the top of the list or board, with the title focused, and `Enter` creates it.
- **The full create form:** a dialog 960 px wide, 6% down the window and at most 88% of its height; under 640 px it fills the screen. Title (18 px, no border), description and criteria on the left; the issue page's properties in a 320 px column on the right, after a hairline; under 768 px one column.
  Unset properties wait under Add property, as on the page. The foot holds Cancel and the one primary button, Create, with what went wrong beside them.
- **Images in a body** fit the text column at their aspect ratio, with a 1 px `border` and the `sm` radius, shown as drawn in both themes; one that isn't shown is a muted chip (`ImageOff` icon, alt text, the reason, the path in Geist Mono).
- **Diagrams in a body** (Mermaid) fit the text column, centred in a box with a 1 px `border`, the `sm` radius and the `background` fill, drawn in the theme's own tokens (nodes on `muted`, text in `foreground`, lines in `muted-foreground`, Inter at 14 px, no shadows) and drawn again when the theme switches. A quiet Source button (top right, on hover and focus, like a code block's Copy) shows the text as a code block. While it draws, a one-line `muted` placeholder; one that can't be drawn says so in the warning callout colour, with the parser's message in Geist Mono and the source.
- **The document editor:** the text at the document view's own sizes, spacing and width on `background`, so Write and Edit look like reading. Marks are hidden; the one the cursor touches shows in `muted-foreground`. Bullets, numbers and checkboxes hang in a 24 px indent.
  Frontmatter, raw HTML and code sit in a `muted` block in Geist Mono at 12 px. The selection is a `primary` tint, and find's matches a lighter one, the current match outlined in `highlight`. Its styles are `apps/web/src/editor/editor.css`, loaded with it.
- **A table in the editor** looks as in the document view: 13 px, a 1 px `border` under each row, the header in `muted-foreground` at medium weight. Its columns share the width by their content, and one too wide scrolls sideways by itself.
  One 24 px `…` button stands in the left margin beside the cursor's row, off the text, and opens the menu of rows and columns. An action that can't work there is faded, with the reason at its end.
- **The document editor's toolbar and menu** float over the text on `popover` with a `border`, the `md` radius and the menu shadow, 8 px or more from the window's edges. The toolbar over selected text has 28 px icon buttons (16 px icons) in groups set apart by a line: one that is on sits on `muted`, one that can't work here is faded and its name says why.
  The menu `/` opens is a list of 32 px rows, each an icon, a name and its shortcut's chip, or the Markdown that types it; the active row is on `muted` with the 2 px `primary` edge.
  The menu an ID, `[[` or `@` opens looks the same, up to 440 px wide: an icon, the ID in Geist Mono, the title, and the status or path in `muted-foreground`. No row is active until Enter would take it; a line under the rows then says "↓ to choose", and how many of all the matches show. A row under the pointer is on `muted` without the edge. On touch screens rows are 40 px.
  A link's address is a `field` in the same float. A shortcut that does nothing says why in one quiet line, never a dialog.
- **A diagram in the document editor** is drawn as in a body while the cursor is outside it, and its source shows while it is inside. One that can't be drawn keeps its source, with the reason under it in the warning colour.
- **The document editor's bar:** the path, an unsaved dot in `primary` with "Unsaved changes", the save state (failures in `destructive`), a Write and Preview switch, a quiet Cancel and the one primary button, Save, with its `⌘S` chip in the button's own `primary-foreground` (faded, it falls below 4.5:1). A change on disk is a `muted` banner under the bar that keeps the user's text; a refused save shows theirs beside it, lines marked − and + with the diff tints, never a modal.
- **An issue's description, edited in place:** the same editor without a page of its own: 13 px on 24 px lines, as the text it replaces, so opening it moves nothing. A `field` border stands around it, and a bar under it with the save state, Cancel and Save stays in view at the window's foot.
  Edit is a quiet button beside the text, an icon alone under 640 px; an empty description is only "Add a description". The text shows no hover state of its own, since a click there may be a selection. A refusal shows under the text in `destructive`, and theirs beside yours as for a document, one above the other in a narrow pane. A table's button stands on the border, since there is no margin for it.
- **An issue's plan, notes and summary, edited in place:** the description's box and bar, where the record stands opened. Edit is a quiet button on the record's line, an icon alone when narrow. An approved plan has a line over its text, inside the box, with a warning icon: saving a change ends its approval. A record that is missing is a quiet button with a plus, "Write a plan".
- **Adding criteria:** a quiet button with a plus at the end of the section; pressed, a one-line `field` with an outline Add and its `↵` chip, open for the next one. One not in the file yet stands above it in `muted-foreground`, and a refusal above the field in `destructive`.
  Remove is a 24 px icon at the row's end, shown on hover and focus, and always where nothing can point. It asks in the row, in words, with an outline Remove in `destructive`.
- **A note's field** is the comment's, under the notes.
- **A comment's field:** ends the comments, 16 px under the last. A `field` border on `card`, 12 px of padding, one line high while it is empty, with "Write a comment" in `muted-foreground`; it grows with the text. A row under it, always in view while typing, says what happened at the left ("Sending…", "Comment sent") and has an outline Comment button with its keys at the right.
  A refusal shows between the two in `destructive`, with the next step under it. The field looks the same before and after its editor loads, and never moves while a person types in it.
- **Rename:** an outline button with a file-pen icon beside Edit in the document bar. It opens an alert dialog (40 rem) with the new path in a Geist Mono 13 px field, then the plan in a bordered, scrolling Geist Mono 12 px list: each file with Move or Edit and its revision in `muted-foreground`, each changed line's number and its `- before` on the `diff-theirs` tint and `+ after` on the `diff-mine` tint. Links that will break follow with why, and a checkbox to go on; a refusal shows in `destructive` 12 px.
- **Append here:** a quiet 24 px icon button (list-plus, 14 px icon) after a document heading's anchor, `muted-foreground` and shown on hover and focus like the anchor. It opens a popover (`md` radius, 28 rem) titled with the heading, a `muted-foreground` line on where the text goes, a Geist Mono 13 px text field on `background` with the `field` border, focused on open, then a quiet Cancel and the primary Append with its `⌘↵` chip. A refusal shows in the popover in `destructive` 12 px, the text kept, never a modal.
- **Saved views:** a bookmark icon marks a saved view, in the sidebar after the project's pages and in the palette. Save view is a quiet ghost button in the issues' filter bar. On a changed view the header holds the one primary button, Save changes, then an outline Save as new view and a ghost Reset; its `…` menu holds Rename view and Remove view. Naming one is an alert dialog (28 rem) with one field, a refusal under it in `destructive`. Remove asks first in an alert dialog whose confirm is an outline button with `destructive` text (a filled `destructive` button falls below 4.5:1 in dark).
- **A secret in a write:** when the service refuses a write for a secret, an alert dialog (30 rem) asks `This looks like a secret (GitHub token). Save it anyway?`, then says where it is (file, part, line; never the value) in `muted-foreground`. Focus starts on Cancel, so a stray Enter saves nothing; Save anyway is an outline button with `destructive` text and sends the same write again with `allow_secret`.
- **Ship and roll back:** a release's two moves ask first, in a dialog (32 rem) that says what will and won't change. Ship lists what ships, then the open issues that stop it under an amber warning with a radio choice (leave them out, or move them to another planned release from a native select), the canceled ones it leaves out, and an optional Geist Mono commit field; its button is the one primary. Roll back needs a one-line reason; its button is outline with `destructive` text, since a filled `destructive` button falls below 4.5:1 in dark. A refusal shows in the dialog in `destructive`, nothing written; after a ship, a `muted` box under the header says what happened to each open issue.
- **Lines of a plan that aren't drawn:** a bordered box over Approve, only when there are some: one sentence, then each line in Geist Mono 12 px after its number in the file (12 px, `muted-foreground`), and under it why it is there when that isn't plain. No icon and no colour: it is part of the plan, not a warning.
- **Evidence:** a criterion's current record is one line (the outcome in `status.done` or `destructive`, then `foreground` and `muted-foreground` facts). When the record's commit differs from the head the issue's branch was linked at, or its merge commit, a 12 px `muted-foreground` line under it says so ("Made at 4f1e2ab; branch atl-44 was linked at 9d81b07"), without claiming which came first. It is information, not a warning: no icon, no warning colour, and the record still stands.
- **Waiting for you:** an agent that waits on a person shows an outlined badge (1 px `status.in-progress` border at 60%, the `sm` radius, a warning sign in `status.in-progress`, the label in `foreground`), then its question in `foreground`. One that has said nothing for ten minutes says "No word for 14 m" in `status.in-progress` text, and its live dot goes static grey.
- **Empty states:** one component, `EmptyState` (`apps/web/src/components/empty-state.tsx`). On a screen with nothing else: a 20 px semibold title, one `muted-foreground` sentence and the step beneath, left-aligned in a 520 px column 12% down the view. In a section: a 13 px medium title (or none, under the section's heading), the sentence and the step. The step is one primary button with its `kbd` when the web can take it, a quiet outline button for a second step, an underlined `foreground` link to go elsewhere, or a command card (`CopyCommand`) when only the terminal can. No illustration.
- **A refusal's next step:** one component, `Hint` (`apps/web/src/components/hint.tsx`): the service's words in `muted-foreground` under the `destructive` message, each backticked span as inline code (Geist Mono on `muted` in `foreground`, as a body's inline code), and a `shipfr` command that runs as it is (all its arguments, no placeholder, no shell syntax) with a 20 px ghost copy button after it, named just "Copy", its check fading after 1 s as a command card's does. The message's own code spans read the same, and the status bar's save failure shows its code without buttons. Never a raw backtick.
- **Settings:** one screen, a 224 px list of its sections (Workspace, then each project) beside an 880 px column. Each section has a semibold 13 px heading over a hairline, with a `muted-foreground` line on what it holds; its rows put the name (and a 12 px `muted-foreground` line on what it does) in a 180 px column and the value beside it, paths and IDs in Geist Mono. A setting the web can't change shows its command under the value as an inline command: Geist Mono 12 px on `muted`, `sm` radius, then a quiet copy button. A choice of a few (the theme, how issues open) is a segmented control of native radios, the checked one on `muted`. A list of tools is native checkboxes or radios in the accent, one 28 px line each; the prompt is a Geist Mono 12 px text area with its count, what is wrong (`destructive`) or lost (`muted-foreground`) under it, Save and an outline Reset, then its preview on `muted`. A health finding is a row: its status icon (`status.done` check, `status.in-progress` warning, `destructive` cross), the message, then "Fix:" and the fix.
- **Choices in a form:** a choice of two that changes what is written (attach or fork) is a pair of bordered rows (`sm` radius), each a radio with a medium title and a `muted-foreground` line on what it does; the checked one takes the `ring` border and a `muted` tint.
- **Keyboard chips:** `kbd`, Geist Mono 11 px on `background` with a 1 px `border`, shown in menus, tooltips and the palette so users learn shortcuts by using the app.
- **The service away:** a bar on `muted` above the whole app, with an icon, what happened, the unsaved texts to copy and the one command or button that helps. The app under it stays as it was. It is an alert while nothing can be saved, a status when only a reload is offered.
- **Unsaved text:** one dialog asks before it goes, naming each text with Copy, Keep editing focused and the discarding button in `destructive` text.
- **Editing:** edit in place (click or the property's shortcut, pick from a filtered menu); no modal forms for single fields: one that needs typing in parts opens a small form at its line. Every change saves at once and shows its state ("Saving…", then a check that fades after 1 s). A stale write never overwrites another change: show a conflict banner and keep the user's text. A board drag is a workflow move; if it is refused, the card returns and the reason shows inline.
- **Feedback:** nothing for waits under 150 ms; skeleton rows in the real layout above that, never a spinner in content. While the connection is lost and retried, the status bar turns amber with the reason; when the service has stopped or can't be reached, a page in place of the app says so, with the command that starts it.
- **Keyboard:** `⌘ K` palette, `/` search, `C` create, `J`/`K` to move in every list, with the arrows too on the issue lists, Home, My work and Projects (over an open issue's page, `J`/`K` go to the next and previous issue and the arrows scroll), `1` to `9` to choose an answer to the question on screen, `Enter`/`Esc` to open and go back, `X` to select, `S`/`P`/`A` to set status, priority and assignee, `O` to open the issue in your default tool, `⌘ Z` and `⌘ ⇧ Z` to undo a move and redo it, `G` then a letter to go to a view, `E` to edit a document (then `⌘ S` saves and `Esc` leaves), `⌘ ⇧ P` to switch project, `[` to collapse the sidebar, `?` for all shortcuts. The map is `SHORTCUTS` in `apps/web/src/commands.ts`. Single letters never fire while typing or with a menu open, and none takes a browser or OS shortcut.

## Accessibility

The app meets WCAG 2.2 AA in light and dark, by keyboard and with a screen reader.

- **Keyboard:** every core action works without a mouse or a drag, with the focus ring in view. Skip to content is the first link of every page: hidden until it has focus, then on `surface` at the window's top left. Enter on a focused button or link presses it; a list's Enter opens its selected row. A dialog, menu, picker or the create row gives focus back where it came from when it closes, and an in-place edit gives it back to what it edited.
- **Names:** dialogs, menus, lists, fields and the document editor have roles and names. A control's name contains its visible words (a property button is "Status: In Progress"), so speech control finds it by what it shows.
- **Announcements:** saves and refusals are said once through the status bar's live region; a board move says where the card went, and an undo what it undid and where the issue is.
- **Motion:** under `prefers-reduced-motion` nothing animates (Motion & Micro-interactions).
- **Checked by:** axe-core's WCAG 2.2 AA rules on every main screen, its dialogs and menus, and the states that come and go (refusals, conflicts, the reconnecting bar, the paused and archived notices), in both themes, plus a keyboard walk of the core actions, reduced motion and the names and announcements, in the browser test `web-accessibility`; the colour tokens' contrast in a unit test; and by hand in each UI change. How to run them: [apps/web/docs/testing.md](apps/web/docs/testing.md).

## Do's and Don'ts

- Do use semantic tokens (`bg-background`, `text-muted-foreground`); don't write raw OKLCH or hex values in components.
- Do meet WCAG 2.2 AA in both themes and check every new token with a contrast tool.
- Do show status, priority and conflicts with an icon and a label; don't rely on colour alone.
- Do show a visible focus ring on every interactive element: a 2 px accent outline with a 2 px offset on `focus-visible`.
- Do give every drag a keyboard path and keep lists and the board usable with a screen reader.
- Do follow the system theme by default, with Light or Dark by choice; keep the layout intact at 200% zoom.
- Do include screenshots in both themes, and a short recording of the key interaction, in any pull request that changes the UI. The docs' own images use one frame and backdrop from these tokens and are made by `pnpm docs:images` ([docs/assets](docs/assets/README.md)).
- Don't add a second accent colour, decorative cards, gradients or illustrations.
- Don't animate longer than 300 ms or block input during an animation.
- Don't use the lime accent for large fills or body text on light backgrounds.
