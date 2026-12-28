import {
	type AddEvidenceInput,
	EVIDENCE_BODY_MAX,
	EVIDENCE_CRITERIA_MAX,
	EVIDENCE_FOLDER,
	EVIDENCE_SOURCE_MAX,
	type EvidenceAdd,
	type EvidenceCommitCheck,
	type EvidenceOutcome,
	type EvidenceProvenance,
	type EvidenceView,
	FORMAT_VERSION,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { readPlan, trimBlankLines } from "@shipfr/markdown";
import { AGENT_NAME } from "./agents.ts";
import { shownClaim } from "./claims.ts";
import { readCriteria } from "./criteria.ts";
import { publish } from "./events.ts";
import {
	commitCheckOf,
	criterionDigest,
	criterionEvidenceOf,
	evidenceBasis,
	evidenceViewOf,
	isArtifact,
	loadIssueEvidence,
	nextEvidenceId,
	readCurrentGitLinks,
	viewEvidence,
} from "./evidence.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { journaledWrite } from "./journal.ts";
import { folderFailure } from "./link-out.ts";
import { failure, success } from "./outcome.ts";
import type {
	ClaimRecord,
	Clock,
	ContentStore,
	EventSink,
	ExecutionRecord,
	GitReader,
	IdGenerator,
	NewIssueField,
	ProjectLocks,
	Registry,
	RetentionSource,
	ReviewSeals,
	RuntimeStore,
} from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import { refuseTranscripts } from "./retention.ts";
import { loadIssueReviews, NO_REVIEWS } from "./reviews.ts";
import { wholeSeconds } from "./time.ts";
import { isSingleLine } from "./values.ts";
import { type Attribution, whoIsWho, whoOf } from "./who.ts";
import { decorate, withWriteLock } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

interface EvidencePorts {
	readonly content: ContentStore;
	readonly registry: Registry;
	readonly git: GitReader;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	readonly runtime: RuntimeStore;
	readonly seals: ReviewSeals;
	readonly events?: EventSink;
	/** Whether an artifact may name a place outside the project (ADR 0033's `retention.transcripts`). */
	readonly retention?: RetentionSource;
}

/** Who records evidence, as checked. */
interface Author {
	readonly actor: string;
	readonly via: string;
	readonly agent?: string;
	readonly session?: string;
}

/** How often a name that appeared after the scan is numbered again before giving up, as for comments. */
const ATTEMPTS = 3;

const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CRITERION = /^(?:AC-)?0*([1-9][0-9]*)$/i;
const COMMIT = /^[0-9a-f]{7,64}$/i;
const encoder = new TextEncoder();

/**
 * Records evidence on acceptance criteria (ADR 0026). The values are checked first. Under the project lock, core finds
 * the issue, reads each named criterion (one the issue lacks, has removed or has twice is `not_found.criterion`) and
 * the plan's revision, and derives the provenance from the issue's newest claim and attempt: the issue's own worker, by
 * them, records `self_reported`, and asking for `observed` is refused; anyone else records `observed`. Then it takes the
 * issue's next number (`<issue ID>-ev<n>`) and creates the file, never over another; the issue file is not written. With
 * an idempotency key, a repeated call returns the first one's result.
 */
export async function addEvidence(
	ports: EvidencePorts,
	project: ProjectDetail,
	input: Omit<AddEvidenceInput, "scope">,
): Promise<Outcome<EvidenceAdd>> {
	const author = parseAuthor(input.author);
	if (!author.ok) return author;
	const ref = parseIssueRef(input.ref);
	if (!ref.ok) return ref;
	const criteria = parseCriteria(input.criteria);
	if (!criteria.ok) return criteria;
	const outcome = parseOutcome(input.outcome);
	if (!outcome.ok) return outcome;
	const source = parseSource(input.source);
	if (!source.ok) return source;
	if (input.observed !== undefined && typeof input.observed !== "boolean") {
		return failure("invalid_input", "`observed` is true or false.", {
			details: { field: "observed" },
		});
	}
	const observed = input.observed === true;
	// Under `retention.transcripts: refuse`, a place outside the project is refused by that rule, before the form's.
	if (typeof input.artifact === "string") {
		const refused = refuseTranscripts<EvidenceAdd>(ports, "artifact", [input.artifact]);
		if (refused !== null) return refused;
	}
	const artifact = parseArtifact(input.artifact);
	if (!artifact.ok) return artifact;
	const commit = parseCommit(input.commit);
	if (!commit.ok) return commit;
	const body = parseBody(input.body);
	if (!body.ok) return body;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	const keyed =
		key.value === null
			? null
			: {
					key: key.value,
					operation: "evidence.add" as const,
					projectUid: project.uid,
					// The author is not compared, as for comments.
					input: {
						ref: input.ref,
						criteria: criteria.value,
						outcome: outcome.value,
						source: source.value,
						observed,
						artifact: artifact.value,
						commit: commit.value,
						body: body.value,
						idempotency_key: key.value,
					},
				};
	return withWriteLock(ports, project, async (gate) => {
		return decorate(
			await journaledWrite<EvidenceAdd>(ports, project, "evidence.add", keyed, async (session) => {
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const issues = await loadIssues(ports.content, current);
				if (!issues.ok) return issues;
				const found = findIssue(issues.value, ref.value, current, "Evidence");
				if (!found.ok) return found;
				const { uid: issueUid, id: issueId, file } = found.value.detail;
				if (issueUid === null || issueId === null) {
					return failure(
						"validation.failed",
						`${file} has no valid \`uid\` or \`id\`, so evidence can't name it.`,
						{
							hint: `Fix ${file} so \`shipfr issue show\` reads it, then record the evidence again.`,
							details: { file },
						},
					);
				}
				const issueBody = found.value.detail.body ?? "";
				const covered = coveredCriteria(issueId, issueBody, criteria.value);
				if (!covered.ok) return covered;
				const planRevision = readPlan(issueBody)?.revision ?? null;
				const provenance = await provenanceOf(ports, current, issueUid, author.value, observed);
				if (!provenance.ok) return provenance;
				const { provenance: derived, execution } = provenance.value;
				const reviews = await loadIssueReviews(ports, current.path, current, {
					uid: issueUid,
					id: issueId,
				});
				const uid = ports.ids.uuid();
				const createdAt = wholeSeconds(ports.clock.now());
				let name = "";
				for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
					const listed = await ports.content.listEvidenceFiles(current.path);
					if (listed.kind === "unreadable") {
						return folderFailure(EVIDENCE_FOLDER, current.path, listed);
					}
					const id = nextEvidenceId(
						issueId,
						listed.names,
						await frontmatterIds(ports, current, issueId, listed.names),
					);
					name = `${id}.md`;
					const fields = newFields({
						uid,
						id,
						projectUid: current.uid,
						issueUid,
						criteria: covered.value,
						planRevision,
						outcome: outcome.value,
						provenance: derived,
						source: source.value,
						artifact: artifact.value,
						execution,
						commit: commit.value,
						author: author.value,
						createdAt,
					});
					const evidenceFile = `${EVIDENCE_FOLDER}/${name}`;
					const planned = async (revision: string): Promise<EvidenceAdd> => {
						const read = await ports.content.readEvidenceFile(current.path, name);
						const others = await loadIssueEvidence(ports.content, current.path, current, {
							uid: issueUid,
							id: issueId,
						});
						const links = await readCurrentGitLinks(ports.content, current, {
							uid: issueUid,
							id: issueId,
						});
						const basis = evidenceBasis(
							issueBody,
							planRevision,
							reviews.ok ? reviews.value : NO_REVIEWS,
							links,
						);
						const view =
							read.kind === "missing"
								? null
								: evidenceViewOf(viewEvidence(name, read, current), basis);
						const all = others.ok ? others.value.map((one) => evidenceViewOf(one, basis)) : [];
						const ids = new Set(covered.value.map((criterion) => criterion.id));
						return {
							project: refOf(current),
							issue: { uid: issueUid, id: issueId },
							evidence: {
								...(view ?? plannedView(commitCheckOf(commit.value, basis.gitCommit))),
								revision,
							},
							criteria: criterionEvidenceOf(all, basis).filter((one) => ids.has(one.id)),
						};
					};
					const plannedView = (commitCheck: EvidenceCommitCheck | null = null): EvidenceView => ({
						id,
						uid,
						file: evidenceFile,
						criteria: covered.value.map((criterion) => ({ ...criterion, stale: [] })),
						plan_revision: planRevision,
						outcome: outcome.value,
						provenance: derived,
						source: source.value,
						artifact: artifact.value,
						artifact_sha256: null,
						execution,
						commit: commit.value,
						commit_check: commitCheck,
						actor: author.value.actor,
						agent: author.value.agent ?? null,
						via: author.value.via,
						session: author.value.session ?? null,
						created_at: createdAt,
						body: body.value,
						revision: null,
						diagnostics: [],
						valid: true,
					});
					const settled: EvidenceAdd = {
						project: refOf(current),
						issue: { uid: issueUid, id: issueId },
						evidence: plannedView(),
						criteria: [],
					};
					const write = await ports.content.createEvidenceFile(
						current.path,
						name,
						{ fields, body: body.value },
						session.attempt({
							issueUid,
							issueId,
							expectedRevision: null,
							// What a resend after an interrupted write answers: the record as planned.
							planned: (written) => ({
								...settled,
								evidence: { ...settled.evidence, revision: written.newRevision },
							}),
						}),
					);
					if (write.kind === "exists") {
						await session.discard();
						continue;
					}
					session.wrote();
					publish(ports.events, {
						kind: "evidence.added",
						origin: "shipfr",
						project: { uid: current.uid, key: current.key, path: current.path },
						issue: { uid: issueUid, id: issueId, file: found.value.name, previous_file: null },
						revision: write.revision,
						fields: null,
						actor: author.value.actor,
						...(author.value.agent === undefined ? {} : { agent: author.value.agent }),
						evidence: {
							uid,
							id,
							file: evidenceFile,
							outcome: outcome.value,
							provenance: derived,
							criteria: covered.value.map((criterion) => criterion.id),
						},
					});
					return success(await planned(write.revision));
				}
				return failure(
					"conflict.issue_exists",
					`${EVIDENCE_FOLDER}/${name} appeared while ShipFR was creating it, ${ATTEMPTS} times; nothing was written.`,
					{
						hint: "Another program is writing evidence files here. Try again when it has finished.",
						details: { file: `${EVIDENCE_FOLDER}/${name}` },
					},
				);
			}),
			gate.value,
			undefined,
		);
	});
}

/**
 * The named criteria as the issue has them now, each with the digest of its text, in ID order. One the issue lacks,
 * has struck through or has twice is `not_found.criterion`, as ADR 0012's criteria edits refuse it.
 */
function coveredCriteria(
	issueId: string,
	body: string,
	ids: readonly string[],
): Outcome<{ readonly id: string; readonly text_sha256: string }[]> {
	const items = readCriteria(body).items.filter((item) => item.section === "acceptance_criteria");
	const covered: { id: string; text_sha256: string }[] = [];
	for (const id of ids) {
		const held = items.filter((item) => item.id === id);
		const reason =
			held.length === 0
				? "missing"
				: held.length > 1
					? "duplicate"
					: held[0]?.removed === true
						? "removed"
						: null;
		if (reason !== null) {
			const message = {
				missing: `${issueId} has no acceptance criterion ${id}. Nothing was written.`,
				removed: `${issueId}'s ${id} was removed (struck through), so it takes no evidence. Nothing was written.`,
				duplicate: `${issueId} has more than one acceptance criterion ${id}, so ShipFR won't guess which one. Nothing was written.`,
			}[reason];
			const hint = {
				missing: `\`shipfr issue show ${issueId}\` lists its criteria.`,
				removed: "Record evidence on the criterion that replaced it.",
				duplicate: `Renumber one of them by hand (lines ${held.map((item) => item.line + 1).join(", ")} of the body), then try again.`,
			}[reason];
			return failure("not_found.criterion", message, {
				hint,
				details: { id, section: "acceptance_criteria", reason },
			});
		}
		covered.push({ id, text_sha256: criterionDigest((held[0] as { text: string }).text) });
	}
	return success(covered);
}

/**
 * Provenance as ADR 0026 derives it: who holds or last held the issue's newest claim, and who ran its newest attempt, is
 * the issue's own worker and records `self_reported`, with the live execution when it is theirs; asking for `observed` is
 * refused. Anyone else (`whoIsWho`: `other`) records `observed`; whom the records can't tell from the worker doesn't.
 * Claims that can't be read can't tell, so nothing is written.
 */
async function provenanceOf(
	ports: EvidencePorts,
	project: ProjectDetail,
	issueUid: string,
	author: Author,
	observed: boolean,
): Promise<
	Outcome<{ readonly provenance: EvidenceProvenance; readonly execution: string | null }>
> {
	const read = await ports.runtime.readClaim({ projectUid: project.uid, issueUid });
	if (read.kind === "unavailable") {
		return failure(
			"io.failure",
			`Claims can't be read, so ShipFR can't tell who works on the issue and whether the evidence is observed: ${read.message} Nothing was written.`,
			{ details: { reason: "claims_unavailable" } },
		);
	}
	const by = whoOf(author);
	const isBy = (worker: Attribution | null): boolean =>
		worker !== null && whoIsWho(worker, by) !== "other";
	const newest = newestAttempt(read.executions);
	const holds = isBy(read.record);
	if (!holds && !isBy(runnerOf(newest, read.record))) {
		return success({ provenance: "observed", execution: null });
	}
	const { claim } = shownClaim(read, ports.clock.now());
	const live = holds && claim !== null;
	if (observed) {
		return failure(
			"invalid_input",
			`${author.actor} ${live ? "holds the issue's claim" : "worked on the issue last"}, so evidence it records is self-reported; it can't be recorded as observed. Nothing was written.`,
			{
				hint: "Record it without --observed, or have someone else (CI, a reviewer, a person in the web app) observe it.",
				details: { field: "observed", reason: "self_reported" },
			},
		);
	}
	const running =
		live && newest?.endedAt === null && newest.generation === claim.generation ? newest.id : null;
	return success({ provenance: "self_reported", execution: running });
}

/** The issue's newest attempt on this machine: claims are numbered, and an attempt holds one. */
function newestAttempt(rows: readonly ExecutionRecord[]): ExecutionRecord | null {
	return rows.reduce<ExecutionRecord | null>(
		(newest, row) =>
			newest === null ||
			row.generation > newest.generation ||
			(row.generation === newest.generation && row.startedAt >= newest.startedAt)
				? row
				: newest,
		null,
	);
}

/** Who ran an attempt: its claim's holder while that is the newest claim, else as its start was recorded. */
function runnerOf(row: ExecutionRecord | null, claim: ClaimRecord | null): Attribution | null {
	if (row === null) return null;
	const { actor, via } =
		row.generation === claim?.generation ? claim : (row.started ?? { actor: null, via: null });
	return { actor, via, agent: row.agent, session: row.session };
}

/**
 * The `id`s in the frontmatter of the issue's evidence files, read under the lock, so a file a person named otherwise
 * still holds its number.
 */
async function frontmatterIds(
	ports: EvidencePorts,
	project: ProjectDetail,
	issueId: string,
	names: readonly string[],
): Promise<(string | null)[]> {
	const prefix = `${issueId.toLowerCase()}-ev`;
	const ids: (string | null)[] = [];
	for (const name of names) {
		if (!name.toLowerCase().startsWith(prefix)) continue;
		const read = await ports.content.readEvidenceFile(project.path, name);
		if (read.kind !== "read" || !read.source.ok) continue;
		const id = read.source.data.id;
		ids.push(typeof id === "string" ? id : null);
	}
	return ids;
}

/** ADR 0026's keys in the order ShipFR writes them. */
function newFields(record: {
	readonly uid: string;
	readonly id: string;
	readonly projectUid: string;
	readonly issueUid: string;
	readonly criteria: readonly { readonly id: string; readonly text_sha256: string }[];
	readonly planRevision: string | null;
	readonly outcome: EvidenceOutcome;
	readonly provenance: EvidenceProvenance;
	readonly source: string;
	readonly artifact: string | null;
	readonly execution: string | null;
	readonly commit: string | null;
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
		{
			key: "criteria",
			value: record.criteria.map((criterion) => ({
				id: criterion.id,
				text_sha256: criterion.text_sha256,
			})),
			quote: true,
		},
		{ key: "plan_revision", value: record.planRevision, quote: true },
		{ key: "outcome", value: record.outcome },
		{ key: "provenance", value: record.provenance },
		{ key: "source", value: record.source, quote: true },
		...(record.artifact === null ? [] : [{ key: "artifact", value: record.artifact, quote: true }]),
		...(record.execution === null
			? []
			: [{ key: "execution", value: record.execution, quote: true }]),
		...(record.commit === null ? [] : [{ key: "commit", value: record.commit, quote: true }]),
		{ key: "actor", value: author.actor, quote: true },
		...(author.agent === undefined ? [] : [{ key: "agent", value: author.agent, quote: true }]),
		{ key: "via", value: author.via, quote: true },
		...(author.session === undefined
			? []
			: [{ key: "session", value: author.session, quote: true }]),
		{ key: "created_at", value: record.createdAt, quote: true },
	];
}

/** The criteria as `AC-<n>`, from `AC-1`, `ac-01` or `1`; each once, in number order, 1 to `EVIDENCE_CRITERIA_MAX`. */
function parseCriteria(given: unknown): Outcome<string[]> {
	if (!Array.isArray(given) || given.length === 0) {
		return failure("invalid_input", "Name the acceptance criteria the evidence covers.", {
			hint: "Pass --ac AC-1,AC-4.",
			details: { field: "criteria" },
		});
	}
	const numbers = new Set<number>();
	for (const entry of given) {
		const match = typeof entry === "string" ? CRITERION.exec(entry.trim()) : null;
		if (match === null) {
			return failure(
				"invalid_input",
				`${JSON.stringify(entry)} is not an acceptance criterion: give AC-<n> or <n>. Evidence covers acceptance criteria only.`,
				{ details: { field: "criteria", value: entry } },
			);
		}
		numbers.add(Number(match[1]));
	}
	if (numbers.size > EVIDENCE_CRITERIA_MAX) {
		return failure(
			"invalid_input",
			`One record covers at most ${EVIDENCE_CRITERIA_MAX} criteria; ${numbers.size} were named.`,
			{ details: { field: "criteria", count: numbers.size, max: EVIDENCE_CRITERIA_MAX } },
		);
	}
	return success([...numbers].sort((a, b) => a - b).map((n) => `AC-${n}`));
}

function parseOutcome(given: unknown): Outcome<EvidenceOutcome> {
	return given === "passed" || given === "failed"
		? success(given)
		: failure("invalid_input", "Evidence passed or failed.", {
				hint: "Pass --passed or --failed.",
				details: { field: "outcome" },
			});
}

/** What produced it: one line, at most `EVIDENCE_SOURCE_MAX` bytes. */
function parseSource(given: unknown): Outcome<string> {
	const text = typeof given === "string" ? given.trim() : "";
	if (text === "") {
		return failure("invalid_input", "Name what produced the evidence: give a source.", {
			hint: 'Pass --source "pnpm test", a CI run, or what you looked at.',
			details: { field: "source" },
		});
	}
	if (!isSingleLine(text)) {
		return failure("invalid_input", "The source is one line; put the rest in the body.", {
			details: { field: "source" },
		});
	}
	const bytes = encoder.encode(text).length;
	if (bytes > EVIDENCE_SOURCE_MAX) {
		return failure(
			"invalid_input",
			`The source is ${bytes} bytes; a source holds at most ${EVIDENCE_SOURCE_MAX} bytes.`,
			{ details: { field: "source", bytes, max_bytes: EVIDENCE_SOURCE_MAX } },
		);
	}
	return success(text);
}

function parseArtifact(given: unknown): Outcome<string | null> {
	if (given === undefined || given === null) return success(null);
	if (typeof given === "string" && isArtifact(given.trim())) return success(given.trim());
	return failure(
		"invalid_input",
		`${JSON.stringify(given)} is not an artifact: give a path relative to the project root, or an http or https URL.`,
		{ details: { field: "artifact" } },
	);
}

function parseCommit(given: unknown): Outcome<string | null> {
	if (given === undefined || given === null) return success(null);
	if (typeof given === "string" && COMMIT.test(given.trim())) {
		return success(given.trim().toLowerCase());
	}
	return failure("invalid_input", "A commit is 7 to 64 hex digits.", {
		details: { field: "commit" },
	});
}

/**
 * The body as written: line endings as `\n`, blank lines at both ends trimmed, a final newline; empty when none is
 * given. More than `EVIDENCE_BODY_MAX` bytes is refused.
 */
function parseBody(given: unknown): Outcome<string> {
	if (given === undefined || given === null) return success("");
	if (typeof given !== "string") {
		return failure("invalid_input", "The evidence's body is a string.", {
			details: { field: "body" },
		});
	}
	const text = trimBlankLines(given.replace(/\r\n?/g, "\n"));
	if (text.trim() === "") return success("");
	const bytes = encoder.encode(text).length;
	if (bytes > EVIDENCE_BODY_MAX) {
		return failure(
			"invalid_input",
			`The body is ${bytes} bytes; evidence holds at most ${EVIDENCE_BODY_MAX} bytes.`,
			{
				hint: "Point --artifact at the full output, and keep the gist in the body.",
				details: { field: "body", bytes, max_bytes: EVIDENCE_BODY_MAX },
			},
		);
	}
	return success(`${text}\n`);
}

function parseAuthor(author: AddEvidenceInput["author"] | undefined): Outcome<Author> {
	const bad = (field: string, expected: string): Outcome<Author> =>
		failure("invalid_input", `The evidence's author has no valid ${field}: ${expected}.`, {
			details: { field: `author.${field}` },
		});
	if (author === undefined || author === null || typeof author !== "object") {
		return failure("invalid_input", "Evidence needs who records it.", {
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
