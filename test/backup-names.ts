// The names a restore refuses, and others that look like them and are fine (SHIP-493): one table, asked of core's rule,
// of the zip reader and of a real backup and restore, so none of the three can part from the others.

export interface BackupNameCase {
	readonly title: string;
	/** A document's path in the project. */
	readonly path: string;
	/** Why a restore refuses it, as `details.problem` gives it; null for a name that restores. */
	readonly problem: string | null;
}

const BOM = "\ufeff";

export const BACKUP_NAME_CASES: readonly BackupNameCase[] = [
	{ title: "a plain name", path: "docs/good.md", problem: null },
	{ title: "spaces, accents and an emoji", path: "docs/Été à Paris 🚢.md", problem: null },
	{ title: "a colon", path: "docs/Plan 1:2.md", problem: null },
	{ title: "a drive letter's look inside a folder", path: "docs/c:/notes.md", problem: null },
	{ title: "dots that are no segment", path: "docs/a..b/n...md", problem: null },
	{ title: "a folder that only starts like Git's", path: "docs/git~x/n.md", problem: null },
	{ title: "a file that only ends like Git's", path: "docs/x.git.md", problem: null },
	{ title: "a segment of 255 bytes", path: `docs/${"s".repeat(252)}.md`, problem: null },
	{ title: "a backslash", path: "docs/a\\b.md", problem: "backslash" },
	{ title: "a tab", path: "docs/a\tb.md", problem: "control_character" },
	{ title: "a line break", path: "docs/a\nb.md", problem: "control_character" },
	{
		title: "a badly decoded apostrophe",
		path: "docs/team\u00e2\u0080\u0099s.md",
		problem: "control_character",
	},
	{ title: "a byte order mark first", path: `docs/${BOM}notes.md`, problem: "byte_order_mark" },
	{ title: "a byte order mark inside", path: `docs/no${BOM}tes.md`, problem: "byte_order_mark" },
	{ title: "a folder with a tab", path: "docs/a\tb/n.md", problem: "control_character" },
	{ title: "a folder named as Git's short name", path: "docs/git~1/n.md", problem: "git_folder" },
	{ title: "the same in capitals", path: "docs/GIT~2/n.md", problem: "git_folder" },
	{ title: "more levels than 64", path: `docs/${"d/".repeat(63)}n.md`, problem: "name_too_long" },
	{
		title: "more than 1,024 bytes",
		path: `docs/${`${"l".repeat(200)}/`.repeat(5)}${"l".repeat(40)}.md`,
		problem: "name_too_long",
	},
];
