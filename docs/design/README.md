# ShipFR design language and guidelines

ShipFR should feel effortless: the important information is in view, common actions take one keystroke, and the interface stays quiet until something needs attention. Linear is the reference for interaction quality (decision-2). ShipFR keeps its own identity, layout and branding.

Status: the founder chose Tailwind CSS and shadcn/ui and asked for a modern UI with subtle micro-animations (founder, 2026-11-29). Everything else here is the coordinator's proposal and is open to the founder's changes. The logo and brand colours (`docs/design/brand/`) and the low-fidelity layouts (`docs/design/wireframes/`) stay in the ShipFR workspace. The token file is [apps/web/src/styles.css](../../apps/web/src/styles.css); how the web app is built is in [apps/web](../../apps/web/README.md).

## Principles

1. **Information first, chrome last.** Every pixel of UI frame competes with the user's work. Use thin borders, few backgrounds and no decorative cards.
2. **Fast by default.** Optimistic updates, instant navigation, no spinners for anything under 150 ms. A common action is one shortcut away and never more than two clicks.
3. **Keyboard-first, mouse-friendly.** Every action is in the command palette and has a visible shortcut. Pointer users get the same actions through hover controls and context menus.
4. **Show the truth about state.** Save, sync, index, conflict and offline states are always visible and never hidden behind a spinner. An agent's heartbeat is shown as recency, never as proof of progress.
5. **Calm motion.** Motion explains a change (where something came from, where it went). It never decorates and never delays the user.
6. **One system.** Use tokens and shadcn components only. No one-off colours, sizes or shadows.

## Stack

| Layer | Choice |
| --- | --- |
| Styling | Tailwind CSS v4, CSS-first configuration (`@theme`), design tokens as CSS variables |
| Components | shadcn/ui (copied into the repo and owned by us), built on accessible headless primitives |
| Icons | Lucide, 16 px, 1.5 stroke; 14 px inside dense rows |
| Enter and exit animation | `tw-animate-css` utilities used by shadcn |
| Layout animation (list reorder, board moves) | Motion (`motion/react`), only where CSS transitions can't express it |
| Command palette | Base UI `Dialog` with a combobox and ranking of ShipFR's own (`apps/web/src/palette.ts`), so no cmdk (SHIP-299.1) |
| Tables and lists | TanStack Table with virtualised rows for long lists |
| Toasts | shadcn `Sonner` |
| Fonts | Inter for UI (it also sets the wordmark) and Geist Mono for IDs, paths and code (both OFL) |

The versions in use are in `apps/web/package.json` (first set in SHIP-11.4). Motion, TanStack Table and Sonner come with the tasks that first need them.

## Tokens

All colours are OKLCH CSS variables in one file ([apps/web/src/styles.css](../../apps/web/src/styles.css)), using shadcn's variable names so its components work unchanged. Components use semantic tokens (`bg-background`, `text-muted-foreground`), never raw palette values or hex codes.

### Colour

Neutrals are near-greys with a faint green tint taken from the brand charcoal. There is one accent colour, the logo's lime (green in light theme), used sparingly for focus, primary actions and selection.

| Token | Use | Dark | Light |
| --- | --- | --- | --- |
| `--background` | App background | `oklch(0.17 0.01 128)` | `oklch(0.99 0.003 120)` |
| `--card`, `--popover` | Raised surfaces (panels, menus) | `oklch(0.202 0.017 129)` (brand charcoal) | `oklch(1 0 0)` |
| `--muted` | Hover rows, subtle fills | `oklch(0.24 0.012 128)` | `oklch(0.96 0.006 120)` |
| `--border` | Hairlines between regions | `oklch(1 0 0 / 8%)` | `oklch(0 0 0 / 8%)` |
| `--foreground` | Primary text | `oklch(0.97 0.015 123)` | `oklch(0.261 0.025 131)` |
| `--muted-foreground` | Secondary text, metadata | `oklch(0.7 0.015 125)` | `oklch(0.5 0.015 128)` |
| `--primary` | Accent: primary action, focus ring, selection | `oklch(0.913 0.18 124)` (lime `#C9F663`) | `oklch(0.46 0.12 132)` (green `#3D650F`) |
| `--primary-foreground` | Text on accent | `oklch(0.202 0.017 129)` (14.4:1) | `oklch(1 0 0)` (6.9:1) |
| `--destructive` | Delete, failed, conflict | `oklch(0.65 0.2 25)` | `oklch(0.55 0.21 25)` |
| `--sidebar` | The sidebar, a step below the background | `oklch(0.155 0.01 128)` | `oklch(0.975 0.005 120)` |
| `--input` | Borders of inputs and the project switcher | `oklch(1 0 0 / 12%)` | `oklch(0 0 0 / 12%)` |

`--sidebar` and `--input` were added in SHIP-11.4, for the frame of wireframe 01.

**Status colours** come with an icon and a label, never colour alone:

| Status | Icon | Colour |
| --- | --- | --- |
| To Do | Empty circle | Muted foreground |
| In Progress | Half-filled circle | Amber `oklch(0.8 0.15 80)` |
| Review | Circle with dot | Violet `oklch(0.7 0.15 290)` |
| Done | Filled circle with check | Green `oklch(0.72 0.15 150)` |
| Blocked (a flag, not a status) | Small red badge on the status icon | Destructive |

Every text and icon pair meets WCAG 2.2 AA contrast (4.5:1 for text, 3:1 for icons and borders that carry meaning) in both themes. Check new tokens with a contrast tool before using them.

### Type

App UI is dense. 13 px is the base size, as in most professional tools.

| Role | Size and line height | Weight |
| --- | --- | --- |
| Metadata, badges, shortcuts | 12 / 16 | 450 |
| Body, rows, inputs | 13 / 20 | 450 |
| Issue title in detail view | 20 / 28 | 600 |
| Page heading | 15 / 22 | 600 |
| Document body (wiki pages) | 15 / 26 | 400, max width 72ch |

Use tabular numbers for IDs, counts and dates. Use Geist Mono for issue IDs (`SHIP-12`), file paths, branches and code.

### Space, size and shape

- **4 px grid.** Use the Tailwind spacing scale only.
- **Row height:** 36 px in lists (32 px in compact density), 28 px for controls in toolbars.
- **Radius:** 6 px for controls and rows, 8 px for menus and popovers, 12 px for dialogs and sheets.
- **Elevation:** borders separate regions. Shadows are only for floating layers (menus, palette, dialogs, drag previews), one soft shadow per level.
- **Hit targets:** at least 24 by 24 px, even when the icon is 14 px.

## Layout

The app shell has three regions plus a status bar:

```text
┌──────────────┬────────────────────────────────────┬─────────────────────┐
│ Sidebar      │ View header: breadcrumb, view       │ Detail panel        │
│ 240 px,      │ switcher (list/board), filters,     │ (peek), resizable,  │
│ collapsible  │ display options                     │ closes with Esc     │
│              ├────────────────────────────────────┤                     │
│ Workspace    │ Main view: issue list, board,       │ Issue or document   │
│  Search      │ document tree or page               │ opened from the     │
│  Inbox       │                                     │ main view           │
│  My work     │                                     │                     │
│  Agents      │                                     │                     │
│ Projects     │                                     │                     │
│  ▸ Atlas     │                                     │                     │
│  ▸ Studio    │                                     │                     │
├──────────────┴────────────────────────────────────┴─────────────────────┤
│ Status bar: local · 2 agents active · index up to date · all saved      │
└─────────────────────────────────────────────────────────────────────────┘
```

- **The project switcher is always visible** and the current scope is always clear (breadcrumb plus highlighted project). Switching projects keeps filters and scroll position where useful.
- **Opening an issue shows it as a full page** (wireframe 03, decision-23), over the list, which keeps its place: Esc, Back to issues, the breadcrumb or the browser's Back return to it with the issue selected and the scroll where it was. The detail panel beside the list (wireframe 01) is the alternative, kept behind a switch; choosing between them is a setting to come (SHIP-258).
- **The full page's properties rail stays pinned** (wireframe 03's question, answered in SHIP-11.8): the body column and the rail scroll apart, with the ID and title at the top of the body column, so status, priority and assignee stay in view however long the body, and later the activity and evidence, grow. Under 840 px of main view the properties sit above the body as a compact grid.
- **The theme menu** (Light, Dark or System) sits at the foot of the sidebar, where wireframe 01 has its bottom row (SHIP-11.7).
- **The status bar** shows local or server mode, active agents, index state and save state. It is the home of "is everything OK?".
- **The detail panel's width** (wireframe 01's open question, answered in SHIP-11.5): it opens at 44 % of the main view and can be dragged, or moved 16 px with ← and → on its edge; the list keeps at least 480 px and the panel at least 360 px, and a dragged width is remembered. Below 600 px of list width the Labels column hides (labels stay in the detail).
- **When the main view is under 840 px** (about a 1080 px window with the sidebar) the detail panel becomes a sheet over the list. Below 768 px the sidebar collapses to an icon rail. Mobile apps are out of scope.

## The important information

What each surface must show without a click:

| Surface | Always visible |
| --- | --- |
| Issue row | Status icon, ID, title, priority icon, labels (up to 2, then `+n`), assignee or claiming agent with a live dot, linked-doc indicator, updated time (when the file last changed on this machine: `now`, `18 m`, `3 h`, `2 d`, then a date; the full time on hover) |
| Issue detail | Title; the objective and acceptance criteria as a checklist near the top; a properties rail (status, priority, assignee, current claim owner and last heartbeat, milestone, labels, dependencies and blockers, linked docs, branch or worktree); then activity and evidence |
| Board card | Status lives in the column; the card shows ID, title, priority, claim owner, blocked flag |
| Document page | Stored file path, source or preview mode, save state, linked issues, revision conflict banner when needed |
| Agents view | Each agent: what it is working on, last heartbeat as "12 s ago", waiting-for-a-person badge, submitted evidence |
| Inbox | Decisions and questions waiting for a person, review requests, conflicts, with the action inline |

Secondary detail (raw history, full evidence logs, settings) lives one level down in tabs or sections. Never turn an issue into a long form.

## Interaction

### Keyboard

| Keys | Action |
| --- | --- |
| `⌘ K` | Command palette: every action and navigation target |
| `/` | Search in the current scope |
| `C` | Create an issue in the current project |
| `J` / `K` or arrows | Move selection |
| `Enter` / `Esc` | Open the issue / back to the list or close the top layer |
| `X` | Select a row for bulk actions |
| `S`, `P`, `A`, `L` | Set status, priority, assignee, labels on the selection |
| `G` then `O`, `I`, `B`, `X`, `M`, `D`, `S` | Go to overview, issues, backlog, blocked, milestones, docs, search (`A` for agents when they come) |
| `⌘ ⇧ P` | Switch project |
| `B` | Back to the previous selection (the issue and view you came from) |
| `?` | Show all shortcuts |

The app's shortcuts are one map (`SHORTCUTS` in `apps/web/src/commands.ts`, SHIP-299.2): the reference, the palette's chips and the handlers all read it ([how it works](../../apps/web/docs/structure.md#keyboard)). Shortcuts appear in menus, tooltips and the palette as `Kbd` chips, so users learn them by using the app. Single-letter shortcuts never fire while typing in an input or while a menu or dialog is open, and none takes a browser's or the OS's own (no letter with ⌘, Ctrl or Alt).

### Editing

- Edit in place: click or press a property's shortcut, pick from a filtered menu, done. No modal forms for single fields.
- Create opens a compact dialog with the title focused, sensible defaults from the current view, and `⌘ Enter` to save. Create-and-continue keeps the dialog open.
- Every change is saved immediately and shows a save state. Undo for the last change appears in a toast for 5 s.
- A stale write never overwrites someone else's change. Show a conflict banner with "Review changes" and keep the user's unsaved text.
- Board drag is a workflow transition. If it fails validation, the card returns to its column and the reason is shown inline. Every drag has a keyboard alternative (`S` to set status).

### Feedback states

| State | Treatment |
| --- | --- |
| Loading under 150 ms | Nothing |
| Loading over 150 ms | Skeleton rows in the real layout, no spinners in content |
| Saving / saved | Small inline indicator, "Saving…" then a check that fades after 1 s |
| Conflict | Inline banner on the record, destructive tone, actions to review or reload |
| Offline or service stopped | Status bar turns amber with the reason and what still works |
| Error | Calm, explicit message: what happened, what is safe, what to do next |
| Empty | A short sentence and one primary action (add a project, import a backlog, mount docs). No illustrations bigger than the text |

## Motion

Motion is subtle, fast and purposeful. It explains where things come from and go.

| Element | Animation | Duration | Easing |
| --- | --- | --- | --- |
| Hover and press on rows and buttons | Background and colour fade | 100 ms | ease-out |
| Menus, popovers, tooltips | Fade plus 4 px slide and 0.98 to 1 scale from the trigger | 150 ms in, 100 ms out | `cubic-bezier(0.16, 1, 0.3, 1)` in, ease-in out |
| Command palette, dialogs | Fade plus 0.97 to 1 scale | 180 ms in, 120 ms out | same as above |
| Detail panel and sheets | Slide from the edge with fade | 200 ms | same as above |
| Status change | Status icon morphs (fill animates), row background flashes the status tint once | 200 ms | ease-out |
| New or moved row, board card | Layout animation to the new position (Motion) | 200 ms | spring, no overshoot |
| Save check, copy confirmation | Check draws in, then fades | 300 ms total | ease-out |
| Live agent dot | Slow pulse while a heartbeat is fresh; static grey once stale | 2 s loop | ease-in-out |

Rules:

- Nothing animates for longer than 300 ms, except the agent pulse. The user never waits for an animation to finish before acting.
- Animate `opacity` and `transform` only. Never animate layout properties on large lists.
- Data that refreshes in the background updates in place without motion, so the screen doesn't twitch.
- With `prefers-reduced-motion`, drop transforms and keep short opacity fades. The agent pulse becomes static.

## Accessibility

- WCAG 2.2 AA in both themes.
- A visible focus ring on every interactive element: 2 px accent outline with a 2 px offset, shown for keyboard focus (`focus-visible`).
- Icon-only buttons have an accessible name and a tooltip.
- Status, priority and conflict use icon plus text or label, never colour alone. Priority icons (Lucide): urgent `CircleAlert` in the destructive colour, high `ChevronsUp`, medium `ChevronUp`, low `ChevronDown`, none a muted dash, each named for screen readers and on hover ("Priority: High").
- Lists and the board are fully usable with the keyboard and a screen reader. Drag and drop always has a keyboard path.
- Follow the system theme by default, with Light or Dark by choice (SHIP-11.7); respect reduced motion and font size. Layout holds at 200 % zoom.

## Voice

- Interface text is short, plain and calm: "Couldn't save SHIP-12. Your text is kept. Retry or review the newer version."
- Humour is for launch copy, empty states and the website, used lightly. Never in errors, recovery steps, help output or accessibility text.
- Sentence case everywhere. Name things the same in the CLI, MCP and UI (`doc`, not sometimes `wiki`).

## Working rules for UI tasks

- Use shadcn components from `apps/web/src/components/ui/`. Change them there when the system needs it, not with one-off overrides in a feature.
- Colours, radius, fonts and shadows come from the token file only.
- Each UI task shows the founder screenshots in both themes, plus a short recording of its key interaction, and records them in the task.
- Each UI task is checked against this guide and decision-2, as well as its acceptance criteria.

## Where this lives

This guide and the token file live in the product repo since SHIP-11.4 (this file and `apps/web/src/styles.css`). The brand source files and the wireframes are in the tracker, the ShipFR project SHIP, under `docs/design/` (`~/ShipFR/shipfr/docs/design/`).
