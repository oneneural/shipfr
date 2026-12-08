import type {
	AppendDocInput,
	DocAppendResult,
	DocumentHeading,
	Outcome,
	ProjectDetail,
} from "@shipfr/contracts";
import { type BodyHeading, openFence, readHeadings } from "@shipfr/markdown";
import { checkActor } from "./archive-project.ts";
import { findDocumentOrRecord, refusedDocument } from "./docs.ts";
import { parseExpectedRevision } from "./edit-issue.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { interrupted, isDocumentWrite, journaledWrite } from "./journal.ts";
import { limitsOf } from "./limits.ts";
import { failure, success } from "./outcome.ts";
import { entryOf, viewProject } from "./project-view.ts";
import { decorate, gateWrite } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";
import { answer, type DocWritePorts, invalid, readOnly, stale, tooLarge } from "./write-docs.ts";

const encoder = new TextEncoder();
/** A heading as a query may fix its level: `## Install`. */
const LEVELLED = /^(#{1,6})[ \t]+(.*)$/s;
const BLANK = /^[ \t]*$/;
/** Lines end at LF or CRLF; a lone CR is text (the editing profile). */
const LINE_END = /\r?\n/;
/** The longest heading a query names: a heading is one line, and this is far beyond any real one. */
const MAX_HEADING = 1000;

/** A heading of the document, placed in its whole text. */
interface Placed {
	readonly heading: DocumentHeading;
	/** `[start, end)` in the document's text, without a byte order mark. */
	readonly start: number;
	readonly end: number;
}

/**
 * Appends text at the end of a named heading's section of a document (ADR 0027): the section runs to the next heading
 * of the same or a higher level, its subsections included, and the text goes after its last non-blank line, one blank
 * line before. Every other byte stays: the edit is written as a whole source (SHIP-305.5), which keeps the byte order
 * mark and each line the edit leaves alone with its own line ending, the new lines taking the file's newline. Only if
 * the document still has the revision the caller read; under the project lock, the branch gate and the write journal,
 * as `doc update` is.
 */
export async function appendDoc(
	ports: DocWritePorts,
	project: ProjectDetail,
	input: Omit<AppendDocInput, "scope">,
): Promise<Outcome<DocAppendResult>> {
	const max = limitsOf(ports).document_bytes;
	if (typeof input.path !== "string" || input.path === "") {
		return invalid("Name the document to append to by its path or record ID.", "path", {
			path: input.path ?? null,
		});
	}
	if (input.expected_revision === undefined) {
		return failure("invalid_input", "An append needs the revision you read.", {
			hint: "Show the document with `shipfr doc show`, and pass its revision as `expected_revision`.",
			details: { field: "expected_revision" },
		});
	}
	const expected = parseExpectedRevision(input.expected_revision);
	if (!expected.ok) return expected;
	const query = checkQuery(input.heading, input.heading_line);
	if (!query.ok) return query;
	const text = checkText(input.path, input.text, max);
	if (!text.ok) return text;
	const actor = checkActor(input.actor);
	if (!actor.ok) return actor;
	const idempotency = parseIdempotencyKey(input.idempotency_key);
	if (!idempotency.ok) return idempotency;
	const { idempotency_key: _key, actor: _actor, ...submitted } = input;
	const keyed =
		idempotency.value === null
			? null
			: {
					key: idempotency.value,
					operation: "doc.append" as const,
					projectUid: project.uid,
					input: { ...submitted, idempotency_key: idempotency.value },
				};
	const wanted = expected.value ?? "";

	return ports.locks.withProjectLock(project.uid, async () => {
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		const written = await journaledWrite<DocAppendResult>(
			ports,
			project,
			"doc.append",
			keyed,
			async (session) => {
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const found = await findDocumentOrRecord(ports.content, current, input.path);
				if (found.kind === "refused") return refusedDocument(current, input.path, found);
				const { document, mount } = found;
				if (mount.editable === false) return readOnly(document.path, mount);
				const revision = document.revision;
				// A write to it that stopped mid-way and found it changed: go on only from the file as it is now.
				const blocks = session.blocked.filter(
					(entry) => isDocumentWrite(entry) && entry.file === document.path,
				);
				const block = blocks[0];
				if (block !== undefined) {
					if (!revision.startsWith(wanted)) {
						return interrupted(document.path, document.path, revision, block);
					}
					for (const entry of blocks) await ports.runtime.dropWrite(entry.id);
				}
				if (!revision.startsWith(wanted)) return stale(document.path, wanted, revision);

				const head = document.frontmatter_source ?? "";
				const source = head + document.body;
				const headings = placeHeadings(source, head.length, readHeadings(document.body));
				const chosen = choose(document.path, headings, query.value);
				if (!chosen.ok) return chosen;
				const target = chosen.value;
				const level = target.heading.level;
				const inside = readHeadings(text.value).find((heading) => heading.level <= level);
				if (inside !== undefined) {
					return invalid(
						`The text holds a level ${inside.level} heading, "${inside.text}", which would end the section of the level ${level} heading "${target.heading.text}", so nothing was written.`,
						"heading_in_text",
						{
							hint: `Use headings of level ${level + 1} or deeper in the text, or append under the heading they belong to.`,
							path: document.path,
							line: inside.line,
							level: inside.level,
							heading_level: level,
						},
					);
				}
				const end = sectionEnd(source, target, headings);
				// A fence left open runs to the end of the text, so it is in the section only if the section runs there too.
				const fence = openFence(document.body);
				const fenceLine = fence === null ? null : fence + lineOf(source, head.length) - 1;
				if (fenceLine !== null && end === source.length && fenceLine > target.heading.line) {
					return invalid(
						`The section of "${target.heading.text}" ends in a code fence opened at line ${fenceLine} and never closed, so the text would become code. Nothing was written.`,
						"unclosed_fence",
						{
							hint: "Close the fence in the document first.",
							path: document.path,
							where: "document",
							line: fenceLine,
						},
					);
				}

				const at = insertionPoint(source, target, end);
				const next = `${source.slice(0, at)}\n\n${text.value}${source.slice(at)}`;
				const size = encoder.encode(next).length;
				if (size > max) return tooLarge(document.path, size, max);
				const write = await ports.content.editDocument(
					current.path,
					{ mount: mount.path, path: document.path },
					{ fields: [], source: next, expectedRevision: revision },
					session.attempt({ issueUid: null, issueId: null, expectedRevision: revision }),
				);
				switch (write.kind) {
					case "written": {
						session.wrote();
						const answered = await answer(
							ports,
							current,
							mount,
							document.path,
							"updated",
							revision,
							write.revision,
							actor.value,
						);
						if (!answered.ok) return answered;
						return success(
							{ ...answered.value, heading: target.heading, line: lineOf(source, at) + 2 },
							answered.warnings,
						);
					}
					case "unchanged":
						// The text is never blank, so an append always changes the file; kept for the port's sake.
						return failure("internal", `Appending to ${document.path} changed nothing.`);
					case "stale":
						return stale(document.path, wanted, write.currentRevision);
					case "too_large":
						return tooLarge(document.path, write.size, write.max);
					case "missing":
						return failure(
							"not_found.document",
							`${document.path} was removed or moved while ShipFR was editing it; nothing was written.`,
							{ details: { path: document.path, reason: "missing" } },
						);
					case "refused":
						return failure("edit.refused", `${document.path} was not edited.`, {
							details: { path: document.path, diagnostics: write.diagnostics },
						});
				}
			},
		);
		return decorate(written, gate.value, undefined);
	});
}

/** A heading query, checked: its text as a heading reads it, its level when `## ` fixes one, and a line to pick. */
interface Query {
	readonly asked: string;
	readonly key: string;
	readonly level: number | null;
	readonly line: number | null;
}

function checkQuery(heading: unknown, line: unknown): Outcome<Query> {
	if (
		typeof heading !== "string" ||
		heading.trim() === "" ||
		LINE_END.test(heading) ||
		heading.includes("\r")
	) {
		return invalid(
			"Name the heading to append under: one line of text, such as `Notes` or `## Notes`.",
			"heading",
			{},
		);
	}
	if (heading.length > MAX_HEADING || heading.includes("\0")) {
		return invalid(
			"That is not a heading: one line of text, such as `Notes` or `## Notes`.",
			"heading",
			{},
		);
	}
	if (line !== undefined && (typeof line !== "number" || !Number.isInteger(line) || line < 1)) {
		return invalid("`heading_line` is a line number, from 1.", "heading_line", {
			heading_line: line,
		});
	}
	const asked = heading.trim();
	const levelled = LEVELLED.exec(asked);
	const words = levelled?.[2] ?? asked;
	// Read as a heading reads its text: closing `#`s dropped, inline markup as plain text.
	const plain = readHeadings(`# ${words}`)[0]?.text ?? words.trim();
	if (plain === "") {
		return invalid(
			"Name the heading to append under by its text, such as `Notes` or `## Notes`.",
			"heading",
			{},
		);
	}
	return success({
		asked,
		key: keyOf(plain),
		level: levelled?.[1]?.length ?? null,
		line: typeof line === "number" ? line : null,
	});
}

/** The text to append, checked: no NUL, not blank, within the size limit, no fence left open; blank lines around it dropped. */
function checkText(path: string, text: unknown, max: number): Outcome<string> {
	if (typeof text !== "string" || text.includes("\0")) {
		return invalid("The text must not contain a NUL character.", "text", {});
	}
	const lines = text.split(LINE_END);
	let first = 0;
	while (first < lines.length && BLANK.test(lines[first] ?? "")) first += 1;
	let last = lines.length - 1;
	while (last >= first && BLANK.test(lines[last] ?? "")) last -= 1;
	if (first > last) return invalid("The text to append is blank.", "blank", {});
	const kept = lines.slice(first, last + 1).join("\n");
	const size = encoder.encode(kept).length;
	if (size > max) return tooLarge(path, size, max);
	const fence = openFence(kept);
	if (fence !== null) {
		return invalid(
			`The text opens a code fence at its line ${fence} and never closes it, so it would take in the rest of the document. Nothing was written.`,
			"unclosed_fence",
			{ hint: "Close the fence in the text.", where: "text", line: fence },
		);
	}
	return success(kept);
}

/** Headings and where they are in the whole text, with the headings each is under. */
function placeHeadings(
	source: string,
	bodyStart: number,
	headings: readonly BodyHeading[],
): Placed[] {
	const placed: Placed[] = [];
	const above: { level: number; text: string }[] = [];
	for (const heading of headings) {
		while (above.length > 0 && (above[above.length - 1]?.level ?? 0) >= heading.level) above.pop();
		const start = bodyStart + heading.start;
		placed.push({
			heading: {
				line: lineOf(source, start),
				level: heading.level,
				text: heading.text,
				parents: above.map((parent) => parent.text),
			},
			start,
			end: bodyStart + heading.end,
		});
		above.push({ level: heading.level, text: heading.text });
	}
	return placed;
}

/** The one heading a query names, or why there isn't one. */
function choose(path: string, headings: readonly Placed[], query: Query): Outcome<Placed> {
	const matches = headings.filter(
		(placed) =>
			keyOf(placed.heading.text) === query.key &&
			(query.level === null || placed.heading.level === query.level),
	);
	const all = headings.map((placed) => placed.heading);
	if (query.line !== null) {
		const picked = matches.find((placed) => placed.heading.line === query.line);
		if (picked !== undefined) return success(picked);
		return failure(
			"not_found.heading",
			`${path} has no heading "${query.asked}" at line ${query.line}, so nothing was written.`,
			{
				hint:
					matches.length === 0
						? "Name one of the document's headings."
						: matches.length === 1
							? `It has one at line ${matches[0]?.heading.line}: show the document again for its revision and lines.`
							: `It has them at lines ${matches.map((placed) => placed.heading.line).join(", ")}: show the document again for its revision and lines.`,
				details: { path, heading: query.asked, heading_line: query.line, headings: all },
			},
		);
	}
	const [only, ...more] = matches;
	if (only === undefined) {
		return failure(
			"not_found.heading",
			`${path} has no heading "${query.asked}", so nothing was written.`,
			{
				hint:
					all.length === 0
						? "The document has no headings."
						: `Name one of its headings: ${all.map((heading) => `"${heading.text}"`).join(", ")}.`,
				details: { path, heading: query.asked, headings: all },
			},
		);
	}
	if (more.length > 0) {
		const candidates = matches.map((placed) => placed.heading);
		return invalid(
			`${path} has ${candidates.length} headings "${query.asked}" (lines ${candidates.map((heading) => heading.line).join(", ")}), so nothing was written.`,
			"ambiguous_heading",
			{
				hint: "Pick one with its line as `heading_line`; the expected revision keeps the lines as you read them.",
				path,
				heading: query.asked,
				candidates,
			},
		);
	}
	return success(only);
}

/** Where a heading's section ends: at the line of the next heading of the same or a higher level, or the text's end. */
function sectionEnd(source: string, target: Placed, headings: readonly Placed[]): number {
	const after = headings.find(
		(placed) => placed.start > target.start && placed.heading.level <= target.heading.level,
	);
	return after === undefined ? source.length : lineStart(source, after.start);
}

/** Where the text goes: at the end of the section's last non-blank line, before its line ending. */
function insertionPoint(source: string, target: Placed, end: number): number {
	let last = end - 1;
	while (last >= target.end && /[ \t\r\n]/.test(source[last] ?? "")) last -= 1;
	if (last < target.end) last = target.end - 1;
	const newline = source.indexOf("\n", last + 1);
	if (newline < 0) return source.length;
	return source[newline - 1] === "\r" ? newline - 1 : newline;
}

function lineStart(source: string, offset: number): number {
	return source.lastIndexOf("\n", offset - 1) + 1;
}

/** The line, from 1, an offset is on: LF ends a line, so CRLF does too. */
function lineOf(source: string, offset: number): number {
	let line = 1;
	for (let at = source.indexOf("\n"); at >= 0 && at < offset; at = source.indexOf("\n", at + 1))
		line += 1;
	return line;
}

/** How headings compare: NFC, ignoring case. */
function keyOf(text: string): string {
	return text.normalize("NFC").toLowerCase();
}
