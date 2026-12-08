import type { ServiceClient } from "@shipfr/client";
import {
	type Outcome,
	SECRET_PATTERN_LABELS,
	SECRET_PATTERNS,
	SECRET_WRITE_METHODS,
	type SecretPattern,
	type ShipfrError,
} from "@shipfr/contracts";

/** The methods whose refusal for a secret the page asks about: those that take `allow_secret`. */
const WRITES: ReadonlySet<string | symbol> = new Set(SECRET_WRITE_METHODS);

/** What the page asks the person when a write would add a secret (ADR 0033). */
export interface SecretQuestion {
	/** `This looks like a secret (GitHub token). Save it anyway?` */
	readonly title: string;
	/** Where it is: the file, the part and the line, never the value. */
	readonly message: string;
}

/** Who answers: the dialog the app mounts once. None (before it mounts): the write stays refused. */
let asker: ((question: SecretQuestion) => Promise<boolean>) | null = null;

/** The dialog registers itself here while it is mounted. */
export function answerSecretsWith(
	ask: ((question: SecretQuestion) => Promise<boolean>) | null,
): void {
	asker = ask;
}

/** The question for a `content.secret` refusal. */
export function secretQuestion(error: ShipfrError): SecretQuestion {
	const pattern = error.details?.pattern;
	const label = SECRET_PATTERNS.includes(pattern as SecretPattern)
		? SECRET_PATTERN_LABELS[pattern as SecretPattern]
		: "a secret";
	const { path, field, line } = error.details ?? {};
	const where =
		typeof path === "string" && typeof line === "number"
			? `It is on line ${line} of ${path}${typeof field === "string" ? ` (${field})` : ""}. `
			: "";
	return {
		title: `This looks like a secret (${label}). Save it anyway?`,
		message: `${where}Nothing is saved unless you say so; if it is a real credential, remove it instead.`,
	};
}

/**
 * The service client as the page uses it: a write refused with `content.secret` asks the person, and on yes is sent
 * again, the same write with `allow_secret` (ADR 0033). On no, or with no one to ask, the refusal is the answer, as
 * before. Reads and every other answer pass through untouched.
 */
export function confirmingSecrets(client: ServiceClient): ServiceClient {
	return new Proxy(client, {
		get(target, property, receiver) {
			const value: unknown = Reflect.get(target, property, receiver);
			if (typeof value !== "function" || !WRITES.has(property)) return value;
			return async (input: unknown, ...rest: unknown[]): Promise<unknown> => {
				const outcome = (await value.call(target, input, ...rest)) as unknown;
				if (!isSecretRefusal(outcome) || typeof input !== "object" || input === null)
					return outcome;
				if (asker === null || !(await asker(secretQuestion(outcome.error)))) return outcome;
				return value.call(target, { ...input, allow_secret: true }, ...rest);
			};
		},
	});
}

function isSecretRefusal(
	outcome: unknown,
): outcome is Extract<Outcome<unknown>, { readonly ok: false }> {
	return (
		typeof outcome === "object" &&
		outcome !== null &&
		"ok" in outcome &&
		outcome.ok === false &&
		"error" in outcome &&
		(outcome as { readonly error: ShipfrError }).error.code === "content.secret"
	);
}
