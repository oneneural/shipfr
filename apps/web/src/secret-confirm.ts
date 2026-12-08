import type { ServiceClient } from "@shipfr/client";
import {
	type BulkCounts,
	type BulkEditIssuesInput,
	type BulkItem,
	type IssueBulkEdit,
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
				if (property === "bulkEditIssues") {
					return confirmBulk(outcome, input, (again) => value.call(target, again, ...rest));
				}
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

/**
 * A bulk edit answers each item on its own, so an item refused for a secret is a failed item of an answer that is ok
 * (ADR 0031): the person is asked once for them all, and on yes only those items are sent again with `allow_secret`,
 * their answers put in their places. The rest were written, or failed for their own reasons, and are not sent again.
 */
async function confirmBulk(
	outcome: unknown,
	input: unknown,
	send: (input: BulkEditIssuesInput) => Promise<unknown>,
): Promise<unknown> {
	const answer = outcome as Outcome<IssueBulkEdit>;
	if (!answer.ok || answer.value.dry_run || typeof input !== "object" || input === null) {
		return outcome;
	}
	const ask = input as BulkEditIssuesInput;
	const refused = answer.value.items.flatMap((item, at) =>
		item.result === "failed" && item.error?.code === "content.secret" ? [at] : [],
	);
	const first = answer.value.items[refused[0] ?? -1]?.error;
	if (first === undefined || first === null || asker === null) return outcome;
	const question = secretQuestion(first as ShipfrError);
	const many = refused.length > 1 ? ` ${refused.length} of the issues would hold one.` : "";
	if (!(await asker({ ...question, message: `${question.message}${many}` }))) return outcome;
	const again = (await send({
		...ask,
		items: refused.flatMap((at) => {
			const item = ask.items[at];
			return item === undefined ? [] : [item];
		}),
		allow_secret: true,
	})) as Outcome<IssueBulkEdit>;
	if (!again.ok || again.value.items.length !== refused.length) return outcome;
	const items = [...answer.value.items];
	for (const [i, at] of refused.entries()) {
		const item = again.value.items[i];
		if (item !== undefined) items[at] = item;
	}
	return {
		ok: true,
		value: { ...answer.value, items, ...countsOf(items) },
		warnings: [...answer.warnings, ...again.warnings],
	};
}

type Counts = { -readonly [K in keyof BulkCounts]: number };

/** A bulk edit's counts again, after some of its items were sent again: in all, and per project in its order. */
function countsOf(items: readonly BulkItem[]): Pick<IssueBulkEdit, "counts" | "projects"> {
	const zero = (): Counts => ({ changed: 0, unchanged: 0, failed: 0, not_reached: 0 });
	const counts = zero();
	const projects = new Map<string | null, { project: BulkItem["project"]; counts: Counts }>();
	for (const item of items) {
		const uid = item.project?.uid ?? null;
		const each = projects.get(uid) ?? { project: item.project, counts: zero() };
		projects.set(uid, each);
		counts[item.result] += 1;
		each.counts[item.result] += 1;
	}
	return {
		counts,
		projects: [...projects.values()].map(({ project, counts: each }) => ({ project, ...each })),
	};
}
