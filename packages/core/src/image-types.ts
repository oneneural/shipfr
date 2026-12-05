import type { ImageType } from "@shipfr/contracts";

// What an image is, by its bytes (SHIP-305.3): the served type never comes from a file's name. Plain TypeScript over
// the bytes, as core imports nothing from `node:*`.

/** An image's type and pixel size; or SVG, a Git LFS pointer, or anything else, none of which is served. */
export type Sniffed =
	| {
			readonly kind: "image";
			readonly type: ImageType;
			readonly width: number;
			readonly height: number;
	  }
	| { readonly kind: "svg" }
	| { readonly kind: "lfs_pointer" }
	| { readonly kind: "unknown" };

const UNKNOWN: Sniffed = { kind: "unknown" };

/**
 * Reads an image's type and size from its header: PNG (its signature and IHDR), JPEG (SOI, then the first frame
 * header past any other segment), GIF (87a or 89a, the logical screen) and WebP (RIFF with a VP8, VP8L or VP8X chunk).
 * A header cut short, or a width or height of 0, is `unknown`. SVG text and a Git LFS pointer file are named, so the
 * refusal can say why.
 */
export function sniffImage(bytes: Uint8Array): Sniffed {
	const found = png(bytes) ?? jpeg(bytes) ?? gif(bytes) ?? webp(bytes);
	if (found !== null) {
		return found.width > 0 && found.height > 0 ? { kind: "image", ...found } : UNKNOWN;
	}
	const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 1024));
	if (head.startsWith(LFS_SPEC)) return { kind: "lfs_pointer" };
	if (isSvg(head)) return { kind: "svg" };
	return UNKNOWN;
}

type Found = { readonly type: ImageType; readonly width: number; readonly height: number } | null;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const LFS_SPEC = "version https://git-lfs.github.com/spec/";

function startsWith(bytes: Uint8Array, prefix: readonly number[], at = 0): boolean {
	return bytes.length >= at + prefix.length && prefix.every((byte, i) => bytes[at + i] === byte);
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
	return String.fromCharCode(...bytes.subarray(at, at + length));
}

const u8 = (b: Uint8Array, at: number): number => b[at] ?? 0;
const be16 = (b: Uint8Array, at: number): number => (u8(b, at) << 8) | u8(b, at + 1);
const le16 = (b: Uint8Array, at: number): number => u8(b, at) | (u8(b, at + 1) << 8);
const be32 = (b: Uint8Array, at: number): number => be16(b, at) * 0x10000 + be16(b, at + 2);
const le24 = (b: Uint8Array, at: number): number => le16(b, at) | (u8(b, at + 2) << 16);
const le32 = (b: Uint8Array, at: number): number => le16(b, at) + le16(b, at + 2) * 0x10000;

function png(b: Uint8Array): Found {
	if (!startsWith(b, PNG_SIGNATURE)) return null;
	if (b.length < 24 || ascii(b, 12, 4) !== "IHDR")
		return { type: "image/png", width: 0, height: 0 };
	return { type: "image/png", width: be32(b, 16), height: be32(b, 20) };
}

/** The JPEG frame headers (SOF0 to SOF15) that carry the size: every `C0` to `CF` but DHT, JPG and DAC. */
function isFrameHeader(marker: number): boolean {
	return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function jpeg(b: Uint8Array): Found {
	if (!startsWith(b, [0xff, 0xd8, 0xff])) return null;
	const none = { type: "image/jpeg", width: 0, height: 0 } as const;
	let at = 2;
	while (at + 4 <= b.length) {
		if (u8(b, at) !== 0xff) return none;
		const marker = u8(b, at + 1);
		// Fill bytes, and markers that stand alone (TEM, RSTn), have no length.
		if (marker === 0xff) {
			at += 1;
			continue;
		}
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
			at += 2;
			continue;
		}
		// The end of the image, or the scan's data, before any frame header.
		if (marker === 0xd9 || marker === 0xda) return none;
		const length = be16(b, at + 2);
		if (length < 2) return none;
		if (isFrameHeader(marker)) {
			if (at + 9 > b.length) return none;
			return { type: "image/jpeg", width: be16(b, at + 7), height: be16(b, at + 5) };
		}
		at += 2 + length;
	}
	return none;
}

function gif(b: Uint8Array): Found {
	if (b.length < 6) return null;
	const head = ascii(b, 0, 6);
	if (head !== "GIF87a" && head !== "GIF89a") return null;
	if (b.length < 10) return { type: "image/gif", width: 0, height: 0 };
	return { type: "image/gif", width: le16(b, 6), height: le16(b, 8) };
}

function webp(b: Uint8Array): Found {
	if (b.length < 12 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WEBP") return null;
	const none = { type: "image/webp", width: 0, height: 0 } as const;
	if (b.length < 16) return none;
	const chunk = ascii(b, 12, 4);
	// Each form's size ends at byte 30 (VP8X, VP8) or 25 (VP8L).
	if (b.length < (chunk === "VP8L" ? 25 : 30)) return none;
	if (chunk === "VP8X") {
		return { type: "image/webp", width: le24(b, 24) + 1, height: le24(b, 27) + 1 };
	}
	if (chunk === "VP8L") {
		if (u8(b, 20) !== 0x2f) return none;
		const bits = le32(b, 21);
		return { type: "image/webp", width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
	}
	if (chunk === "VP8 ") {
		if (!startsWith(b, [0x9d, 0x01, 0x2a], 23)) return none;
		return { type: "image/webp", width: le16(b, 26) & 0x3fff, height: le16(b, 28) & 0x3fff };
	}
	return none;
}

/** SVG text: past a byte order mark, white space, an XML declaration, comments and a doctype, an `<svg` element. */
function isSvg(head: string): boolean {
	let text = head.replace(/^﻿/, "").trimStart();
	for (;;) {
		const skipped = text
			.replace(/^<\?xml[\s\S]*?\?>/, "")
			.replace(/^<!--[\s\S]*?-->/, "")
			.replace(/^<!DOCTYPE[^>]*>/i, "")
			.trimStart();
		if (skipped === text) break;
		text = skipped;
	}
	return /^<svg[\s>/]/i.test(text);
}
