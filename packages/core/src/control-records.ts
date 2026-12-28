import {
	CONTROLS_FOLDER,
	type ControlFileProblem,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import {
	ACK_SUFFIX,
	type AckFile,
	ackName,
	type ControlFile,
	type ControlRecord,
	type ControlRef,
	controlNameId,
	controlNumber,
	faultOf,
	isControlName,
	namesAttemptControl,
	shownControlId,
	unverifiedControl,
	verifyAckFile,
	verifyControlFile,
	viewAckFile,
	viewControlFile,
} from "./controls.ts";
import { viewExecution } from "./executions.ts";
import type { ProjectOwner } from "./forks.ts";
import { folderFailure } from "./link-out.ts";
import { success } from "./outcome.ts";
import type {
	ContentReader,
	ControlAnswerRow,
	ControlReader,
	ControlRow,
	ControlWritten,
	ReviewSeals,
	SourceRead,
} from "./ports.ts";

// The controls of a project as this machine knows them (ADR 0030): the files in `.shipfr/controls/`, and beside them the
// record in the runtime store of every cancel, retry and answer given here. The record holds when a file is gone or was
// altered, as after a `git pull`; it never makes a file a person's: only a seal that checks here does.

/** What reading controls needs: the files, the key that checks their seals, and the record of those given here. */
export interface ControlReadPorts {
	readonly content: ContentReader;
	readonly seals: Pick<ReviewSeals, "check">;
	readonly reader: ControlReader;
}

/** The project whose controls are read: what its records name it by, and where its folder is. */
type ControlProject = ProjectOwner & Pick<ProjectDetail, "path">;

/** The recorded controls and answers judged with the files. */
interface Rows {
	readonly controls: readonly ControlRow[];
	/** By `answerKey`; the first given of each. */
	readonly answers: ReadonlyMap<string, ControlAnswerRow>;
	/** Why the record can't be read, so only the files count; null when it was. */
	readonly unread: string | null;
}

/** An answer is to the control with this UID and this ID: a copy has the first one's UID. */
const answerKey = (controlUid: string, controlId: string): string => `${controlUid} ${controlId}`;

async function readRows(
	reader: ControlReader,
	project: ControlProject,
	issueUid?: string,
): Promise<Rows> {
	const read = await reader.readControls({
		projectUid: project.uid,
		...(issueUid === undefined ? {} : { issueUid }),
	});
	if (read.kind === "unavailable") {
		return { controls: [], answers: new Map(), unread: read.message };
	}
	const answers = new Map<string, ControlAnswerRow>();
	for (const row of read.answers) {
		const key = answerKey(row.controlUid, row.controlId);
		if (!answers.has(key)) answers.set(key, row);
	}
	return { controls: read.controls, answers, unread: null };
}

/** Whether a file is a control given here, as it was given: only such a file holds one. */
function holds(file: ControlFile): file is ControlFile & { uid: string; id: string } {
	return file.unverified === null && file.valid && file.uid !== null && file.id !== null;
}

/** Of several files with one sealed control, the one that is it: the one under its own name, else the first by name. */
function holdersOf(files: readonly ControlFile[]): Map<string, ControlFile> {
	const holders = new Map<string, ControlFile>();
	for (const file of [...files].sort((a, b) => (a.name < b.name ? -1 : 1))) {
		if (!holds(file)) continue;
		const other = holders.get(file.uid);
		if (other === undefined || file.name === `${file.id}.md`) holders.set(file.uid, file);
	}
	return holders;
}

/** The control files, the copies among them marked: a sealed control again, under a second name, asks nothing. */
export function withCopies(files: readonly ControlFile[]): ControlFile[] {
	const holders = holdersOf(files);
	return files.map((file) =>
		holds(file) && holders.get(file.uid) !== file ? unverifiedControl(file, "copied") : file,
	);
}

/**
 * Each control once, from the files and the record. A control given here is held by its sealed file, whatever that is
 * named now; without one it is the record's, `missing` or `altered`, and a file ShipFR can't vouch for that has its UID or
 * its name is that altered file, not a second control. Every other file stands for itself, and never under the ID of a
 * control given here: answering it would answer that one.
 */
function placed(
	files: readonly ControlFile[],
	rows: readonly ControlRow[],
): { readonly control: ControlFile; readonly startedAs: string | null }[] {
	const marked = withCopies(files);
	const byName = new Map(marked.map((file) => [file.name, file]));
	const byUid = new Map<string, ControlFile[]>();
	const known = new Map<string, { id: string; row: ControlRow | null; holder: ControlFile | null }>(
		rows.map((row) => [row.uid, { id: row.id, row, holder: null }]),
	);
	for (const file of marked) {
		if (holds(file)) {
			known.set(file.uid, { id: file.id, row: known.get(file.uid)?.row ?? null, holder: file });
		} else if (file.uid !== null && file.unverified !== "copied") {
			byUid.set(file.uid, [...(byUid.get(file.uid) ?? []), file]);
		}
	}
	const taken = new Set<ControlFile>();
	const found: { control: ControlFile; startedAs: string | null }[] = [];
	for (const [uid, { id, row, holder }] of known) {
		const named = byName.get(`${id}.md`);
		const altered = [
			...(named === undefined || holds(named) ? [] : [named]),
			...(holder === null ? (byUid.get(uid) ?? []) : []),
		];
		for (const file of altered) taken.add(file);
		const control = holder ?? (row === null ? null : lostControl(row, altered[0] ?? null));
		if (control !== null) found.push({ control, startedAs: row?.startedAs ?? null });
	}
	const ids = new Set([...known.values()].map((one) => one.id));
	for (const file of marked) {
		if (holds(file) || taken.has(file)) continue;
		const control = file.id !== null && ids.has(file.id) ? { ...file, namedByFile: true } : file;
		found.push({ control, startedAs: null });
	}
	return found;
}

/** What happened to the file of a record that no sealed file holds. */
function problemOf(file: Pick<ControlFile, "unverified"> | null): ControlFileProblem {
	if (file === null) return "missing";
	return file.unverified === "no_key" ? "no_key" : "altered";
}

/** A control given here whose file is gone or altered, as the record has it: who asked what, never why. */
function lostControl(row: ControlRow, file: ControlFile | null): ControlFile {
	const name = `${row.id}.md`;
	return {
		name,
		file: `${CONTROLS_FOLDER}/${name}`,
		revision: null,
		uid: row.uid,
		id: row.id,
		issueUid: row.issueUid,
		executionUid: row.executionUid,
		kind: row.kind,
		actor: row.actor,
		agent: row.agent,
		via: row.via,
		session: null,
		createdAt: row.createdAt,
		body: null,
		unverified: null,
		lost: { problem: problemOf(file), file },
		diagnostics: [],
		valid: true,
	};
}

/** An answer given here whose file is gone or altered, as the record has it: it counts all the same. */
function lostAnswer(row: ControlAnswerRow, file: AckFile | null): AckFile {
	const name = ackName(row.controlId);
	return {
		name,
		file: `${CONTROLS_FOLDER}/${name}`,
		revision: null,
		uid: row.uid,
		id: `${row.controlId}${ACK_SUFFIX}`,
		issueUid: row.issueUid,
		controlUid: row.controlUid,
		outcome: row.outcome,
		runner: row.runner,
		actor: row.actor,
		agent: row.agent,
		via: row.via,
		session: null,
		createdAt: row.createdAt,
		body: null,
		unverified: null,
		lost: { problem: problemOf(file), file },
		diagnostics: [],
		valid: true,
	};
}

/**
 * A control's answer. One recorded here is it, whatever became of its file. Else the acknowledgement beside the control's
 * file, or, for a control given here and renamed since, the one still under its own ID, when that one counts.
 */
async function answerTo(
	ports: Pick<ControlReadPorts, "content" | "seals">,
	project: ControlProject,
	control: ControlFile,
	names: ReadonlySet<string>,
	answers: Rows["answers"],
): Promise<AckFile | null> {
	const id = shownControlId(control);
	const own = ackName(control.name.slice(0, -".md".length));
	const read = async (name: string): Promise<AckFile | null> => {
		if (!names.has(name)) return null;
		const there = await ports.content.readControlFile(project.path, name);
		return there.kind === "missing" ? null : verifyAckFile(name, there, project, ports.seals);
	};
	const beside = await read(own);
	const named = control.unverified === null && ackName(id) !== own ? await read(ackName(id)) : null;
	const recorded = control.uid === null ? undefined : answers.get(answerKey(control.uid, id));
	if (recorded !== undefined) {
		const there = [beside, named].find(
			(ack) => ack?.valid && ack.unverified === null && ack.uid === recorded.uid,
		);
		return there ?? lostAnswer(recorded, beside ?? named);
	}
	if (beside !== null && faultOf(control, beside) === null) return beside;
	return named !== null && faultOf(control, named) === null ? named : beside;
}

async function readControlFiles(
	ports: Pick<ControlReadPorts, "content" | "seals">,
	project: ControlProject,
	names: readonly string[],
): Promise<ControlFile[]> {
	const files = await Promise.all(
		names.map(async (name) => {
			const read = await ports.content.readControlFile(project.path, name);
			return read.kind === "missing" ? null : verifyControlFile(name, read, project, ports.seals);
		}),
	);
	return files.filter((file) => file !== null);
}

async function recordsOf(
	ports: ControlReadPorts,
	project: ControlProject,
	files: readonly ControlFile[],
	names: ReadonlySet<string>,
	rows: Rows,
): Promise<ControlRecord[]> {
	return Promise.all(
		placed(files, rows.controls).map(async ({ control, startedAs }) => ({
			control,
			startedAs,
			ack: await answerTo(ports, project, control, names, rows.answers),
		})),
	);
}

/** Every control of a project, and why the record of those given here couldn't be read (null when it was). */
export interface LoadedControls {
	readonly records: readonly ControlRecord[];
	readonly unread: string | null;
}

/**
 * Every control of the project, newest first: those in `.shipfr/controls/` (`isControlName`, so a renamed one too), each
 * with its acknowledgement, and those given here whose file is gone.
 */
export async function loadControls(
	ports: ControlReadPorts,
	project: ControlProject,
): Promise<Outcome<LoadedControls>> {
	const folder = await ports.content.listControlFiles(project.path);
	if (folder.kind === "unreadable") return folderFailure(CONTROLS_FOLDER, project.path, folder);
	const [files, rows] = await Promise.all([
		readControlFiles(ports, project, folder.names.filter(isControlName)),
		readRows(ports.reader, project),
	]);
	const records = await recordsOf(ports, project, files, new Set(folder.names), rows);
	return success({ records: sortNewestFirst(records), unread: rows.unread });
}

/**
 * The controls on one attempt that ran here, by file name: those the record has, wherever their files are now, and those
 * whose file is named for the attempt. Only these files are read, and the rest only when one the record has, still
 * unanswered, isn't among them.
 */
export async function loadAttemptControls(
	ports: ControlReadPorts,
	project: ControlProject,
	attempt: { readonly uid: string; readonly id: string; readonly issueUid: string },
	names: readonly string[],
): Promise<ControlRecord[]> {
	const all = names.filter(isControlName);
	const mine = new Set(all.filter(namesAttemptControl(attempt.id)));
	const rows = await readRows(ports.reader, project, attempt.issueUid);
	const given = rows.controls.filter((row) => row.executionUid === attempt.uid);
	let files = await readControlFiles(ports, project, [...mine]);
	const held = holdersOf(files);
	const waits = (row: ControlRow): boolean =>
		row.startedAs === null && !rows.answers.has(answerKey(row.uid, row.id));
	if (given.some((row) => waits(row) && !held.has(row.uid))) {
		const rest = all.filter((name) => !mine.has(name));
		files = [...files, ...(await readControlFiles(ports, project, rest))];
	}
	const records = await recordsOf(ports, project, files, new Set(names), {
		...rows,
		controls: given,
	});
	const recorded = new Set(given.map((row) => row.uid));
	return records
		.filter(
			({ control }) =>
				control.executionUid === attempt.uid &&
				(mine.has(control.name) ||
					(control.unverified === null && control.uid !== null && recorded.has(control.uid))),
		)
		.sort((a, b) => (a.control.name < b.control.name ? -1 : 1));
}

/**
 * Finds a control in the project by ID (any case) or by UID, and never a copy of it for either: one given here first,
 * whatever its file is named and whether it is there, then a file by its name, then by its frontmatter `id`. Null when
 * there is none.
 */
export async function findControl(
	ports: ControlReadPorts,
	project: ControlProject,
	ref: ControlRef,
): Promise<Outcome<ControlRecord | null>> {
	const folder = await ports.content.listControlFiles(project.path);
	if (folder.kind === "unreadable") return folderFailure(CONTROLS_FOLDER, project.path, folder);
	const names = new Set(folder.names);
	if (ref.kind === "id" && names.has(`${ref.id}.md`)) {
		// The usual case, at the cost of one file: the control under its own name, as it was given.
		const [file] = await readControlFiles(ports, project, [`${ref.id}.md`]);
		if (file !== undefined && holds(file) && file.id === ref.id && file.issueUid !== null) {
			const rows = await readRows(ports.reader, project, file.issueUid);
			const controls = rows.controls.filter((row) => row.uid === file.uid);
			const [record] = await recordsOf(ports, project, [file], names, { ...rows, controls });
			return success(record ?? null);
		}
	}
	const loaded = await loadControls(ports, project);
	if (!loaded.ok) return loaded;
	const records = loaded.value.records.filter(({ control }) =>
		ref.kind === "uid"
			? control.unverified !== "copied" && control.uid?.toLowerCase() === ref.uid
			: shownControlId(control).toLowerCase() === ref.id.toLowerCase() ||
				control.name === `${ref.id}.md`,
	);
	return success(
		records.find(({ control }) => control.unverified === null) ??
			records.find(({ control }) => ref.kind === "id" && control.name === `${ref.id}.md`) ??
			records[0] ??
			null,
	);
}

/** A control with its answer as the folder and the record have it now; null when the folder can't be listed. */
export async function answeredNow(
	ports: ControlReadPorts,
	project: ControlProject,
	record: ControlRecord,
): Promise<ControlRecord | null> {
	const listed = await ports.content.listControlFiles(project.path);
	if (listed.kind === "unreadable") return null;
	const rows = await readRows(ports.reader, project, record.control.issueUid ?? undefined);
	const names = new Set(listed.names);
	return {
		...record,
		ack: await answerTo(ports, project, record.control, names, rows.answers),
	};
}

/** The IDs of the controls given here for an issue, whose numbers are never given again. */
export async function recordedIds(
	reader: ControlReader,
	project: ControlProject,
	issueUid: string,
): Promise<string[]> {
	return (await readRows(reader, project, issueUid)).controls.map((row) => row.id);
}

/** The retry given here whose ID a start names as its dispatch key, once an attempt took it; null otherwise. */
export async function startedRetry(
	reader: ControlReader,
	project: ControlProject,
	key: string,
): Promise<(ControlRow & { readonly startedAs: string }) | null> {
	const rows = await readRows(reader, project);
	for (const row of rows.controls) {
		if (row.id === key && row.kind === "retry" && row.startedAs !== null) {
			return { ...row, startedAs: row.startedAs };
		}
	}
	return null;
}

/** What a landed write of a control or acknowledgement file records, from the file itself; null when it can't be told. */
export function controlWrittenBy(
	name: string,
	read: SourceRead,
	project: ProjectOwner,
): ControlWritten | null {
	if (read.kind === "missing") return null;
	if (isControlName(name)) {
		const { uid, id, issueUid, executionUid, kind, actor, agent, via, createdAt, valid } =
			viewControlFile(name, read, project);
		if (!valid || uid === null || id === null || issueUid === null || executionUid === null) {
			return null;
		}
		if (kind === null || actor === null || via === null || createdAt === null) return null;
		return {
			kind: "control",
			control: {
				projectUid: project.uid,
				uid,
				issueUid,
				executionUid,
				id,
				kind,
				actor,
				agent,
				via,
				createdAt,
				startedAs: null,
			},
		};
	}
	const { uid, id, issueUid, controlUid, outcome, runner, actor, agent, via, createdAt, valid } =
		viewAckFile(name, read, project);
	if (!valid || uid === null || id === null || issueUid === null || controlUid === null)
		return null;
	if (outcome === null || actor === null || via === null || createdAt === null) return null;
	return {
		kind: "answer",
		answer: {
			projectUid: project.uid,
			uid,
			issueUid,
			controlUid,
			controlId: id.slice(0, -ACK_SUFFIX.length),
			outcome,
			runner,
			actor,
			agent,
			via,
			createdAt,
		},
	};
}

/** What the landed write of a new attempt's file records: the retry whose key it names was started. Null without a key. */
export function startWrittenBy(
	name: string,
	read: SourceRead,
	project: ProjectOwner,
): ControlWritten | null {
	if (read.kind === "missing") return null;
	const { id, dispatchKey } = viewExecution(name, read, project);
	if (id === null || dispatchKey === null) return null;
	return { kind: "start", projectUid: project.uid, id: dispatchKey, startedAs: id };
}

/** Newest first: by `created_at`, then by number; a file without a valid time last. */
function sortNewestFirst(records: readonly ControlRecord[]): ControlRecord[] {
	const n = ({ control }: ControlRecord): number =>
		controlNumber(control.id) ?? controlNumber(controlNameId(control.name)) ?? 0;
	return [...records].sort((a, b) => {
		const x = a.control.createdAt;
		const y = b.control.createdAt;
		if (x !== y) {
			if (x === null) return 1;
			if (y === null) return -1;
			const byTime = Date.parse(y) - Date.parse(x);
			if (byTime !== 0) return byTime;
		}
		const byNumber = n(b) - n(a);
		if (byNumber !== 0) return byNumber;
		return a.control.name < b.control.name ? 1 : a.control.name > b.control.name ? -1 : 0;
	});
}
