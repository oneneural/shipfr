import {
	IMAGE_EXTENSIONS,
	type ImageFile,
	type ImageRefusal,
	MAX_IMAGE_BYTES,
	MAX_IMAGE_SIDE,
	type Outcome,
	type ProjectDetail,
	type ShowImageInput,
} from "@shipfr/contracts";
import { checkPathForm, isWithin, relativeTo } from "./doc-paths.ts";
import { findDocument, refusedDocument } from "./docs.ts";
import { exclusionsOf } from "./exclusions.ts";
import { sniffImage } from "./image-types.ts";
import { refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import type { ContentReader } from "./ports.ts";
import { checkProjectReadable } from "./writable.ts";

// Local images in documents and issue bodies (SHIP-305.3, ADR 0010's amendment of 2026-12-05). An address is resolved
// as a document's link is, bounded by the document's mount (an issue body: the project root), found and read with the
// same store reads as a document, and served only when its bytes are an allowed image under the limits. Reads only.

/** An address resolved to a path relative to the project root, or why it can't be. */
type Resolved =
	| { readonly ok: true; readonly path: string }
	| { readonly ok: false; readonly reason: ImageRefusal; readonly why: string };

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const REMOTE = /^https?:/i;

/**
 * Resolves an image address as written in the Markdown against `base`, a folder relative to the project root ("" for
 * the root itself), as the web app resolves a document's links (`resolveDocLink`): a scheme, `/` or `\` first, or a
 * backslash is refused; the `?` and `#` part is dropped; each segment is decoded once; `.` and empty segments are
 * skipped and `..` climbs, never above the root. The result then passes ADR 0010's form rules.
 */
function resolveImageAddress(src: string, base: string): Resolved {
	const no = (reason: ImageRefusal, why: string): Resolved => ({ ok: false, reason, why });
	const address = src.trim().replace(/[?#].*$/s, "");
	if (REMOTE.test(address)) return no("remote", "ShipFR never fetches a remote image");
	if (address === "") return no("path_form", "the address is empty");
	if (SCHEME.test(address))
		return no("path_form", "only a relative path to a file in the project is shown");
	if (address.startsWith("/"))
		return no("path_form", "the address is absolute; give it relative to the file");
	if (address.includes("\\"))
		return no("path_form", "the address holds a backslash; use `/` between folders");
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

/** The extension of a name, lowercased; "" when it has none. */
function extensionOf(path: string): string {
	const name = path.slice(path.lastIndexOf("/") + 1);
	const dot = name.lastIndexOf(".");
	return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

const EXTENSIONS: ReadonlySet<string> = new Set(IMAGE_EXTENSIONS);

/** True for a file name an image may have: `.png`, `.jpg`, `.jpeg`, `.gif` or `.webp`, any case (not `.svg`). */
export function isImageName(name: string): boolean {
	return EXTENSIONS.has(extensionOf(name));
}

/**
 * Finds and reads the image an address names (SHIP-305.3). In a document (`input.document`) the address is resolved
 * against the document's folder and must stay in the document's mount, outside its exclusions; in an issue body
 * (no `document`) against the project root, inside the root and outside the default exclusions (`.shipfr/`, hidden
 * folders, `node_modules`). Only a file named as an image is opened, never one larger than `MAX_IMAGE_BYTES`, and only
 * bytes that are a PNG, JPEG, GIF or WebP no wider or taller than `MAX_IMAGE_SIDE` are answered, typed by those bytes.
 * Any refusal is `not_found.image` with the reason; a `document` that is not one is `not_found.document`.
 */
export async function readImage(
	content: ContentReader,
	project: ProjectDetail,
	input: Omit<ShowImageInput, "scope">,
): Promise<Outcome<ImageFile>> {
	const readable = checkProjectReadable(project);
	if (!readable.ok) return readable;
	const asked = input.src;
	let base = "";
	let mount: {
		readonly key: string | null;
		readonly path: string;
		readonly exclude: readonly string[];
	} = {
		key: null,
		path: ".",
		exclude: [],
	};
	if (input.document !== undefined) {
		const found = await findDocument(content, project, input.document);
		if (found.kind === "refused") return refusedDocument(project, input.document, found);
		const at = found.document.path;
		base = at.includes("/") ? at.slice(0, at.lastIndexOf("/")) : "";
		mount = found.mount;
	}
	const refuse = (
		reason: ImageRefusal,
		why: string,
		resolved?: string,
		hint?: string,
	): Outcome<ImageFile> => notImage(project, asked, reason, why, resolved, hint);
	const resolved = resolveImageAddress(asked, base);
	if (!resolved.ok) return refuse(resolved.reason, resolved.why);
	const path = resolved.path;
	const inDocument = mount.key !== null;
	const outside = (why: string): Outcome<ImageFile> =>
		inDocument ? refuse("outside_mount", why, path) : refuse("outside_root", why, path);
	if (!isWithin(mount.path, path) || (inDocument && path === mount.path)) {
		return outside(`it is outside the document's mount \`${mount.key}\` (${mount.path})`);
	}
	const exclusions = exclusionsOf(mount.exclude);
	if (exclusions.excludes(relativeTo(mount.path, path))) {
		return refuse(
			"excluded",
			inDocument
				? "it is inside `.shipfr`, a hidden folder, `node_modules` or the mount's exclusions"
				: "it is inside `.shipfr`, a hidden folder or `node_modules`",
			path,
		);
	}
	const extension = extensionOf(path);
	if (extension === "svg") return refuse("svg", "SVG images aren't shown", path);
	if (!EXTENSIONS.has(extension)) {
		return refuse("not_image", "its name is not a .png, .jpg, .jpeg, .gif or .webp image's", path);
	}

	const located = await content.locateDocument(project.path, mount.path, path, (rel) =>
		exclusions.excludes(rel),
	);
	if (located.kind === "refused") {
		if (located.reason === "missing") {
			return refuse(
				"missing",
				"there is no such file",
				path,
				located.near === undefined
					? undefined
					: `The file is listed as ${located.near}: an address must match its case exactly.`,
			);
		}
		if (located.reason === "excluded") {
			return refuse("excluded", "it is a symbolic link to a file the exclusions leave out", path);
		}
		if (located.reason === "outside_root")
			return refuse("outside_root", "it leaves the project root", path);
		return outside("it leads out through a symbolic link");
	}
	// The listed spelling can differ in case or normalization: check it against the rules again.
	const listed = located.file.path;
	if (exclusions.excludes(relativeTo(mount.path, listed))) {
		return refuse("excluded", "the exclusions leave it out", listed);
	}
	if (!EXTENSIONS.has(extensionOf(listed))) {
		return refuse(
			"not_image",
			"its name is not a .png, .jpg, .jpeg, .gif or .webp image's",
			listed,
		);
	}
	const tooLarge = `it is larger than ${MAX_IMAGE_BYTES} bytes (10 MiB); keep large media in Git LFS`;
	if (located.file.size > MAX_IMAGE_BYTES) return refuse("too_large", tooLarge, listed);
	const read = await content.readDocument(project.path, mount.path, located.file, MAX_IMAGE_BYTES);
	if (read.kind === "refused") {
		if (read.reason === "too_large") return refuse("too_large", tooLarge, listed);
		if (read.reason === "missing") return refuse("missing", "there is no such file", listed);
		return outside("it leads out through a symbolic link");
	}
	const sniffed = sniffImage(read.bytes);
	if (sniffed.kind === "svg") return refuse("svg", "it is an SVG image, which isn't shown", listed);
	if (sniffed.kind === "lfs_pointer") {
		return refuse(
			"lfs_pointer",
			"it is a Git LFS pointer; the image itself was not fetched",
			listed,
			"Run `git lfs pull` in the project to fetch it.",
		);
	}
	if (sniffed.kind === "unknown") {
		return refuse("not_image", "its bytes are not a PNG, JPEG, GIF or WebP image", listed);
	}
	if (sniffed.width > MAX_IMAGE_SIDE || sniffed.height > MAX_IMAGE_SIDE) {
		return refuse(
			"too_large",
			`it is ${sniffed.width} × ${sniffed.height} px, wider or taller than ${MAX_IMAGE_SIDE} px`,
			listed,
		);
	}
	return success({
		project: refOf(project),
		path: listed,
		mount: mount.key,
		type: sniffed.type,
		size: read.size,
		width: sniffed.width,
		height: sniffed.height,
		bytes: read.bytes,
	});
}

function notImage<T>(
	project: ProjectDetail,
	path: string,
	reason: ImageRefusal,
	why: string,
	resolved: string | undefined,
	hint: string | undefined,
): Outcome<T> {
	const shown = project.key ?? project.path;
	const given =
		hint ??
		(reason === "remote"
			? "Save the image in the project and link it by a relative path."
			: reason === "too_large"
				? "Make the image smaller, or keep it in Git LFS and link a smaller copy."
				: "Link an image file inside the project by a path relative to the file that shows it.");
	return failure(
		"not_found.image",
		`${JSON.stringify(path)} is not an image ShipFR shows in ${shown}: ${why}.`,
		{
			hint: given,
			details: resolved === undefined ? { path, reason } : { path, resolved, reason },
		},
	);
}
