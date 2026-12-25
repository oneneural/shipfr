import type { Diagnostic } from "@shipfr/contracts";
import type { locate } from "./frontmatter-rules.ts";

/**
 * The file name rule of a kind of record named `<id>.md` (a comment, review, evidence, Git link, request, control or
 * execution), from the pattern of its IDs: a name that is an ID of the kind, in any case, and not the file's `id`,
 * ignoring case, is a warning (ADR 0037 C9). A name that is no ID of the kind gets nothing.
 */
export function recordNameCheck(
	ids: RegExp,
): (name: string, id: string | null, at: ReturnType<typeof locate>) => Diagnostic[] {
	const anyCase = new RegExp(ids.source, "i");
	return (name, id, at) => {
		if (id === null || !name.endsWith(".md")) return [];
		const named = name.slice(0, -3);
		if (!anyCase.test(named) || named.toLowerCase() === id.toLowerCase()) return [];
		return [
			{
				code: "identity.file_name_mismatch",
				severity: "warning",
				message: `The file is named ${name}, but its \`id\` is ${id}.`,
				...at("id"),
			},
		];
	};
}
