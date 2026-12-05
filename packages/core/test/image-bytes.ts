// Image headers for tests (SHIP-305.3): just enough of each format for the sniffer to read its type and size.

const encoder = new TextEncoder();

function concat(...parts: readonly (Uint8Array | readonly number[] | string)[]): Uint8Array {
	const arrays = parts.map((part) =>
		typeof part === "string" ? encoder.encode(part) : Uint8Array.from(part),
	);
	const out = new Uint8Array(arrays.reduce((sum, a) => sum + a.length, 0));
	let at = 0;
	for (const a of arrays) {
		out.set(a, at);
		at += a.length;
	}
	return out;
}

const be32 = (n: number): number[] => [
	(n >>> 24) & 255,
	(n >>> 16) & 255,
	(n >>> 8) & 255,
	n & 255,
];
const be16 = (n: number): number[] => [(n >>> 8) & 255, n & 255];
const le16 = (n: number): number[] => [n & 255, (n >>> 8) & 255];
const le24 = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];
const le32 = (n: number): number[] => [...le16(n & 0xffff), ...le16(n >>> 16)];

/** A PNG's signature and IHDR chunk (the CRC is not checked). */
export function pngHeader(width: number, height: number): Uint8Array {
	return concat(
		[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
		be32(13),
		"IHDR",
		be32(width),
		be32(height),
		[8, 6, 0, 0, 0],
		[0, 0, 0, 0],
	);
}

/** A JPEG: SOI, an APP0 segment, an optional extra segment, then the frame header (SOF0, or `sof`). */
export function jpegHeader(
	width: number,
	height: number,
	options: { readonly sof?: number; readonly extra?: boolean } = {},
): Uint8Array {
	const app0 = concat([0xff, 0xe0], be16(16), "JFIF\0", [1, 1, 0, 0, 1, 0, 1, 0, 0]);
	const exif = options.extra === true ? concat([0xff, 0xe1], be16(10), "Exif\0\0", [0, 0]) : [];
	const dht = concat([0xff, 0xc4], be16(4), [0, 0]);
	const sof = concat(
		[0xff, options.sof ?? 0xc0],
		be16(11),
		[8],
		be16(height),
		be16(width),
		[1, 1, 0x11, 0],
	);
	return concat([0xff, 0xd8], app0, exif, dht, sof);
}

/** A GIF's header and logical screen size. */
export function gifHeader(width: number, height: number, version = "89a"): Uint8Array {
	return concat(`GIF${version}`, le16(width), le16(height), [0, 0, 0]);
}

/** A WebP in each of its three forms. */
export function webpHeader(
	width: number,
	height: number,
	form: "VP8X" | "VP8L" | "VP8" = "VP8X",
): Uint8Array {
	let chunk: Uint8Array;
	if (form === "VP8X") {
		chunk = concat("VP8X", le32(10), [0, 0, 0, 0], le24(width - 1), le24(height - 1));
	} else if (form === "VP8L") {
		const bits = (width - 1) | ((height - 1) << 14);
		chunk = concat("VP8L", le32(5), [0x2f], le32(bits));
	} else {
		chunk = concat("VP8 ", le32(10), [0, 0, 0], [0x9d, 0x01, 0x2a], le16(width), le16(height));
	}
	return concat("RIFF", le32(4 + chunk.length), "WEBP", chunk);
}

export const SVG_TEXT =
	'<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>\n';

export const LFS_POINTER =
	"version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 12345\n";
