/**
 * Name-based UIDs (RFC 9562 UUIDv5) for imported records (ADR 0017 call 2): the same Backlog.md ID in the same
 * project always gives the same UID, so a dry run shows the UIDs the import writes and two dry runs plan the same.
 * SHA-1 is computed here, in plain code, since core reads no `node:*` module; it names records, it guards nothing.
 */

const encoder = new TextEncoder();

/** The UUIDv5 of `name` (UTF-8) in the namespace `namespace` (a UUID in canonical form), in lowercase canonical form. */
export function nameUid(namespace: string, name: string): string {
	const hex = namespace.replaceAll("-", "");
	if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw new Error(`nameUid: ${namespace} is not a UUID`);
	const space = new Uint8Array(16);
	for (let i = 0; i < 16; i += 1) space[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	const named = encoder.encode(name);
	const input = new Uint8Array(16 + named.length);
	input.set(space, 0);
	input.set(named, 16);
	const hash = sha1(input).subarray(0, 16);
	hash[6] = ((hash[6] as number) & 0x0f) | 0x50;
	hash[8] = ((hash[8] as number) & 0x3f) | 0x80;
	const out = [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("");
	return `${out.slice(0, 8)}-${out.slice(8, 12)}-${out.slice(12, 16)}-${out.slice(16, 20)}-${out.slice(20)}`;
}

/** SHA-1 (FIPS 180-4) of the bytes given: 20 bytes. */
export function sha1(bytes: Uint8Array): Uint8Array {
	const bitLength = bytes.length * 8;
	const padded = new Uint8Array((((bytes.length + 8) >> 6) + 1) * 64);
	padded.set(bytes);
	padded[bytes.length] = 0x80;
	const view = new DataView(padded.buffer);
	view.setUint32(padded.length - 8, Math.floor(bitLength / 0x1_0000_0000));
	view.setUint32(padded.length - 4, bitLength >>> 0);

	let h0 = 0x67452301;
	let h1 = 0xefcdab89;
	let h2 = 0x98badcfe;
	let h3 = 0x10325476;
	let h4 = 0xc3d2e1f0;
	const w = new Uint32Array(80);
	for (let block = 0; block < padded.length; block += 64) {
		for (let t = 0; t < 16; t += 1) w[t] = view.getUint32(block + t * 4);
		for (let t = 16; t < 80; t += 1) {
			const x =
				(w[t - 3] as number) ^ (w[t - 8] as number) ^ (w[t - 14] as number) ^ (w[t - 16] as number);
			w[t] = (x << 1) | (x >>> 31);
		}
		let a = h0;
		let b = h1;
		let c = h2;
		let d = h3;
		let e = h4;
		for (let t = 0; t < 80; t += 1) {
			let f: number;
			let k: number;
			if (t < 20) {
				f = (b & c) | (~b & d);
				k = 0x5a827999;
			} else if (t < 40) {
				f = b ^ c ^ d;
				k = 0x6ed9eba1;
			} else if (t < 60) {
				f = (b & c) | (b & d) | (c & d);
				k = 0x8f1bbcdc;
			} else {
				f = b ^ c ^ d;
				k = 0xca62c1d6;
			}
			const temp = (((a << 5) | (a >>> 27)) + f + e + k + (w[t] as number)) >>> 0;
			e = d;
			d = c;
			c = (b << 30) | (b >>> 2);
			b = a;
			a = temp;
		}
		h0 = (h0 + a) >>> 0;
		h1 = (h1 + b) >>> 0;
		h2 = (h2 + c) >>> 0;
		h3 = (h3 + d) >>> 0;
		h4 = (h4 + e) >>> 0;
	}
	const out = new Uint8Array(20);
	const outView = new DataView(out.buffer);
	[h0, h1, h2, h3, h4].forEach((h, i) => {
		outView.setUint32(i * 4, h >>> 0);
	});
	return out;
}
