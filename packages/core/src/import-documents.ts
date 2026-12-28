import type { BundleDocument, Diagnostic, ProjectDetail, ShipfrError } from "@shipfr/contracts";
import { slugOf } from "./create-issue.ts";
import { joinPath, windowsNameProblem } from "./doc-paths.ts";
import type { ReadBundle, ReportSource } from "./import-plan.ts";
import type { ContentReader } from "./ports.ts";
import { documentPlace, newDocumentPath, refusedFolder } from "./write-docs.ts";

// Where an import puts its documents (ADR 0019), and what `doc create` says of each place: the same functions, asked for
// every document before anything is written, so the dry run and the import refuse alike and name every one at once.

/** Where a document of the bundle goes. */
export interface PlacedDocument {
	/** Relative to the project root. */
	readonly path: string;
	/** Its ID can't be a file's name, so the name was made from it. */
	readonly renamed: boolean;
	/** Why no document can be made there; none when one can. */
	readonly problems: readonly Diagnostic[];
}

/** The project a plan is made against, as far as its documents' places need it. */
interface DocumentTarget {
	readonly project: ProjectDetail;
	readonly hasOrigin: boolean;
	readonly documents: { readonly paths: ReadonlySet<string> };
}

/** An issue's, a milestone's or a document's file name: `<id>-<slug>.md`, or `<id>.md` when the title gives no slug (ADR 0001 File names). */
export function fileName(id: string, title: string): string {
	const slug = slugOf(title);
	return slug === "" ? `${id}.md` : `${id}-${slug}.md`;
}

/** `<id>-<slug>.md` for a document without a path, when its ID is a name `doc create` takes; else null. */
function ownName(id: string, title: string): string | null {
	const name = fileName(id, title);
	return !name.includes("/") && newDocumentPath(name).ok && windowsNameProblem(name) === null
		? name
		: null;
}

/**
 * Each document's path: in the mount its `path`'s first segment names, `docs` without one, where its ID names the
 * file. An ID that can't (a web address, a leading dot, a name Windows can't hold) gives a plain name made from it. A
 * document an earlier import wrote (the project has its origin) stays where that one put it.
 */
export function documentPaths(
	documents: readonly BundleDocument[],
	{ project, hasOrigin, documents: { paths } }: DocumentTarget,
): Map<BundleDocument, Omit<PlacedDocument, "problems">> {
	const placed = new Map<BundleDocument, Omit<PlacedDocument, "problems">>();
	const at = (key: string, inside: string): string => {
		const mount = project.documentation.find((m) => m.key === key);
		if (mount === undefined) return `${key}/${inside}`;
		// Nothing after the key: the mount itself, a mount that is one file.
		return inside === "" ? mount.path : joinPath(mount.path, inside);
	};
	const unnamed: BundleDocument[] = [];
	for (const record of documents) {
		const id = record.series_id ?? record.id;
		const own = record.path === undefined ? ownName(id, record.title) : null;
		const given = record.path ?? `docs/${own ?? fileName(id, record.title)}`;
		const [key = "docs", ...rest] = given.split("/");
		const path = at(key, rest.join("/"));
		if (hasOrigin && paths.has(path)) placed.set(record, { path, renamed: false });
		else if (record.path === undefined && own === null) unnamed.push(record);
		else placed.set(record, { path: path.normalize("NFC"), renamed: false });
	}
	const taken = new Set([...placed.values()].map(({ path }) => path));
	for (const record of unnamed) {
		const slug = slugOf(record.series_id ?? record.id);
		const plain = fileName(slug === "" ? "document" : slug, record.title);
		const name = windowsNameProblem(plain) === null ? plain : `document-${plain}`;
		let path = at("docs", name);
		for (let n = 2; taken.has(path); n++) path = at("docs", name.replace(/\.md$/, `-${n}.md`));
		taken.add(path);
		placed.set(record, { path, renamed: true });
	}
	return placed;
}

/**
 * Each document's path with what `doc create` would say of it in this project now, and what the bundle's own documents
 * are to one another: two at one path, or one where another needs a folder.
 */
export async function placeDocuments<S extends ReportSource>(
	content: Pick<ContentReader, "folderExists" | "documentFolder" | "inspectMount">,
	bundle: ReadBundle<S>,
	target: DocumentTarget,
): Promise<ReadonlyMap<BundleDocument, PlacedDocument>> {
	const { project } = target;
	const entries = bundle.entries.flatMap(({ record, facts }) =>
		record.kind === "document" ? [{ record, from: facts.from }] : [],
	);
	const paths = documentPaths(
		entries.map(({ record }) => record),
		target,
	);
	const at = new Map<string, BundleDocument[]>();
	for (const [record, { path }] of paths) at.set(path, [...(at.get(path) ?? []), record]);

	const placed = new Map<BundleDocument, PlacedDocument>();
	for (const { record, from } of entries) {
		const place = paths.get(record) as Omit<PlacedDocument, "problems">;
		const { path } = place;
		const problems: Diagnostic[] = [];
		const refuse = (message: string): void => {
			problems.push({
				code: "import.source_invalid",
				severity: "error",
				message: `${from ?? record.id}: ${message}`,
				key: "path",
			});
		};
		const others = (at.get(path) ?? []).filter((other) => other !== record);
		if (others.length > 0) {
			refuse(
				`${path} is also the path of ${others.map((o) => JSON.stringify(o.id)).join(", ")}; give each document a path of its own.`,
			);
		}
		const above = foldersAbove(path).find((folder) => at.has(folder));
		if (above !== undefined) {
			refuse(
				`${path} needs a folder ${above}, which is the path of ${JSON.stringify(at.get(above)?.[0]?.id)}; give one of them another path.`,
			);
		}
		// What an earlier import wrote is there already: its place is no longer asked.
		const known = project.documentation.some((m) => m.key === mountKeyOf(record));
		if (known && !(target.hasOrigin && target.documents.paths.has(path))) {
			const refused = await refusal(content, target, path, bundle.mapping.place !== undefined);
			if (refused !== null) refuse(refused);
		}
		placed.set(record, { ...place, problems });
	}
	return placed;
}

/** The key of the mount a document names: its `path`'s first segment, `docs` without a path. */
export function mountKeyOf(record: BundleDocument): string {
	return (record.path ?? "docs").split("/")[0] ?? "docs";
}

/** What `doc create` would say of a document at `path`, in one sentence and what to do; null when it would make it. */
async function refusal(
	content: Pick<ContentReader, "folderExists" | "documentFolder" | "inspectMount">,
	{ project, documents }: DocumentTarget,
	path: string,
	/** The source gives each document its path, so another mount is a way on. */
	pathGiven: boolean,
): Promise<string | null> {
	const named = newDocumentPath(path);
	if (!named.ok) return said(named);
	const place = await documentPlace(content, project, path);
	if (!place.ok) {
		if (place.error.details?.reason !== "read_only") return said(place);
		return `${place.error.message} To import into it, remove \`editable: false\` from the mount in .shipfr/project.md${pathGiven ? ", or give the document another mount in its `path`" : ""}.`;
	}
	const mount = place.value;
	const folder = await content.documentFolder(project.path, { mount: mount.path, path });
	if (folder !== null) return said({ error: refusedFolder(path, mount, folder) });
	// A document there is a collision, which the plan lists; anything else would only stop the import part-way.
	if (!documents.paths.has(path)) {
		const there = await content.inspectMount(project.path, path);
		if (there.kind !== "missing") {
			return `${path} can't be created: something that ShipFR lists as no document of the project is there already. Move it away, or give the document another path.`;
		}
	}
	return null;
}

function said({ error: { message, hint } }: { readonly error: ShipfrError }): string {
	return hint === undefined ? message : `${message} ${hint}`;
}

/** `a` and `a/b` for `a/b/c.md`. */
function foldersAbove(path: string): string[] {
	const segments = path.split("/").slice(0, -1);
	return segments.map((_, i) => segments.slice(0, i + 1).join("/"));
}
