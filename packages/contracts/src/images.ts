import type { Outcome, Scope } from "./api.ts";
import type { ProjectRef } from "./issue.ts";

/**
 * The largest image ShipFR reads by default, in bytes (SHIP-305.3, ADR 0010's amendment of 2026-12-05):
 * `limits.image_bytes` sets it (ADR 0033). A larger file is refused as `too_large` from its size on disk, before it is
 * read. Large media belongs in Git LFS
 * (https://shipfr.dev/docs/docs-and-decisions/#images-in-docs-and-issues).
 */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** The widest or tallest image ShipFR serves, in pixels, so a small file can't make the browser decode a huge one. */
export const MAX_IMAGE_SIDE = 16384;

/** The image types ShipFR serves, judged by the file's bytes, never by its name. SVG is not one of them. */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

/** The file name extensions an image may have (compared without case); a file with any other is never opened. */
export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp"] as const;

/**
 * Why an image address is not shown (`not_found.image`):
 * - `path_form`: its form is refused (a scheme other than `http` or `https`, `/` or `\` first, a bad escape, a `%`);
 * - `remote`: an `http` or `https` address, which ShipFR never fetches;
 * - `outside_root`: it climbs above the project root, or leads out of it through a symbolic link;
 * - `outside_mount`: in a document, it is outside the document's mount (a climb or a symbolic link);
 * - `excluded`: `.shipfr/`, a hidden folder, `node_modules` or the mount's exclusions leave it out;
 * - `missing`: there is no such file;
 * - `not_image`: its name or its bytes are not a PNG, JPEG, GIF or WebP image;
 * - `svg`: an SVG image, which this version doesn't show;
 * - `lfs_pointer`: a Git LFS pointer whose file was not fetched;
 * - `too_large`: larger than `limits.image_bytes`, or wider or taller than `MAX_IMAGE_SIDE`.
 */
export type ImageRefusal =
	| "path_form"
	| "remote"
	| "outside_root"
	| "outside_mount"
	| "excluded"
	| "missing"
	| "not_image"
	| "svg"
	| "lfs_pointer"
	| "too_large";

/**
 * An image a document or an issue body shows (SHIP-305.3): `src` is its address as written in the Markdown
 * (`./img/flow.png`), resolved against the folder of `document`, a document path, or against the project root when
 * there is no `document` (an issue body).
 */
export interface ShowImageInput {
	readonly scope: Scope;
	readonly src: string;
	readonly document?: string;
}

/** An image ShipFR will serve: where it is, its type by its bytes, and its size in bytes and pixels. */
export interface ImageShow {
	readonly project: ProjectRef;
	/** Relative to the project root, `/`-separated, NFC, in its listed spelling. */
	readonly path: string;
	/** The key of the document's mount; null for an issue body's image. */
	readonly mount: string | null;
	readonly type: ImageType;
	readonly size: number;
	readonly width: number;
	readonly height: number;
}

/** An image with its bytes, for the service's image route. */
export interface ImageFile extends ImageShow {
	readonly bytes: Uint8Array;
}

/**
 * Reads an image's bytes by `showImage`'s rules. Apart from `ShipfrApi`, whose answers are JSON: only the service's
 * image route uses it, and it answers the bytes as they are.
 */
export interface ImageReader {
	readImage(input: ShowImageInput): Promise<Outcome<ImageFile>>;
}
