import { createHash, randomBytes } from "node:crypto";
import { WEB_CODE_TTL_MS } from "@shipfr/contracts";

/** At most this many codes wait to be used; minting another drops the oldest. */
const MAX_CODES = 16;
/** At most this many browsers stay signed in; signing in another signs the oldest out. */
const MAX_SESSIONS = 64;

/**
 * The browser's sign-in (decision-15): a one-time code, minted for a holder of the service token, swapped once for a
 * browser session id that the browser keeps in an HttpOnly cookie. Both live in this service's memory only, so a
 * restart signs every browser out. Only digests are kept.
 */
export interface WebSessions {
	/** A new code that works once, until `expiresAt`. */
	mintCode(): { readonly code: string; readonly expiresAt: Date };
	/** Uses up the code: a new session id when it was valid and unexpired, undefined otherwise. */
	redeem(code: string): string | undefined;
	/** Whether the id is a session this service signed in. */
	isSession(id: string): boolean;
}

export function createWebSessions(options: {
	readonly now: () => Date;
	readonly ttlMs?: number;
}): WebSessions {
	const ttlMs = options.ttlMs ?? WEB_CODE_TTL_MS;
	// Insertion order is age order, so the first key is the oldest.
	const codes = new Map<string, number>();
	const sessions = new Set<string>();

	return {
		mintCode() {
			const code = randomBytes(32).toString("base64url");
			const expiresAt = new Date(options.now().getTime() + ttlMs);
			codes.set(digest(code), expiresAt.getTime());
			while (codes.size > MAX_CODES) codes.delete(codes.keys().next().value as string);
			return { code, expiresAt };
		},
		redeem(code) {
			const key = digest(code);
			const expires = codes.get(key);
			// Used up whatever happens next: a code never works twice.
			codes.delete(key);
			if (expires === undefined || options.now().getTime() >= expires) return undefined;
			const id = randomBytes(32).toString("base64url");
			sessions.add(digest(id));
			while (sessions.size > MAX_SESSIONS) {
				sessions.delete(sessions.values().next().value as string);
			}
			return id;
		},
		isSession(id) {
			return id !== "" && sessions.has(digest(id));
		},
	};
}

function digest(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}
