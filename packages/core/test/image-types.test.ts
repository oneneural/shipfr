import { describe, expect, it } from "vitest";
import { sniffImage } from "../src/image-types.ts";
import {
	gifHeader,
	jpegHeader,
	LFS_POINTER,
	pngHeader,
	SVG_TEXT,
	webpHeader,
} from "./image-bytes.ts";

// SHIP-305.3: an image's type and size come from its bytes, never its name.

const text = (value: string): Uint8Array => new TextEncoder().encode(value);

describe("sniffImage", () => {
	it("reads a PNG's type and size from its IHDR", () => {
		expect(sniffImage(pngHeader(640, 480))).toStrictEqual({
			kind: "image",
			type: "image/png",
			width: 640,
			height: 480,
		});
	});

	it("reads a JPEG's size from its frame header, past other segments", () => {
		expect(sniffImage(jpegHeader(1024, 768))).toStrictEqual({
			kind: "image",
			type: "image/jpeg",
			width: 1024,
			height: 768,
		});
		expect(sniffImage(jpegHeader(3, 2, { extra: true, sof: 0xc2 }))).toMatchObject({
			type: "image/jpeg",
			width: 3,
			height: 2,
		});
	});

	it("reads both GIF versions", () => {
		expect(sniffImage(gifHeader(16, 9))).toMatchObject({ type: "image/gif", width: 16, height: 9 });
		expect(sniffImage(gifHeader(1, 1, "87a"))).toMatchObject({ type: "image/gif", width: 1 });
	});

	it("reads each form of WebP", () => {
		for (const form of ["VP8X", "VP8L", "VP8"] as const) {
			expect(sniffImage(webpHeader(300, 200, form)), form).toStrictEqual({
				kind: "image",
				type: "image/webp",
				width: 300,
				height: 200,
			});
		}
	});

	it("refuses a header cut short or a size of zero", () => {
		expect(sniffImage(pngHeader(10, 10).slice(0, 20))).toStrictEqual({ kind: "unknown" });
		expect(sniffImage(pngHeader(0, 10))).toStrictEqual({ kind: "unknown" });
		expect(sniffImage(jpegHeader(10, 10).slice(0, 30))).toStrictEqual({ kind: "unknown" });
		expect(sniffImage(gifHeader(10, 10).slice(0, 8))).toStrictEqual({ kind: "unknown" });
		expect(sniffImage(webpHeader(10, 10).slice(0, 24))).toStrictEqual({ kind: "unknown" });
		expect(sniffImage(new Uint8Array())).toStrictEqual({ kind: "unknown" });
	});

	it("refuses a JPEG with no frame header and a marker run past the end", () => {
		expect(sniffImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]))).toStrictEqual({
			kind: "unknown",
		});
		expect(sniffImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]))).toStrictEqual({
			kind: "unknown",
		});
	});

	it("knows what isn't an image: HTML, text, BMP and a file named .png", () => {
		expect(sniffImage(text("<html><script>alert(1)</script></html>"))).toStrictEqual({
			kind: "unknown",
		});
		expect(sniffImage(text("PNG but not really"))).toStrictEqual({ kind: "unknown" });
		expect(sniffImage(Uint8Array.from([0x42, 0x4d, 0, 0, 0, 0]))).toStrictEqual({
			kind: "unknown",
		});
	});

	it("names SVG, with or without an XML declaration, a byte order mark or a comment", () => {
		expect(sniffImage(text(SVG_TEXT))).toStrictEqual({ kind: "svg" });
		expect(sniffImage(text("﻿  <svg viewBox='0 0 1 1'/>"))).toStrictEqual({ kind: "svg" });
		expect(sniffImage(text("<!-- drawn -->\n<!DOCTYPE svg>\n<svg/>"))).toStrictEqual({
			kind: "svg",
		});
	});

	it("names a Git LFS pointer", () => {
		expect(sniffImage(text(LFS_POINTER))).toStrictEqual({ kind: "lfs_pointer" });
	});
});
