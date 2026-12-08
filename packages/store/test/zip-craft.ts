import { crc32, deflateRawSync } from "node:zlib";

// Builds zip archives field by field, for the reader's tests: each unsafe case is a small archive whose one odd field
// is set here, everything else as a correct zip has it.

export interface CraftEntry {
	/** The stored name; bytes for a name that isn't UTF-8. */
	readonly name: string | Uint8Array;
	readonly data?: Uint8Array;
	/** 0 stored (the default) or 8 deflate; another number is written as is, with the data stored. */
	readonly method?: number;
	readonly flags?: number;
	/** The Unix mode, in the external attributes' high 16 bits. */
	readonly mode?: number;
	readonly versionMadeBy?: number;
	/** Fields that lie: the size, compressed size and CRC the headers declare. */
	readonly declaredSize?: number;
	readonly declaredCompressedSize?: number;
	readonly declaredCrc?: number;
	/** The raw compressed bytes, in place of the data's. */
	readonly compressed?: Uint8Array;
	readonly extra?: Uint8Array;
	readonly dosTime?: number;
	readonly dosDate?: number;
	/** Overrides for the local header alone. */
	readonly local?: { readonly name?: string; readonly size?: number; readonly flags?: number };
	readonly diskStart?: number;
	/** Point this entry's central record at this offset, writing no local header for it. */
	readonly at?: number;
}

export interface CraftOptions {
	readonly comment?: Uint8Array;
	readonly zip64Locator?: boolean;
	readonly count?: number;
	readonly disk?: number;
}

const encoder = new TextEncoder();

export function craftZip(entries: readonly CraftEntry[], options: CraftOptions = {}): Uint8Array {
	const parts: Uint8Array[] = [];
	const central: Uint8Array[] = [];
	let offset = 0;
	for (const entry of entries) {
		const name = typeof entry.name === "string" ? encoder.encode(entry.name) : entry.name;
		const data = entry.data ?? new Uint8Array(0);
		const method = entry.method ?? 0;
		const body = entry.compressed ?? (method === 8 ? new Uint8Array(deflateRawSync(data)) : data);
		const crc = entry.declaredCrc ?? crc32(data);
		const size = entry.declaredSize ?? data.length;
		const compressedSize = entry.declaredCompressedSize ?? body.length;
		const flags = entry.flags ?? 0x0800;
		const extra = entry.extra ?? new Uint8Array(0);
		const localName = entry.local?.name === undefined ? name : encoder.encode(entry.local.name);

		const local = new Uint8Array(30 + localName.length + extra.length);
		const l = new DataView(local.buffer);
		l.setUint32(0, 0x04034b50, true);
		l.setUint16(4, 20, true);
		l.setUint16(6, entry.local?.flags ?? flags, true);
		l.setUint16(8, method, true);
		l.setUint16(10, entry.dosTime ?? 0, true);
		l.setUint16(12, entry.dosDate ?? 0x5b81, true);
		l.setUint32(14, crc, true);
		l.setUint32(18, compressedSize, true);
		l.setUint32(22, entry.local?.size ?? size, true);
		l.setUint16(26, localName.length, true);
		l.setUint16(28, extra.length, true);
		local.set(localName, 30);
		local.set(extra, 30 + localName.length);

		const record = new Uint8Array(46 + name.length + extra.length);
		const c = new DataView(record.buffer);
		c.setUint32(0, 0x02014b50, true);
		c.setUint16(4, entry.versionMadeBy ?? (3 << 8) | 20, true);
		c.setUint16(6, 20, true);
		c.setUint16(8, flags, true);
		c.setUint16(10, method, true);
		c.setUint16(12, entry.dosTime ?? 0, true);
		c.setUint16(14, entry.dosDate ?? 0x5b81, true);
		c.setUint32(16, crc, true);
		c.setUint32(20, compressedSize, true);
		c.setUint32(24, size, true);
		c.setUint16(28, name.length, true);
		c.setUint16(30, extra.length, true);
		c.setUint16(34, entry.diskStart ?? 0, true);
		c.setUint32(38, ((entry.mode ?? 0) << 16) >>> 0, true);
		c.setUint32(42, entry.at ?? offset, true);
		record.set(name, 46);
		record.set(extra, 46 + name.length);
		central.push(record);

		if (entry.at === undefined) {
			parts.push(local, body);
			offset += local.length + body.length;
		}
	}
	const start = offset;
	for (const record of central) {
		parts.push(record);
		offset += record.length;
	}
	if (options.zip64Locator === true) {
		const locator = new Uint8Array(20);
		new DataView(locator.buffer).setUint32(0, 0x07064b50, true);
		parts.push(locator);
	}
	const comment = options.comment ?? new Uint8Array(0);
	const end = new Uint8Array(22 + comment.length);
	const e = new DataView(end.buffer);
	e.setUint32(0, 0x06054b50, true);
	e.setUint16(4, options.disk ?? 0, true);
	e.setUint16(8, options.count ?? entries.length, true);
	e.setUint16(10, options.count ?? entries.length, true);
	e.setUint32(12, offset - start, true);
	e.setUint32(16, start, true);
	e.setUint16(20, comment.length, true);
	end.set(comment, 22);
	parts.push(end);

	const total = parts.reduce((sum, part) => sum + part.length, 0);
	const zip = new Uint8Array(total);
	let at = 0;
	for (const part of parts) {
		zip.set(part, at);
		at += part.length;
	}
	return zip;
}

/** An extra field: its ID, length and bytes. */
export function extraField(id: number, data: Uint8Array): Uint8Array {
	const field = new Uint8Array(4 + data.length);
	const view = new DataView(field.buffer);
	view.setUint16(0, id, true);
	view.setUint16(2, data.length, true);
	field.set(data, 4);
	return field;
}
