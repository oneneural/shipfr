/**
 * Sealed cookie values (ADR 0033): AES-256-GCM with the browser key, a 12-byte random IV, and the cookie's name as
 * additional data, so a value copied into another cookie doesn't open. A value is `v1.<iv>.<ciphertext>`, each
 * base64url: only characters a cookie value may hold. Another server on 127.0.0.1, which the browser sends the
 * cookies to, learns nothing from them.
 */

/** The format's version, first in a sealed value: a value of another version doesn't open. */
const VERSION = "v1";
const IV_BYTES = 12;
const KEY_BYTES = 32;

/** Whether this page can seal: WebCrypto runs only in a secure context (127.0.0.1 and localhost are one). */
export function canSeal(): boolean {
	return typeof crypto !== "undefined" && crypto.subtle !== undefined;
}

/** The browser key from `GET /v1/web/key` (base64url), as a key only this page's code can use. */
export async function importSealKey(key: string): Promise<CryptoKey> {
	const raw = fromBase64url(key);
	if (raw === null || raw.length !== KEY_BYTES) throw new Error("The browser key isn't 32 bytes.");
	return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** `text` sealed for the cookie `name`. */
export async function sealValue(key: CryptoKey, name: string, text: string): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
	const sealed = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(name) },
		key,
		new TextEncoder().encode(text),
	);
	return `${VERSION}.${toBase64url(iv)}.${toBase64url(new Uint8Array(sealed))}`;
}

/**
 * The text a cookie `name`'s sealed value holds; null when it doesn't open: sealed with another key, damaged, of
 * another version, or moved from another cookie.
 */
export async function openValue(
	key: CryptoKey,
	name: string,
	value: string,
): Promise<string | null> {
	const parts = value.split(".");
	if (parts.length !== 3 || parts[0] !== VERSION) return null;
	const iv = fromBase64url(parts[1] ?? "");
	const sealed = fromBase64url(parts[2] ?? "");
	if (iv === null || iv.length !== IV_BYTES || sealed === null || sealed.length < 16) return null;
	try {
		const text = await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(name) },
			key,
			sealed,
		);
		return new TextDecoder("utf-8", { fatal: true }).decode(text);
	} catch {
		return null;
	}
}

function toBase64url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64url(text: string): Uint8Array<ArrayBuffer> | null {
	if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
	try {
		const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
		return bytes;
	} catch {
		return null;
	}
}
