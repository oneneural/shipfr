import type { DocumentDetail, MountView, ProjectSummary } from "@shipfr/contracts";
import { isArchived } from "./state.ts";
import { editorText, type TextVersion } from "./text-draft.ts";

/** Editing a document's source in the browser (SHIP-305.5, ADR 0020), kept pure. The draft is `text-draft.ts`'s. */

/** A document's source as the editor shows it: the frontmatter as it is in the file, then the body. */
export function versionOf(document: DocumentDetail): TextVersion {
	return {
		source: editorText((document.frontmatter_source ?? "") + document.body),
		revision: document.revision,
	};
}

/**
 * The line ending a document's lines have: its first, or `before` in a file with none left (emptied, or a single line),
 * which would otherwise forget it (SHIP-704).
 */
export function lineEndingOf(
	document: Pick<DocumentDetail, "frontmatter_source" | "body">,
	before: string | null,
): string | null {
	return `${document.frontmatter_source ?? ""}${document.body}`.match(/\r?\n/)?.[0] ?? before;
}

/** The text to send over `base`: over one with no line ending it says which to write; else the file keeps its own. */
export function sourceToSend(text: string, base: string, ending: string | null): string {
	return ending === null || base.includes("\n") ? text : text.replace(/\n/g, ending);
}

/**
 * Why a document can't be edited here, in a sentence; null when it can: its mount says it isn't editable (ADR 0017),
 * or its project is archived, of a newer format, invalid or unavailable (core's writable-project rule).
 */
export function editBlock(
	project: Pick<ProjectSummary, "state" | "archived_at">,
	mount: Pick<MountView, "key" | "editable"> | undefined,
): string | null {
	if (isArchived(project))
		return "Read-only: the project is archived, so ShipFR doesn't write its files.";
	switch (project.state) {
		case "read_only":
			return "Read-only: the project uses a newer file format than this ShipFR, so its files aren't written.";
		case "invalid":
			return "Read-only: the project's descriptor has problems, so ShipFR won't write its files until they are fixed.";
		case "missing":
			return "Read-only: the project's folder is unavailable.";
		case "ok":
			break;
	}
	if (mount === undefined) return "Read-only: ShipFR can't tell which mount holds this document.";
	if (mount.editable === false) {
		return `Read-only: mount \`${mount.key}\` isn't editable (\`editable: false\` in .shipfr/project.md), so ShipFR doesn't write it.`;
	}
	return null;
}

/**
 * The text the preview renders: the source without its frontmatter block (an opening `---` line and the next `---`
 * line), as the document view shows the body. It approximates ShipFR's own reading; the saved view is the truth.
 */
export function previewText(source: string): string {
	const lines = source.split("\n");
	if (lines[0]?.trimEnd() !== "---") return source;
	const close = lines.findIndex((line, at) => at > 0 && /^(---|\.\.\.)\s*$/.test(line));
	if (close < 0) return source;
	return lines.slice(close + 1).join("\n");
}

/** The file line a document's body starts on (ADR 0027): after its frontmatter's lines, when it has one. */
export function bodyLineOf(frontmatter: string | null): number {
	return frontmatter === null ? 1 : frontmatter.split("\n").length;
}

const ATX = /^ {0,3}#{1,6}(?:[ \t]|$)/;

/**
 * A heading as `appendDoc` names it (ADR 0027): its own line when it is an ATX heading, so core reads its text exactly
 * as it reads the document; a setext heading's text line with its level. With its file line, it names one heading.
 */
export function headingQuery(
	body: string,
	heading: { readonly line: number; readonly level: number; readonly text: string },
): string {
	const raw = body.split(/\r?\n/)[heading.line - 1] ?? heading.text;
	return ATX.test(raw) ? raw.trim() : `${"#".repeat(heading.level)} ${raw.trim()}`;
}
