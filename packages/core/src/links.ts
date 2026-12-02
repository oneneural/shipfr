import type { Diagnostic, LinkedDocument, ProjectDetail } from "@shipfr/contracts";
import { findDocument } from "./docs.ts";
import type { ContentReader } from "./ports.ts";

/**
 * Resolves an issue's `documents` entries (ADR 0010), in file order. An entry resolves only when it is a document of
 * the project whose listed path equals the entry in NFC, case included, so a link that works on a Mac works on Linux.
 * Every other entry is a `link.document_unresolved` warning saying why: the issue stays readable and writable. Reads
 * each linked document, as `doc show` does, never writes.
 */
export async function resolveLinks(
	content: ContentReader,
	project: ProjectDetail,
	entries: readonly string[],
	line?: number,
): Promise<{
	readonly documents: readonly LinkedDocument[];
	readonly warnings: readonly Diagnostic[];
}> {
	const documents: LinkedDocument[] = [];
	const warnings: Diagnostic[] = [];
	const shown = project.key ?? project.path;
	for (const entry of entries) {
		const found = await findDocument(content, project, entry);
		const listed = found.kind === "found" ? found.document.path : found.near;
		if (found.kind === "found" && listed === entry.normalize("NFC")) {
			documents.push({
				path: entry,
				resolved: true,
				mount: found.mount.key,
				title: found.document.title,
				reason: null,
			});
			continue;
		}
		const reason = found.kind === "found" ? "missing" : found.reason;
		const why =
			listed !== undefined
				? `the document is listed as ${listed}, and a link must match its path exactly, case included`
				: found.kind === "refused"
					? found.why
					: "there is no such document";
		documents.push({ path: entry, resolved: false, mount: null, title: null, reason });
		warnings.push({
			code: "link.document_unresolved",
			severity: "warning",
			message: `\`documents\` links ${JSON.stringify(entry)}, which is not a document of ${shown}: ${why}.`,
			key: "documents",
			...(line === undefined ? {} : { line }),
		});
	}
	return { documents, warnings };
}
