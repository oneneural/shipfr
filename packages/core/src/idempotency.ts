import type { Diagnostic, Outcome } from "@shipfr/contracts";
import { caught, failure, success } from "./outcome.ts";
import type { Clock, KeyedOperation, RuntimeStore } from "./ports.ts";

/** 1 to 128 letters, digits, `.`, `_`, `:` or `-`: a UUID fits, and a key never needs quoting in a shell. */
const KEY = /^[A-Za-z0-9._:-]{1,128}$/;

/** Checks an idempotency key as given; none is null. */
export function parseIdempotencyKey(value: string | undefined): Outcome<string | null> {
	if (value === undefined) return success(null);
	if (typeof value !== "string" || !KEY.test(value)) {
		return failure(
			"invalid_input",
			`"${String(value)}" is not an idempotency key: use 1 to 128 letters, digits, ".", "_", ":" or "-".`,
			{ hint: "Use a new UUID for each change.", details: { idempotency_key: value } },
		);
	}
	return success(value);
}

/** A keyed write: its key, what it does, to which project, with the input as the caller gave it. */
export interface KeyedWrite {
	readonly key: string;
	readonly operation: KeyedOperation;
	readonly projectUid: string;
	/** The caller's input; `scope` and `idempotency_key` are left out of the comparison. */
	readonly input: Readonly<Record<string, unknown>>;
}

/**
 * Runs a write once per idempotency key (SHIP-36). Called under the project lock, before anything is read, so the
 * answer to a repeated call never depends on what the issue holds now:
 * - a key this request already finished returns that result again, with an `idempotency.replayed` warning;
 * - a key another request has fails with `conflict.idempotency_reused`;
 * - a key whose write stopped mid-way fails with `conflict.idempotency_pending` (the write journal, SHIP-67, will
 *   settle those);
 * - a new key runs the write. Once the write has reached the file (`run` calls `wrote`), its outcome is the
 *   receipt, even a failure after the write; a write that changed nothing frees the key, so the caller can read
 *   again and retry with it. An edit that found every value already set is a receipt too.
 * Without a key, `run` runs as before and the runtime store is never opened.
 */
export async function onceForKey<T>(
	runtime: RuntimeStore,
	clock: Clock,
	keyed: KeyedWrite | null,
	run: (wrote: () => void) => Promise<Outcome<T>>,
): Promise<Outcome<T>> {
	if (keyed === null) return run(() => {});
	const { key, operation, projectUid } = keyed;
	const state = await runtime.reserveKey({
		key,
		operation,
		projectUid,
		request: canonicalRequest(operation, projectUid, keyed.input),
		now: clock.now(),
	});
	switch (state.kind) {
		case "done":
			return replayed(state.receipt as Outcome<T>, key);
		case "pending":
			return failure(
				"conflict.idempotency_pending",
				`A write with the idempotency key "${key}" started at ${state.createdAt} and stopped before it finished, so ShipFR can't tell whether it was applied. Nothing was written.`,
				{
					hint: "Check the issue with `shipfr issue list` or `shipfr issue show`, then retry with a new key if the change is missing.",
					details: { idempotency_key: key, created_at: state.createdAt },
				},
			);
		case "reused":
			return failure(
				"conflict.idempotency_reused",
				`The idempotency key "${key}" was already used at ${state.createdAt} for a different ${state.operation === operation ? "request" : state.operation}. Nothing was written.`,
				{
					hint: "Use a new key for each change; send a key again only to repeat the same call.",
					details: {
						idempotency_key: key,
						operation: state.operation,
						created_at: state.createdAt,
					},
				},
			);
		case "new":
			break;
	}

	let wrote = false;
	let outcome: Outcome<T>;
	try {
		outcome = await run(() => {
			wrote = true;
		});
	} catch (error) {
		if (!wrote) {
			await runtime.releaseKey(key).catch(() => undefined);
			throw error;
		}
		outcome = caught(error);
	}
	if (outcome.ok || wrote) await runtime.completeKey(key, outcome, clock.now());
	else await runtime.releaseKey(key);
	return outcome;
}

/**
 * The input as canonical JSON: the operation, the project UID and every value given, with object keys sorted and
 * `scope` and the key itself left out. So the same call from another folder of the project matches, and any
 * difference in a value as given (`Done` and `done` too) is another request.
 */
export function canonicalRequest(
	operation: KeyedOperation,
	projectUid: string,
	input: Readonly<Record<string, unknown>>,
): string {
	const { scope: _scope, idempotency_key: _key, ...values } = input;
	return JSON.stringify(sorted({ operation, project_uid: projectUid, input: values }));
}

function sorted(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sorted);
	if (value === null || typeof value !== "object") return value;
	const record = value as Record<string, unknown>;
	return Object.fromEntries(
		Object.keys(record)
			.filter((k) => record[k] !== undefined)
			.sort()
			.map((k) => [k, sorted(record[k])]),
	);
}

function replayed<T>(receipt: Outcome<T>, key: string): Outcome<T> {
	if (!receipt.ok) return receipt;
	const warning: Diagnostic = {
		code: "idempotency.replayed",
		severity: "warning",
		message: `Already done: this is the result of the first call with the idempotency key "${key}". Nothing was written.`,
	};
	return { ...receipt, warnings: [...receipt.warnings, warning] };
}
