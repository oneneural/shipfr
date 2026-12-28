import {
	type ClaimHolder,
	CONTEXT_BUDGET_DEFAULT,
	CONTEXT_BUDGET_MAX,
	CONTEXT_BUDGET_MIN,
	CONTEXT_COMMENT_LIMIT,
	CONTEXT_FORMATS,
	CONTEXT_INSTRUCTIONS_FILE,
	CONTEXT_PREREQUISITE_HANDOFF_BYTES,
	CONTEXT_REQUEST_LIMIT,
	CONTEXT_ROW_LIMIT,
	type ContextCompletionSection,
	type ContextCriteriaList,
	type ContextDocument,
	type ContextFormat,
	type ContextGitLink,
	type ContextHandoffSection,
	type ContextIssueSection,
	type ContextMove,
	type ContextOmission,
	type ContextPrerequisite,
	type ContextRequest,
	type ContextSections,
	type ContextSource,
	type CriteriaList,
	type CriterionEvidence,
	type CrossProjectEntry,
	type Diagnostic,
	type EpicLink,
	EVIDENCE_FOLDER,
	type GitLinkView,
	type IssueContext,
	type IssueContextInput,
	type MoveReason,
	type Outcome,
	type ProjectDetail,
	type RequestView,
	type WorkflowDefinition,
	type WorkflowState,
} from "@shipfr/contracts";
import {
	type ContextInstructionsPart,
	type ContextPackParts,
	type ContextRow,
	type ContextTextOutcome,
	capText,
	contextText,
	entrySource,
	renderContextPack,
	revisionOf,
} from "@shipfr/markdown";
import { claimTime, shownClaim } from "./claims.ts";
import { commentViewOf, loadIssueComments } from "./comments.ts";
import { type CompletionFiles, loadCompletionFiles } from "./completion-gates.ts";
import {
	crossShown,
	type LinkedSet,
	loadNamed,
	resolveCrossPrerequisite,
} from "./cross-projects.ts";
import { findDocument } from "./docs.ts";
import { epicLinkOf, readEpicsForLinks } from "./epics.ts";
import { loadEvidenceOf } from "./evidence.ts";
import { overlapsNow } from "./execution-overlap.ts";
import { liveExecutionOf } from "./execution-reads.ts";
import {
	type ExecutionFile,
	type Liveness,
	latestWorkspace,
	loadAttempts,
	namesIssue,
	splitExecutionId,
	summarize,
} from "./executions.ts";
import { type GitLinkCheck, issueGitLinksOf } from "./git-link-checks.ts";
import { gitLinkTarget } from "./git-links.ts";
import { fileNameId } from "./issue-ids.ts";
import { type IssueLookup, lookupIssues } from "./issue-lookup.ts";
import { type IssueFile, viewIssue } from "./issue-view.ts";
import { findIssue, loadProjectIssues, parseIssueRef } from "./issues.ts";
import { documentBytes } from "./limits.ts";
import { missingReviewsOf, missingWarnings } from "./missing-reviews.ts";
import { moveReasons } from "./move.ts";
import { failure, success } from "./outcome.ts";
import type {
	ClaimRead,
	ClaimReader,
	Clock,
	ContentReader,
	RegistryReader,
	ReviewSeals,
	SearchIndex,
} from "./ports.ts";
import { issuesByUid, resolvePrerequisite } from "./prerequisites.ts";
import { DESCRIPTOR_FILE } from "./project-view.ts";
import { askingOf, currentRequests, issueRequestsOf, requestsSince } from "./requests.ts";
import { issueReviewsOf, loadIssueReviews, NO_REVIEWS } from "./reviews.ts";
import { redactValue } from "./secrets.ts";
import { submitTarget } from "./submit.ts";
import { type ProjectWorkflow, readWorkflow, statesOf } from "./workflow.ts";

interface ContextPorts {
	readonly content: ContentReader;
	/** To tell a verified reopen, which makes earlier evidence stale (ADR 0026). */
	readonly seals: ReviewSeals;
	/** Whether a decision given here whose file is missing is named: not off the home branch (ADR 0008). */
	readonly nameMissing: boolean;
	readonly index: Pick<SearchIndex, "issueLinks" | "documentLinks" | "open">;
	readonly claims: { readonly reader: ClaimReader; readonly clock: Clock };
	/** Local Git, to check the issue's Git links as `issue show` does (ADR 0028). */
	readonly check: Pick<GitLinkCheck, "git">;
	/** Where other projects are, for cross-project prerequisites (ADR 0013); read only when an entry names one. */
	readonly registry?: RegistryReader;
	/** ShipFR's live credentials (ADR 0033): masked in a pack to share, with the secret patterns. */
	readonly credentials?: readonly string[];
}

/**
 * The context pack (ADR 0015): one issue, the project's instructions file, its criteria, its completion policy, its last
 * handoff, its prerequisites, its linked documents and its Git links, each named by its source, within a byte budget. A read: it writes no project file, reads the
 * runtime store read-only, and reads only the files it names. A prerequisite's UID, or an issue whose file name doesn't
 * carry its ID, is found through the lookup (SHIP-300.3): the search index's rows stand in for the issue files whose
 * stamps it still holds, so only the files that changed are read, and those rows are then brought up to date (the
 * only write, and only to the index).
 */
export async function issueContext(
	ports: ContextPorts,
	project: ProjectDetail,
	input: Omit<IssueContextInput, "scope">,
): Promise<Outcome<IssueContext>> {
	const held: { lookup: IssueLookup | null } = { lookup: null };
	try {
		return await packIssue(ports, project, input, held);
	} finally {
		await held.lookup?.repair();
	}
}

async function packIssue(
	{ content, index, claims, seals, nameMissing, check, registry, credentials }: ContextPorts,
	project: ProjectDetail,
	input: Omit<IssueContextInput, "scope">,
	held: { lookup: IssueLookup | null },
): Promise<Outcome<IssueContext>> {
	const asked = checkInput(input);
	if (!asked.ok) return asked;
	const { budget, format } = asked.value;
	const share = input.share !== undefined;
	// A pack to share (SHIP-419) is masked before it is rendered, so the budget never cuts through a secret and shows a
	// part of it, and again as answered, for the values the pack was rendered from.
	const shareable = <T>(value: T): T => (share ? redactValue(value, credentials) : value);
	const wanted = parseIssueRef(input.ref);
	if (!wanted.ok) return wanted;
	if (project.state === "missing") {
		const loaded = await loadProjectIssues(content, project);
		if (!loaded.ok) return loaded;
	}
	const workflow = await readWorkflow(content, project);
	const states = statesOf(workflow);
	const slugs = workflow.definition === null ? null : states.map((state) => state.slug);

	// Every issue file through the lookup, listed once and only when needed.
	const lookupAll = async (): Promise<Outcome<IssueLookup>> => {
		if (held.lookup !== null) return success(held.lookup);
		const found = await lookupIssues({ content, index, clock: claims.clock }, project, workflow);
		if (!found.ok) return found;
		held.lookup = found.value;
		return success(found.value);
	};

	// The issue: by the files whose name starts with its ID, else through the lookup.
	let issue: IssueFile | null = null;
	if (wanted.value.kind === "id") {
		const id = wanted.value.id;
		const folder = await content.listIssueFiles(project.path);
		if (folder.kind === "read") {
			const named = folder.names.filter((name) => fileNameId(name) === id);
			const files: IssueFile[] = [];
			for (const name of named) {
				const read = await content.readIssueFile(project.path, name);
				if (read.kind !== "missing") files.push(viewIssue(name, read, project.uid, slugs));
			}
			const found = findIssue(files, wanted.value, project);
			if (found.ok) issue = found.value;
			else if (found.error.code !== "not_found.issue") return found;
		}
	}
	if (issue === null) {
		const lookup = await lookupAll();
		if (!lookup.ok) return lookup;
		const named = findIssue(lookup.value.files, wanted.value, project);
		if (!named.ok) return named;
		const completed = await lookup.value.complete([named.value.name]);
		if (!completed.ok) return completed;
		const found = findIssue(completed.value, wanted.value, project);
		if (!found.ok) return found;
		issue = found.value;
	}
	const { detail } = issue;
	const ref = detail.id ?? detail.uid ?? detail.file;

	// The live claim, and whether it is the caller's: one read-only read of the runtime store.
	const read: ClaimRead | null =
		detail.uid === null
			? null
			: await claims.reader.readClaim(
					{ projectUid: project.uid, issueUid: detail.uid },
					input.holder?.token,
				);
	const now = claims.clock.now();
	const shown = read === null ? { claim: null, warnings: [] } : shownClaim(read, now);
	const holds =
		read !== null && read.kind === "read" && read.holds === true && shown.claim !== null;
	const warnings: Diagnostic[] = [...shown.warnings];

	// Prerequisites: each entry by its UID, in list order, at most the row limit. The files within the limit are read;
	// the others stand in with the values the completion policy reads (their UIDs and statuses).
	const entries = detail.blocked_by;
	let prerequisiteFiles: readonly IssueFile[] = [];
	if (entries.length > 0) {
		const lookup = await lookupAll();
		if (!lookup.ok) return lookup;
		const byUid = issuesByUid(lookup.value.files);
		const names = entries
			.slice(0, CONTEXT_ROW_LIMIT)
			.flatMap((entry) => byUid.get(entry.toLowerCase())?.name ?? []);
		const completed = await lookup.value.complete(names);
		if (!completed.ok) return completed;
		prerequisiteFiles = completed.value;
	}

	// Its epic (ADR 0031), linked as `issue show` links it; the epic files are read only for an issue in one. A folder
	// that can't be read leaves the link unresolved, with a warning, never a failed pack.
	let epic: EpicLink | null = null;
	if (detail.epic_uid != null) {
		const epics = await readEpicsForLinks(content, project);
		warnings.push(...epics.warnings);
		epic = epicLinkOf(epics.files, detail.epic_uid);
	}
	const state = states.find((s) => s.slug === detail.status) ?? null;
	const issueSource: ContextSource = {
		kind: "issue",
		path: detail.file,
		uid: detail.uid,
		revision: detail.revision,
		included: "whole",
	};
	const issueSection: ContextIssueSection = {
		source: issueSource,
		id: detail.id,
		uid: detail.uid,
		title: detail.title,
		status: detail.status,
		status_label: state?.label ?? null,
		category: state?.category ?? null,
		priority: detail.priority,
		assignee: detail.assignee,
		delegate: detail.delegate,
		...(epic === null ? {} : { epic }),
		labels: detail.labels,
		estimate: detail.estimate,
		due: detail.due,
		blocked: detail.blocked,
		block: detail.blocked
			? {
					type: detail.blocked_type,
					reason: detail.blocked_reason,
					owner: detail.blocked_owner,
					next_action: detail.blocked_next_action,
				}
			: null,
		claim:
			shown.claim === null
				? null
				: {
						yours: holds,
						agent: shown.claim.agent,
						actor: shown.claim.actor,
						via: shown.claim.via,
						generation: shown.claim.generation,
						expires_at: shown.claim.expires_at,
					},
		claims_known: read === null || read.kind === "read",
		plan_revision: detail.plan?.revision ?? null,
	};
	// The issue's current Git links (ADR 0028), checked in local Git and worded as `issue show` words them, from the
	// project folder and the bound checkouts, never the caller's folder, so the pack stays the same from anywhere; links
	// that can't be read are a warning, never a failed pack.
	const gitLinks = await issueGitLinksOf(
		content,
		{ git: check.git, folder: project.path },
		project,
		detail,
	);
	if (!gitLinks.ok) {
		warnings.push({
			code: "git_links.unreadable",
			severity: "warning",
			message: gitLinks.error.message,
		});
	}
	const currentLinks = gitLinks.ok ? gitLinks.value.current : [];
	// Each acceptance criterion's evidence (ADR 0026), each record's commit beside the newest link's (ADR 0028);
	// evidence that can't be read is a warning, never a failed pack.
	const reviewReads = { content, seals, runtime: claims.reader };
	const planRevision = detail.plan?.revision ?? null;
	const reviews = await loadIssueReviews(reviewReads, project.path, project, detail);
	const evidence = await loadEvidenceOf(
		reviewReads,
		project,
		detail,
		planRevision,
		reviews.ok ? reviews.value : NO_REVIEWS,
		currentLinks,
	);
	// Decisions given here whose files are missing or altered (ADR 0026), while they still matter.
	if (nameMissing && reviews.ok && detail.id !== null) {
		warnings.push(
			...missingWarnings(
				missingReviewsOf(
					reviews.value,
					{ revision: planRevision, state: issueReviewsOf(reviews.value, planRevision).state },
					evidence.ok ? evidence.value : null,
					detail.id,
				),
			),
		);
	}
	if (!evidence.ok) {
		warnings.push({
			code: "evidence.unreadable",
			severity: "warning",
			message: evidence.error.message,
		});
	}
	const criteria = {
		source: { ...issueSource },
		acceptance_criteria: listOf(
			detail.criteria?.acceptance_criteria,
			evidence.ok ? evidence.value.criteria : null,
		),
		definition_of_done: listOf(detail.criteria?.definition_of_done),
		checked_is_self_reported: true as const,
	};
	// ADR 0026's gates read the issue's reviews and evidence: only when the workflow requires one of them somewhere.
	const gated =
		workflow.definition?.states.some((state) =>
			state.requires.some(
				(gate) => gate === "plan_approval" || gate === "evidence" || gate === "observed_evidence",
			),
		) ?? false;
	let completionFiles: CompletionFiles | "unreadable" | undefined;
	if (gated) {
		const loaded = await loadCompletionFiles(reviewReads, project, detail);
		if (loaded.ok) completionFiles = loaded.value;
		else {
			completionFiles = "unreadable";
			const code =
				loaded.error.details?.folder === EVIDENCE_FOLDER
					? ("evidence.unreadable" as const)
					: ("reviews.unreadable" as const);
			// The evidence folder's failure is already a warning above: said once.
			if (!warnings.some((warning) => warning.code === code)) {
				warnings.push({
					code,
					severity: "warning",
					message: `${loaded.error.message} The completion policy leaves the plan and evidence gates unjudged.`,
				});
			}
		}
	}
	const linked = await loadNamed(
		{ content, registry },
		project,
		detail.cross_project_blocked_by ?? [],
	);
	const completion = completionOf(workflow, detail.status, {
		blockedBy: detail.blocked_by,
		crossBlockedBy: detail.cross_project_blocked_by ?? [],
		linked,
		body: detail.body ?? "",
		holds,
		files: prerequisiteFiles,
		shown: ref,
		...(completionFiles === undefined ? {} : { completion: completionFiles }),
	});

	// The issue's requests to people (ADR 0029): pending, and resolved since the live execution started (all of them
	// when none runs). A folder that can't be read is a warning, never a failed pack.
	const requestViews =
		detail.uid === null
			? success([])
			: await issueRequestsOf({ content, seals }, project, { uid: detail.uid, id: detail.id });
	if (!requestViews.ok) {
		warnings.push({
			code: "requests.unreadable",
			severity: "warning",
			message: requestViews.error.message,
		});
	}
	const requests = requestsPart(
		currentRequests(
			requestViews.ok ? requestViews.value : [],
			requestsSince(liveStartOf(read), executionStartsOf(read)),
		),
		ref,
	);

	// The last handoff: this issue's latest execution that has one.
	const asking = askingOf(requestViews.ok ? requestViews.value : []);
	const liveness = livenessFrom(read, now, asking);
	// An attempt that runs here and whose file is gone or altered (ADR 0014): its reports aren't in the pack.
	const live =
		read === null
			? null
			: await liveExecutionOf(
					content,
					project,
					detail.id,
					read,
					shown.claim,
					now,
					asking,
					nameMissing,
				);
	warnings.push(...(live?.warnings ?? []).filter(({ code }) => code === "execution.missing"));
	const handoff =
		detail.uid === null || detail.id === null
			? null
			: await lastHandoff(content, claims, project, detail.id, detail.uid, liveness, true);
	if (handoff !== null && !handoff.ok) return handoff;

	// The issue's latest comments (ADR 0021): only its comment files, the latest that can be read.
	const commentFiles = await loadIssueComments(content, project.path, project, detail);
	if (!commentFiles.ok) return commentFiles;
	const readable = commentFiles.value.filter((file) => file.body !== null);
	const comments: ContextPackParts["comments"] =
		commentFiles.value.length === 0
			? null
			: {
					rows: readable.slice(-CONTEXT_COMMENT_LIMIT).map((file) => {
						const view = commentViewOf(file, commentFiles.value);
						return {
							source: {
								kind: "comment",
								path: file.file,
								uid: file.uid,
								revision: file.revision,
								included: "whole",
							},
							id: view.id,
							actor: view.actor,
							agent: view.agent,
							via: view.via,
							created_at: view.created_at,
							text: contextText(file.body ?? ""),
						};
					}),
					more: Math.max(0, readable.length - CONTEXT_COMMENT_LIMIT),
					readWith: `issue_comments ${ref}`,
					unreadable: commentFiles.value
						.filter((file) => file.body === null)
						.map((file) => ({
							section: "comments",
							ref: commentViewOf(file, commentFiles.value).id,
							reason: "unreadable",
							detail: file.diagnostics[0]?.code ?? null,
							bytes: null,
							cut: null,
							read_with: `issue_comments ${ref}`,
						})),
				};

	const prerequisites: ContextRow<{ readonly prerequisite: ContextPrerequisite }>[] = [];
	const byUid = issuesByUid(prerequisiteFiles);
	for (const entry of entries.slice(0, CONTEXT_ROW_LIMIT)) {
		const judged = resolvePrerequisite(entry, byUid, states);
		const file = judged.file;
		if (file === null || file.detail.body === null) {
			prerequisites.push({
				kind: "omitted",
				omission: {
					section: "prerequisites",
					ref: file?.detail.id ?? entry,
					reason: "unreadable",
					detail: file === null ? "missing" : (file.detail.diagnostics[0]?.code ?? "unreadable"),
					bytes: null,
					cut: null,
					read_with: file === null ? null : `issue_show ${file.detail.id ?? entry}`,
				},
			});
			continue;
		}
		const its = states.find((s) => s.slug === file.detail.status) ?? null;
		const theirs =
			file.detail.id === null || file.detail.uid === null
				? null
				: await lastHandoff(content, claims, project, file.detail.id, file.detail.uid, null, false);
		if (theirs !== null && !theirs.ok) return theirs;
		const summary = theirs?.value ?? null;
		prerequisites.push({
			kind: "row",
			prerequisite: {
				source: {
					kind: "issue",
					path: file.detail.file,
					uid: file.detail.uid,
					revision: file.detail.revision,
					included: "whole",
				},
				id: file.detail.id,
				uid: file.detail.uid ?? entry,
				title: file.detail.title,
				status: file.detail.status,
				status_label: its?.label ?? null,
				category: its?.category ?? null,
				done: judged.done,
				last_handoff:
					summary === null
						? null
						: (() => {
								const capped = capText(summary.summary, CONTEXT_PREREQUISITE_HANDOFF_BYTES);
								return {
									source: { ...summary.section.source, included: capped.cut ? "cut" : "whole" },
									execution: summary.section.execution,
									entry: summary.section.entry,
									summary: capped.text,
									cut: capped.cut,
								};
							})(),
			},
		});
	}
	// Another project's prerequisites (ADR 0013) after this project's, each project read once, within the same limit.
	const crossEntries = (detail.cross_project_blocked_by ?? []).slice(
		0,
		Math.max(0, CONTEXT_ROW_LIMIT - entries.length),
	);
	for (const judged of crossEntries.map((entry) => resolveCrossPrerequisite(entry, linked))) {
		const { file, linked: other } = judged;
		const shownAs = crossShown(judged);
		const where = {
			project_uid: judged.entry.project_uid,
			project_key: other?.kind === "read" ? other.project.key : null,
			disclosure: judged.disclosure,
		};
		if (file === null || file.detail.body === null || other?.kind !== "read") {
			prerequisites.push({
				kind: "omitted",
				omission: {
					section: "prerequisites",
					ref: shownAs,
					reason: "unreadable",
					detail: judged.disclosure ?? file?.detail.diagnostics[0]?.code ?? "unreadable",
					bytes: null,
					cut: null,
					read_with: file === null ? null : `issue_show ${shownAs}`,
				},
			});
			continue;
		}
		const its = other.states.find((s) => s.slug === file.detail.status) ?? null;
		const theirs =
			file.detail.id === null || file.detail.uid === null
				? null
				: await lastHandoff(
						content,
						claims,
						other.project,
						file.detail.id,
						file.detail.uid,
						null,
						false,
					);
		const summary = theirs?.ok === true ? theirs.value : null;
		prerequisites.push({
			kind: "row",
			prerequisite: {
				source: {
					kind: "issue",
					path: file.detail.file,
					uid: file.detail.uid,
					revision: file.detail.revision,
					included: "whole",
				},
				...where,
				id: file.detail.id,
				uid: file.detail.uid ?? judged.entry.issue_uid,
				title: file.detail.title,
				status: file.detail.status,
				status_label: its?.label ?? null,
				category: its?.category ?? null,
				done: judged.done,
				last_handoff:
					summary === null
						? null
						: (() => {
								const capped = capText(summary.summary, CONTEXT_PREREQUISITE_HANDOFF_BYTES);
								return {
									source: { ...summary.section.source, included: capped.cut ? "cut" : "whole" },
									execution: summary.section.execution,
									entry: summary.section.entry,
									summary: capped.text,
									cut: capped.cut,
								};
							})(),
			},
		});
	}
	const allEntries = entries.length + (detail.cross_project_blocked_by?.length ?? 0);
	if (allEntries > CONTEXT_ROW_LIMIT) {
		prerequisites.push({
			kind: "omitted",
			omission: limitOf("prerequisites", allEntries, ref),
		});
	}

	// Linked documents, in list order: each found and read as `doc show` does, or left out with why.
	const links = detail.documents;
	const documents: ContextRow<{
		readonly document: ContextDocument;
		readonly part: { readonly text: string; readonly readWith: string };
	}>[] = [];
	for (const entry of links.slice(0, CONTEXT_ROW_LIMIT)) {
		const found = await findDocument(content, project, entry);
		if (found.kind === "found" && found.document.path === entry.normalize("NFC")) {
			const { document } = found;
			documents.push({
				kind: "row",
				document: {
					source: {
						kind: "document",
						path: document.path,
						uid: null,
						revision: document.revision,
						included: "whole",
					},
					path: document.path,
					mount: found.mount.key,
					title: document.title,
					text: null,
					cut: null,
				},
				part: { text: contextText(document.body), readWith: `doc_show ${document.path}` },
			});
			continue;
		}
		const reason = found.kind === "found" ? "missing" : found.reason;
		documents.push({
			kind: "omitted",
			omission: {
				section: "documents",
				ref: entry,
				reason:
					reason === "too_large"
						? "too_large"
						: reason === "not_markdown"
							? "unreadable"
							: "unresolved",
				detail: reason === "too_large" ? null : reason,
				bytes: null,
				cut: null,
				read_with: null,
			},
		});
	}
	if (links.length > CONTEXT_ROW_LIMIT) {
		documents.push({ kind: "omitted", omission: limitOf("documents", links.length, ref) });
	}

	// The project's repositories (ADR 0016), from its descriptor and this machine's bindings; none, no section.
	const bound = project.repositories ?? [];
	const repositories: ContextPackParts["repositories"] =
		bound.length === 0
			? null
			: {
					source: {
						kind: "descriptor",
						path: DESCRIPTOR_FILE,
						uid: project.uid,
						revision: project.descriptor.revision,
						included: "whole",
					},
					rows: bound.slice(0, CONTEXT_ROW_LIMIT).map((repository) => ({
						key: repository.key,
						remote: repository.remote,
						path_base: repository.path_base,
						local_path: repository.local === null ? null : share ? "" : repository.local.path,
					})),
					more: Math.max(0, bound.length - CONTEXT_ROW_LIMIT),
				};

	// The issue's current Git links (ADR 0028), newest first; none, no section.
	const linkRows = [...currentLinks].reverse().flatMap((view) => {
		const row = contextGitLinkOf(view);
		return row === null ? [] : [row];
	});
	const gitLinkPart: ContextPackParts["gitLinks"] =
		linkRows.length === 0
			? null
			: {
					rows: linkRows.slice(0, CONTEXT_ROW_LIMIT),
					more: Math.max(0, linkRows.length - CONTEXT_ROW_LIMIT),
					readWith: `issue_links ${ref}`,
				};

	// The project's instructions file (SHIP-314.2): `AGENTS.md` in the project root, read as a document is.
	// A page on another machine can't read it any other way, so its pack only says it is there (ADR 0020, SHIP-419).
	const root = await readInstructions(content, project);
	const instructions: ContextInstructionsPart =
		input.share === "network" && root.kind !== "absent"
			? { kind: "refused", path: CONTEXT_INSTRUCTIONS_FILE, reason: "not_shared", detail: null }
			: root;

	const parts: ContextPackParts = shareable({
		ref,
		title: detail.title,
		project: { key: project.key, uid: project.uid },
		budget,
		issue: issueSection,
		body: { text: contextText(detail.body ?? ""), readWith: `issue_show ${ref}` },
		instructions,
		criteria,
		completion,
		handoff: handoff === null || handoff.value === null ? null : handoff.value,
		requests,
		comments,
		prerequisites,
		documents,
		repositories,
		gitLinks: gitLinkPart,
	});
	const pack = renderContextPack(parts);
	if (!pack.ok) {
		return failure(
			"context.budget_too_small",
			`The issue's facts, criteria and completion policy alone take ${pack.requiredBytes} bytes, more than the budget of ${budget}.`,
			{
				hint: `Ask for at least ${pack.requiredBytes} bytes: --budget ${pack.requiredBytes} (budget_bytes over MCP).`,
				details: { required_bytes: pack.requiredBytes, budget_bytes: budget },
			},
		);
	}

	// Every file the pack read, in the order of the parts, and what of it is in.
	const sources: ContextSource[] = [{ ...issueSource, included: includedOf(pack.body) }];
	if (instructions.kind === "read") {
		sources.push({ ...instructions.source, included: includedOf(pack.instructions) });
	}
	sources.push(completion.source);
	if (parts.handoff !== null) {
		sources.push({ ...parts.handoff.section.source, included: includedOf(pack.handoff) });
	}
	requests?.rows.forEach((request, i) => {
		sources.push({ ...request.source, included: pack.requests[i] === true ? "whole" : "omitted" });
	});
	comments?.rows.forEach((comment, i) => {
		sources.push({ ...comment.source, included: pack.comments[i] === true ? "whole" : "omitted" });
	});
	prerequisites.forEach((entry, i) => {
		if (entry.kind !== "row") return;
		const isIn = pack.prerequisites[i] === true;
		const { prerequisite } = entry;
		sources.push({ ...prerequisite.source, included: isIn ? "whole" : "omitted" });
		const theirs = prerequisite.last_handoff;
		if (theirs !== null) {
			sources.push({ ...theirs.source, included: isIn ? theirs.source.included : "omitted" });
		}
	});
	documents.forEach((entry, i) => {
		if (entry.kind !== "row") return;
		const outcome = pack.documents[i];
		const included = outcome === undefined || !outcome.row ? "omitted" : includedOf(outcome.text);
		sources.push({ ...entry.document.source, included });
	});
	if (repositories !== null) {
		sources.push({ ...repositories.source, included: pack.repositories ? "whole" : "omitted" });
	}
	gitLinkPart?.rows.forEach((link, i) => {
		sources.push({ ...link.source, included: pack.gitLinks[i] === true ? "whole" : "omitted" });
	});

	// A request in the pack whose file changed since it was resolved (ADR 0029): said as a warning too.
	requests?.rows.forEach((request, i) => {
		if (pack.requests[i] !== true || request.resolution?.request_changed !== true) return;
		const what = request.resolution.outcome;
		warnings.push({
			code: "request.changed_since_answer",
			severity: "warning",
			message: `${request.id} changed since it was ${what}: its title, options and text are what the file says today, not what ${what === "answered" ? "the answer was given to" : "was withdrawn"}.`,
		});
	});

	if (pack.omitted.length > 0) {
		warnings.push({
			code: "context.omitted",
			severity: "warning",
			message: `The pack left out ${pack.omitted.length} ${pack.omitted.length === 1 ? "part" : "parts"}, each listed in omitted with its reason and the tool that reads it.`,
		});
	}

	const head = {
		project: { uid: project.uid, key: project.key, name: project.name, path: project.path },
		issue: { id: detail.id, uid: detail.uid },
		format,
		budget_bytes: budget,
		bytes: pack.bytes,
		estimated_tokens: Math.ceil(pack.bytes / 4),
		token_estimate: "bytes/4" as const,
		pack_revision: pack.packRevision,
		sources,
		omitted: pack.omitted,
		instructions: {
			path: CONTEXT_INSTRUCTIONS_FILE,
			state: pack.instructionsState ?? "absent",
		},
		...(share ? { shared: { title: detail.title } } : {}),
	};
	if (format === "markdown") {
		return success(shareable({ ...head, markdown: pack.markdown }), shareable(warnings));
	}

	const sections: ContextSections = {
		issue: {
			...issueSection,
			source: sources[0] as ContextSource,
			...textFields(pack.body),
		},
		...(instructions.kind === "read" && isIn(pack.instructions)
			? {
					instructions: {
						source: { ...instructions.source, included: includedOf(pack.instructions) },
						label: "project_configuration" as const,
						text: pack.instructions.text,
						cut: pack.instructions.state === "cut" ? pack.instructions.cut : null,
					},
				}
			: {}),
		criteria,
		completion,
		handoff:
			parts.handoff === null || !isIn(pack.handoff)
				? null
				: {
						...parts.handoff.section,
						source: { ...parts.handoff.section.source, included: includedOf(pack.handoff) },
						text: pack.handoff.text,
						cut: pack.handoff.state === "cut" ? pack.handoff.cut : null,
					},
		...(requests === null
			? {}
			: { requests: requests.rows.filter((_, i) => pack.requests[i] === true) }),
		...(comments === null
			? {}
			: { comments: comments.rows.filter((_, i) => pack.comments[i] === true) }),
		prerequisites: prerequisites.flatMap((entry, i) =>
			entry.kind === "row" && pack.prerequisites[i] === true ? [entry.prerequisite] : [],
		),
		documents: documents.flatMap((entry, i) => {
			const outcome = pack.documents[i];
			if (entry.kind !== "row" || outcome === undefined || !outcome.row) return [];
			const text = outcome.text;
			return [
				{
					...entry.document,
					source: { ...entry.document.source, included: includedOf(text) },
					text:
						text.state === "whole" || text.state === "cut"
							? text.text
							: text.state === "none"
								? ""
								: null,
					cut: text.state === "cut" ? text.cut : null,
				},
			];
		}),
		...(repositories !== null && pack.repositories ? { repositories: repositories.rows } : {}),
		...(pack.gitLinks.includes(true) && gitLinkPart != null
			? {
					git_links: gitLinkPart.rows
						.filter((_, i) => pack.gitLinks[i] === true)
						.map((link) => ({
							...link,
							source: { ...link.source, included: "whole" as const },
						})),
				}
			: {}),
	};
	return success(shareable({ ...head, sections }), shareable(warnings));
}

/**
 * The project's instructions file, `AGENTS.md` in the project root (SHIP-314.2), read as a one-file mount: a regular
 * file, or a link whose real path stays in the root, at most `limits.document_bytes` (never opened when larger), decoded
 * as UTF-8. None is `absent`, never an error; one that can't be used is `refused` with why. Nothing is written.
 */
async function readInstructions(
	content: ContentReader,
	project: ProjectDetail,
): Promise<ContextInstructionsPart> {
	const path = CONTEXT_INSTRUCTIONS_FILE;
	const absent: ContextInstructionsPart = { kind: "absent", path };
	const refused = (
		reason: "too_large" | "unreadable",
		detail: string | null,
	): ContextInstructionsPart => ({ kind: "refused", path, reason, detail });
	const held = await content.inspectMount(project.path, path);
	if (held.kind === "missing") return absent;
	if (held.kind === "outside_root") return refused("unreadable", "outside_root");
	if (held.kind === "folder") return refused("unreadable", "not_a_file");
	const located = await content.locateDocument(project.path, path, path, () => false);
	if (located.kind === "refused") {
		return located.reason === "missing" ? absent : refused("unreadable", located.reason);
	}
	const max = documentBytes(content);
	if (located.file.size > max) return refused("too_large", null);
	const read = await content.readDocument(project.path, path, located.file, max);
	if (read.kind === "refused") {
		if (read.reason === "missing") return absent;
		return read.reason === "too_large"
			? refused("too_large", null)
			: refused("unreadable", "outside_root");
	}
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true }).decode(read.bytes);
	} catch {
		return refused("unreadable", "not_utf8");
	}
	return {
		kind: "read",
		source: {
			kind: "instructions",
			path,
			uid: null,
			revision: revisionOf(read.bytes),
			included: "whole",
		},
		part: { text: contextText(text), readWith: null, file: path },
	};
}

function checkInput(
	input: Omit<IssueContextInput, "scope">,
): Outcome<{ readonly budget: number; readonly format: ContextFormat }> {
	const budget = input.budget_bytes ?? CONTEXT_BUDGET_DEFAULT;
	if (
		typeof budget !== "number" ||
		!Number.isSafeInteger(budget) ||
		budget < CONTEXT_BUDGET_MIN ||
		budget > CONTEXT_BUDGET_MAX
	) {
		return failure(
			"invalid_input",
			`The budget must be a whole number of bytes from ${CONTEXT_BUDGET_MIN} to ${CONTEXT_BUDGET_MAX}.`,
			{ details: { field: "budget_bytes", value: input.budget_bytes ?? null } },
		);
	}
	const format = input.format ?? "markdown";
	if (!(CONTEXT_FORMATS as readonly unknown[]).includes(format)) {
		return failure("invalid_input", "The format must be markdown or json.", {
			details: { field: "format", value: format },
		});
	}
	if (input.holder !== undefined && !isHolder(input.holder)) {
		return failure("invalid_input", "The holder must have a token, an actor and a via.", {
			details: { field: "holder" },
		});
	}
	return success({ budget, format });
}

function isHolder(holder: ClaimHolder): boolean {
	return typeof holder === "object" && holder !== null && typeof holder.token === "string";
}

function listOf(
	list: CriteriaList | undefined,
	evidence: readonly CriterionEvidence[] | null = null,
): ContextCriteriaList {
	if (list === undefined) return { checked: 0, total: 0, items: [] };
	const byId = new Map((evidence ?? []).map((one) => [one.id, one]));
	return {
		checked: list.checked,
		total: list.total,
		items: list.items.map(({ id, text, checked, removed }) => {
			const found = evidence === null || id === null ? undefined : byId.get(id);
			const item = { id, text, checked, removed };
			if (evidence === null || id === null) return item;
			const current = found?.current ?? null;
			return {
				...item,
				evidence: {
					current:
						current === null
							? null
							: {
									id: current.id,
									outcome: current.outcome,
									provenance: current.provenance,
									source: current.source,
									actor: current.actor,
									...(current.commit_check === undefined
										? {}
										: { commit_check: current.commit_check }),
								},
					stale: (found?.stale ?? []).map((one) => ({ id: one.id, reasons: one.reasons })),
				},
			};
		}),
	};
}

/** A current link as the pack shows it (ADR 0028): its newest record is its source. Null for one without a kind. */
function contextGitLinkOf(view: GitLinkView): ContextGitLink | null {
	if (view.kind === null) return null;
	return {
		source: {
			kind: "git_link",
			path: view.file,
			uid: view.uid,
			revision: view.revision,
			included: "whole",
		},
		id: view.id,
		kind: view.kind,
		target: gitLinkTarget(view),
		repository: view.repository,
		remote: view.remote,
		url: view.url,
		proof: view.proof ?? "not checked",
	};
}

function limitOf(
	section: "prerequisites" | "documents",
	count: number,
	ref: string,
): ContextOmission {
	return {
		section,
		ref,
		reason: "limit",
		detail: `${count - CONTEXT_ROW_LIMIT} more`,
		bytes: null,
		cut: null,
		read_with: `issue_show ${ref}`,
	};
}

function includedOf(outcome: ContextTextOutcome): ContextSource["included"] {
	switch (outcome.state) {
		case "whole":
		case "none":
			return "whole";
		case "cut":
			return "cut";
		case "omitted":
			return "omitted";
	}
}

function isIn(
	outcome: ContextTextOutcome,
): outcome is Extract<ContextTextOutcome, { state: "whole" | "cut" }> {
	return outcome.state === "whole" || outcome.state === "cut";
}

function textFields(outcome: ContextTextOutcome): Pick<ContextIssueSection, "body" | "cut"> {
	if (outcome.state === "omitted") return {};
	if (outcome.state === "none") return { body: "", cut: null };
	return { body: outcome.text, cut: outcome.state === "cut" ? outcome.cut : null };
}

/** The issue's executions' liveness, from the claim read already made (ADR 0014's states). */
function livenessFrom(
	read: ClaimRead | null,
	clock: Date,
	asking: ReadonlyMap<string, string>,
): Liveness {
	if (read === null || read.kind !== "read") return { kind: "unavailable" };
	const claims = new Map();
	const issueUid = read.executions[0]?.issueUid;
	if (read.record !== null && issueUid !== undefined) claims.set(issueUid, read.record);
	return {
		kind: "read",
		rows: new Map(read.executions.map((row) => [row.uid, row])),
		claims,
		time: claimTime(clock, read.highWater),
		epoch: { epoch: read.epoch, rotatedAt: null, reason: null, by: null },
		asking,
		appending: read.appending,
	};
}

/** When each of the issue's executions started, from the runtime store; none when claims can't be read. */
function executionStartsOf(read: ClaimRead | null): string[] {
	return read === null || read.kind !== "read" ? [] : read.executions.map((row) => row.startedAt);
}

/** When the live claim's execution started, from the runtime store; null when none runs or claims can't be read. */
function liveStartOf(read: ClaimRead | null): string | null {
	if (read === null || read.kind !== "read" || read.record === null) return null;
	const { generation } = read.record;
	return (
		read.executions.find((row) => row.endedAt === null && row.generation === generation)
			?.startedAt ?? null
	);
}

/**
 * The pack's requests (ADR 0029), newest first: the readable ones up to `CONTEXT_REQUEST_LIMIT`, and the files that
 * can't be used as left-out entries. Null when the issue has none, so the pack keeps its bytes.
 */
function requestsPart(
	views: readonly RequestView[],
	ref: string,
): NonNullable<ContextPackParts["requests"]> | null {
	if (views.length === 0) return null;
	const readWith = `request_list ${ref}`;
	const readable = views.filter((view) => view.valid && view.body !== null);
	return {
		rows: readable.slice(0, CONTEXT_REQUEST_LIMIT).map(contextRequestOf),
		more: Math.max(0, readable.length - CONTEXT_REQUEST_LIMIT),
		readWith,
		unreadable: views
			.filter((view) => !(view.valid && view.body !== null))
			.map((view) => ({
				section: "requests" as const,
				ref: view.id,
				reason: "unreadable" as const,
				detail: view.diagnostics[0]?.code ?? null,
				bytes: null,
				cut: null,
				read_with: `request_show ${view.id}`,
			})),
	};
}

function contextRequestOf(view: RequestView): ContextRequest {
	const resolution = view.resolution?.counts === true ? view.resolution : null;
	return {
		source: {
			kind: "request",
			path: view.file,
			uid: view.uid,
			revision: view.revision,
			included: "whole",
		},
		id: view.id,
		kind: view.kind,
		title: view.title,
		state: view.state,
		answer_by: view.answer_by ?? "person",
		to: view.to,
		execution: view.execution,
		options: view.options.map(({ key, label }) => ({ key, label })),
		actor: view.actor,
		agent: view.agent,
		via: view.via,
		created_at: view.created_at,
		text: contextText(view.body ?? ""),
		resolution:
			resolution === null || resolution.outcome === null
				? null
				: {
						outcome: resolution.outcome,
						option: resolution.option,
						option_label: resolution.option_label,
						request_changed: resolution.request_changed,
						actor: resolution.actor,
						via: resolution.via,
						created_at: resolution.created_at,
						text: contextText(resolution.body ?? ""),
					},
	};
}

/**
 * An issue's last Handoff entry, from its latest execution that has one (newest by start time, then number): the
 * section the pack shows, the entry's whole text and the summary before its first field. Null when none has one.
 */
async function lastHandoff(
	content: ContentReader,
	claims: { readonly reader: ClaimReader; readonly clock: Clock },
	project: ProjectDetail,
	issueId: string,
	issueUid: string,
	liveness: Liveness | null,
	whole: boolean,
): Promise<
	Outcome<{
		readonly section: ContextHandoffSection;
		readonly part: { readonly text: string; readonly readWith: string };
		readonly summary: string;
	} | null>
> {
	const loaded = await loadAttempts(content, project, liveness ?? { kind: "unavailable" }, {
		keep: namesIssue(issueId),
		issueUid,
	});
	if (!loaded.ok) return loaded;
	const files = loaded.value
		.filter((file) => file.issueUid === issueUid && file.body !== null)
		.sort(newestFirst);
	const file = files.find((candidate) =>
		(candidate.body?.entries ?? []).some((entry) => entry.kind === "Handoff"),
	);
	if (file === undefined) return success(null);
	const entry = (file.body?.entries ?? []).filter((e) => e.kind === "Handoff").at(-1);
	if (entry === undefined) return success(null);
	const id = file.id ?? file.name.replace(/\.md$/, "");
	const summary = liveness === null ? null : summarize(file, liveness, issueId);
	// `execution_show <issue>` shows the live execution, else the latest: name the execution when it is another one.
	const shownByIssue =
		files.find((candidate) => {
			const row = liveness === null ? null : summarize(candidate, liveness, issueId);
			return row !== null && (row.state === "running" || row.state === "waiting");
		}) ?? files[0];
	const readWith = `execution_show ${shownByIssue === file ? issueId : id}`;
	// A live attempt's overlaps with the project's other live attempts (ADR 0030): the claim read above holds only
	// this issue's rows, so the project's are read once more.
	const overlaps =
		summary === null || (summary.state !== "running" && summary.state !== "waiting")
			? []
			: (await overlapsNow(content, claims, project, summary)).overlaps;
	const text = whole ? contextText(entrySource(file.text ?? "", entry.line)) : "";
	return success({
		section: {
			source: {
				kind: "execution",
				path: file.file,
				uid: file.uid,
				revision: file.revision,
				included: "whole",
			},
			execution: id,
			entry: `Handoff ${entry.n ?? ""}`.trim(),
			state: summary?.state ?? "orphaned",
			// Who runs it, as every list says it: this computer's record when it has one (ADR 0014).
			agent: summary === null ? file.agent : summary.agent,
			actor: summary === null ? file.actor : summary.actor,
			via: file.via,
			runner: file.runner,
			workspace: latestWorkspace(file),
			overlaps,
			text: "",
			cut: null,
		},
		part: { text, readWith },
		summary: contextText(entry.text),
	});
}

/** Newest first: by start time, then by number, then by file. */
function newestFirst(a: ExecutionFile, b: ExecutionFile): number {
	const at = (b.startedAt ?? "").localeCompare(a.startedAt ?? "");
	if (at !== 0) return at;
	const na = splitExecutionId(a.id ?? "")?.n ?? 0;
	const nb = splitExecutionId(b.id ?? "")?.n ?? 0;
	return nb - na || b.file.localeCompare(a.file);
}

/** The completion policy (ADR 0015): the moves from the issue's state, where submit would go, and the route to done. */
function completionOf(
	workflow: ProjectWorkflow,
	status: string | null,
	subject: {
		readonly blockedBy: readonly string[];
		readonly crossBlockedBy: readonly CrossProjectEntry[];
		readonly linked: LinkedSet;
		readonly body: string;
		readonly holds: boolean;
		readonly files: readonly IssueFile[];
		readonly shown: string;
		/** The review and evidence files; `unreadable` when they couldn't be read, so ADR 0026's gates go unjudged. */
		readonly completion?: CompletionFiles | "unreadable";
	},
): ContextCompletionSection {
	const source: ContextSource =
		workflow.source === "preset"
			? {
					kind: "preset",
					path: workflow.setting ?? "simple",
					uid: null,
					revision: null,
					included: "whole",
				}
			: {
					kind: "workflow",
					path: workflow.file ?? ".shipfr/project.md",
					uid: null,
					revision: workflow.revision,
					included: "whole",
				};
	const definition = workflow.definition;
	const base = { source, workflow: definition?.name ?? null, valid: definition !== null };
	const current =
		definition === null ? undefined : definition.states.find((state) => state.slug === status);
	if (definition === null || current === undefined) {
		return {
			...base,
			state: status,
			state_label: null,
			category: null,
			submit: null,
			moves: [],
			done: null,
			route_to_done: null,
		};
	}
	const { states } = definition;
	const unreadable = subject.completion === "unreadable";
	const judge = (to: string): MoveReason[] => {
		const reasons = moveReasons(
			definition,
			current.slug,
			to,
			{ blockedBy: subject.blockedBy, crossBlockedBy: subject.crossBlockedBy, body: subject.body },
			{
				linked: subject.linked,
				holdsClaim: subject.holds,
				files: subject.files,
				shown: subject.shown,
				...(subject.completion === undefined || subject.completion === "unreadable"
					? {}
					: { completion: subject.completion }),
			},
		);
		// Without the files, ADR 0026's gates would be judged on none: their reasons aren't facts, so they are left out.
		return unreadable ? reasons.filter((reason) => !COMPLETION_GATES.has(reason.code)) : reasons;
	};
	/** The gates of `to` that couldn't be judged, as a section's `unjudged`: present only when there are some. */
	const unjudgedOf = (to: string): { unjudged?: string[] } => {
		if (!unreadable) return {};
		const gates = (states.find((state) => state.slug === to)?.requires ?? []).filter((gate) =>
			COMPLETION_GATES.has(gate),
		);
		return gates.length === 0 ? {} : { unjudged: gates };
	};
	const moves: ContextMove[] = nextOf(current, states).map((target) => {
		const reasons = judge(target.slug);
		const unjudged = unjudgedOf(target.slug);
		return {
			to: target.slug,
			label: target.label,
			category: target.category,
			requires: target.requires,
			allowed: reasons.length === 0 && unjudged.unjudged === undefined,
			reasons,
			...unjudged,
		};
	});
	// Submit (ADR 0014), as issue submit decides it: the issue's own review state (a resend moves nothing), else the
	// first review state, in workflow order, this state may move to, with its gates; it needs your live claim.
	const target = submitTarget(definition, current.slug, undefined);
	let submit: ContextCompletionSection["submit"];
	const review = target.ok ? states.find((state) => state.slug === target.value.to) : undefined;
	if (!target.ok || target.value.reason !== null || review === undefined) {
		const reason: MoveReason =
			target.ok && target.value.reason !== null
				? target.value.reason
				: {
						code: "review_state",
						message: "The workflow has no review state to submit to",
						review: [],
						next: [],
					};
		submit = { to: null, label: null, allowed: false, reasons: [reason] };
	} else {
		const gates =
			review.slug === current.slug
				? []
				: judge(review.slug).filter((reason) => reason.code !== "claim");
		const reasons: MoveReason[] = subject.holds
			? gates
			: [{ code: "claim", message: `Submitting needs your live claim` }, ...gates];
		const unjudged = review.slug === current.slug ? {} : unjudgedOf(review.slug);
		submit = {
			to: review.slug,
			label: review.label,
			allowed: reasons.length === 0 && unjudged.unjudged === undefined,
			reasons,
			...unjudged,
		};
	}
	// What Done still needs (ADR 0026): the gates of the done state the route ends at, judged now.
	const route = routeToDone(definition, current);
	const last = route?.at(-1);
	const doneState =
		last === undefined ? undefined : states.find((state) => state.slug === last.state);
	const done =
		doneState === undefined
			? null
			: (() => {
					const reasons = judge(doneState.slug).filter((reason) => reason.code !== "transition");
					const unjudged = unjudgedOf(doneState.slug);
					return {
						to: doneState.slug,
						label: doneState.label,
						requires: doneState.requires,
						allowed: reasons.length === 0 && unjudged.unjudged === undefined,
						reasons,
						...unjudged,
					};
				})();
	return {
		...base,
		state: current.slug,
		state_label: current.label,
		category: current.category,
		submit,
		moves,
		done,
		route_to_done: route,
	};
}

/** ADR 0026's gates, which read the issue's review and evidence files. */
const COMPLETION_GATES: ReadonlySet<string> = new Set([
	"plan_approval",
	"evidence",
	"observed_evidence",
]);

/** The states a state may move to: `next` as written, or every other state in workflow order for `any`. */
function nextOf(state: WorkflowState, states: readonly WorkflowState[]): WorkflowState[] {
	if (state.next === "any") return states.filter((s) => s.slug !== state.slug);
	return state.next.flatMap((slug) => states.filter((s) => s.slug === slug));
}

/** The shortest path along `next` to a `done` state, ties broken by workflow order; [] when done; null when none. */
function routeToDone(
	definition: WorkflowDefinition,
	from: WorkflowState,
): ContextCompletionSection["route_to_done"] {
	if (from.category === "done") return [];
	const { states } = definition;
	const order = new Map(states.map((state, i) => [state.slug, i]));
	const previous = new Map<string, string | null>([[from.slug, null]]);
	let frontier = [from];
	while (frontier.length > 0) {
		const next: WorkflowState[] = [];
		for (const state of frontier) {
			const targets = nextOf(state, states).sort(
				(a, b) => (order.get(a.slug) ?? 0) - (order.get(b.slug) ?? 0),
			);
			for (const target of targets) {
				if (previous.has(target.slug)) continue;
				previous.set(target.slug, state.slug);
				next.push(target);
			}
		}
		const done = next
			.filter((state) => state.category === "done")
			.sort((a, b) => (order.get(a.slug) ?? 0) - (order.get(b.slug) ?? 0))[0];
		if (done !== undefined) {
			const path: WorkflowState[] = [];
			let at: string | null = done.slug;
			while (at !== null && at !== from.slug) {
				const step = states.find((state) => state.slug === at) as WorkflowState;
				path.unshift(step);
				at = previous.get(at) ?? null;
			}
			return path.map((step) => ({ state: step.slug, label: step.label, requires: step.requires }));
		}
		frontier = next;
	}
	return null;
}
