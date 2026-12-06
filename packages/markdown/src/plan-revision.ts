import { createHash } from "node:crypto";
import { SECTION_SHORT_NAMES } from "@shipfr/contracts";
import { bodyLines } from "./body-lines.ts";
import { readSections, sectionKey } from "./sections.ts";

/** An issue's plan as its body holds it (ADR 0026): the section, and the revision of its text. */
export interface PlanSection {
	/** The heading's text as written (`Plan`, or Backlog.md's `Implementation Plan`). */
	readonly title: string;
	/** The heading's line in the body, counted from 0. */
	readonly heading: number;
	/** `sha256:` and the 64 hex digits of the plan's text (`planTextRevision`). */
	readonly revision: string;
	/** The plan's text as its revision reads it (`planText`). */
	readonly text: string;
}

/**
 * The revision of a plan's text (ADR 0026): `sha256:` and the hex SHA-256 of its lines joined by LF, after blank lines
 * at both ends are dropped. A CRLF reads as LF, so a change of line endings, or of the blank lines around the text, is
 * the same plan; any other change is a new one. Null when nothing but blank lines is left: no plan.
 */
export function planTextRevision(text: string): string | null {
	const kept = planText(text);
	return kept === null ? null : `sha256:${createHash("sha256").update(kept, "utf8").digest("hex")}`;
}

/**
 * A plan's text as its revision reads it (ADR 0026): CRLF as LF, blank lines at both ends dropped, joined by LF with no
 * final line break. Null when nothing but blank lines is left.
 */
export function planText(text: string): string | null {
	const lines = text.split(/\r?\n/);
	let first = 0;
	let last = lines.length - 1;
	while (first <= last && (lines[first] ?? "").trim() === "") first += 1;
	while (last >= first && (lines[last] ?? "").trim() === "") last -= 1;
	return first > last ? null : lines.slice(first, last + 1).join("\n");
}

/**
 * The issue's plan (ADR 0026): the section `issue note --section plan` writes, found as it finds it (`## Plan`, else
 * `## Implementation Plan`; the first of a heading that appears twice), and the revision of its text. Null when the
 * body has no such section, or only blank lines under it.
 */
export function readPlan(body: string): PlanSection | null {
	const sections = readSections(body);
	for (const name of SECTION_SHORT_NAMES.plan ?? []) {
		const key = sectionKey(name);
		const found = sections.find((section) => sectionKey(section.title) === key);
		if (found === undefined) continue;
		const text = bodyLines(body)
			.slice(found.heading + 1, found.end)
			.map((line) => body.slice(line.start, line.end))
			.join("\n");
		const kept = planText(text);
		if (kept === null) return null;
		const revision = `sha256:${createHash("sha256").update(kept, "utf8").digest("hex")}`;
		return { title: found.title, heading: found.heading, revision, text: kept };
	}
	return null;
}
