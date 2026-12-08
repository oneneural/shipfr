/**
 * The issue file the landing page shows ("It's just a file"): written by the released CLI (shipfr 0.12.0-pre.1), byte
 * for byte, in a throwaway HOME. Its project, ATL (Atlas), took three issues first so this one is ATL-4:
 *
 *   shipfr project create ATL --name Atlas
 *   shipfr issue create --title "Fix timezone drift on overnight stops" --status in_progress --priority urgent \
 *     --ac "An overnight stop keeps the timezone of the place you sleep" \
 *     --ac "Exported trips keep every stop's time unchanged" \
 *     --ac "A test covers a stop across the date line"
 *   shipfr issue ac check ATL-4 AC-1
 *
 * Make it again the same way when the file format changes (docs/adr/0001-file-format-v1.md).
 */
export const ISSUE_FILE = {
	/** Where the CLI wrote it, from the project's root: `<id>-<slug of the title>.md`. */
	path: ".shipfr/issues/ATL-4-fix-timezone-drift-on-overnight-stops.md",
	text: `---
schema_version: 1
uid: "01a25782-b8b9-7791-bcf4-551c53febcad"
id: "ATL-4"
project_uid: "01a25782-a485-74a1-8448-ad7142d99a65"
title: "Fix timezone drift on overnight stops"
status: in_progress
created_at: "2026-12-08T21:15:14Z"
priority: urgent
---

## Acceptance criteria

- [x] AC-1 An overnight stop keeps the timezone of the place you sleep
- [ ] AC-2 Exported trips keep every stop's time unchanged
- [ ] AC-3 A test covers a stop across the date line
`,
} as const;
