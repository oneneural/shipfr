import { Agent, type IncomingMessage, request } from "node:http";
import { createServiceClient, type ServiceClient, type ServiceClientOptions } from "@shipfr/client";
import { isOwnerUnchecked, type ShipfrError } from "@shipfr/contracts";

// Every call from this process to the local service, made here so that it goes straight to it (SHIP-513, ADR 0003). The
// global `fetch`, and node:http's own agent, send even a call to 127.0.0.1 to a proxy when Node is told to use the
// environment's (NODE_USE_ENV_PROXY, `--use-env-proxy`): the token and what is written would leave the machine in the
// clear. Node gives no proxy to an agent made without one, whatever the environment and its options say.

/**
 * Connections are kept for the next request, which the service then needs no second owner check for. With a time limit
 * set, Node lets a free one go a second before the service would (its `Keep-Alive`), so a call is never sent on a
 * connection the service is closing. It cuts no request short: how long to wait is the caller's signal.
 */
const agent = new Agent({ keepAlive: true, timeout: 30_000 });

/** How much of an answer waits in memory for its reader. */
const AHEAD_BYTES = 256 * 1024;

/** The statuses whose answer has no body, which `Response` takes none for. */
const NO_BODY: ReadonlySet<number> = new Set([204, 205, 304]);

/** `fetch` to the local service, straight to its address: what `@shipfr/client` uses of it, a text body included. */
export const localFetch: typeof fetch = (input, init = {}) =>
	new Promise<Response>((resolve, reject) => {
		const { signal, body } = init;
		if (body != null && typeof body !== "string") {
			reject(new TypeError("The local client sends text bodies only."));
			return;
		}
		if (signal?.aborted) {
			reject(signal.reason);
			return;
		}
		const sent = request(input instanceof Request ? input.url : input, {
			agent,
			method: init.method ?? "GET",
			headers: Object.fromEntries(new Headers(init.headers)),
		});
		// As `fetch` fails: with the signal's own reason (a timeout's name says so), else the system's error.
		const failure = (error: Error): unknown => (signal?.aborted ? signal.reason : error);
		const abort = (): void => {
			sent.destroy();
		};
		signal?.addEventListener("abort", abort, { once: true });
		sent.on("close", () => signal?.removeEventListener("abort", abort));
		sent.on("error", (error) => reject(failure(error)));
		sent.on("response", (answer) => {
			const status = answer.statusCode ?? 0;
			const headers = new Headers();
			for (const [name, values] of Object.entries(answer.headersDistinct)) {
				for (const value of values ?? []) headers.append(name, value);
			}
			if (NO_BODY.has(status)) answer.resume();
			resolve(
				new Response(NO_BODY.has(status) ? null : bodyOf(answer, failure), { status, headers }),
			);
		});
		sent.end(body ?? undefined);
	});

/** An answer's body as it comes, read no faster than it is taken; one cut off or aborted fails the read. */
function bodyOf(
	answer: IncomingMessage,
	failure: (error: Error) => unknown,
): ReadableStream<Uint8Array> {
	let ended = false;
	return new ReadableStream<Uint8Array>(
		{
			start(controller) {
				const fail = (error: Error): void => {
					if (ended) return;
					ended = true;
					controller.error(failure(error));
				};
				answer.on("data", (chunk: Buffer) => {
					if (ended) return;
					controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
					if ((controller.desiredSize ?? 0) <= 0) answer.pause();
				});
				answer.on("end", () => {
					if (ended) return;
					ended = true;
					controller.close();
				});
				answer.on("error", fail);
				answer.on("close", () => fail(new Error("The connection closed before the answer's end.")));
			},
			pull() {
				answer.resume();
			},
			cancel() {
				ended = true;
				answer.destroy();
			},
		},
		new ByteLengthQueuingStrategy({ highWaterMark: AHEAD_BYTES }),
	);
}

/**
 * `send`, and once more when the service refused the request only because it couldn't check who called (ADR 0033): it
 * does so before any route runs and before it reads the body, so nothing ran, and a write sent again is written once.
 * It is the same request, its body and idempotency key included, under the caller's one signal, so its time limit
 * covers both. No other refusal is sent again, another user's least of all.
 */
function againWhenUnchecked(send: typeof fetch): typeof fetch {
	return async (input, init) => {
		const first = await send(input, init);
		if (first.status !== 403) return first;
		const text = await first.text();
		if (saysUnchecked(text)) {
			init?.signal?.throwIfAborted();
			return send(input, init);
		}
		return new Response(text, { status: first.status, headers: first.headers });
	};
}

/** Whether an answer's text is the refusal of a call whose user the service couldn't check. */
function saysUnchecked(text: string): boolean {
	try {
		const { error } = JSON.parse(text) as { error?: ShipfrError };
		return error !== undefined && isOwnerUnchecked(error);
	} catch {
		return false;
	}
}

/**
 * A client for the running service of this machine: the only one this app makes (`local-client.test.ts`), so the CLI,
 * MCP and the `service` commands all send a call again once when the service couldn't check who called.
 */
export function createLocalClient(options: ServiceClientOptions): ServiceClient {
	return createServiceClient({
		...options,
		fetch: againWhenUnchecked(options.fetch ?? localFetch),
	});
}
