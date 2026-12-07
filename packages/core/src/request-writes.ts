import {
	type AnswerRequestInput,
	type AskRequestInput,
	FORMAT_VERSION,
	type Outcome,
	type ProjectDetail,
	REQUEST_BODY_MAX,
	REQUEST_OPTION_DESCRIPTION_MAX,
	REQUEST_OPTION_LABEL_MAX,
	REQUEST_OPTIONS_MAX,
	REQUEST_OPTIONS_MIN,
	REQUEST_TITLE_MAX,
	REQUEST_TO_MAX,
	REQUESTS_FOLDER,
	type RequestAnswerBy,
	type RequestAsk,
	type RequestAuthor,
	type RequestKind,
	type RequestOption,
	type RequestResolve,
	type RequestView,
	type ResolutionOutcome,
	type WithdrawRequestInput,
} from "@shipfr/contracts";
import { formatNewFile, parseSource, resolutionSealMessage } from "@shipfr/markdown";
import { AGENT_NAME } from "./agents.ts";
import { shownClaim } from "./claims.ts";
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
	ReviewSeals,
	RuntimeStore,
} from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import {
	characters,
	findRequest,
	isElicitedVia,
	isPersonVia,
	issueIdOf,
	judge,
	loadRecord,
	namesIssueRequest,
	nextRequestId,
	OPTION_KEY,
	parseRequestRef,
	type RequestRecord,
	requestNameId,
	requestViewOf,
	resolutionName,
	sameAsker,
} from "./requests.ts";
import { wholeSeconds } from "./time.ts";
import { isSingleLine } from "./values.ts";
import { decorate, gateWrite } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

interface RequestPorts {
	readonly content: ContentStore;
	readonly registry: Registry;
	readonly git: GitReader;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	readonly runtime: RuntimeStore;
	readonly seals: ReviewSeals;
	readonly events?: EventSink;
}

/** Who asks, answers or withdraws, as checked. */
export interface Author {
	readonly actor: string;
	readonly via: string;
	readonly agent?: string;
	readonly session?: string;
}

/** How often a request name that appeared after the scan is numbered again before giving up, as for comments. */
const ATTEMPTS = 3;

const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REVISION = /^sha256:[0-9a-f]{64}$/;
const encoder = new TextEncoder();

/**
 * Asks a person, or anyone, on an issue (ADR 0029). The values are checked first. Under the project lock, core finds
 * the issue and the asker's live execution on it (when the asker holds the issue's live claim, or is its live
 * execution's agent profile), takes the issue's next number (`<issue ID>-q<n>`) and creates the file, never over
 * another; the issue file is not written. With an idempotency key, a repeated call returns the first one's result.
 */
export async function askRequest(
	ports: RequestPorts,
	project: ProjectDetail,
	input: Omit<AskRequestInput, "scope">,
): Promise<Outcome<RequestAsk>> {
	const author = parseAuthor(input.author, "The request");
	if (!author.ok) return author;
	const ref = parseIssueRef(input.ref);
	if (!ref.ok) return ref;
	const kind = parseKind(input.kind);
	if (!kind.ok) return kind;
	const title = parseLine(
		input.title,
		"title",
		REQUEST_TITLE_MAX,
		"A request has a title: the question, on one line.",
	);
	if (!title.ok) return title;
	const options = parseOptions(kind.value, input.options);
	if (!options.ok) return options;
	const answerBy = parseAnswerBy(input.answer_by);
	if (!answerBy.ok) return answerBy;
	const to =
		input.to === undefined || input.to === null
			? success(null)
			: parseLine(input.to, "to", REQUEST_TO_MAX, "`to` names who should answer, on one line.");
	if (!to.ok) return to;
	const body = parseBody(input.body, "body", "The request's context");
	if (!body.ok) return body;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	const keyed =
		key.value === null
			? null
			: {
					key: key.value,
					operation: "request.ask" as const,
					projectUid: project.uid,
					// The author is not compared, as for comments.
					input: {
						ref: input.ref,
						kind: kind.value,
						title: title.value,
						options: options.value,
						answer_by: answerBy.value,
						to: to.value,
						body: body.value,
						idempotency_key: key.value,
					},
				};
	return ports.locks.withProjectLock(project.uid, async () => {
		// A paused project writes nothing and settles no journal entry (ADR 0008).
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		return decorate(
			await journaledWrite<RequestAsk>(ports, project, "request.ask", keyed, async (session) => {
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const issues = await loadIssues(ports.content, current);
				if (!issues.ok) return issues;
				const found = findIssue(issues.value, ref.value, current, "Ask on");
				if (!found.ok) return found;
				const { uid: issueUid, id: issueId, file } = found.value.detail;
				if (issueUid === null || issueId === null) {
					return failure(
						"validation.failed",
						`${file} has no valid \`uid\` or \`id\`, so a request can't name it.`,
						{
							hint: `Fix ${file} so \`shipfr issue show\` reads it, then ask again.`,
							details: { file },
						},
					);
				}
				const execution = await executionOf(ports, current, issueUid, author.value);
				const uid = ports.ids.uuid();
				const createdAt = wholeSeconds(ports.clock.now());
				let name = "";
				for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
					const listed = await ports.content.listRequestFiles(current.path);
					if (listed.kind === "unreadable") {
						return failure(
							"io.failure",
							`${REQUESTS_FOLDER} at ${current.path} can't be read: ${listed.message}.`,
							{ details: { path: current.path } },
						);
					}
					const id = nextRequestId(
						issueId,
						listed.names,
						await frontmatterIds(ports, current, issueId, listed.names),
					);
					name = `${id}.md`;
					const fields = askFields({
						uid,
						id,
						projectUid: current.uid,
						issueUid,
						kind: kind.value,
						title: title.value,
						options: options.value,
						answerBy: answerBy.value,
						to: to.value,
						execution,
						author: author.value,
						createdAt,
					});
					const planned = (revision: string): RequestAsk => ({
						project: refOf(current),
						issue: { uid: issueUid, id: issueId },
						request: {
							id,
							uid,
							file: `${REQUESTS_FOLDER}/${name}`,
							issue: { uid: issueUid, id: issueId },
							kind: kind.value,
							title: title.value,
							options: options.value,
							answer_by: answerBy.value,
							to: to.value,
							execution,
							actor: author.value.actor,
							agent: author.value.agent ?? null,
							via: author.value.via,
							session: author.value.session ?? null,
							created_at: createdAt,
							body: body.value === "" ? "" : body.value.replace(/\n$/, ""),
							state: "pending",
							resolution: null,
							valid: true,
							revision,
							diagnostics: [],
						},
					});
					const write = await ports.content.createRequestFile(
						current.path,
						name,
						{ fields, body: body.value },
						session.attempt({
							issueUid,
							issueId,
							expectedRevision: null,
							planned: (written) => planned(written.newRevision),
						}),
					);
					if (write.kind === "exists") {
						await session.discard();
						continue;
					}
					session.wrote();
					publish(ports.events, {
						kind: "request.created",
						origin: "shipfr",
						project: { uid: current.uid, key: current.key, path: current.path },
						issue: { uid: issueUid, id: issueId, file: found.value.name, previous_file: null },
						revision: write.revision,
						fields: null,
						actor: author.value.actor,
						...(author.value.agent === undefined ? {} : { agent: author.value.agent }),
						...(author.value.session === undefined ? {} : { session: author.value.session }),
						request: { uid, id, file: `${REQUESTS_FOLDER}/${name}`, state: "pending" },
					});
					return success(planned(write.revision));
				}
				return failure(
					"conflict.request_exists",
					`${REQUESTS_FOLDER}/${name} appeared while ShipFR was creating it, ${ATTEMPTS} times; nothing was written.`,
					{
						hint: "Another program is writing request files here. Try again when it has finished.",
						details: { file: `${REQUESTS_FOLDER}/${name}` },
					},
				);
			}),
			gate.value,
			undefined,
		);
	});
}

/**
 * Answers a request (ADR 0029): its resolution file under a fixed name, so the first answer wins. Under the project
 * lock, core reads the request: one already resolved is `request.resolved` naming the winner, one changed since it was
 * shown is `conflict.stale_revision`, the asker answering is `request.own_request`, and an `answer_by: person` request
 * answered from a surface that isn't a person's is `request.person_required`. Then it seals the resolution and creates
 * it, never over another file: a name taken meanwhile is the first answer winning.
 */
export function answerRequest(
	ports: RequestPorts,
	project: ProjectDetail,
	input: Omit<AnswerRequestInput, "scope">,
): Promise<Outcome<RequestResolve>> {
	return resolveRequest(ports, project, "answered", {
		id: input.id,
		request_revision: input.request_revision,
		option: input.option,
		body: input.body,
		author: input.author,
		idempotency_key: input.idempotency_key,
	});
}

/**
 * Withdraws a request (ADR 0029), written as an answer is: by its asker (the same actor, or the same agent profile),
 * or by a person from the web or a terminal, dismissing it; anyone else is `request.person_required`.
 */
export function withdrawRequest(
	ports: RequestPorts,
	project: ProjectDetail,
	input: Omit<WithdrawRequestInput, "scope">,
): Promise<Outcome<RequestResolve>> {
	return resolveRequest(ports, project, "withdrawn", {
		id: input.id,
		request_revision: input.request_revision,
		option: undefined,
		body: input.reason,
		author: input.author,
		idempotency_key: input.idempotency_key,
	});
}

async function resolveRequest(
	ports: RequestPorts,
	project: ProjectDetail,
	outcome: ResolutionOutcome,
	input: {
		readonly id: string;
		readonly request_revision: string;
		readonly option: string | undefined;
		readonly body: string | undefined;
		readonly author: RequestAuthor | undefined;
		readonly idempotency_key: string | undefined;
	},
): Promise<Outcome<RequestResolve>> {
	const noun = outcome === "answered" ? "The answer" : "The withdrawal";
	const author = parseAuthor(input.author, noun);
	if (!author.ok) return author;
	const ref = parseRequestRef(input.id);
	if (!ref.ok) return ref;
	if (typeof input.request_revision !== "string" || !REVISION.test(input.request_revision)) {
		return failure(
			"invalid_input",
			`${noun} names the request's revision it was made on: sha256: and 64 hex digits.`,
			{
				hint: "Show the request with `shipfr request show <id>` and answer the revision it gives.",
				details: { field: "request_revision" },
			},
		);
	}
	const shown = input.request_revision;
	if (outcome === "withdrawn" && input.option !== undefined) {
		return failure("invalid_input", "A withdrawal chooses no option.", {
			details: { field: "option" },
		});
	}
	if (
		input.option !== undefined &&
		(typeof input.option !== "string" || !OPTION_KEY.test(input.option))
	) {
		return failure("invalid_input", `${JSON.stringify(input.option)} is not an option's key.`, {
			details: { field: "option" },
		});
	}
	const option = input.option ?? null;
	const body = parseBody(input.body, outcome === "answered" ? "body" : "reason", noun);
	if (!body.ok) return body;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	const keyed =
		key.value === null
			? null
			: {
					key: key.value,
					operation: "request.resolve" as const,
					projectUid: project.uid,
					input: {
						id: input.id,
						outcome,
						request_revision: shown,
						option,
						body: body.value,
						idempotency_key: key.value,
					},
				};
	return ports.locks.withProjectLock(project.uid, async () => {
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		return decorate(
			await journaledWrite<RequestResolve>(
				ports,
				project,
				"request.resolve",
				keyed,
				async (session) => {
					const current = await viewProject(ports.content, entryOf(project));
					const writable = checkProjectWritable(current);
					if (!writable.ok) return writable;
					const found = await findRequest(ports, current.path, current.uid, ref.value);
					if (!found.ok) return found;
					const record = found.value;
					const shownId = ref.value.kind === "id" ? ref.value.id : ref.value.uid;
					if (record === null) {
						return failure("not_found.request", `No request ${shownId} in ${current.key}.`, {
							hint: "`shipfr request list` lists the project's requests.",
							details: { id: shownId },
						});
					}
					const { ids: issueIds, files: issueFiles } = await issuesOf(ports, current);
					const request = record.request;
					const requestId = request.id ?? requestNameId(request.name) ?? shownId;
					if (record.resolution !== null) return resolved(record, requestId, issueIds);
					if (!request.valid || request.uid === null || request.issueUid === null) {
						return failure(
							"validation.failed",
							`${request.file} breaks the request format, so it can't be answered or withdrawn; nothing was written.`,
							{
								hint: `\`shipfr request show ${requestId}\` lists its problems. Fix the file by hand, or ask again.`,
								details: { file: request.file, diagnostics: request.diagnostics },
							},
						);
					}
					if (request.revision !== shown) {
						return failure(
							"conflict.stale_revision",
							`${requestId} changed since it was shown: it is ${short(request.revision ?? "")} now, not ${short(shown)}. Nothing was written.`,
							{
								hint: `Read the request as it is now (\`shipfr request show ${requestId}\`), then answer that.`,
								details: { field: "request", current_revision: request.revision },
							},
						);
					}
					// An elicited answer is the person at the asking agent's client, shown the form instead of the agent,
					// even when both run under one name (ADR 0029, call 3): never the asker's own.
					const asker =
						!isElicitedVia(author.value.via) &&
						sameAsker(request, {
							actor: author.value.actor,
							agent: author.value.agent ?? null,
						});
					const person = isPersonVia(author.value.via);
					if (outcome === "answered") {
						if (asker) {
							return failure(
								"request.own_request",
								`${author.value.actor} asked ${requestId}, so it can't answer it. Nothing was written.`,
								{
									hint: "Wait for someone else to answer, or withdraw it with `shipfr request withdraw`.",
									details: { id: requestId },
								},
							);
						}
						if (request.answerBy !== "anyone" && !person)
							return personRequired(requestId, author.value.via, outcome);
						const fits = answerFits(request.kind, request.options, option, body.value, requestId);
						if (!fits.ok) return fits;
					} else if (!asker && !person) {
						return personRequired(requestId, author.value.via, outcome);
					}
					const uid = ports.ids.uuid();
					const createdAt = wholeSeconds(ports.clock.now());
					// Named from the request's file, as reads look for it: a copied file whose \`id\` names another request
					// is answered beside itself, never into the other's resolution.
					const stem = request.name.slice(0, -".md".length);
					const id = `${stem}-resolution`;
					const name = resolutionName(stem);
					const unsealed = resolutionFields({
						uid,
						id,
						projectUid: current.uid,
						issueUid: request.issueUid,
						requestUid: request.uid,
						requestRevision: shown,
						outcome,
						option,
						author: author.value,
						createdAt,
					});
					// The seal is of the file as it will be read back (ADR 0026), so it checks whatever the quoting.
					const parsed = parseSource(formatNewFile(unsealed, body.value));
					if (!parsed.ok) {
						return failure(
							"internal",
							"The resolution ShipFR planned doesn't parse; nothing was written.",
						);
					}
					const seal = await ports.seals.seal(resolutionSealMessage(parsed.data, parsed.body));
					const fields = [...unsealed, { key: "seal", value: seal, quote: true }];
					const issueId = issueIds.get(request.issueUid) ?? issueIdOf(requestId);
					const after = async (): Promise<RequestView> => {
						const again = await loadRecord(ports, current.path, current.uid, request.name);
						return requestViewOf(again ?? record, issueIds);
					};
					const settled = (revision: string): RequestResolve => ({
						project: refOf(current),
						issue: { uid: request.issueUid as string, id: issueId },
						request: {
							...requestViewOf(record, issueIds),
							state: outcome,
							resolution: {
								id,
								uid,
								file: `${REQUESTS_FOLDER}/${name}`,
								outcome,
								option,
								option_label: request.options.find((one) => one.key === option)?.label ?? null,
								request_revision: shown,
								request_changed: false,
								actor: author.value.actor,
								agent: author.value.agent ?? null,
								via: author.value.via,
								session: author.value.session ?? null,
								created_at: createdAt,
								body: body.value === "" ? null : body.value.replace(/\n$/, ""),
								counts: true,
								fault: null,
								revision,
								diagnostics: [],
							},
						},
					});
					const write = await ports.content.createRequestFile(
						current.path,
						name,
						{ fields, body: body.value },
						session.attempt({
							issueUid: request.issueUid,
							issueId: issueId ?? requestId,
							expectedRevision: null,
							planned: (written) => settled(written.newRevision),
						}),
					);
					if (write.kind === "exists") {
						// Another answer won meanwhile: the name taken is the first answer winning (ADR 0029).
						await session.discard();
						const winner = await loadRecord(ports, current.path, current.uid, request.name);
						return resolved(winner ?? record, requestId, issueIds);
					}
					session.wrote();
					const view = await after();
					publish(ports.events, {
						kind: "request.resolved",
						origin: "shipfr",
						project: { uid: current.uid, key: current.key, path: current.path },
						issue: {
							uid: request.issueUid,
							id: issueId,
							file: issueFiles.get(request.issueUid) ?? "",
							previous_file: null,
						},
						revision: write.revision,
						fields: null,
						actor: author.value.actor,
						...(author.value.agent === undefined ? {} : { agent: author.value.agent }),
						...(author.value.session === undefined ? {} : { session: author.value.session }),
						request: {
							uid: request.uid,
							id: requestId,
							file: `${REQUESTS_FOLDER}/${name}`,
							state: view.state,
						},
					});
					return success({
						project: refOf(current),
						issue: { uid: request.issueUid, id: issueId },
						request: view,
					});
				},
			),
			gate.value,
			undefined,
		);
	});
}

/** The stale answer (ADR 0029): the request already has a resolution file, the winner, whether or not it counts. */
function resolved(
	record: RequestRecord,
	requestId: string,
	issueIds: ReadonlyMap<string, string | null>,
): Outcome<never> {
	const { state, resolution } = judge(record);
	const view = requestViewOf(record, issueIds);
	const by =
		resolution === null
			? "someone"
			: `${resolution.actor ?? "someone"} (${resolution.via ?? "unknown surface"}) at ${resolution.created_at ?? "an unknown time"}`;
	const what = resolution?.outcome === "withdrawn" ? "withdrawn" : "answered";
	return failure(
		"request.resolved",
		resolution?.counts === false
			? `${requestId} already has a resolution file, ${resolution.file}, which doesn't count (${resolution.fault}). Nothing was written.`
			: `${requestId} was already ${what} by ${by}. Nothing was written.`,
		{
			hint:
				resolution?.counts === false
					? `ShipFR never removes a file it can't vouch for: remove ${resolution.file} by hand to answer here.`
					: `\`shipfr request show ${requestId}\` shows the ${what === "answered" ? "answer" : "withdrawal"}.`,
			details: { id: requestId, state, resolution: view.resolution },
		},
	);
}

function personRequired(
	requestId: string,
	via: string,
	outcome: ResolutionOutcome,
): Outcome<never> {
	return failure(
		"request.person_required",
		outcome === "answered"
			? `${requestId} needs a person's answer: from the web inbox, the CLI in a terminal, or MCP elicitation. Nothing was written.`
			: `Only ${requestId}'s asker, or a person from the web or a terminal, withdraws it. Nothing was written.`,
		{
			hint:
				outcome === "answered"
					? `Ask the person to answer it, or run \`shipfr request answer ${requestId}\` yourself in a terminal, without --json.`
					: `Run \`shipfr request withdraw ${requestId}\` yourself in a terminal, or let its asker withdraw it.`,
			details: { id: requestId, via },
		},
	);
}

/** Whether the answer fits the request: one of a decision's options; a question's text, without an option. */
function answerFits(
	kind: RequestKind | null,
	options: readonly RequestOption[],
	option: string | null,
	body: string,
	requestId: string,
): Outcome<null> {
	if (kind === "decision") {
		if (option === null || !options.some((one) => one.key === option)) {
			return failure(
				"invalid_input",
				option === null
					? `${requestId} is a decision: choose one of its options (${options.map((one) => one.key).join(", ")}).`
					: `${requestId} has no option ${option}: choose one of ${options.map((one) => one.key).join(", ")}.`,
				{
					hint: "Pass --option <key>.",
					details: { field: "option", allowed: options.map((one) => one.key) },
				},
			);
		}
		return success(null);
	}
	if (option !== null) {
		return failure(
			"invalid_input",
			`${requestId} is a question: answer it in text, without an option.`,
			{
				details: { field: "option" },
			},
		);
	}
	if (body === "") {
		return failure("invalid_input", `${requestId} is a question: give the answer's text.`, {
			hint: "Pass --text <answer> or --body-file <path>.",
			details: { field: "body" },
		});
	}
	return success(null);
}

/**
 * The asker's live execution on the issue (ADR 0029): when the asker holds the issue's live claim (by actor, or by
 * agent profile), or is the agent profile of its live execution. Null otherwise, or when claims can't be read: an ask
 * never fails for want of it.
 */
async function executionOf(
	ports: RequestPorts,
	project: ProjectDetail,
	issueUid: string,
	author: Author,
): Promise<string | null> {
	const read = await ports.runtime.readClaim({ projectUid: project.uid, issueUid });
	if (read.kind === "unavailable") return null;
	const { claim } = shownClaim(read, ports.clock.now());
	if (claim === null) return null;
	const live = read.executions.find(
		(row) => row.endedAt === null && row.generation === claim.generation,
	);
	const agent = author.agent ?? null;
	const own =
		author.actor === claim.actor ||
		(agent !== null && (agent === claim.agent || agent === (live?.agent ?? null)));
	return own ? (live?.id ?? null) : null;
}

/** Each issue's readable ID and file name by UID, for views and events; empty when the issues can't be read. */
async function issuesOf(
	ports: RequestPorts,
	project: ProjectDetail,
): Promise<{ ids: Map<string, string | null>; files: Map<string, string> }> {
	const issues = await loadIssues(ports.content, project);
	const ids = new Map<string, string | null>();
	const files = new Map<string, string>();
	if (!issues.ok) return { ids, files };
	for (const issue of issues.value) {
		if (issue.detail.uid === null) continue;
		ids.set(issue.detail.uid, issue.detail.id);
		files.set(issue.detail.uid, issue.name);
	}
	return { ids, files };
}

/** The `id`s in the frontmatter of the issue's request files, read under the lock, so a renamed file keeps its number. */
async function frontmatterIds(
	ports: RequestPorts,
	project: ProjectDetail,
	issueId: string,
	names: readonly string[],
): Promise<(string | null)[]> {
	const keep = namesIssueRequest(issueId);
	const ids: (string | null)[] = [];
	for (const name of names) {
		if (!keep(name)) continue;
		const read = await ports.content.readRequestFile(project.path, name);
		if (read.kind !== "read" || !read.source.ok) continue;
		const id = read.source.data.id;
		ids.push(typeof id === "string" ? id : null);
	}
	return ids;
}

/** A revision as messages show it: `sha256:` and the first 12 hex digits. */
function short(revision: string): string {
	return revision.slice(0, "sha256:".length + 12);
}

/** ADR 0029's request keys in the order ShipFR writes them. */
function askFields(record: {
	readonly uid: string;
	readonly id: string;
	readonly projectUid: string;
	readonly issueUid: string;
	readonly kind: RequestKind;
	readonly title: string;
	readonly options: readonly RequestOption[];
	readonly answerBy: RequestAnswerBy;
	readonly to: string | null;
	readonly execution: string | null;
	readonly author: Author;
	readonly createdAt: string;
}): NewIssueField[] {
	const { author } = record;
	return [
		{ key: "schema_version", value: FORMAT_VERSION },
		{ key: "uid", value: record.uid, quote: true },
		{ key: "id", value: record.id, quote: true },
		{ key: "project_uid", value: record.projectUid, quote: true },
		{ key: "issue_uid", value: record.issueUid, quote: true },
		{ key: "kind", value: record.kind },
		{ key: "title", value: record.title, quote: true },
		...(record.kind === "decision"
			? [
					{
						key: "options",
						value: record.options.map((option) => ({
							key: option.key,
							label: option.label,
							...(option.description === null ? {} : { description: option.description }),
						})),
						quote: true,
					},
				]
			: []),
		{ key: "answer_by", value: record.answerBy },
		...(record.to === null ? [] : [{ key: "to", value: record.to, quote: true }]),
		...(record.execution === null
			? []
			: [{ key: "execution", value: record.execution, quote: true }]),
		{ key: "actor", value: author.actor, quote: true },
		...(author.agent === undefined ? [] : [{ key: "agent", value: author.agent, quote: true }]),
		{ key: "via", value: author.via, quote: true },
		...(author.session === undefined
			? []
			: [{ key: "session", value: author.session, quote: true }]),
		{ key: "created_at", value: record.createdAt, quote: true },
	];
}

/** ADR 0029's resolution keys in the order ShipFR writes them, but for `seal`, which follows them. */
function resolutionFields(record: {
	readonly uid: string;
	readonly id: string;
	readonly projectUid: string;
	readonly issueUid: string;
	readonly requestUid: string;
	readonly requestRevision: string;
	readonly outcome: ResolutionOutcome;
	readonly option: string | null;
	readonly author: Author;
	readonly createdAt: string;
}): NewIssueField[] {
	const { author } = record;
	return [
		{ key: "schema_version", value: FORMAT_VERSION },
		{ key: "uid", value: record.uid, quote: true },
		{ key: "id", value: record.id, quote: true },
		{ key: "project_uid", value: record.projectUid, quote: true },
		{ key: "issue_uid", value: record.issueUid, quote: true },
		{ key: "request_uid", value: record.requestUid, quote: true },
		{ key: "request_revision", value: record.requestRevision, quote: true },
		{ key: "outcome", value: record.outcome },
		...(record.option === null ? [] : [{ key: "option", value: record.option, quote: true }]),
		{ key: "actor", value: author.actor, quote: true },
		...(author.agent === undefined ? [] : [{ key: "agent", value: author.agent, quote: true }]),
		{ key: "via", value: author.via, quote: true },
		...(author.session === undefined
			? []
			: [{ key: "session", value: author.session, quote: true }]),
		{ key: "created_at", value: record.createdAt, quote: true },
	];
}

function parseKind(given: unknown): Outcome<RequestKind> {
	return given === "question" || given === "decision"
		? success(given)
		: failure("invalid_input", "A request is a question or a decision.", {
				hint: "Pass --question, or --decision with its --option values.",
				details: { field: "kind" },
			});
}

function parseAnswerBy(given: unknown): Outcome<RequestAnswerBy> {
	if (given === undefined || given === null) return success("person");
	return given === "person" || given === "anyone"
		? success(given)
		: failure("invalid_input", "`answer_by` is person or anyone.", {
				details: { field: "answer_by" },
			});
}

/** One trimmed line of 1 to `max` characters. */
function parseLine(given: unknown, field: string, max: number, missing: string): Outcome<string> {
	const text = typeof given === "string" ? given.trim() : "";
	if (text === "") return failure("invalid_input", missing, { details: { field } });
	if (!isSingleLine(text)) {
		return failure("invalid_input", `\`${field}\` is one line.`, { details: { field } });
	}
	const count = characters(text);
	if (count > max) {
		return failure(
			"invalid_input",
			`\`${field}\` has ${count} characters; it holds at most ${max}.`,
			{ details: { field, characters: count, max } },
		);
	}
	return success(text);
}

/** A decision's options: 2 to 10, keys unique and well formed. A question takes none. */
function parseOptions(kind: RequestKind, given: unknown): Outcome<RequestOption[]> {
	if (kind === "question") {
		return given === undefined || given === null || (Array.isArray(given) && given.length === 0)
			? success([])
			: failure("invalid_input", "A question takes no options; make it a decision to offer some.", {
					details: { field: "options" },
				});
	}
	if (
		!Array.isArray(given) ||
		given.length < REQUEST_OPTIONS_MIN ||
		given.length > REQUEST_OPTIONS_MAX
	) {
		return failure(
			"invalid_input",
			`A decision offers ${REQUEST_OPTIONS_MIN} to ${REQUEST_OPTIONS_MAX} options.`,
			{
				hint: "Pass --option key=label for each, such as --option 5m='After 5 minutes'.",
				details: { field: "options", min: REQUEST_OPTIONS_MIN, max: REQUEST_OPTIONS_MAX },
			},
		);
	}
	const options: RequestOption[] = [];
	for (const item of given) {
		const entry = (item ?? {}) as { key?: unknown; label?: unknown; description?: unknown };
		if (typeof entry.key !== "string" || !OPTION_KEY.test(entry.key)) {
			return failure(
				"invalid_input",
				`${JSON.stringify(entry.key)} is not an option key: a lowercase letter or digit, then lowercase letters, digits and -, at most 32.`,
				{ details: { field: "options.key", value: entry.key } },
			);
		}
		if (options.some((option) => option.key === entry.key)) {
			return failure("invalid_input", `The option key ${entry.key} is given twice.`, {
				details: { field: "options.key", value: entry.key },
			});
		}
		const label = parseLine(
			entry.label,
			"options.label",
			REQUEST_OPTION_LABEL_MAX,
			`The option ${entry.key} has no label.`,
		);
		if (!label.ok) return label;
		const description =
			entry.description === undefined || entry.description === null
				? success(null)
				: parseLine(
						entry.description,
						"options.description",
						REQUEST_OPTION_DESCRIPTION_MAX,
						`The option ${entry.key}'s description is empty.`,
					);
		if (!description.ok) return description;
		options.push({ key: entry.key, label: label.value, description: description.value });
	}
	return success(options);
}

/**
 * A body as written: line endings as `\n`, blank lines at both ends trimmed, a final newline; empty when none is
 * given. More than `REQUEST_BODY_MAX` bytes is refused.
 */
export function parseBody(given: unknown, field: string, noun: string): Outcome<string> {
	if (given === undefined || given === null) return success("");
	if (typeof given !== "string") {
		return failure("invalid_input", `${noun}'s text is a string.`, { details: { field } });
	}
	const text = given
		.replace(/\r\n?/g, "\n")
		.replace(/^(?:[ \t]*\n)+/, "")
		.replace(/(?:\n[ \t]*)+$/, "");
	if (text.trim() === "") return success("");
	const bytes = encoder.encode(text).length;
	if (bytes > REQUEST_BODY_MAX) {
		return failure(
			"invalid_input",
			`${noun}'s text is ${bytes} bytes; it holds at most ${REQUEST_BODY_MAX} bytes.`,
			{ details: { field, bytes, max_bytes: REQUEST_BODY_MAX } },
		);
	}
	return success(`${text}\n`);
}

export function parseAuthor(author: RequestAuthor | undefined, noun: string): Outcome<Author> {
	const bad = (field: string, expected: string): Outcome<Author> =>
		failure("invalid_input", `${noun}'s author has no valid ${field}: ${expected}.`, {
			details: { field: `author.${field}` },
		});
	if (author === undefined || author === null || typeof author !== "object") {
		return failure("invalid_input", `${noun} needs who makes it.`, {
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
