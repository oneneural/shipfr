import { IMAGE_ROUTE, type ImageRefusal } from "@shipfr/contracts";

// Local images in documents and issue bodies (SHIP-305.3): which addresses the app asks the service for, the URL it
// loads, and what a chip says when an image isn't shown. The service decides what is allowed; this only keeps the
// page from asking for what can never be (a remote or embedded address).

/** Where the images of a body resolve: a document's folder, or the project root for an issue body. */
export interface ImageSource {
	readonly projectUid: string;
	/** The document path the body is; none for an issue body. */
	readonly document?: string;
}

/** Why the app shows a chip without asking: a remote, embedded or other address, or none. */
type AddressChip = "remote" | "embedded" | "scheme" | "empty";

/** Every reason a chip can give: the service's refusals, the app's own, a document that can't be read, a failed load. */
export type ImageChipReason = ImageRefusal | AddressChip | "unreadable" | "failed";

export type ImageAddress =
	| { readonly kind: "local"; readonly src: string }
	| { readonly kind: "chip"; readonly reason: AddressChip };

/**
 * Whether the app asks the service for an image: only for a relative address. `http`, `https` and `//` are remote and
 * never fetched (nothing ShipFR does reaches the network); `data:` is embedded; any other scheme is never a file.
 */
export function imageAddressOf(src: string | undefined): ImageAddress {
	const address = (src ?? "").trim();
	if (address === "") return { kind: "chip", reason: "empty" };
	if (/^https?:/i.test(address) || address.startsWith("//"))
		return { kind: "chip", reason: "remote" };
	if (/^data:/i.test(address)) return { kind: "chip", reason: "embedded" };
	if (/^[a-z][a-z0-9+.-]*:/i.test(address)) return { kind: "chip", reason: "scheme" };
	return { kind: "local", src: src ?? "" };
}

/** The image's bytes on this service: the address as written, decoded once by the service and resolved by core. */
export function imageUrl(source: ImageSource, src: string): string {
	const query = new URLSearchParams({ project: source.projectUid, src });
	if (source.document !== undefined) query.set("document", source.document);
	return `${IMAGE_ROUTE}?${query}`;
}

/** What a chip says about why its image isn't shown. */
export const IMAGE_CHIP_TEXT: Readonly<Record<ImageChipReason, string>> = {
	path_form: "Not a path to a file",
	remote: "Remote images aren't loaded",
	outside_root: "Outside the project",
	outside_mount: "Outside this doc's mounted folder",
	excluded: "In an excluded folder",
	missing: "Not found",
	not_image: "Not a PNG, JPEG, GIF or WebP image",
	svg: "SVG images aren't shown yet",
	lfs_pointer: "Git LFS file not fetched: run git lfs pull",
	too_large: "Too large to show (over the size limit or 16384 px)",
	embedded: "Embedded images aren't loaded",
	scheme: "Only images in the project are shown",
	empty: "No address",
	unreadable: "Couldn't be read",
	failed: "Couldn't be loaded",
};
