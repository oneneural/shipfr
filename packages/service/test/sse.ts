import type { ServiceEvent } from "@shipfr/contracts";

/** One SSE frame as the wire carried it: its fields in order, or a comment. */
export interface Frame {
	readonly raw: string;
	readonly id?: string;
	readonly event?: string;
	readonly data?: ServiceEvent;
	readonly retry?: string;
	readonly comment?: string;
}

/** Reads an SSE body frame by frame, for tests: `next()` waits for the next frame, null once the body ends. */
export function frames(body: ReadableStream<Uint8Array> | null) {
	if (body === null) throw new Error("no body");
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let ended = false;
	const next = async (): Promise<Frame | null> => {
		for (;;) {
			const at = buffer.indexOf("\n\n");
			if (at >= 0) {
				const raw = buffer.slice(0, at);
				buffer = buffer.slice(at + 2);
				return parse(raw);
			}
			if (ended) return null;
			const { done, value } = await reader.read();
			if (done) ended = true;
			else buffer += decoder.decode(value, { stream: true });
		}
	};
	/** The next frame that is an event (skipping `retry:` and comments). */
	const event = async (): Promise<ServiceEvent | null> => {
		for (;;) {
			const frame = await next();
			if (frame === null) return null;
			if (frame.data !== undefined) return frame.data;
		}
	};
	return { next, event, cancel: () => reader.cancel() };
}

function parse(raw: string): Frame {
	const fields: Record<string, string> = {};
	let comment: string | undefined;
	for (const line of raw.split("\n")) {
		if (line.startsWith(":")) comment = line.slice(1).trim();
		else {
			const colon = line.indexOf(": ");
			fields[line.slice(0, colon)] = line.slice(colon + 2);
		}
	}
	return {
		raw,
		...(fields.id === undefined ? {} : { id: fields.id }),
		...(fields.event === undefined ? {} : { event: fields.event }),
		...(fields.data === undefined ? {} : { data: JSON.parse(fields.data) as ServiceEvent }),
		...(fields.retry === undefined ? {} : { retry: fields.retry }),
		...(comment === undefined ? {} : { comment }),
	};
}
