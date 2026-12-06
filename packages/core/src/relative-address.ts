import { checkPathForm } from "./doc-paths.ts";

/** An address resolved to a path relative to the project root, or why it can't be. */
export type ResolvedAddress =
	| { readonly ok: true; readonly path: string }
	| {
			readonly ok: false;
			readonly reason: "remote" | "path_form" | "outside_root";
			readonly why: string;
	  };

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const REMOTE = /^https?:/i;

/**
 * Resolves an address as written in Markdown (an image's, SHIP-305.3, or a link's, ADR 0027) against `base`, a folder
 * relative to the project root ("" for the root itself), as the web app resolves a document's links
 * (`resolveDocLink`): `http` and `https` are `remote`; another scheme, `/` or `\` first, or a backslash is refused; the
 * `?` and `#` part is dropped; each segment is decoded once; `.` and empty segments are skipped and `..` climbs, never
 * above the root. The result then passes ADR 0010's form rules. Touches no disk.
 */
export function resolveAddress(src: string, base: string): ResolvedAddress {
	const no = (reason: "remote" | "path_form" | "outside_root", why: string): ResolvedAddress => ({
		ok: false,
		reason,
		why,
	});
	const address = src.trim().replace(/[?#].*$/s, "");
	if (REMOTE.test(address)) return no("remote", "ShipFR never fetches a remote address");
	if (address === "") return no("path_form", "the address is empty");
	if (SCHEME.test(address)) {
		return no("path_form", "only a relative path to a file in the project is followed");
	}
	if (address.startsWith("/")) {
		return no("path_form", "the address is absolute; give it relative to the file");
	}
	if (address.includes("\\")) {
		return no("path_form", "the address holds a backslash; use `/` between folders");
	}
	const parts = base === "" ? [] : base.split("/");
	for (const raw of address.split("/")) {
		let segment: string;
		try {
			segment = decodeURIComponent(raw);
		} catch {
			return no("path_form", "the address holds a malformed `%` escape");
		}
		if (segment.includes("/") || segment.includes("\\")) {
			return no("path_form", "an escaped `/` or `\\` is not a folder separator");
		}
		if (segment === "" || segment === ".") continue;
		if (segment === "..") {
			if (parts.length === 0) return no("outside_root", "it climbs above the project root");
			parts.pop();
			continue;
		}
		parts.push(segment);
	}
	const form = checkPathForm(parts.join("/"));
	return form.ok
		? { ok: true, path: form.path }
		: no("path_form", `its form is refused: ${form.why}`);
}
