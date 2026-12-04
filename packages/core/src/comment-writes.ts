import {
	type AddCommentInput,
	COMMENT_BODY_MAX,
	COMMENTS_FOLDER,
	type CommentAdd,
	type CommentAuthor,
	type CommentView,
	FORMAT_VERSION,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { AGENT_NAME } from "./agents.ts";
import { type CommentFile, nextCommentId, viewComment } from "./comments.ts";
import { publish } from "./events.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { journaledWrite } from "./journal.ts";
import { failure, success } from "./outcome.ts";
import type {
	Clock,
	ContentStore,
	EventSink,
	GitReader,
	IdGenerator,
	NewIssueField,
	ProjectLocks,
	Registry,
	RuntimeStore,
} from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import { wholeSeconds } from "./time.ts";
import { isSingleLine } from "./values.ts";
import { decorate, gateWrite } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

interface CommentPorts {
	readonly content: ContentStore;
	readonly registry: Registry;
	readonly git: GitReader;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	readonly runtime: RuntimeStore;
	readonly events?: EventSink;
}

/** How often a name that appeared after the scan is numbered again before giving up. */
const ATTEMPTS = 3;

const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const encoder = new TextEncoder();

/**
 * Adds a comment to an issue (ADR 0021). The text and the author are checked first. Under the project lock, core
 * finds the issue, lists `.shipfr/comments/`, takes the issue's next number (`<issue ID>-c<n>`) and asks the writer to
 * create the file, never over an existing one: a name that appeared meanwhile is numbered again. No claim and no
 * revision are needed: a comment depends on nothing, and the issue file is not written. With an idempotency key, a
 * repeated call returns the first one's result.
 */
export async function addComment(
	ports: CommentPorts,
	project: ProjectDetail,
	input: Omit<AddCommentInput, "scope">,
): Promise<Outcome<CommentAdd>> {
	const ref = parseIssueRef(input.ref);
	if (!ref.ok) return ref;
	const body = parseCommentBody(input.body);
	if (!body.ok) return body;
	const author = parseAuthor(input.author);
	if (!author.ok) return author;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	const keyed =
		key.value === null
			? null
			: {
					key: key.value,
					operation: "comment.add" as const,
					projectUid: project.uid,
					// The author is not compared: a resend after a reconnect may come from a new session.
					input: { ref: input.ref, body: input.body, idempotency_key: key.value },
				};
	return ports.locks.withProjectLock(project.uid, async () => {
		// A paused project writes nothing and settles no journal entry (ADR 0008).
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		return decorate(
			await journaledWrite<CommentAdd>(ports, project, "comment.add", keyed, async (session) => {
				// Read again under the lock: another writer may have changed the project since it was resolved.
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const issues = await loadIssues(ports.content, current);
				if (!issues.ok) return issues;
				const found = findIssue(issues.value, ref.value, current, "Comment on");
				if (!found.ok) return found;
				const { uid: issueUid, id: issueId } = found.value.detail;
				if (issueUid === null || issueId === null) {
					return failure(
						"validation.failed",
						`${found.value.detail.file} has no valid \`uid\` or \`id\`, so a comment can't name it.`,
						{
							hint: `Fix ${found.value.detail.file} so \`shipfr issue show\` reads it, then comment again.`,
							details: { file: found.value.detail.file },
						},
					);
				}
				const uid = ports.ids.uuid();
				const createdAt = wholeSeconds(ports.clock.now());
				let name = "";
				for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
					const listed = await ports.content.listCommentFiles(current.path);
					if (listed.kind === "unreadable") {
						return failure(
							"io.failure",
							`${COMMENTS_FOLDER} at ${current.path} can't be read: ${listed.message}.`,
							{ details: { path: current.path } },
						);
					}
					const id = nextCommentId(
						issueId,
						listed.names,
						await frontmatterIds(ports, current, issueId, listed.names),
					);
					name = `${id}.md`;
					const fields = newFields(
						{ uid, id, projectUid: current.uid, issueUid, createdAt },
						author.value,
					);
					const planned = (revision: string): CommentAdd => ({
						project: refOf(current),
						issue: { uid: issueUid, id: issueId },
						comment: plannedView(`${COMMENTS_FOLDER}/${name}`, fields, body.value, revision),
					});
					const write = await ports.content.createCommentFile(
						current.path,
						name,
						{ fields, body: body.value },
						session.attempt({
							issueUid,
							issueId,
							expectedRevision: null,
							planned: (plan) => planned(plan.newRevision),
						}),
					);
					if (write.kind === "exists") {
						await session.discard();
						continue;
					}
					session.wrote();
					const result = planned(write.revision);
					publish(ports.events, {
						kind: "comment.added",
						origin: "shipfr",
						project: { uid: current.uid, key: current.key, path: current.path },
						issue: { uid: issueUid, id: issueId, file: found.value.name, previous_file: null },
						revision: write.revision,
						fields: null,
						actor: author.value.actor,
						...(author.value.agent === undefined ? {} : { agent: author.value.agent }),
						...(author.value.session === undefined ? {} : { session: author.value.session }),
						comment: { uid, id, file: result.comment.file },
					});
					return success(result);
				}
				return failure(
					"conflict.issue_exists",
					`${COMMENTS_FOLDER}/${name} appeared while ShipFR was creating it, ${ATTEMPTS} times; nothing was written.`,
					{
						hint: "Another program is writing comment files here. Try again when it has finished.",
						details: { file: `${COMMENTS_FOLDER}/${name}` },
					},
				);
			}),
			gate.value,
			undefined,
		);
	});
}

/**
 * The `id`s in the frontmatter of the issue's comment files, read under the lock, so a file a person named otherwise
 * still holds its number. Only files whose names already say they are the issue's are read.
 */
async function frontmatterIds(
	ports: CommentPorts,
	project: ProjectDetail,
	issueId: string,
	names: readonly string[],
): Promise<CommentFile[]> {
	const prefix = `${issueId.toLowerCase()}-c`;
	const files: CommentFile[] = [];
	for (const name of names) {
		if (!name.toLowerCase().startsWith(prefix)) continue;
		const read = await ports.content.readCommentFile(project.path, name);
		if (read.kind !== "missing") files.push(viewComment(name, read, project.uid));
	}
	return files;
}

function newFields(
	identity: {
		readonly uid: string;
		readonly id: string;
		readonly projectUid: string;
		readonly issueUid: string;
		readonly createdAt: string;
	},
	author: CommentAuthor,
): NewIssueField[] {
	const fields: NewIssueField[] = [
		{ key: "schema_version", value: FORMAT_VERSION },
		{ key: "uid", value: identity.uid, quote: true },
		{ key: "id", value: identity.id, quote: true },
		{ key: "project_uid", value: identity.projectUid, quote: true },
		{ key: "issue_uid", value: identity.issueUid, quote: true },
		{ key: "actor", value: author.actor, quote: true },
	];
	if (author.agent !== undefined) fields.push({ key: "agent", value: author.agent, quote: true });
	fields.push({ key: "via", value: author.via, quote: true });
	if (author.session !== undefined)
		fields.push({ key: "session", value: author.session, quote: true });
	fields.push({ key: "created_at", value: identity.createdAt, quote: true });
	return fields;
}

/** The comment as reading the file just written gives it. */
function plannedView(
	file: string,
	fields: readonly NewIssueField[],
	body: string,
	revision: string,
): CommentView {
	const value = (key: string): string | null => {
		const found = fields.find((field) => field.key === key)?.value;
		return typeof found === "string" ? found : null;
	};
	return {
		id: value("id") ?? "",
		uid: value("uid"),
		file,
		actor: value("actor"),
		agent: value("agent"),
		via: value("via"),
		session: value("session"),
		created_at: value("created_at"),
		reply_to: null,
		body: body.replace(/\n$/, ""),
		revision,
		diagnostics: [],
	};
}

/**
 * A comment's text as it is written (ADR 0021): line endings as `\n`, blank lines at the start and end trimmed, a final
 * newline. Empty text, or more than `COMMENT_BODY_MAX` bytes, is refused.
 */
function parseCommentBody(body: unknown): Outcome<string> {
	if (typeof body !== "string") {
		return failure("invalid_input", "A comment needs its text, as a string.", {
			details: { field: "body" },
		});
	}
	const text = body
		.replace(/\r\n?/g, "\n")
		.replace(/^(?:[ \t]*\n)+/, "")
		.replace(/(?:\n[ \t]*)+$/, "");
	if (text.trim() === "") {
		return failure("invalid_input", "The comment is empty: give its text.", {
			hint: "Give the text as an argument, with --body-file <path>, or on standard input with --body-file -.",
			details: { field: "body" },
		});
	}
	const bytes = encoder.encode(text).length;
	if (bytes > COMMENT_BODY_MAX) {
		return failure(
			"invalid_input",
			`The comment is ${bytes} bytes; a comment holds at most ${COMMENT_BODY_MAX} bytes.`,
			{
				hint: "Put the long text in a document and link it from the comment.",
				details: { field: "body", bytes, max_bytes: COMMENT_BODY_MAX },
			},
		);
	}
	return success(`${text}\n`);
}

function parseAuthor(author: CommentAuthor | undefined): Outcome<CommentAuthor> {
	const bad = (field: string, expected: string): Outcome<CommentAuthor> =>
		failure("invalid_input", `The comment's author has no valid ${field}: ${expected}.`, {
			details: { field: `author.${field}` },
		});
	if (author === undefined || author === null || typeof author !== "object") {
		return failure("invalid_input", "A comment needs its author.", {
			details: { field: "author" },
		});
	}
	const { actor, via, agent, session } = author;
	if (typeof actor !== "string" || actor.trim() !== actor || actor === "" || !isSingleLine(actor)) {
		return bad("actor", "a non-empty single line");
	}
	if (typeof via !== "string" || via.trim() !== via || via === "" || !isSingleLine(via)) {
		return bad("via", "a non-empty single line");
	}
	if (agent !== undefined && (typeof agent !== "string" || !AGENT_NAME.test(agent))) {
		return bad("agent", "a profile name");
	}
	if (session !== undefined && (typeof session !== "string" || !UID.test(session))) {
		return bad("session", "a UID");
	}
	return success({
		actor,
		via,
		...(agent === undefined ? {} : { agent }),
		...(session === undefined ? {} : { session }),
	});
}
