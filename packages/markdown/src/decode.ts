import type { MalformedCode } from "@shipfr/contracts";
import { type SourceDiagnostic, sourceError } from "./diagnostic.ts";
import { lineOfByte } from "./lines.ts";

export type DecodeResult =
	| { readonly ok: true; readonly text: string; readonly bomLength: number }
	| { readonly ok: false; readonly diagnostic: SourceDiagnostic };

const BOM = "﻿";
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/**
 * Decodes UTF-8 bytes to text, keeping a byte order mark as the first character so offsets in the text
 * map back to the original bytes. Rejects NUL bytes (binary content) and invalid UTF-8.
 */
export function decodeUtf8(bytes: Uint8Array): DecodeResult {
	const nul = bytes.indexOf(0);
	if (nul !== -1) {
		return failure(
			"malformed.binary",
			"contains a NUL byte; binary content is not an issue file",
			bytes,
			nul,
		);
	}
	const invalid = firstInvalidUtf8(bytes);
	if (invalid !== -1) {
		return failure("malformed.encoding", "is not valid UTF-8", bytes, invalid);
	}
	const text = decoder.decode(bytes);
	return { ok: true, text, bomLength: text.startsWith(BOM) ? 1 : 0 };
}

/** Whether `decodeUtf8` would take the bytes as text (no NUL byte, valid UTF-8), without decoding them. */
export function isUtf8Text(bytes: Uint8Array): boolean {
	return bytes.indexOf(0) === -1 && firstInvalidUtf8(bytes) === -1;
}

function failure(
	code: MalformedCode,
	what: string,
	bytes: Uint8Array,
	offset: number,
): DecodeResult {
	const line = lineOfByte(bytes, offset);
	return { ok: false, diagnostic: sourceError(code, `The file ${what} (byte ${offset}).`, line) };
}

/** The offset of the first byte that is not part of a well-formed UTF-8 sequence, or -1. */
function firstInvalidUtf8(bytes: Uint8Array): number {
	let i = 0;
	while (i < bytes.length) {
		const lead = bytes[i] ?? 0;
		if (lead < 0x80) {
			i += 1;
			continue;
		}
		const extra =
			lead >= 0xc2 && lead <= 0xdf
				? 1
				: lead >= 0xe0 && lead <= 0xef
					? 2
					: lead >= 0xf0 && lead <= 0xf4
						? 3
						: 0;
		if (extra === 0) return i;
		// The second byte's range is narrower after some lead bytes (overlongs, surrogates, > U+10FFFF).
		const low = lead === 0xe0 ? 0xa0 : lead === 0xf0 ? 0x90 : 0x80;
		const high = lead === 0xed ? 0x9f : lead === 0xf4 ? 0x8f : 0xbf;
		for (let k = 1; k <= extra; k += 1) {
			const next = bytes[i + k];
			const min = k === 1 ? low : 0x80;
			const max = k === 1 ? high : 0xbf;
			if (next === undefined || next < min || next > max) return i;
		}
		i += extra + 1;
	}
	return -1;
}
